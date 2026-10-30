import { trackEvent, type AnalyticsData } from "./analytics";

declare global {
  interface Window { gtag?: (...args: unknown[]) => void; }
}

const START_KEY = "stec:signup-started-at";
const TEMPLATE_KEY = "stec:template-entry-at";
const DAY = 24 * 60 * 60 * 1000;
const SIGNUP_DESTINATION = "AW-11081270024/mCeNCLGi_IkdEIiG-6Mp";
let memoryStart = 0;
let memoryTemplate = 0;
const accepted = new Set<string>();
const transactions = new Map<string, string>();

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
export function trackSignupCtaClick(location: "home_header" | "home_hero" | "home_proof" | "pricing_free") {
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
