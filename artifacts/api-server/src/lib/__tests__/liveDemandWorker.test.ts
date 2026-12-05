import { afterEach, describe, expect, it, vi } from "vitest";
import { createLiveDemandWorker } from "../liveDemandWorker";

describe("live demand worker timer lifecycle", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stays timer-free while idle, then starts and stops polling with live work", async () => {
    vi.useFakeTimers();
    let liveWorkExists = false;
    const runOnce = vi.fn(async () => {});
    const shouldStayAwake = vi.fn(async () => liveWorkExists);
    const worker = createLiveDemandWorker({
      intervalMs: 1_000,
      runOnce,
      shouldStayAwake,
      onError: (error) => {
        throw error;
      },
    });

    // Server boot performs one catch-up run but does not leave an idle timer.
    worker.start();
    await vi.waitFor(() => expect(runOnce).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(0));
    expect(shouldStayAwake).toHaveBeenCalledTimes(1);

    // A live start/public event wakes an idle worker and creates its poll timer.
    liveWorkExists = true;
    worker.wake();
    await vi.waitFor(() => expect(runOnce).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));

    // Once the live session and queued work are gone, the next poll clears it.
    liveWorkExists = false;
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(runOnce).toHaveBeenCalledTimes(3));
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(0));

    // A later live game can wake it again after the idle stop.
    liveWorkExists = true;
    worker.wake();
    await vi.waitFor(() => expect(runOnce).toHaveBeenCalledTimes(4));
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
  });
});
