import { describe, expect, test } from "vitest";
import { watchLayout, type Rect, type Size } from "./watchLayout";

const WIDE: Size = { width: 1280, height: 720 };
const TALL: Size = { width: 720, height: 1280 };

const SCREENS: [string, Size][] = [
  ["small phone upright", { width: 320, height: 454 }],
  ["phone upright, Safari", { width: 390, height: 664 }],
  ["phone upright, home screen", { width: 390, height: 844 }],
  ["small phone on its side", { width: 667, height: 331 }],
  ["phone on its side, Safari", { width: 750, height: 331 }],
  ["phone on its side, full screen", { width: 844, height: 390 }],
  ["iPhone Duo inner screen", { width: 867, height: 600 }],
  ["iPad upright", { width: 834, height: 1194 }],
  ["iPad on its side", { width: 1194, height: 834 }],
  ["iPad on its side, Safari", { width: 1194, height: 754 }],
  ["laptop", { width: 1440, height: 780 }],
  ["TV", { width: 1920, height: 1080 }],
];

const VIDEOS: [string, Size | null][] = [["wide", WIDE], ["tall", TALL], ["not known yet", null]];

const overlaps = (a: Rect, b: Rect) =>
  Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 0.01 &&
  Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 0.01;

const inside = (inner: Rect, outer: Rect) =>
  inner.x >= outer.x - 0.01 &&
  inner.y >= outer.y - 0.01 &&
  inner.x + inner.width <= outer.x + outer.width + 0.01 &&
  inner.y + inner.height <= outer.y + outer.height + 0.01;

describe("live viewer layout", () => {
  for (const [screenName, screen] of SCREENS) {
    for (const [videoName, video] of VIDEOS) {
      for (const fill of [false, true]) {
        for (const zoomed of [false, true]) {
          test(`${screenName}, ${videoName} video, fill ${fill}, zoomed ${zoomed}: nothing on the picture`, () => {
            const l = watchLayout(screen, video, { fill, zoomed });
            const page = { x: 0, y: 0, width: screen.width, height: screen.height };
            // Filled or enlarged, the picture can cover the whole stage.
            const covered = fill || zoomed ? l.stage : l.picture;
            expect(overlaps(l.score, covered)).toBe(false);
            expect(overlaps(l.info, covered)).toBe(false);
            expect(inside(l.picture, l.stage)).toBe(true);
            for (const r of [l.stage, l.score, l.info]) expect(inside(r, page)).toBe(true);
            // Always room to read the score and press the buttons.
            expect(Math.min(l.score.height, l.info.height)).toBeGreaterThanOrEqual(44);
            expect(Math.min(l.score.width, l.info.width)).toBeGreaterThanOrEqual(104);
          });
        }
      }
    }
  }

  const fullSize = (screen: Size, video: Size) =>
    Math.min(screen.width / video.width, screen.height / video.height) * video.width;

  test("the video keeps nearly all of its size on every screen", () => {
    for (const [, screen] of SCREENS) {
      for (const video of [WIDE, TALL]) {
        expect(watchLayout(screen, video).picture.width / fullSize(screen, video)).toBeGreaterThan(0.88);
      }
    }
  });

  test("costs an upright phone or tablet no picture at all", () => {
    for (const screen of [{ width: 390, height: 664 }, { width: 834, height: 1194 }]) {
      const l = watchLayout(screen, WIDE);
      expect(l.mode).toBe("stack");
      expect(l.picture.width).toBeCloseTo(screen.width);
      expect(l.playsAsList).toBe(true);
    }
  });

  test("uses the space beside the video on a phone on its side", () => {
    const l = watchLayout({ width: 844, height: 390 }, WIDE);
    expect(l.mode).toBe("rail");
    expect(l.picture.height).toBeGreaterThan(389);
  });

  test("Fill and zoom never move the score to another side", () => {
    for (const [, screen] of SCREENS) {
      for (const video of [WIDE, TALL]) {
        const plain = watchLayout(screen, video).mode;
        expect(watchLayout(screen, video, { fill: true }).mode).toBe(plain);
        expect(watchLayout(screen, video, { zoomed: true }).mode).toBe(plain);
      }
    }
  });

  test("zooming doesn't shift the picture", () => {
    for (const [, screen] of SCREENS) {
      expect(watchLayout(screen, WIDE, { zoomed: true }).picture).toEqual(watchLayout(screen, WIDE).picture);
    }
  });
});
