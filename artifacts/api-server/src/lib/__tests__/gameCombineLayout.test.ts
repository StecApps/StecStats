import { describe, expect, it } from "vitest";
import { buildCombineLayout, relayoutCombinedEvents, toPartTime } from "../gameCombineLayout";
import { eventFilmTime } from "../recordingIntegrity";

const at = (gameId: number, ...times: number[]) =>
  times.map((partTimeMs) => ({ gameId, partTimeMs, event: { id: `${gameId}@${partTimeMs}` } }));
const filmTime = (ts: number, offset: number) => eventFilmTime(ts, { videoObjectPath: "x", videoOffsetMs: offset });

describe("combined game timeline", () => {
  it("puts the second half's plays right after the first half's film", () => {
    const { layout, events } = buildCombineLayout(
      [{ gameId: 1, filmDurationMs: 600_000 }, { gameId: 2, filmDurationMs: 900_000 }],
      [...at(1, 10_000, 590_000), ...at(2, 5_000)],
    );
    expect(layout.offsetMs).toBe(0);
    expect(events.map((e) => e.videoTimestampMs)).toEqual([10_000, 590_000, 605_000]);
  });

  it("never times a half without film onto the other half's film", () => {
    // The real failure: only the second half had video, but its plays were
    // shifted by the first half's length and the first half's plays were cut
    // from the second half's footage.
    const { layout, events } = buildCombineLayout(
      [{ gameId: 1, filmDurationMs: null }, { gameId: 2, filmDurationMs: 2_900_000 }],
      [...at(1, 500_000, 940_000), ...at(2, 1_100_000)],
    );
    const times = events.map((e) => filmTime(e.videoTimestampMs, layout.offsetMs));
    expect(times[0]).toBeLessThan(0);
    expect(times[1]).toBeLessThan(0);
    expect(times[2]).toBe(1_100_000);
    expect(events.every((e) => e.videoTimestampMs >= 0)).toBe(true);
  });

  it("moves everything into place when the missing half arrives later", () => {
    const first = buildCombineLayout(
      [{ gameId: 1, filmDurationMs: null }, { gameId: 2, filmDurationMs: 2_900_000 }],
      [...at(1, 500_000, 940_000), ...at(2, 1_100_000)],
    );
    const saved = first.events.map((e) => ({ ...e.event, videoTimestampMs: e.videoTimestampMs }));
    const next = relayoutCombinedEvents(first.layout,
      [{ gameId: 1, filmDurationMs: 1_500_000 }, { gameId: 2, filmDurationMs: 2_900_000 }], saved);
    expect(next.layout.offsetMs).toBe(0);
    expect(next.events.map((e) => e.videoTimestampMs)).toEqual([500_000, 940_000, 2_600_000]);
  });

  it("corrects the seam when the first half's measured length differs from the estimate", () => {
    const first = buildCombineLayout(
      [{ gameId: 1, filmDurationMs: 600_000 }, { gameId: 2, filmDurationMs: 900_000 }], [...at(1, 10_000), ...at(2, 5_000)]);
    const next = relayoutCombinedEvents(first.layout,
      [{ gameId: 1, filmDurationMs: 612_345 }, { gameId: 2, filmDurationMs: 900_000 }],
      first.events.map((e) => ({ videoTimestampMs: e.videoTimestampMs })));
    expect(next.events.map((e) => e.videoTimestampMs)).toEqual([10_000, 617_345]);
  });

  it("keeps plays tagged after a recording stopped out of the next half's film", () => {
    const { layout, events } = buildCombineLayout(
      [{ gameId: 1, filmDurationMs: 600_000 }, { gameId: 2, filmDurationMs: 900_000 }],
      [...at(1, 601_000, 700_000), ...at(2, 0)],
    );
    const times = events.map((e) => filmTime(e.videoTimestampMs, layout.offsetMs));
    expect(times[0]).toBe(599_999); // last-frame allowance stays in its own film
    expect(times[1]).toBeLessThan(0);
    expect(times[2]).toBe(600_000);
  });

  it("keeps stats-only halves in order with no offset", () => {
    const { layout, events } = buildCombineLayout(
      [{ gameId: 1, filmDurationMs: null }, { gameId: 2, filmDurationMs: null }], [...at(1, 0, 60_000), ...at(2, 0, 10_000)]);
    expect(layout.offsetMs).toBe(0);
    expect(events.map((e) => e.videoTimestampMs)).toEqual([0, 60_000, 90_000, 100_000]);
  });

  it("reads the original part and time back for every play", () => {
    const input = [...at(1, 5_000, 700_000), ...at(2, 100, 899_000), ...at(3, 0, 42_000)];
    const { layout, events } = buildCombineLayout(
      [{ gameId: 1, filmDurationMs: 600_000 }, { gameId: 2, filmDurationMs: 900_000 }, { gameId: 3, filmDurationMs: null }], input);
    expect(events.map((e) => toPartTime(layout, e.videoTimestampMs)))
      .toEqual(input.map(({ gameId, partTimeMs }) => ({ gameId, partTimeMs })));
  });
});
