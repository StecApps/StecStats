import type Stripe from "stripe";

/** Card-backed trial; Stripe Checkout displays the exact first billing date. */
export function trialCheckoutOptions(): Pick<
  Stripe.Checkout.SessionCreateParams,
  "payment_method_collection" | "payment_method_types" | "subscription_data" | "custom_text"
> {
  return {
    payment_method_collection: "always",
    payment_method_types: ["card"],
    subscription_data: {
      trial_period_days: 14,
      trial_settings: { end_behavior: { missing_payment_method: "cancel" } },
    },
    custom_text: {
      submit: {
        message: "Card required. No subscription charge during your 14-day trial. Your selected plan renews automatically at the price shown unless you cancel before the trial ends. Manage or cancel from Billing in StecStats.",
      },
    },
  };
}

/** Use an app-owned configuration, never change another product's default. */
export async function stecStatsPortalConfiguration(stripe: Stripe): Promise<string> {
  for await (const config of stripe.billingPortal.configurations.list({ active: true, limit: 100 })) {
    if (config.metadata?.app === "stecstats" &&
        config.metadata?.purpose === "subscription_management" &&
        config.features.subscription_cancel.enabled &&
        config.features.subscription_cancel.mode === "at_period_end") {
      return config.id;
    }
  }
  const config = await stripe.billingPortal.configurations.create({
    business_profile: { headline: "Manage your StecStats subscription" },
    metadata: { app: "stecstats", purpose: "subscription_management" },
    features: {
      payment_method_update: { enabled: true },
      invoice_history: { enabled: true },
      subscription_cancel: { enabled: true, mode: "at_period_end", proration_behavior: "none" },
    },
  }, { idempotencyKey: "stecstats-subscription-portal-at-period-end-v1" });
  return config.id;
}
