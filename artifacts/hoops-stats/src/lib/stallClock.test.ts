import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StallClock } from "./stallClock";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function watch(steps: [waitMs: number, playMs: number][]) {
  const onSlow = vi.fn();
  const clock = new StallClock(onSlow);
  for (const [waitMs, playMs] of steps) {
    clock.waiting();
    vi.advanceTimersByTime(waitMs);
    clock.flowing();
    vi.advanceTimersByTime(playMs);
  }
  return onSlow;
}

describe("StallClock", () => {
  it("leaves a healthy connection alone, however often the viewer jumps around", () => {
    expect(watch(Array.from({ length: 40 }, () => [900, 2000]))).not.toHaveBeenCalled();
  });

  it("forgives one slow start", () => {
    expect(watch([[4500, 200_000]])).not.toHaveBeenCalled();
  });

  it("acts during a long wait instead of after it", () => {
    const onSlow = vi.fn();
    new StallClock(onSlow).waiting();
    vi.advanceTimersByTime(4999);
    expect(onSlow).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onSlow).toHaveBeenCalledTimes(1);
  });

  it("acts on the waits measured on a slow connection on December 31", () => {
    // 5.7 s to start, then 1.5, 3.5 and 9.6 s stops with a second or less of play between them.
    expect(watch([[4900, 200], [1500, 500], [3500, 1000], [9600, 1900]])).toHaveBeenCalled();
  });

  it("counts nothing while the viewer has the video paused, and nothing after a reset", () => {
    const onSlow = vi.fn();
    const clock = new StallClock(onSlow);
    clock.waiting();
    vi.advanceTimersByTime(3000);
    clock.flowing();
    vi.advanceTimersByTime(600_000);
    clock.waiting();
    clock.reset();
    vi.advanceTimersByTime(600_000);
    expect(onSlow).not.toHaveBeenCalled();
  });
});
