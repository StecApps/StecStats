import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

const { stripe, user, dbWhere } = vi.hoisted(() => ({
  user: { id: 987654, email: "trial-test@example.com", stripeCustomerId: "cus_trial" },
  dbWhere: vi.fn().mockResolvedValue(undefined),
  stripe: {
    products: { search: vi.fn() },
    prices: { list: vi.fn() },
    customers: { create: vi.fn() },
    checkout: { sessions: { create: vi.fn() } },
    billingPortal: {
      configurations: { list: vi.fn(), create: vi.fn() },
      sessions: { create: vi.fn() },
    },
  },
}));

const PRO_ANNUAL_PRICE_ID = "price_1UgFjv6vApWe2vRRQo3xGdJR";

vi.mock("@workspace/db", () => ({
  db: { update: () => ({ set: () => ({ where: dbWhere }) }) },
  usersTable: { id: "id" },
}));
vi.mock("../../middlewares/requireAuth", () => ({
  requireAuth: (req: any, _res: any, next: () => void) => {
    req.appUser = user;
    req.log = { error: vi.fn(), warn: vi.fn() };
    next();
  },
}));
vi.mock("../../lib/stripeClient", () => ({
  getUncachableStripeClient: async () => stripe,
  getStripeSync: vi.fn(),
}));
vi.mock("../../lib/entitlements", () => {
  const entitlement = vi.fn();
  return { getEntitlements: entitlement, getEntitlementsForUser: entitlement };
});

import billingRouter from "../billing";
import { getEntitlements } from "../../lib/entitlements";

let server: Server;
let base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(billingRouter);
  server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});
beforeEach(() => {
  vi.resetAllMocks();
  user.stripeCustomerId = "cus_trial";
  stripe.products.search.mockResolvedValue({ data: [{ id: "prod_Uq1YC23nG58L4I", name: "STECSTATS Pro" }] });
  stripe.prices.list.mockResolvedValue({ data: [
    { id: "price_month", unit_amount: 999, currency: "usd", type: "recurring", recurring: { interval: "month", interval_count: 1 } },
    { id: PRO_ANNUAL_PRICE_ID, unit_amount: 5999, currency: "usd", type: "recurring", recurring: { interval: "year", interval_count: 1 } },
  ] });
  stripe.customers.create.mockResolvedValue({ id: "cus_fresh" });
  stripe.checkout.sessions.create.mockResolvedValue({ url: "https://checkout.stripe.com/test-session" });
  stripe.billingPortal.configurations.list.mockImplementation(() => (async function* () {})());
  stripe.billingPortal.configurations.create.mockResolvedValue({ id: "bpc_stec" });
  stripe.billingPortal.sessions.create.mockResolvedValue({ url: "https://billing.stripe.com/test-portal" });
  vi.mocked(getEntitlements).mockResolvedValue({
    plan: "free", status: null, trialEnd: null, currentPeriodEnd: null,
    cancelAtPeriodEnd: false, hasSoccer: false,
  });
});

const post = (path: string, body = {}) => fetch(`${base}${path}`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

async function withProductionHost<T>(operation: () => Promise<T>): Promise<T> {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousReplitDomains = process.env.REPLIT_DOMAINS;
  process.env.NODE_ENV = "production";
  process.env.REPLIT_DOMAINS = "stec-stats.replit.app";
  try {
    return await operation();
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousReplitDomains === undefined) delete process.env.REPLIT_DOMAINS;
    else process.env.REPLIT_DOMAINS = previousReplitDomains;
  }
}

