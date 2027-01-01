import { sql } from "drizzle-orm";

/**
 * A live session that still needs the workers: seen in the last two hours, or
 * waiting to be closed. Sessions left open when a phone or browser just went
 * away stay active = true for good, and polling for those kept the production
 * database awake (and billed) around the clock.
 */
export const liveSessionInUse = sql`
  active = true AND (
    last_seen_at > NOW() - INTERVAL '2 hours'
    OR youtube_lifecycle_status IN ('ending', 'ending_error')
  )`;

type LiveDemandWorkerOptions = {
  intervalMs: number;
  runOnce: () => Promise<void>;
  shouldStayAwake: () => Promise<boolean>;
  onError: (error: unknown) => void;
};

/**
 * Runs one catch-up pass at boot, then polls only while persisted live work
 * exists. wake() starts an idle worker when new work arrives.
 */
export function createLiveDemandWorker({
  intervalMs,
  runOnce,
  shouldStayAwake,
  onError,
}: LiveDemandWorkerOptions) {
  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let started = false;
  let activityVersion = 0;

  const schedule = () => {
    if (timer) return;
    timer = setInterval(() => void poll(), intervalMs);
    timer.unref();
  };

  const poll = async (): Promise<void> => {
    if (running) return;
    running = true;
    const versionAtStart = activityVersion;
    let runFailed = false;

    try {
      await runOnce();
    } catch (error) {
      runFailed = true;
      onError(error);
    }

    let shouldStay = true;
    try {
      shouldStay = await shouldStayAwake();
    } catch (error) {
      // If the database is temporarily unavailable, keep polling so the
      // worker can recover without another external wake-up.
      onError(error);
    }

    running = false;
    if (!shouldStay && !runFailed && activityVersion === versionAtStart) {
      if (timer) clearInterval(timer);
      timer = undefined;
      return;
    }
    schedule();
  };

  return {
    start(): void {
      if (started) return;
      started = true;
      activityVersion += 1;
      void poll();
    },
    wake(): void {
      activityVersion += 1;
      if (!timer && !running) void poll();
    },
  };
}
