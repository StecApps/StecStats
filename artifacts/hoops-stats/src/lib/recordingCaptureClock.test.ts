import { describe, expect, it } from "vitest";
import { RecordingCaptureClock } from "./recordingCaptureClock";

describe("expected active segment duration", () => {
  it("excludes pauses, segment-switch gaps and post-stop scoring time", () => {
    const clock = new RecordingCaptureClock();
    clock.start(1000);
    clock.stop(61_000);
    clock.stop(62_000);
    clock.start(121_000);
    clock.stop(181_000);
    expect(clock.duration(999_000)).toBe(120_000);
  });
  it("counts an active segment without resetting earlier halves", () => {
    const clock = new RecordingCaptureClock();
    clock.start(0);
    clock.stop(60_000);
    clock.start(100_000);
    clock.start(110_000);
    expect(clock.duration(160_000)).toBe(120_000);
    clock.reset();
    expect(clock.duration(200_000)).toBe(0);
  });
});
