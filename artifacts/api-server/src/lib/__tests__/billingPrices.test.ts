import { describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import {
  findBillingPrice,
  publicBillingPrice,
  PRO_ANNUAL_PRICE_CENTS,
  PRO_ANNUAL_PRICE_ID,
} from "../billingPrices";

describe("checkout and catalog use the same current Stripe prices", () => {
  const price = (id: string, amount: number, interval?: string) => ({
    id, unit_amount: amount, currency: "usd",
    type: interval ? "recurring" : "one_time",
    recurring: interval ? { interval, interval_count: 1 } : null,
  });
  function client(prices: unknown[], defaultPrice?: string) {
    return {
      products: { search: vi.fn(async () => ({
        data: [{ id: "prod_Uq1YC23nG58L4I", default_price: defaultPrice }],
      })) },
      prices: { list: vi.fn(async () => ({ data: prices })) },
    } as unknown as Stripe;
  }
  it("selects the $59.99 USD Pro Annual price", async () => {
    const selected = price(PRO_ANNUAL_PRICE_ID, PRO_ANNUAL_PRICE_CENTS, "year");
    const s = client([selected]);
    expect(publicBillingPrice(await findBillingPrice(s, "pro", "year"))).toMatchObject({
      available: true,
      amount: 5999,
      currency: "usd",
      priceId: PRO_ANNUAL_PRICE_ID,
    });
    expect(s.prices.list).toHaveBeenCalledWith({
      product: "prod_Uq1YC23nG58L4I",
      active: true,
      limit: 100,
    });
  });
  it("selects the supplied price ID even when the old $79 price is still the default", async () => {
    const found = await findBillingPrice(client([
      price(PRO_ANNUAL_PRICE_ID, 5999, "year"),
      price("another-59-99", 5999, "year"),
      price("price_1Tun6B6vApWe2vRRVerHZ7m0", 7900, "year"),
    ], "price_1Tun6B6vApWe2vRRVerHZ7m0"), "pro", "year");
    expect(found?.id).toBe(PRO_ANNUAL_PRICE_ID);
    expect(found?.unit_amount).toBe(PRO_ANNUAL_PRICE_CENTS);
  });
  it("does not use another $59.99 or the old $79 price when the supplied ID is absent", async () => {
    expect(await findBillingPrice(client([
      price("another-59-99", 5999, "year"),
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
