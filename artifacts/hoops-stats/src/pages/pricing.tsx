import { useState } from "react";
import { useLocation, useSearch } from "wouter";
import { useUser } from "@clerk/react";
import { useCreateCheckoutSession, useGetBillingPrices } from "@workspace/api-client-react";
import { priceLabel, annualSavings } from "@/lib/billing-prices";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Check, Sparkles, Loader2 } from "lucide-react";
import MarketingHeader from "@/components/marketing-header";
import { useToast } from "@/hooks/use-toast";
import { trackEvent } from "@/lib/analytics";
import { clearPendingCheckoutIntent, PENDING_CHECKOUT_KEY } from "@/lib/checkout-intent";
import { rememberTrialCheckoutSelection } from "@/lib/marketingFunnel";

export { PENDING_CHECKOUT_KEY };
export const FAILED_CHECKOUT_KEY = "stec-failed-checkout";

export type CheckoutIntent = { interval: "month" | "year" | "season_pass"; tier: "pro" | "premium" };

export function encodeCheckoutIntent(intent: CheckoutIntent): string {
  return JSON.stringify(intent);
}

export function decodeCheckoutIntent(raw: string | null): CheckoutIntent | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (
      (parsed.interval === "month" || parsed.interval === "year" || parsed.interval === "season_pass") &&
      (parsed.tier === "pro" || parsed.tier === "premium")
    ) {
      return parsed as CheckoutIntent;
    }
  } catch {
    // legacy plain-string format (interval only) — treat as pro
    if (raw === "month" || raw === "year") {
      return { interval: raw, tier: "pro" };
    }
  }
  return null;
}

import { FREE_FEATURES, PRO_FEATURES, getPaywallCopy } from "@workspace/plan-copy";

