import { describe, expect, it } from "vitest";
import { buildSegments, HIGHLIGHT_FIELDS, LOWLIGHT_FIELDS } from "../highlightGenerator";

const names = new Map([[1, "Player"]]);
const event = (time: number, statField: string) => ({
  videoTimestampMs: time * 1000, playerId: 1, statField,
});

describe("nine-second reel lead-in", () => {
  it.each([...new Set([...HIGHLIGHT_FIELDS, ...LOWLIGHT_FIELDS])])(
    "uses the normal or short free-throw window for %s",
    (field) => {
      const [clip] = buildSegments([event(35.339, field)], 40.536, names);
      const freeThrow = field === "ftMade" || field === "ftAttempted";
      const tail = freeThrow ? 1 : 2;
      expect(clip.start).toBeCloseTo(freeThrow ? 32.339 : 26.339, 6);
      expect(clip.end).toBeCloseTo(35.339 + tail, 6);
    },
  );

  it.each(["twoMade", "twoAttempted", "ftMade", "ftAttempted"])(
    "clamps %s near recording start without losing its tagged moment",
    (field) => {
      const [clip] = buildSegments([event(2, field)], 40, names);
      expect(clip.start).toBe(0);
      expect(clip.end).toBe(field.startsWith("ft") ? 3 : 4);
      expect(clip.moments[0].timeSec).toBe(2);
    },
  );

  it("merges overlapping windows without repeating footage", () => {
    const clips = buildSegments([event(10, "twoMade"), event(15, "threeMade")], 60, names);
    expect(clips).toHaveLength(1);
    expect(clips[0]).toMatchObject({ start: 1, end: 17 });
    expect(clips[0].moments.map(m => m.timeSec)).toEqual([10, 15]);
  });

  it("keeps separated normal windows when their tags are far enough apart", () => {
    const clips = buildSegments([event(10, "twoAttempted"), event(22, "threeAttempted")], 60, names);
    expect(clips.map(({ start, end }) => ({ start, end })))
      .toEqual([{ start: 1, end: 12 }, { start: 13, end: 24 }]);
  });

  it("clamps the tail at the recording end", () => {
    const [clip] = buildSegments([event(39, "twoMade")], 40, names);
    expect(clip).toMatchObject({ start: 30, end: 40 });
  });

  it("applies the unchanged offset and halftime mapping before cutting", () => {
    const [clip] = buildSegments([event(100, "twoAttempted")], 120, names, 5000, 80000, 20000);
    expect(clip).toMatchObject({ start: 66, end: 77 });
  });

  it("keeps an assist tagged before a made basket inside the normal-play window", () => {
    const clips = buildSegments(
      [event(95, "assists"), event(100, "twoMade")],
      120,
      names,
    );
    expect(clips).toHaveLength(1);
    expect(clips[0]).toMatchObject({ start: 86, end: 102 });
    expect(clips[0].moments.map((moment) => moment.timeSec)).toEqual([95, 100]);
  });

  it("gives an and-one basket its full window and keeps the free throw separate", () => {
    const clips = buildSegments(
      [event(100, "twoMade"), event(101, "ftMade")],
      120,
      names,
    );
    expect(clips).toHaveLength(2);
    expect(clips[0]).toMatchObject({ start: 91, end: 102 });
    expect(clips[0].moments.map((moment) => moment.caption)).toEqual(["Player — 2PT Made"]);
    expect(clips[1]).toMatchObject({ start: 98, end: 102 });
    expect(clips[1].moments.map((moment) => moment.caption)).toEqual(["Player — FT Made"]);
  });

  it("sorts events by video timestamp before building play windows", () => {
    const clips = buildSegments(
      [event(101, "ftMade"), event(100, "twoMade")],
      120,
      names,
    );
    expect(clips).toHaveLength(2);
    expect(clips[0].moments[0].caption).toBe("Player — 2PT Made");
    expect(clips[0]).toMatchObject({ start: 91, end: 102 });
    expect(clips[1].moments[0].caption).toBe("Player — FT Made");
    expect(clips[1]).toMatchObject({ start: 98, end: 102 });
  });
});
