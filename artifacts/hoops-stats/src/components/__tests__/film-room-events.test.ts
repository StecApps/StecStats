import { describe, expect, it } from "vitest";
import { eventsForPlayer } from "../film-room";

describe("Film Room player scope", () => {
  const mergedEvents = [
    { playerId: 11, statField: "twoMade", videoTimestampMs: 82_000 },
    { playerId: 22, statField: "assists", videoTimestampMs: 106_000 },
    { playerId: 11, statField: "rebounds", videoTimestampMs: 120_000 },
  ];

  it("keeps the merged game's events available in the all-players view", () => {
    expect(eventsForPlayer(mergedEvents, null)).toEqual(mergedEvents);
  });

  it("shows only the selected child's events without changing the other child's data", () => {
    expect(eventsForPlayer(mergedEvents, 11).map(ev => ev.statField)).toEqual(["twoMade", "rebounds"]);
    expect(eventsForPlayer(mergedEvents, 22).map(ev => ev.statField)).toEqual(["assists"]);
    expect(mergedEvents).toHaveLength(3);
  });
});