import { describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { findBillingPrice, publicBillingPrice, PRO_ANNUAL_PRICE_CENTS } from "../billingPrices";

describe("checkout and catalog use the same current Stripe prices", () => {
  const price = (id: string, amount: number, interval?: string) => ({
    id, unit_amount: amount, currency: "usd",
    type: interval ? "recurring" : "one_time",
    recurring: interval ? { interval, interval_count: 1 } : null,
  });
  function client(prices: unknown[], defaultPrice?: string) {
    return {
      products: { search: vi.fn(async () => ({ data: [{ id: "prod", default_price: defaultPrice }] })) },
      prices: { list: vi.fn(async () => ({ data: prices })) },
    } as unknown as Stripe;
  }
  it("selects the $59.99 USD Pro Annual price", async () => {
    const s = client([price("annual", PRO_ANNUAL_PRICE_CENTS, "year")]);
    expect(publicBillingPrice(await findBillingPrice(s, "pro", "year")).amount).toBe(5999);
  });
  it("uses the matching default price when older active prices coexist", async () => {
    const found = await findBillingPrice(client([
      price("new", 5999, "year"), price("old", 7900, "year"),
    ], "old"), "pro", "year");
    expect(found?.id).toBe("new");
    expect(found?.unit_amount).toBe(PRO_ANNUAL_PRICE_CENTS);
  });
  it("never falls back to the old $79 Pro Annual price", async () => {
    expect(await findBillingPrice(client([
      price("old", 7900, "year"),
    ], "old"), "pro", "year")).toBeNull();
  });
  it("only accepts the $29.99 one-time Season Pass, not a subscription or wrong price", async () => {
    const s = client([price("wrong", 7900), price("recurring", 2999, "month"), price("pass", 2999)]);
    expect((await findBillingPrice(s, "pro", "season_pass"))?.id).toBe("pass");
    expect(s.products.search).toHaveBeenCalledWith({ query: "name:'STECSTATS Season Pass' AND active:'true'" });
  });
  it("returns unavailable when the product or price is not configured", async () => {
    expect(publicBillingPrice(await findBillingPrice(client([]), "pro", "season_pass")).available).toBe(false);
  });
});