export default function Pricing() {
  const copy = getPaywallCopy(new URLSearchParams(useSearch()).get("context"));
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const { isSignedIn, isLoaded } = useUser();
  const [interval, setInterval] = useState<"month" | "year" | "season_pass">("month");
  const { data: prices, isLoading: pricesLoading } = useGetBillingPrices();
  const isPass = interval === "season_pass";
  const selectedPrice = isPass ? prices?.seasonPass : interval === "year" ? prices?.annual : prices?.monthly;
  const selectedLabel = pricesLoading ? "Loading price…" : priceLabel(selectedPrice);
  const savings = annualSavings(prices);
  const checkout = useCreateCheckoutSession();

  const handleStartFree = () => {
    // A previously abandoned trial must not hijack a later free signup.
    trackEvent("signup_cta_clicked", { location: "pricing_free" });
    clearPendingCheckoutIntent();
    setLocation(isSignedIn ? "/dashboard" : "/sign-up");
  };

  const handleStartTrial = async (tier: "pro" | "premium" = "pro") => {
    if (!selectedPrice?.available) {
      toast({ title: "Not available yet", description: "This plan is not available yet. Please try again later or choose another option." });
      return;
    }
    if (!isLoaded) return;

    trackEvent("subscription_trial_selected", {
      tier,
      interval,
      location: "pricing",
    });

    if (!isSignedIn) {
      sessionStorage.setItem(PENDING_CHECKOUT_KEY, encodeCheckoutIntent({ interval, tier }));
      setLocation("/sign-up");
      return;
    }

    try {
      const res = await checkout.mutateAsync({ data: { interval, tier } });
      rememberTrialCheckoutSelection(tier, interval);
      trackEvent("subscription_checkout_started", {
        tier,
        interval,
        location: "pricing",
      });
      window.location.href = res.url;
    } catch (error) {
      toast({ title: "Checkout unavailable", description: (error as { data?: { error?: string } }).data?.error ?? "Failed to start checkout. Please try again.", variant: "destructive" });
    }
  };

  return (
    <div className="min-h-[100dvh] flex flex-col">
      <MarketingHeader />

      <main className="flex-1 flex flex-col items-center px-4 py-14 md:py-20 gap-12">
        <div className="text-center max-w-xl space-y-3">
          <p className="text-xs font-bold uppercase tracking-[0.3em] text-primary">Simple, honest pricing</p>
          <h1 className="text-4xl md:text-5xl font-display font-bold uppercase tracking-tight text-secondary">
            {copy.headline}
          </h1>
          <p className="text-muted-foreground">
            Start free. Follow your player's progress, share highlight reels with family, and stream games for relatives who can't be there.
          </p>
        </div>

        <Tabs value={interval} onValueChange={(v) => setInterval(v as typeof interval)}>
          <TabsList>
            <TabsTrigger value="month" data-testid="tab-monthly">Monthly</TabsTrigger>
            <TabsTrigger value="year" data-testid="tab-annual">Annual{savings ? ` — save ${savings}%` : ""}</TabsTrigger>
            <TabsTrigger value="season_pass" data-testid="tab-season-pass">Season Pass</TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="grid md:grid-cols-2 gap-6 max-w-3xl w-full">
          <Card>
            <CardHeader>
              <CardTitle className="font-display text-2xl uppercase tracking-wide text-muted-foreground">Free</CardTitle>
              <CardDescription className="text-3xl font-display font-bold text-foreground pt-2">$0<span className="text-sm font-sans font-normal text-muted-foreground"> / forever</span></CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <ul className="space-y-2">
                {FREE_FEATURES.map((f) => (
                  <li key={f} className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Check className="w-4 h-4 text-muted-foreground/70 shrink-0" />
                    {f}
                  </li>
                ))}
              </ul>
              <Button
                variant="outline"
                className="w-full font-display uppercase tracking-wide"
                onClick={handleStartFree}
                data-testid="button-start-free"
              >
                {isSignedIn ? "Go to Dashboard" : "Start Free"}
              </Button>
              <p className="text-xs text-muted-foreground">No card required. Stay on Free for as long as you like.</p>
            </CardContent>
          </Card>

          <Card id="pro-trial" className="border-primary/50 shadow-md relative overflow-hidden">
            <div className="absolute top-0 right-0 bg-primary text-primary-foreground text-[10px] font-bold uppercase tracking-widest px-3 py-1 rounded-bl-lg">
              {isPass ? "6 months · no renewal" : "14-day free trial"}
            </div>
            <CardHeader>
              <div className="flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-primary" />
                <CardTitle className="font-display text-2xl uppercase tracking-wide">Pro</CardTitle>
              </div>
              <CardDescription className="text-3xl font-display font-bold text-foreground pt-2">
                {selectedLabel}
                {selectedPrice?.available && <span className="text-sm font-sans font-normal text-muted-foreground">
                  {isPass ? " / 6 months" : interval === "year" ? " / year" : " / month"}
                </span>}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <ul className="space-y-2">
                {PRO_FEATURES.map((feature, index) => {
                  const f = index === 0 ? copy.firstFeature : feature;
                  return (
                  <li key={f} className="flex items-center gap-2 text-sm">
                    <Check className="w-4 h-4 text-primary shrink-0" />
                    {f}
                  </li>
                ); })}
              </ul>
              <Button
                className="w-full font-display uppercase tracking-wide"
                onClick={() => handleStartTrial("pro")}
                disabled={checkout.isPending || !isLoaded || pricesLoading}
                data-testid="button-start-trial"
              >
                {checkout.isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null}
                {isPass ? "Get 6 months of Pro" : "Try Pro Free for 14 Days"}
              </Button>
              <p className="text-xs leading-relaxed text-muted-foreground" data-testid="trial-terms">
                {isPass
                  ? `6 months of Pro. One payment${selectedPrice?.available ? ` of ${selectedLabel}` : ""}, no renewal and no free trial. Starts on payment; if your Season Pass is active, adds 6 months to its end date.`
                  : `Optional trial with all Pro features. Card required; no subscription charge for 14 days. Then ${selectedLabel}/${interval === "month" ? "month" : "year"}, billed automatically unless you cancel before your trial ends. Stripe shows your exact first charge date. Cancel through Billing → Manage subscription.`}
                {!selectedPrice?.available && !pricesLoading && " This option is not available yet. Please try again later."}
              </p>
            </CardContent>
          </Card>
        </div>

        <p className="text-xs text-muted-foreground max-w-md text-center">
          Free never requires a card. The optional Pro trial renews into your selected paid plan.
          Prices in USD. Canceling your subscription does not delete your saved stats.
        </p>
      </main>
    </div>
  );
}
