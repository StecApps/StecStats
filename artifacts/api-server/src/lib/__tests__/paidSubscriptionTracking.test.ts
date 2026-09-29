import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  handleFirstPaidSubscriptionInvoice,
  promoteNoClickPaidEvent,
  selectEarliestPaidSubscriptionInvoice,
  type FirstPaidTrackingDependencies,
} from "../paidSubscriptionTracking";

const PAID_AT = 1_750_000_000;
const CLICKED_AT = new Date((PAID_AT - 60) * 1000);

function invoice(overrides: Record<string, unknown> = {}) {
  return {
    id: "in_first_paid",
    customer: "cus_local",
    subscription: "sub_paid",
    billing_reason: "subscription_create",
    amount_paid: 2900,
    currency: "usd",
    status: "paid",
    status_transitions: { paid_at: PAID_AT },
    created: PAID_AT,
    ...overrides,
  };
}

function setup(overrides: {
  attribution?: FirstPaidTrackingDependencies["findAttribution"] extends (
    userId: number,
  ) => Promise<infer T>
    ? T
    : never;
  firstInvoice?: ReturnType<typeof invoice>;
  upload?: () => Promise<void>;
} = {}) {
  const stored = new Map<
    string,
    { id: number; hasValidClick: boolean; status: "pending" | "no_click" }
  >();
  let nextId = 1;
  const deps: FirstPaidTrackingDependencies = {
    findLocalUser: vi.fn().mockResolvedValue({ id: 42 }),
    hasExistingPaidEvent: vi.fn().mockImplementation(async () => stored.size > 0),
    findFirstPaidInvoice: vi.fn().mockImplementation(async (_customerId, observed) =>
      overrides.firstInvoice ?? observed,
    ),
    findAttribution: vi.fn().mockResolvedValue(
      overrides.attribution === undefined
        ? {
            gclid: "valid-click-id",
            gbraid: null,
            wbraid: null,
            clickedAt: CLICKED_AT,
          }
        : overrides.attribution,
    ),
    insertFirstPaidEvent: vi.fn().mockImplementation(async (event) => {
      if (stored.has(event.invoiceId)) return null;
      const id = nextId++;
      stored.set(event.invoiceId, {
        id,
        hasValidClick: event.hasValidClick,
        status: event.hasValidClick ? "pending" : "no_click",
      });
      return id;
    }),
    promoteNoClickEvent: vi.fn().mockImplementation(async (eventId) => {
      const event = [...stored.values()].find((row) => row.id === eventId);
      if (!event || event.status !== "no_click") return false;
      event.status = "pending";
      return true;
    }),
    attemptUpload: vi.fn().mockImplementation(overrides.upload ?? (async () => {})),
  };
  return { deps, stored };
}

