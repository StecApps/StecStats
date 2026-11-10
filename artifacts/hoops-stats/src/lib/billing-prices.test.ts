import { describe, it, expect } from "vitest";
import { annualSavings, priceLabel } from "./billing-prices";
const p = (amount: number) => ({ available: true, amount, currency: "usd", priceId: "price" });
describe("actual Stripe pricing display", () => {
  it.each([5999, 7900, 5900])("formats the actual annual price %s", amount => {
    expect(priceLabel(p(amount))).toBe(`$${(amount / 100).toFixed(2)}`);
  });
  it("calculates savings from actual monthly and annual prices", () => {
    expect(annualSavings({ monthly: p(999), annual: p(5999), seasonPass: p(2999) })).toBe(50);
    expect(annualSavings({ monthly: p(999), annual: p(7900), seasonPass: p(2999) })).toBe(34);
  });
  it("does not invent a price or savings when Stripe is unavailable", () => {
    expect(priceLabel()).toBe("Not available yet");
    expect(annualSavings()).toBeNull();
  });
});
