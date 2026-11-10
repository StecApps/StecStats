import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAppleSeasonPassReceipts, syncSeasonPassPromotion } from "../revenueCatSeasonPass";

describe("RevenueCat timed promotional fulfillment and restore", () => {
  const calls: { url: string; method: string; body: Record<string, unknown> }[] = [];
  let revokeStatus = 200;
  beforeEach(() => {
    calls.length = 0; revokeStatus = 200;
    vi.stubEnv("REPLIT_CONNECTORS_HOSTNAME", "connector.invalid");
    vi.stubEnv("REPL_IDENTITY", "unit-test-identity");
    vi.stubEnv("REVENUECAT_PROJECT_ID", "project-test");
    vi.stubGlobal("fetch", vi.fn(async (input: string, options?: RequestInit) => {
      const url = String(input);
      const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
      if (url.includes("connector.invalid")) return response({ items: [{ connector_name: "revenuecat", settings: { access_token: "unit-test-token" } }] });
      if (url.includes("/actions/")) {
        calls.push({ url, method: options?.method ?? "GET", body: JSON.parse(String(options?.body)) });
        return response({}, url.endsWith("revoke_granted_entitlement") ? revokeStatus : 200);
      }
      if (url.includes("/entitlements?")) return response({ items: [{ id: "ent_pro", lookup_key: "pro" }] });
      if (url.includes("/products?")) return response({ items: [{ id: "product-pass", store_identifier: "StecStatsSeasonPass" }] });
      if (url.includes("/purchases?") && url.includes("environment=sandbox")) return response({ items: [] });
      if (url.includes("/purchases?")) return response({ items: [
        { id: "purchase1", product_id: "product-pass", store: "app_store", environment: "production", store_purchase_identifier: "tx1", purchased_at: 1768435200000, status: "owned" },
        { id: "purchase2", product_id: "product-pass", store: "app_store", environment: "production", store_purchase_identifier: "tx2", purchased_at: 1768435200000, status: "refunded" },
      ] });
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
  it("restore preserves original transaction/date and refund status", async () => {
    const restored = await getAppleSeasonPassReceipts("user_parent");
    expect(restored).toEqual([
      { receiptId: "app_store:production:tx1", purchasedAt: new Date(1768435200000), revoked: false },
      { receiptId: "app_store:production:tx2", purchasedAt: new Date(1768435200000), revoked: true },
    ]);
    expect(calls).toHaveLength(0);
  });
});
