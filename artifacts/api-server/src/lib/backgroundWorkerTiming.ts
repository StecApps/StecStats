// Each sweep wakes the production database for at least five billed minutes, so
// these only back up the one-shot wake-ups that do the real scheduling.
const DEFAULT_BACKGROUND_SWEEP_MINUTES = 60;

export function getBackgroundSweepIntervalMs(): number {
  const configured = Number(process.env.BACKGROUND_SWEEP_MINUTES);
  const minutes = Number.isSafeInteger(configured) && configured > 0
    ? configured
    : DEFAULT_BACKGROUND_SWEEP_MINUTES;
  // Node clamps intervals above 2^31-1 ms back toward immediate execution.
  return Math.min(minutes * 60_000, 2_147_483_647);
}

export function createOneShotWakeup(
  run: () => void | Promise<void>,
  onError: (error: unknown) => void,
) {
  let timer: NodeJS.Timeout | undefined;
  let scheduledAt = Number.POSITIVE_INFINITY;

  const scheduleAt = (date: Date): void => {
    const dueAt = date.getTime();
    if (!Number.isFinite(dueAt) || (timer && scheduledAt <= dueAt)) return;
    if (timer) clearTimeout(timer);
    scheduledAt = dueAt;
    timer = setTimeout(() => {
      timer = undefined;
      scheduledAt = Number.POSITIVE_INFINITY;
      void Promise.resolve(run()).catch(onError);
    }, Math.max(0, dueAt - Date.now()));
    timer.unref?.();
  };

  return {
    scheduleIn(delayMs: number): void {
      scheduleAt(new Date(Date.now() + Math.max(0, delayMs)));
    },
    scheduleAt,
    cancel(): void {
      if (timer) clearTimeout(timer);
      timer = undefined;
      scheduledAt = Number.POSITIVE_INFINITY;
    },
  };
}
