import { beforeEach, describe, expect, it, vi } from "vitest";

const { mocks } = vi.hoisted(() => ({
  mocks: {
    constructEvent: vi.fn(),
    processWebhook: vi.fn(),
    getStripeCredentials: vi.fn(),
    getStripeSync: vi.fn(),
    recordFirstPaidSubscriptionInvoice: vi.fn(),
    handleSeasonPassStripeEvent: vi.fn(),
    loggerError: vi.fn(),
  },
}));

vi.mock("stripe", () => ({
  default: class MockStripe {
    webhooks = { constructEvent: mocks.constructEvent };
  },
}));
vi.mock("../stripeClient", () => ({
  getStripeCredentials: mocks.getStripeCredentials,
  getStripeSync: mocks.getStripeSync,
}));
vi.mock("../paidSubscriptionTracking", () => ({
  recordFirstPaidSubscriptionInvoice: mocks.recordFirstPaidSubscriptionInvoice,
}));
vi.mock("../seasonPassWebhooks", () => ({
  handleSeasonPassStripeEvent: mocks.handleSeasonPassStripeEvent,
}));
vi.mock("../logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: mocks.loggerError, debug: vi.fn() },
}));

import { WebhookHandlers } from "../webhookHandlers";

const snapshotEvent = {
  id: "evt_snapshot",
  object: "event",
  type: "checkout.session.completed",
  data: { object: { id: "cs_test", object: "checkout.session" } },
} as never;

describe("Stripe webhook snapshot handling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env["STRIPE_WEBHOOK_ENDPOINT_ID"] = "we_live_classic";
    process.env["STRIPE_WEBHOOK_BASE_URL"] = "https://stecstats.com";
    process.env["STRIPE_WEBHOOK_SECRET"] = "whsec_test";
    mocks.getStripeCredentials.mockResolvedValue({
      secretKey: "sk_test",
      webhookSecret: "whsec_other",
      source: "direct-secret",
    });
    mocks.processWebhook.mockResolvedValue(undefined);
    mocks.getStripeSync.mockResolvedValue({
      processWebhook: mocks.processWebhook,
    });
    mocks.constructEvent.mockReturnValue(snapshotEvent);
    mocks.handleSeasonPassStripeEvent.mockResolvedValue(undefined);
  });

  it("verifies and processes a classic snapshot payload from the configured endpoint", async () => {
    const payload = Buffer.from(JSON.stringify(snapshotEvent));

    await WebhookHandlers.processWebhook(payload, "t=1,v1=signature");

    expect(mocks.constructEvent).toHaveBeenCalledWith(
      payload,
      "t=1,v1=signature",
      "whsec_test",
    );
    expect(mocks.processWebhook).toHaveBeenCalledWith(payload, "t=1,v1=signature");
    expect(mocks.handleSeasonPassStripeEvent).toHaveBeenCalledWith(
      snapshotEvent,
      expect.any(Object),
    );
  });

  it("logs a clear endpoint/secret mismatch hint without exposing either secret", async () => {
    const signatureError = new Error("No signatures found matching the expected signature for payload");
    signatureError.name = "StripeSignatureVerificationError";
    mocks.constructEvent.mockImplementation(() => {
      throw signatureError;
    });

    await expect(
      WebhookHandlers.processWebhook(Buffer.from("{}"), "bad-signature"),
    ).rejects.toThrow(/STRIPE_WEBHOOK_SECRET is the signing secret/);

    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        endpointId: "we_live_classic",
        endpointUrl: "https://stecstats.com/api/stripe/webhook",
        errorName: "StripeSignatureVerificationError",
      }),
      expect.stringContaining("confirm STRIPE_WEBHOOK_SECRET matches"),
    );
    expect(mocks.processWebhook).not.toHaveBeenCalled();
  });

  it("rejects a verified thin-event shape instead of treating it as a snapshot", async () => {
    mocks.constructEvent.mockReturnValue({
      id: "evt_thin",
      object: "v2.core.event",
      type: "v2.core.account.updated",
      data: undefined,
    });

    await expect(
      WebhookHandlers.processWebhook(Buffer.from("{}"), "valid-signature"),
    ).rejects.toThrow(/requires a classic snapshot event/);

    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        endpointId: "we_live_classic",
        eventId: "evt_thin",
        eventType: "v2.core.account.updated",
      }),
      expect.stringContaining("non-snapshot"),
    );
    expect(mocks.processWebhook).not.toHaveBeenCalled();
  });
});