describe("optional card-backed Pro trial", () => {
  it("creates a Season Pass payment without subscription or trial options", async () => {
    stripe.prices.list.mockResolvedValue({ data: [{
      id: "price_pass", unit_amount: 2999, currency: "usd", type: "one_time", recurring: null,
    }] });
    const result = await post("/billing/checkout", { interval: "season_pass" });
    expect(result.status).toBe(200);
    const options = stripe.checkout.sessions.create.mock.calls[0][0];
    expect(options).toMatchObject({
      mode: "payment", line_items: [{ price: "price_pass", quantity: 1 }],
      metadata: { purchaseKind: "season_pass", userId: String(user.id) },
      payment_intent_data: { metadata: { purchaseKind: "season_pass", userId: String(user.id) } },
    });
    expect(options).not.toHaveProperty("subscription_data");
    expect(JSON.stringify(options.custom_text)).toContain("no renewal and no free trial");
  });
  it("shows friendly unavailability and does not create a payment when the pass is absent", async () => {
    stripe.products.search.mockResolvedValue({ data: [] });
    const result = await post("/billing/checkout", { interval: "season_pass" });
    expect(result.status).toBe(400);
    expect((await result.json() as { error: string }).error).toContain("Season Pass is not available yet");
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });
  for (const interval of ["month", "year"]) {
    it(`collects a card and delays ${interval} billing for 14 days`, async () => {
      const result = await post("/billing/checkout", { interval, tier: "pro" });
      expect(result.status).toBe(200);
      const params = stripe.checkout.sessions.create.mock.calls[0][0];
      expect(params).toMatchObject({
        customer: "cus_trial", mode: "subscription",
        payment_method_collection: "always", payment_method_types: ["card"],
        line_items: [{ price: interval === "year" ? PRO_ANNUAL_PRICE_ID : "price_month", quantity: 1 }],
        subscription_data: {
          trial_period_days: 14,
          trial_settings: { end_behavior: { missing_payment_method: "cancel" } },
        },
      });
      expect(params.custom_text.submit.message).toContain("renews automatically");
      expect(params.success_url).toContain("/billing?checkout=success");
    });
  }

  it("keeps the same trial rules when recovering a stale Stripe customer", async () => {
    stripe.checkout.sessions.create.mockRejectedValueOnce({ code: "resource_missing" });
    const result = await post("/billing/checkout", { interval: "month", tier: "pro" });
    expect(result.status).toBe(200);
    const retry = stripe.checkout.sessions.create.mock.calls[1][0];
    expect(retry.customer).toBe("cus_fresh");
    expect(retry.payment_method_collection).toBe("always");
    expect(retry.subscription_data.trial_period_days).toBe(14);
    expect(dbWhere).toHaveBeenCalledOnce();
  });

  it.each(["month", "year", "season_pass"])(
    "returns to the canonical production host from %s Checkout",
    async interval => withProductionHost(async () => {
      stripe.prices.list.mockResolvedValue({ data: [
        { id: "price_month", unit_amount: 999, currency: "usd", type: "recurring", recurring: { interval: "month", interval_count: 1 } },
        { id: PRO_ANNUAL_PRICE_ID, unit_amount: 5999, currency: "usd", type: "recurring", recurring: { interval: "year", interval_count: 1 } },
        { id: "price_pass", unit_amount: 2999, currency: "usd", type: "one_time", recurring: null },
      ] });
      const result = await post("/billing/checkout", { interval, tier: "pro" });
      expect(result.status).toBe(200);
      const params = stripe.checkout.sessions.create.mock.calls[0][0];
      expect(params.success_url).toBe("https://stecstats.com/billing?checkout=success");
      expect(params.cancel_url).toBe("https://stecstats.com/billing?checkout=cancel");
    }),
  );

  it("returns the exact $59.99 annual price from the public price catalog", async () => {
    const response = await fetch(`${base}/billing/prices`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      annual: {
        available: true,
        amount: 5999,
        currency: "usd",
        priceId: PRO_ANNUAL_PRICE_ID,
      },
    });
  });

  it("does not start checkout when only viewing billing status", async () => {
    const result = await fetch(`${base}/billing/status`);
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ plan: "free" });
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
    expect(stripe.customers.create).not.toHaveBeenCalled();
  });
});

describe("self-service trial cancellation", () => {
  it("creates an app-owned portal with cancellation at the end of the trial/period", async () => {
    await withProductionHost(async () => {
      const result = await post("/billing/portal");
      expect(result.status).toBe(200);
      expect(stripe.billingPortal.configurations.create).toHaveBeenCalledWith(expect.objectContaining({
        metadata: { app: "stecstats", purpose: "subscription_management" },
        features: expect.objectContaining({
          subscription_cancel: { enabled: true, mode: "at_period_end", proration_behavior: "none" },
        }),
      }), expect.objectContaining({ idempotencyKey: expect.any(String) }));
      expect(stripe.billingPortal.sessions.create).toHaveBeenCalledWith(expect.objectContaining({
        customer: "cus_trial",
        configuration: "bpc_stec",
        return_url: "https://stecstats.com/billing",
      }));
      expect(dbWhere).not.toHaveBeenCalled();
    });
  });

  it("reuses the app-owned portal without editing another product's default", async () => {
    stripe.billingPortal.configurations.list.mockImplementation(() => (async function* () {
      yield { id: "bpc_other", metadata: { app: "other" } };
      yield {
        id: "bpc_existing", metadata: { app: "stecstats", purpose: "subscription_management" },
        features: { subscription_cancel: { enabled: true, mode: "at_period_end" } },
      };
    })());
    expect((await post("/billing/portal")).status).toBe(200);
    expect(stripe.billingPortal.configurations.create).not.toHaveBeenCalled();
    expect(stripe.billingPortal.sessions.create).toHaveBeenCalledWith(expect.objectContaining({
      configuration: "bpc_existing",
    }));
  });
});
