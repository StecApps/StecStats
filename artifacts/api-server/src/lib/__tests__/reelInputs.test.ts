import { describe, expect, it } from "vitest";
import { reelInputsChanged } from "../reelInputs";

const input = {
  videoObjectPath: "/objects/master.mp4",
  videoOffsetMs: null,
  stats: [{ playerId: 1, twoMade: 2 }, { playerId: 2, assists: 1 }],
  events: [
    { playerId: 1, statField: "twoMade", delta: 1, videoTimestampMs: 1000 },
    { playerId: 2, statField: "assists", delta: 1, videoTimestampMs: 1000 },
  ],
};

describe("reel input comparison", () => {
  it("ignores row order, database metadata, and absent zero defaults", () => {
    expect(reelInputsChanged(input, {
      ...input,
      videoOffsetMs: 0,
      stats: input.stats.map(row => ({ ...row, goals: 0, id: 99, playerName: "Display only" })).reverse(),
      events: input.events.map(row => ({ ...row, id: 99 })).reverse(),
    })).toBe(false);
  });
  it("detects a replacement recording", () => {
    expect(reelInputsChanged(input, { ...input, videoObjectPath: "/objects/new.mp4" })).toBe(true);
  });
  it("retains duplicate counts", () => {
    expect(reelInputsChanged(input, { ...input, events: [...input.events, input.events[0]] })).toBe(true);
  });
  it("detects removed players", () => {
    expect(reelInputsChanged(input, { ...input, stats: [input.stats[0]] })).toBe(true);
  });
});
