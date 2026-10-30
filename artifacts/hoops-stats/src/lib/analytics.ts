export type AnalyticsData = Record<string, string | number | boolean>;

declare global {
  interface Window {
    umami?: {
      track(name: string, data?: AnalyticsData): void | Promise<unknown>;
    };
  }
}

type EventOptions = { dedupeKey?: string; onAccepted?: () => void };
type PendingEvent = { name: string; data?: AnalyticsData; options: EventOptions; expiresAt: number };
const pending: PendingEvent[] = [];
const inFlight = new Set<string>();
const acceptedActivationMilestones = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;
const ACTIVATION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export type ActivationMilestone = "first_player_added" | "first_game_created";
export type ActivationSource = "onboarding" | "dashboard" | "record" | "import";

function release(event: PendingEvent) {
  if (event.options.dedupeKey) inFlight.delete(event.options.dedupeKey);
}

function flushEvents() {
  timer = undefined;
  const batch = pending.splice(0);
  for (const event of batch) {
    if (Date.now() >= event.expiresAt) { release(event); continue; }
    if (!window.umami?.track) { pending.push(event); continue; }
    try {
      const result = window.umami.track(event.name, event.data);
      void Promise.resolve(result).then(() => {
        try { event.options.onAccepted?.(); } catch { /* Storage may be unavailable. */ }
        release(event);
      }, () => release(event));
    } catch {
      pending.push(event);
    }
  }
  if (pending.length) timer = setTimeout(flushEvents, 500);
}

/** Wait briefly for Replit's injected tracker; never install a second tracker. */
export function trackEvent(name: string, data?: AnalyticsData, options: EventOptions = {}): void {
  if (typeof window === "undefined" || (options.dedupeKey && inFlight.has(options.dedupeKey))) return;
  if (pending.length >= 64) release(pending.shift()!);
  if (options.dedupeKey) inFlight.add(options.dedupeKey);
  pending.push({ name, data: data ? { ...data } : undefined, options, expiresAt: Date.now() + 30_000 });
  if (timer) clearTimeout(timer);
  flushEvents();
}

/** Track a new account's first activation milestone without sending user identifiers. */
export function trackActivationMilestone(
  milestone: ActivationMilestone,
  userId: string | undefined,
  accountCreatedAt: number | undefined,
  source: ActivationSource,
): void {
  const now = Date.now();
  if (
    !userId ||
    !Number.isFinite(accountCreatedAt) ||
    !accountCreatedAt ||
    accountCreatedAt > now ||
    now - accountCreatedAt > ACTIVATION_WINDOW_MS
  ) return;

  const storageKey = `stec:activation:${milestone}:${userId}`;
  if (acceptedActivationMilestones.has(storageKey)) return;
  try {
    if (localStorage.getItem(storageKey) === "1") {
      acceptedActivationMilestones.add(storageKey);
      return;
    }
  } catch { /* Analytics must not block product actions when storage is unavailable. */ }

  trackEvent(milestone, { source }, {
    dedupeKey: storageKey,
    onAccepted: () => {
      acceptedActivationMilestones.add(storageKey);
      try { localStorage.setItem(storageKey, "1"); } catch { /* Analytics cannot block the app. */ }
    },
  });
}