describe("first successful paid Stripe subscription tracking", () => {
  beforeEach(() => vi.clearAllMocks());

  it("records and uploads the first paid invoice only once across webhook retries", async () => {
    const { deps, stored } = setup();

    await handleFirstPaidSubscriptionInvoice(invoice(), deps);
    await handleFirstPaidSubscriptionInvoice(invoice(), deps);

    expect(stored.size).toBe(1);
    expect(deps.insertFirstPaidEvent).toHaveBeenCalledTimes(1);
    expect(deps.findFirstPaidInvoice).toHaveBeenCalledTimes(1);
    expect(deps.attemptUpload).toHaveBeenCalledTimes(1);
    expect(deps.insertFirstPaidEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 42,
        invoiceId: "in_first_paid",
        amountPaidCents: 2900,
        hasValidClick: true,
      }),
    );
  });

  it("does not record zero-dollar trial/free invoices", async () => {
    const { deps, stored } = setup();

    await handleFirstPaidSubscriptionInvoice(
      invoice({ amount_paid: 0, billing_reason: "subscription_create" }),
      deps,
    );

    expect(stored.size).toBe(0);
    expect(deps.findLocalUser).not.toHaveBeenCalled();
    expect(deps.insertFirstPaidEvent).not.toHaveBeenCalled();
    expect(deps.attemptUpload).not.toHaveBeenCalled();
  });

  it("records actual paid events without uploading when there is no click ID", async () => {
    const { deps, stored } = setup({
      attribution: {
        gclid: null,
        gbraid: null,
        wbraid: null,
        clickedAt: CLICKED_AT,
      },
    });

    await handleFirstPaidSubscriptionInvoice(invoice(), deps);

    expect(stored.size).toBe(1);
    expect(deps.insertFirstPaidEvent).toHaveBeenCalledWith(
      expect.objectContaining({ hasValidClick: false }),
    );
    expect(deps.attemptUpload).not.toHaveBeenCalled();
  });

  it("retains the durable event and tolerates Ads upload failure", async () => {
    const { deps, stored } = setup({
      upload: async () => {
        throw new Error("mock Ads API failure");
      },
    });

    await expect(
      handleFirstPaidSubscriptionInvoice(invoice(), deps),
    ).resolves.toBeUndefined();

    expect(stored.size).toBe(1);
    expect(deps.insertFirstPaidEvent).toHaveBeenCalledTimes(1);
    expect(deps.attemptUpload).toHaveBeenCalledTimes(1);
  });

  it("reconciles invoices chronologically and ignores out-of-band payments", async () => {
    const earlier = invoice({
      id: "in_earlier",
      status_transitions: { paid_at: PAID_AT - 3600 },
    });
    const outOfBand = invoice({
      id: "in_manual",
      status_transitions: { paid_at: PAID_AT - 7200 },
      paid_out_of_band: true,
    });
    const first = selectEarliestPaidSubscriptionInvoice(
      [invoice(), earlier, outOfBand],
      "cus_local",
    );
    expect(first).toEqual(
      expect.objectContaining({ invoiceId: "in_earlier", amountPaidCents: 2900 }),
    );

    const { deps, stored } = setup({ firstInvoice: earlier });
    await handleFirstPaidSubscriptionInvoice(invoice(), deps);

    expect(stored.has("in_earlier")).toBe(true);
    expect(stored.has("in_first_paid")).toBe(false);
  });

  it("promotes and uploads a no-click event when attribution arrives later", async () => {
    const { deps, stored } = setup({
      attribution: {
        gclid: null,
        gbraid: null,
        wbraid: null,
        clickedAt: CLICKED_AT,
      },
    });
    await handleFirstPaidSubscriptionInvoice(invoice(), deps);
    expect([...stored.values()][0]?.status).toBe("no_click");

    const promoted = await promoteNoClickPaidEvent(
      { id: 1, paidAt: new Date(PAID_AT * 1000) },
      {
        gclid: "late-click-id",
        gbraid: null,
        wbraid: null,
        clickedAt: CLICKED_AT,
      },
      deps,
    );

    expect(promoted).toBe(true);
    expect([...stored.values()][0]?.status).toBe("pending");
    expect(deps.attemptUpload).toHaveBeenCalledTimes(1);
  });

  it("closes the attribution arrival race around no-click event insertion", async () => {
    const { deps, stored } = setup({
      attribution: {
        gclid: null,
        gbraid: null,
        wbraid: null,
        clickedAt: CLICKED_AT,
      },
    });
    vi.mocked(deps.findAttribution)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        gclid: "race-click-id",
        gbraid: null,
        wbraid: null,
        clickedAt: CLICKED_AT,
      });

    await handleFirstPaidSubscriptionInvoice(invoice(), deps);

    expect([...stored.values()][0]?.status).toBe("pending");
    expect(deps.promoteNoClickEvent).toHaveBeenCalledTimes(1);
    expect(deps.attemptUpload).toHaveBeenCalledTimes(1);
  });

  it("ignores subscription-like invoices with no actual subscription reference", async () => {
    const { deps, stored } = setup();

    await handleFirstPaidSubscriptionInvoice(
      invoice({ subscription: null, parent: null }),
      deps,
    );

    expect(stored.size).toBe(0);
    expect(deps.insertFirstPaidEvent).not.toHaveBeenCalled();
  });
});