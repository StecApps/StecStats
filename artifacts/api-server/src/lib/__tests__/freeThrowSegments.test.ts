import { describe, it, expect } from "vitest";
import { buildSegments, FREE_THROW_CLIP_SECONDS } from "../highlightGenerator";
const names = new Map([[1, "Player"]]);
const event = (time: number, statField = "ftMade") => ({ videoTimestampMs: time * 1000, playerId: 1, statField });
describe("short free-throw reel windows", () => {
  it.each(["ftMade", "ftAttempted"])("uses the eight-second lead-in and one-second tail for %s", field => {
    const [clip] = buildSegments([event(40, field)], 120, names);
    expect(clip.end - clip.start).toBe(FREE_THROW_CLIP_SECONDS);
    expect(clip.start).toBe(32);
    expect(clip.end).toBe(41);
  });
  it("cuts three attempts back to back without adding their waiting intervals", () => {
    const clips = buildSegments([event(30), event(45), event(60)], 120, names);
    expect(clips).toHaveLength(3);
    expect(clips.reduce((total, clip) => total + clip.end - clip.start, 0)).toBe(27);
  });
  it("never repeats overlapping lead-in for consecutive attempts", () => {
    const clips = buildSegments([event(30), event(32)], 120, names);
    expect(clips[1].start).toBe(clips[0].end);
    expect(clips.reduce((total, clip) => total + clip.end - clip.start, 0)).toBe(11);
  });
  it("does not replay a basket tapped just before the free throw", () => {
    const clips = buildSegments([event(30, "twoMade"), event(35)], 120, names);
    expect(clips[1]).toMatchObject({ start: 30, end: 36 });
    const close = buildSegments([event(30, "twoMade"), event(31)], 120, names);
    expect(close[1]).toMatchObject({ start: 28, end: 32 });
  });
  it("keeps normal windows, even for a non-free-throw play after an FT", () => {
    const clips = buildSegments([event(30), event(42, "twoMade")], 120, names);
    expect(clips[1].start).toBe(33);
    expect(clips[1].end).toBe(44);
    expect(buildSegments([event(42, "twoMade")], 120, names)[0]).toEqual(clips[1]);
  });
  it("keeps normal overlapping-play merging unchanged", () => {
    const clips = buildSegments([event(30, "twoMade"), event(34, "steals")], 120, names);
    expect(clips).toHaveLength(1);
    expect(clips[0]).toMatchObject({ start: 21, end: 36 });
  });
  it("preserves halftime timeline corrections", () => {
    const [clip] = buildSegments([event(100)], 120, names, 5000, 80000, 20000);
    expect(clip).toMatchObject({ start: 67, end: 76 });
  });
});
