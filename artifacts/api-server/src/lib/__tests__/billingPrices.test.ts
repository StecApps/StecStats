import { describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { findBillingPrice, publicBillingPrice } from "../billingPrices";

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
  it.each([5999, 7900, 5900])("shows the actual annual amount %i without changing Stripe", async amount => {
    const s = client([price("annual", amount, "year")]);
    expect(publicBillingPrice(await findBillingPrice(s, "pro", "year")).amount).toBe(amount);
  });
  it("uses the matching default price when older active prices coexist", async () => {
    expect((await findBillingPrice(client([
      price("new", 5999, "year"), price("old", 7900, "year"),
    ], "new"), "pro", "year"))?.id).toBe("new");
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
