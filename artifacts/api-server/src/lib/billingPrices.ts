import type Stripe from "stripe";
import { SEASON_PASS_CENTS, SEASON_PASS_STRIPE_PRODUCT } from "./seasonPassPolicy";

/**
 * Pro Annual is sold only at $29.99 a year. Older yearly prices ($79 and
 * $59.99) stay active in Stripe for anyone already on them, so the amount
 * pins which yearly price new buyers get. If no active $29.99 yearly price
 * exists on the Pro product, Annual shows as unavailable instead of falling
 * back to an older price.
 */
export const PRO_ANNUAL_PRICE_CENTS = 2999;

export async function findBillingPrice(stripe: Stripe, tier: string, interval: string) {
  const name = interval === "season_pass" ? SEASON_PASS_STRIPE_PRODUCT :
    tier === "premium" ? "STECSTATS Premium" : tier === "soccer" ? "STECSTATS Soccer" : "STECSTATS Pro";
  let products = await stripe.products.search({ query: `name:'${name}' AND active:'true'` });
  // Preserve the older live product naming; do not create a second product.
  if (!products.data.length && name === "STECSTATS Pro") {
    products = await stripe.products.search({ query: "name:'STEC STATS Pro' AND active:'true'" });
  }
  const product = products.data[0];
  if (!product) return null;
  const prices = await stripe.prices.list({ product: product.id, active: true, limit: 100 });
  const eligible = prices.data.filter(p => {
    if (interval === "season_pass") {
      return !p.recurring && p.type === "one_time" &&
        p.currency === "usd" && p.unit_amount === SEASON_PASS_CENTS;
    }
    if (p.recurring?.interval !== interval || (p.recurring.interval_count ?? 1) !== 1) {
      return false;
    }
    if (tier === "pro" && interval === "year") {
      return p.currency === "usd" && p.unit_amount === PRO_ANNUAL_PRICE_CENTS;
    }
    return true;
  });
  const defaultId = typeof product.default_price === "string" ? product.default_price : product.default_price?.id;
  return eligible.find(p => p.id === defaultId) ?? eligible[0] ?? null;
}

export function publicBillingPrice(price: Stripe.Price | null) {
  return { available: !!price, amount: price?.unit_amount ?? null, currency: price?.currency ?? null, priceId: price?.id ?? null };
}
