import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";

const mocks = vi.hoisted(() => ({
  user: { id: 42, clerkUserId: "user_parent", deletionStatus: "active" },
  record: vi.fn(), sync: vi.fn(),
}));
vi.mock("@workspace/db", () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ limit: async () => [mocks.user] }) }) }) },
  usersTable: { id: "id", clerkUserId: "clerk_user_id", deletionStatus: "deletion_status" },
}));
vi.mock("../seasonPasses", () => ({ recordSeasonPass: mocks.record, synchronizeSeasonPass: mocks.sync, hasAppleSeasonPass: async () => true }));
import { handleSeasonPassRevenueCatEvent, handleSeasonPassStripeEvent } from "../seasonPassWebhooks";

describe("Season Pass provider webhook boundaries", () => {
  beforeEach(() => vi.clearAllMocks());
  const purchase = {
    type: "NON_RENEWING_PURCHASE", app_user_id: "user_parent", store: "APP_STORE",
    product_id: "StecStatsSeasonPass", transaction_id: "tx1", environment: "PRODUCTION",
    purchased_at_ms: Date.parse("2026-01-15T00:00:00Z"), entitlement_ids: [],
  };
  it("fulfills an Apple non-renewing product WITHOUT mapping it to lifetime pro", async () => {
    expect(await handleSeasonPassRevenueCatEvent(purchase)).toBe(true);
    expect(mocks.record).toHaveBeenCalledWith(42, "app_store", {
      receiptId: "app_store:production:tx1", purchasedAt: new Date(purchase.purchased_at_ms), revoked: false,
    });
    expect(mocks.sync).toHaveBeenCalledWith(42);
  });
  it("resolves an anonymous Season Pass purchase through its Clerk alias", async () => {
    const event = {
      ...purchase,
      app_user_id: "$RCAnonymousID:before-login",
      original_app_user_id: "$RCAnonymousID:before-login",
      aliases: ["user_parent"],
    };
    expect(await handleSeasonPassRevenueCatEvent(event)).toBe(true);
    expect(mocks.record).toHaveBeenCalledWith(42, "app_store", {
      receiptId: "app_store:production:tx1",
      purchasedAt: new Date(purchase.purchased_at_ms),
      revoked: false,
    });
  });
  it("retries a Season Pass event when no identity maps to a registered user", async () => {
    await expect(handleSeasonPassRevenueCatEvent({
      ...purchase,
      app_user_id: "$RCAnonymousID:unregistered",
      aliases: [],
    })).rejects.toThrow("account is not registered yet");
    expect(mocks.record).not.toHaveBeenCalled();
  });
  it.each(["CANCELLATION", "REFUND", "REVOKE"])("revokes only the season receipt on %s", async type => {
    await handleSeasonPassRevenueCatEvent({ ...purchase, type });
    expect(mocks.record.mock.calls[0][2].revoked).toBe(true);
  });
  it("does not clear subscription pro when a promotional grant expires", async () => {
    expect(await handleSeasonPassRevenueCatEvent({ ...purchase, store: "PROMOTIONAL", type: "EXPIRATION" })).toBe(true);
    expect(mocks.record).not.toHaveBeenCalled();
  });
  it("keeps monthly and annual subscription processing unchanged", async () => {
    expect(await handleSeasonPassRevenueCatEvent({ ...purchase, product_id: "StecStats" })).toBe(false);
    expect(await handleSeasonPassRevenueCatEvent({ ...purchase, product_id: "StecStatsAnnual" })).toBe(false);
  });
  it("does not extend the pass on an expiration notification", async () => {
    await handleSeasonPassRevenueCatEvent({ ...purchase, type: "EXPIRATION" });
    expect(mocks.record).not.toHaveBeenCalled();
  });
  it("recognizes the Google prepaid base plan", async () => {
    await handleSeasonPassRevenueCatEvent({
      ...purchase,
      type: "INITIAL_PURCHASE",
      store: "PLAY_STORE",
      product_id: "stecstats_season_pass:season",
      transaction_id: "GPA.2026-PLAY-TX1",
    });
    expect(mocks.record.mock.calls[0][1]).toBe("play_store");
    expect(mocks.record.mock.calls[0][2].receiptId).toBe(
      "play_store:production:GPA.2026-PLAY-TX1",
    );
  });
  it("fails closed on a missing transaction or purchase date", async () => {
    await expect(handleSeasonPassRevenueCatEvent({ ...purchase, transaction_id: "" })).rejects.toThrow("transaction");
    await expect(handleSeasonPassRevenueCatEvent({ ...purchase, purchased_at_ms: undefined })).rejects.toThrow("purchase time");
  });
  it("propagates promotion errors so RC retries, without creating a new receipt identity", async () => {
    mocks.sync.mockRejectedValueOnce(new Error("temporary outage"));
    await expect(handleSeasonPassRevenueCatEvent(purchase)).rejects.toThrow("temporary outage");
    await handleSeasonPassRevenueCatEvent(purchase);
    expect(mocks.record.mock.calls.map(c => c[2].receiptId)).toEqual(["app_store:production:tx1", "app_store:production:tx1"]);
  });
  const stripe = {
    paymentIntents: { retrieve: vi.fn(async () => ({
      id: "pi1", created: 1768435200, metadata: { purchaseKind: "season_pass", userId: "42" },
    })) },
  } as unknown as Stripe;
  const stripeEvent = (status = "paid") => ({
    type: "checkout.session.completed", created: 1768435200,
    data: { object: {
      mode: "payment", payment_status: status, payment_intent: "pi1",
      amount_total: 2999, currency: "usd", metadata: { purchaseKind: "season_pass", userId: "42" },
    } },
  }) as unknown as Stripe.Event;
  it("only grants after a verified paid Checkout event, never just a redirect", async () => {
    await handleSeasonPassStripeEvent(stripeEvent("unpaid"), stripe);
    expect(mocks.record).not.toHaveBeenCalled();
    await handleSeasonPassStripeEvent(stripeEvent(), stripe);
    expect(mocks.record).toHaveBeenCalledWith(42, "stripe", expect.objectContaining({ receiptId: "stripe:pi1", revoked: false }));
  });
  it("identifies Stripe refunds by payment intent", async () => {
    await handleSeasonPassStripeEvent({
      type: "charge.refunded", data: { object: { payment_intent: "pi1", amount_refunded: 2999 } },
    } as unknown as Stripe.Event, stripe);
    expect(mocks.record).toHaveBeenCalledWith(42, "stripe", expect.objectContaining({ receiptId: "stripe:pi1", revoked: true }));
  });
});
