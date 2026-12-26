import { trackEvent, type AnalyticsData } from "./analytics";

declare global {
  interface Window { gtag?: (...args: unknown[]) => void; }
}

const START_KEY = "stec:signup-started-at";
const TEMPLATE_KEY = "stec:template-entry-at";
const PENDING_TRIAL_CHECKOUT_KEY = "stec:pending-trial-checkout";
const DAY = 24 * 60 * 60 * 1000;
const SIGNUP_DESTINATION = "AW-11081270024/mCeNCLGi_IkdEIiG-6Mp";
const TRIAL_DESTINATION = "AW-11081270024/nySpCMPyjrwdEIiG-6Mp";
let memoryStart = 0;
let memoryTemplate = 0;
const accepted = new Set<string>();
const transactions = new Map<string, string>();
const trialStartedAccounts = new Set<string>();

export type TrialCheckoutInterval = "month" | "year" | "season_pass";
export type TrialCheckoutTier = "pro" | "premium" | "soccer";

export function rememberTrialCheckoutSelection(tier: TrialCheckoutTier, interval: TrialCheckoutInterval) {
  try {
    sessionStorage.setItem(PENDING_TRIAL_CHECKOUT_KEY, JSON.stringify({ tier, interval }));
  } catch { /* Trial attribution must not interrupt checkout. */ }
}

