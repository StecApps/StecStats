import { beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ end: null as Date | null, stripe: [] as Record<string, unknown>[] }));
vi.mock("../seasonPasses", () => ({ getSeasonPassEnd: async () => state.end }));
vi.mock("@workspace/db", () => ({ db: { execute: async () => ({ rows: state.stripe }) } }));
import { getEntitlements } from "../entitlements";
describe("effective paid access includes timed passes without replacing subscriptions", () => {
  beforeEach(() => { state.end = null; state.stripe = []; });
  it("makes a paid pass Pro and exposes its non-renewing end date", async () => {
    state.end = new Date("2030-07-15");
    expect(await getEntitlements(null, null, null, 42)).toMatchObject({
      plan: "pro", status: "season_pass", seasonPassEnd: state.end, currentPeriodEnd: state.end,
      trialEnd: null, cancelAtPeriodEnd: false,
    });
  });
  it("expires even when the external expiration webhook never arrives", async () => {
    state.end = new Date("2020-07-15");
    expect((await getEntitlements(null, null, null, 42)).plan).toBe("free");
  });
  it("a refunded pass cannot cancel a separate paid Premium subscription", async () => {
    state.stripe = [{ product_name: "STECSTATS Premium", status: "active", current_period_end: 1900000000 }];
    expect((await getEntitlements("cus_parent", null, null, 42)).plan).toBe("premium");
  });
  it("retains an unrelated mobile Pro subscription after a pass refund", async () => {
    expect((await getEntitlements(null, null, "pro", 42)).plan).toBe("pro");
  });
});
