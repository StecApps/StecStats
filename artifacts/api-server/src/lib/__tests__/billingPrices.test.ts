import { describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import {
  findBillingPrice,
  publicBillingPrice,
  PRO_ANNUAL_PRICE_CENTS,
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
  it("selects the $29.99 USD Pro Annual price", async () => {
    const selected = price("price_annual_2999", PRO_ANNUAL_PRICE_CENTS, "year");
    const s = client([selected]);
    expect(PRO_ANNUAL_PRICE_CENTS).toBe(2999);
    expect(publicBillingPrice(await findBillingPrice(s, "pro", "year"))).toMatchObject({
      available: true,
      amount: 2999,
      currency: "usd",
      priceId: "price_annual_2999",
    });
    expect(s.prices.list).toHaveBeenCalledWith({
      product: "prod_Uq1YC23nG58L4I",
      active: true,
      limit: 100,
    });
  });
  it("selects $29.99 even when an older yearly price is still the default", async () => {
    const found = await findBillingPrice(client([
      price("price_1UgFjv6vApWe2vRRQo3xGdJR", 5999, "year"),
      price("price_annual_2999", 2999, "year"),
      price("price_1Tun6B6vApWe2vRRVerHZ7m0", 7900, "year"),
    ], "price_1UgFjv6vApWe2vRRQo3xGdJR"), "pro", "year");
    expect(found?.id).toBe("price_annual_2999");
  });
  it("never falls back to the older $59.99 or $79 yearly prices", async () => {
    expect(await findBillingPrice(client([
      price("price_1UgFjv6vApWe2vRRQo3xGdJR", 5999, "year"),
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
