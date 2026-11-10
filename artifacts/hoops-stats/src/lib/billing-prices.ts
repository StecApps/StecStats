import type { BillingPlanPrice, BillingPriceCatalog } from "@workspace/api-client-react";

export function priceLabel(price?: BillingPlanPrice): string {
  if (!price?.available || price.amount == null || !price.currency) return "Not available yet";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: price.currency.toUpperCase() })
    .format(price.amount / 100);
}

export function annualSavings(prices?: BillingPriceCatalog): number | null {
  const month = prices?.monthly, year = prices?.annual;
  if (!month?.available || !year?.available || !month.amount || year.amount == null ||
    month.currency !== year.currency) return null;
  return Math.max(0, Math.round((1 - year.amount / (12 * month.amount)) * 100));
}