export function getPendingTrialCheckoutSelection(): { tier: TrialCheckoutTier; interval: TrialCheckoutInterval } | null {
  try {
    const raw = sessionStorage.getItem(PENDING_TRIAL_CHECKOUT_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as { tier?: unknown; interval?: unknown };
    if (
      (value.tier === "pro" || value.tier === "premium" || value.tier === "soccer") &&
      (value.interval === "month" || value.interval === "year" || value.interval === "season_pass")
    ) return { tier: value.tier, interval: value.interval };
  } catch { /* Storage may be disabled or contain an older value. */ }
  return null;
}

export function clearTrialCheckoutSelection() {
  try { sessionStorage.removeItem(PENDING_TRIAL_CHECKOUT_KEY); } catch {}
}

/** Records only an activated Pro trial, with account-local deduplication. */
export function trackProTrialStarted(options: {
  userId: string | undefined;
  plan: string | undefined;
  billingStatus: string | null | undefined;
  interval?: TrialCheckoutInterval;
  googleAdsTarget?: string;
}): boolean {
  const { userId, plan, billingStatus, interval } = options;
  if (!userId || plan !== "pro" || billingStatus !== "trialing" || interval === "season_pass") return false;

  const storageKey = `stec:pro-trial-started:${userId}`;
  if (trialStartedAccounts.has(userId) || read("local", storageKey)) {
    trialStartedAccounts.add(userId);
    return false;
  }

  const transactionId =
    globalThis.crypto?.randomUUID?.() ??
    `trial-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  trialStartedAccounts.add(userId);
  save("local", storageKey, transactionId);

  const eventData: AnalyticsData = {
    tier: "pro",
    ...(interval === "month" || interval === "year" ? { interval } : {}),
  };
  const configuredTrialTarget = import.meta.env.VITE_GOOGLE_ADS_TRIAL_CONVERSION?.trim();
  const googleAdsTarget = (
    options.googleAdsTarget ?? (configuredTrialTarget || TRIAL_DESTINATION)
  ).trim();

  // Keep analytics and the Ads tag off the billing-success render path.
  try {
    setTimeout(() => {
      try {
        trackEvent("trial_started", eventData, { dedupeKey: storageKey });
      } catch { /* Analytics must not interrupt billing. */ }
      if (!googleAdsTarget || !window.gtag) return;
      try {
        window.gtag("event", "conversion", {
          send_to: googleAdsTarget,
          transaction_id: transactionId,
        });
      } catch { /* A blocked Google tag must not interrupt billing. */ }
    }, 0);
  } catch { /* A timer failure must not interrupt billing. */ }

  return true;
}

function read(storage: "local" | "session", key: string): string | null {
  try { return (storage === "local" ? localStorage : sessionStorage).getItem(key); } catch { return null; }
}
function save(storage: "local" | "session", key: string, value: string) {
  try { (storage === "local" ? localStorage : sessionStorage).setItem(key, value); } catch { /* Analytics cannot block the app. */ }
}
function recent(value: number) {
  return Number.isFinite(value) && value > 0 && value <= Date.now() && Date.now() - value < DAY;
}
export function rememberTemplateVisit() {
  memoryTemplate = Date.now();
  save("session", TEMPLATE_KEY, String(memoryTemplate));
}
export function funnelContext(): AnalyticsData {
  const templateAt = Number(read("session", TEMPLATE_KEY)) || memoryTemplate;
  return { entry_source: recent(templateAt) ? "template" : "website" };
}
export function trackTemplateDownloadClick(format: "xlsx" | "csv") {
  rememberTemplateVisit();
  trackEvent("template_download_clicked", { format, entry_path: "/basketball-stats-template" });
}
export function trackTemplateSignupClick() {
  rememberTemplateVisit();
  trackEvent("template_signup_clicked", { entry_path: "/basketball-stats-template" });
}
export function trackSignupCtaClick(location: "home_header" | "home_hero" | "home_film" | "home_plans" | "home_footer" | "pricing_free") {
  trackEvent("signup_cta_clicked", { location, ...funnelContext() });
}
export function trackSignupStarted() {
  const existing = Number(read("session", START_KEY)) || memoryStart;
  if (recent(existing)) { memoryStart = existing; return; }
  memoryStart = Date.now();
  save("session", START_KEY, String(memoryStart));
  trackEvent("signup_started", { entry_path: "/sign-up", ...funnelContext() },
    { dedupeKey: `signup-start:${memoryStart}` });
}

/** Count new accounts only, and deduplicate each analytics destination independently. */
export function trackSignupCompleted(userId: string, createdAt: number | undefined) {
  const startedAt = Number(read("session", START_KEY)) || memoryStart;
  if (!recent(startedAt) || !createdAt || !recent(createdAt) || createdAt < startedAt - 60_000) return;
  const legacyKey = `stec:signup-completed:${userId}`;
  if (read("local", legacyKey) === "1") return;
  const adsKey = `${legacyKey}:ads`;
  const analyticsKey = `${legacyKey}:analytics`;
  const done = (key: string) => accepted.has(key) || read("local", key) === "1";
  const mark = (key: string) => {
    accepted.add(key);
    save("local", key, "1");
  };
  // Keep the signup intent until both destinations have accepted their event.
  const clearIfDone = () => {
    if (!done(adsKey) || !done(analyticsKey)) return;
    if ((Number(read("session", START_KEY)) || memoryStart) === startedAt) {
      try { sessionStorage.removeItem(START_KEY); } catch {}
      memoryStart = 0;
    }
  };
  if (!done(adsKey) && window.gtag) {
    const transactionKey = `${legacyKey}:transaction`;
    let transaction = read("local", transactionKey) || transactions.get(userId);
    if (!transaction) {
      transaction = globalThis.crypto?.randomUUID?.() ?? `signup-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      transactions.set(userId, transaction);
      save("local", transactionKey, transaction);
    }
    try {
      window.gtag("event", "conversion", { send_to: SIGNUP_DESTINATION, transaction_id: transaction });
      mark(adsKey);
    } catch { /* A blocked Google tag must not prevent account creation. */ }
  }
  if (!done(analyticsKey)) {
    trackEvent("signup_completed", { entry_path: "/sign-up", ...funnelContext() }, {
      dedupeKey: analyticsKey,
      onAccepted: () => { mark(analyticsKey); clearIfDone(); },
    });
  }
  clearIfDone();
}
