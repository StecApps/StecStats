/** Free signup must never resume a previously abandoned paid-trial checkout. */
export const PENDING_CHECKOUT_KEY = "stec-pending-checkout";
export const FAILED_CHECKOUT_KEY = "stec-failed-checkout";

export type CheckoutIntent = { interval: "month" | "year"; tier: "pro" | "premium" };

export function clearPendingCheckoutIntent() {
  try { sessionStorage.removeItem(PENDING_CHECKOUT_KEY); } catch {
    // Browsers can block storage; no new checkout intent is created here.
  }
}

export function encodeCheckoutIntent(intent: CheckoutIntent): string {
  return JSON.stringify(intent);
}

export function decodeCheckoutIntent(raw: string | null): CheckoutIntent | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (
      // A saved Season Pass choice is dropped: the pass is no longer sold.
      (parsed.interval === "month" || parsed.interval === "year") &&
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
