import { afterEach, describe, expect, it, vi } from "vitest";
import { createOneShotWakeup, getBackgroundSweepIntervalMs } from "../backgroundWorkerTiming";

describe("background worker timing", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("uses one shared 30-minute safety sweep interval by default", () => {
    vi.stubEnv("BACKGROUND_SWEEP_MINUTES", "");
    expect(getBackgroundSweepIntervalMs()).toBe(30 * 60_000);
    vi.stubEnv("BACKGROUND_SWEEP_MINUTES", "12");
    expect(getBackgroundSweepIntervalMs()).toBe(12 * 60_000);
    vi.stubEnv("BACKGROUND_SWEEP_MINUTES", "invalid");
    expect(getBackgroundSweepIntervalMs()).toBe(30 * 60_000);
    vi.stubEnv("BACKGROUND_SWEEP_MINUTES", "999999999");
    expect(getBackgroundSweepIntervalMs()).toBe(2_147_483_647);
  });

  it("keeps only the earliest one-shot retry wake-up", async () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const onError = vi.fn();
    const wakeup = createOneShotWakeup(run, onError);
    const now = Date.now();

    wakeup.scheduleAt(new Date(now + 20_000));
    wakeup.scheduleAt(new Date(now + 30_000));
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);

    wakeup.scheduleIn(30_000);
    wakeup.scheduleIn(5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(run).toHaveBeenCalledTimes(2);
  });
});
