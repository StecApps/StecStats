import { describe, expect, it } from "vitest";
import { assessRecordingEvents, isTrueLowlight } from "../recordingIntegrity";

const shot = (statField: string, videoTimestampMs: number | null, playerId: number | null = 5, delta = 1) =>
  ({ statField, videoTimestampMs, playerId, delta });

describe("lowlight shot selection", () => {
  it.each([
    ["twoAttempted", "twoMade"],
    ["threeAttempted", "threeMade"],
    ["ftAttempted", "ftMade"],
  ])("preserves explicit %s misses and de-duplicates only strict legacy pairs", (attempt, make) => {
    const miss = shot(attempt, 28_272);
    expect(isTrueLowlight(miss, [miss, shot(make, 35_272)])).toBe(true);
    // A separate tap right after a make is still a miss.
    expect(isTrueLowlight(miss, [shot(make, 28_271), miss])).toBe(true);
    expect(isTrueLowlight(miss, [miss, shot(make, 28_272, 6)])).toBe(true);
    expect(isTrueLowlight(miss, [miss, shot(make, 28_272)])).toBe(false);
  });

  it("keeps both actual game 267 misses, including the one 7.067 seconds before a make", () => {
    const events = [
      shot("twoAttempted", 20_162),
      shot("twoAttempted", 28_272),
      shot("twoMade", 35_339),
    ];
    const before = JSON.stringify(events);
    expect(events.filter(e => isTrueLowlight(e, events))).toEqual(events.slice(0, 2));
    expect(JSON.stringify(events)).toBe(before);
  });

  it("does not pair different shot types at the same player and timestamp", () => {
    const miss = shot("twoAttempted", 10_000);
    expect(isTrueLowlight(miss, [miss, shot("threeMade", 10_000)])).toBe(true);
  });

  it("does not pair different shot counts or negative corrections", () => {
    const miss = shot("twoAttempted", 10_000);
    expect(isTrueLowlight(miss, [miss, shot("twoMade", 10_000, 5, 2)])).toBe(true);
    expect(isTrueLowlight(miss, [miss, shot("twoMade", 10_000, 5, -1)])).toBe(true);
  });

  it("does not invent a legacy pair when player identity is missing", () => {
    for (const playerId of [null, undefined]) {
      const miss = { ...shot("twoAttempted", 10_000), playerId };
      const make = { ...shot("twoMade", 10_000), playerId };
      expect(isTrueLowlight(miss, [miss, make])).toBe(true);
    }
  });

  it("does not turn missing or non-finite timestamps into matching shot times", () => {
    for (const timestamp of [null, NaN, Infinity]) {
      const miss = shot("twoAttempted", timestamp);
      expect(isTrueLowlight(miss, [miss, shot("twoMade", timestamp)])).toBe(true);
    }
  });

  it("recognizes a strict legacy pair at time zero regardless of event order", () => {
    const miss = shot("twoAttempted", 0);
    const make = shot("twoMade", 0);
    expect(isTrueLowlight(miss, [make, miss])).toBe(false);
    expect(isTrueLowlight(miss, [miss, make])).toBe(false);
  });

  it("retains turnovers, but not made shots, unrelated stats or negative adjustments", () => {
    const events = [
      shot("turnovers", 10_000), shot("twoMade", 10_000),
      shot("fouls", 10_000), shot("twoAttempted", 10_000, 5, -1),
      shot("twoAttempted", 10_000, 5, 0),
    ];
    expect(events.filter(e => isTrueLowlight(e, events))).toEqual([events[0]]);
  });

  it("uses the same selection for recording integrity without excluding nearby explicit misses", () => {
    const game = {
      videoObjectPath: "/objects/test.mp4",
      videoPacketEvidence: {
        objectPath: "/objects/test.mp4", durationMs: 20_000, coveredDurationMs: 20_000,
      },
    };
    // The old rule removed the late miss and incorrectly assessed this as complete.
    const events = [shot("twoMade", 19_000), shot("twoAttempted", 26_000)]
      .map(e => ({ ...e, videoTimestampMs: e.videoTimestampMs! }));
    expect(assessRecordingEvents(game, events).recordingStatus).toBe("incomplete");
  });
});
