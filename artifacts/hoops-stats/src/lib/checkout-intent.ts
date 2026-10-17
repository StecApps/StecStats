/** Free signup must never resume a previously abandoned paid-trial checkout. */
export const PENDING_CHECKOUT_KEY = "stec-pending-checkout";

export function clearPendingCheckoutIntent() {
  try { sessionStorage.removeItem(PENDING_CHECKOUT_KEY); } catch {
    // Browsers can block storage; no new checkout intent is created here.
  }
}
