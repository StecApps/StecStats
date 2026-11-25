import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSeasonPassReceipts, syncSeasonPassPromotion } from "../revenueCatSeasonPass";
import { SEASON_PASS_APPLE_PRODUCT, SEASON_PASS_GOOGLE_PRODUCT } from "../seasonPassPolicy";

describe("RevenueCat timed promotional fulfillment and restore", () => {
  const calls: { url: string; method: string; body: Record<string, unknown> }[] = [];
  const requests: string[] = [];
  let revokeStatus = 200;
  let historyMode: "normal" | "empty-v2" | "legacy-failure" = "normal";
  beforeEach(() => {
    calls.length = 0; requests.length = 0; revokeStatus = 200; historyMode = "normal";
    vi.stubEnv("REPLIT_CONNECTORS_HOSTNAME", "connector.invalid");
    vi.stubEnv("REPL_IDENTITY", "unit-test-identity");
    vi.stubEnv("REVENUECAT_PROJECT_ID", "project-test");
    vi.stubGlobal("fetch", vi.fn(async (input: string, options?: RequestInit) => {
      const url = String(input);
      requests.push(url);
      const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
      if (url.includes("connector.invalid")) return response({ items: [{ connector_name: "revenuecat", settings: { access_token: "unit-test-token" } }] });
      if (url.includes("/actions/")) {
        calls.push({ url, method: options?.method ?? "GET", body: JSON.parse(String(options?.body)) });
        return response({}, url.endsWith("revoke_granted_entitlement") ? revokeStatus : 200);
      }
      if (url.includes("/entitlements?")) return response({ items: [{ id: "ent_pro", lookup_key: "pro" }] });
      if (url.includes("/products?")) return response({ items: [
        { id: "product-pass", store_identifier: SEASON_PASS_APPLE_PRODUCT },
        { id: "product-play", store_identifier: `${SEASON_PASS_GOOGLE_PRODUCT}:season` },
      ] });
      if (url.includes("/purchases?")) {
        if (historyMode !== "normal") return response({ items: [] });
        if (url.includes("environment=sandbox")) return response({ items: [
          { id: "play-sandbox", product_id: "product-play", store: "play_store", environment: "SANDBOX", store_purchase_identifier: "GPA.sandbox", purchased_at: 1768435200000, status: "owned" },
        ] });
        return response({ items: [
          { id: "purchase1", product_id: "product-pass", store: "app_store", environment: "PRODUCTION", store_purchase_identifier: "tx1", purchased_at: 1768435200000, status: "owned" },
          { id: "purchase2", product_id: "product-pass", store: "app_store", environment: "PRODUCTION", store_purchase_identifier: "tx2", purchased_at: 1768435200000, status: "refunded" },
          { id: "play1", product_id: "product-play", store: "play_store", environment: "PRODUCTION", store_purchase_identifier: "GPA.play1", purchased_at: 1768435200000, status: "owned" },
          { id: "play2", product_id: "product-play", store: "play_store", environment: "PRODUCTION", store_purchase_identifier: "GPA.play2", purchased_at: 1768435200000, status: "refunded" },
        ] });
      }
      if (url.includes("/v1/subscribers/")) {
        if (historyMode === "legacy-failure") return response({ error: "temporarily unavailable" }, 503);
        if (historyMode === "empty-v2") return response({ subscriber: {
          aliases: ["$RCAnonymousID:from-old-purchase"],
          original_app_user_id: "$RCAnonymousID:from-old-purchase",
          non_subscriptions: {
            [SEASON_PASS_GOOGLE_PRODUCT]: [
              { id: "GPA.legacy", store_transaction_id: "GPA.legacy", store: "play_store", purchase_date: "2026-01-15T00:00:00Z", is_sandbox: false },
              { id: "GPA.legacy-refund", store_transaction_id: "GPA.legacy-refund", store: "play_store", purchase_date: "2026-01-16T00:00:00Z", is_sandbox: true, refunded_at: "2026-01-17T00:00:00Z" },
            ],
          },
        } });
      }
      throw new Error(`Unexpected test request ${url}`);
    }));
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  it("grants pro with an exact expiry, never an indefinite grant", async () => {
    const until = new Date("2030-07-15T00:00:00Z");
    await syncSeasonPassPromotion("user_parent", until, false);
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toEqual({ entitlement_id: "ent_pro", expires_at: until.getTime() });
  });
  it("shortens refunded extensions by revoking only promotional access before re-grant", async () => {
    await syncSeasonPassPromotion("user_parent", new Date("2030-01-15T00:00:00Z"), true);
    expect(calls.map(c => c.url.split("/").at(-1))).toEqual(["revoke_granted_entitlement", "grant_entitlement"]);
  });
  it("revokes a refunded pass without granting any replacement time", async () => {
    await syncSeasonPassPromotion("user_parent", null, true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("revoke_granted_entitlement");
  });
  it("handles an already-expired or unacknowledged promotional grant safely", async () => {
    revokeStatus = 404;
    await expect(syncSeasonPassPromotion("user_parent", null, true)).resolves.toBeUndefined();
    await syncSeasonPassPromotion("user_parent", new Date("2030-01-15"), true);
    expect(calls.at(-1)?.body).toHaveProperty("expires_at");
  });
  it("does not grant again after expiration", async () => {
    await syncSeasonPassPromotion("user_parent", new Date("2020-01-01"), true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).not.toContain("/grant_entitlement");
  });
  it("restores Apple and Google Play purchases from both environments with webhook receipt IDs", async () => {
    const restored = await getSeasonPassReceipts("user_parent");
    expect(restored).toEqual([
      { provider: "app_store", receiptId: "app_store:production:tx1", purchasedAt: new Date(1768435200000), revoked: false },
      { provider: "app_store", receiptId: "app_store:production:tx2", purchasedAt: new Date(1768435200000), revoked: true },
      { provider: "play_store", receiptId: "play_store:production:GPA.play1", purchasedAt: new Date(1768435200000), revoked: false },
      { provider: "play_store", receiptId: "play_store:production:GPA.play2", purchasedAt: new Date(1768435200000), revoked: true },
      { provider: "play_store", receiptId: "play_store:sandbox:GPA.sandbox", purchasedAt: new Date(1768435200000), revoked: false },
    ]);
    expect(calls).toHaveLength(0);
  });
  it("falls back to the alias-resolving subscriber history for Google Play purchases", async () => {
    historyMode = "empty-v2";
    const restored = await getSeasonPassReceipts("user_parent");
    expect(restored).toEqual([
      { provider: "play_store", receiptId: "play_store:production:GPA.legacy", purchasedAt: new Date("2026-01-15T00:00:00Z"), revoked: false },
      { provider: "play_store", receiptId: "play_store:sandbox:GPA.legacy-refund", purchasedAt: new Date("2026-01-16T00:00:00Z"), revoked: true },
    ]);
    expect(requests.some(url => url.includes("/v1/subscribers/user_parent"))).toBe(true);
  });
  it("keeps the v2 result if the legacy subscriber fallback fails", async () => {
    historyMode = "legacy-failure";
    await expect(getSeasonPassReceipts("user_parent")).resolves.toEqual([]);
    expect(requests.some(url => url.includes("/v1/subscribers/user_parent"))).toBe(true);
  });
});
