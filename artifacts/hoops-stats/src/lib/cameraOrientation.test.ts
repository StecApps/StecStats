import { describe, expect, it } from "vitest";
import {
  detectVideoRotation, frameToTurned, isDuoInnerScreen, pictureScale, previewPicture,
  recordingCanvasSize, tapToTurned, turnedSize, turnedToFrame, type ScreenInfo, type VideoRotation,
} from "./cameraOrientation";

type Held = 0 | 90 | -90 | 180; // window.orientation

/** Clockwise turn Safari gives a rear-camera frame for each interface orientation. */
const SAFARI_TURN: Record<Held, number> = { 0: 90, 90: 0, [-90]: 180, 180: 270 } as Record<Held, number>;
const TYPE = { 0: "portrait-primary", 90: "landscape-primary", [-90]: "landscape-secondary", 180: "portrait-secondary" } as Record<Held, string>;
const IPHONE_ANGLE = { 0: 0, 90: 90, [-90]: 270, 180: 180 } as Record<Held, number>;
const IPAD_ANGLE = { 0: 90, 90: 0, [-90]: 180, 180: 270 } as Record<Held, number>;

function screenInfo(short: number, long: number, held: Held, over: Partial<ScreenInfo> = {}): ScreenInfo {
  const wide = held === 90 || held === -90;
  return {
    viewportWidth: wide ? long : short,
    viewportHeight: wide ? short : long,
    screenShortSide: short,
    isAppleTouch: true,
    orientationType: TYPE[held],
    orientationAngle: IPHONE_ANGLE[held],
    windowOrientation: held,
    ...over,
  };
}

/** A frame as the browser hands it over: its shape, and how far clockwise its content is from upright. */
function frame(browserTurn: number, uprightTurn: number) {
  const tall = browserTurn === 90 || browserTurn === 270;
  return { width: tall ? 1080 : 1920, height: tall ? 1920 : 1080, offBy: browserTurn - uprightTurn };
}
const upright = (offBy: number, rotation: VideoRotation) => (((offBy + rotation) % 360) + 360) % 360 === 0;
const EVERY_WAY: Held[] = [0, 90, -90, 180];

describe("iPhone Duo inner screen", () => {
  // Opening the phone turns the interface a quarter turn relative to the camera.
  const uprightTurn = (held: Held) => (SAFARI_TURN[held] + 270) % 360;

  for (const [name, turn] of [
    ["Safari that turns frames as if the phone were closed", (h: Held) => SAFARI_TURN[h]],
    ["Safari with the Duo fix", uprightTurn],
  ] as const) {
    for (const [app, inset] of [["home-screen app", 0], ["Safari with its bars", 126]] as const) {
      it.each(EVERY_WAY)(`${name}, ${app}: upright and 16:9 when held at %i`, held => {
        const info = screenInfo(669, 951, held);
        info.viewportHeight -= inset;
        expect(isDuoInnerScreen(info)).toBe(true);
        const video = frame(turn(held), uprightTurn(held));
        const rotation = detectVideoRotation(video.width, video.height, info);
        expect(upright(video.offBy, rotation)).toBe(true);

        const canvas = recordingCanvasSize(video.width, video.height, rotation, info);
        expect(canvas.width / canvas.height).toBeCloseTo(16 / 9, 1);
        expect(canvas.width % 2 + canvas.height % 2).toBe(0);
        // Fills the film, and never trims the sides.
        const turned = turnedSize(video.width, video.height, rotation);
        const scale = pictureScale(turned, canvas, true);
        expect(turned.width * scale).toBeCloseTo(canvas.width);
        expect(turned.height * scale).toBeGreaterThanOrEqual(canvas.height - 1);
      });
    }
  }

  it("matches the Dec 26 report: open, held wide, frame wide but a quarter turn clockwise", () => {
    const info = screenInfo(669, 951, -90);
    expect(detectVideoRotation(1280, 720, info)).toBe(-90);
    expect(recordingCanvasSize(1280, 720, -90, info)).toEqual({ width: 720, height: 406 });
  });
});

describe("devices that already worked are read as before", () => {
  const devices: [string, number, number, Record<Held, number>, Partial<ScreenInfo>][] = [
    ["iPhone Duo outer screen", 466, 678, IPHONE_ANGLE, {}],
    ["iPhone SE", 375, 667, IPHONE_ANGLE, {}],
    ["iPhone Pro Max", 440, 956, IPHONE_ANGLE, {}],
    ["iPad mini", 744, 1133, IPAD_ANGLE, {}],
    ["iPad Pro 13", 1032, 1376, IPAD_ANGLE, {}],
    ["Android tablet", 600, 960, IPHONE_ANGLE, { isAppleTouch: false }],
  ];
  for (const [name, short, long, angle, over] of devices) {
    it.each(EVERY_WAY)(`${name} held at %i: not turned, whole frame filmed`, held => {
      const info = screenInfo(short, long, held, { orientationAngle: angle[held], ...over });
      const video = frame(SAFARI_TURN[held], SAFARI_TURN[held]);
      expect(isDuoInnerScreen(info)).toBe(false);
      expect(detectVideoRotation(video.width, video.height, info)).toBe(0);
      expect(recordingCanvasSize(video.width, video.height, 0, info)).toEqual({ width: video.width, height: video.height });
    });
  }

  it("keeps the old correction for a browser whose frame disagrees with the screen", () => {
    const at = (held: Held, over: Partial<ScreenInfo> = {}) => screenInfo(390, 844, held, over);
    expect(detectVideoRotation(720, 1280, at(90))).toBe(-90);
    expect(detectVideoRotation(720, 1280, at(-90))).toBe(90);
    expect(detectVideoRotation(1280, 720, at(0))).toBe(-90);
    expect(detectVideoRotation(1280, 720, at(180))).toBe(90);
    const old = { orientationType: null, orientationAngle: null };
    expect(detectVideoRotation(720, 1280, at(90, old))).toBe(90);
    expect(detectVideoRotation(720, 1280, at(-90, old))).toBe(-90);
  });

  it("does not take an iPad window or a desktop site on an iPhone for a Duo", () => {
    expect(isDuoInnerScreen(screenInfo(669, 951, 0, { screenShortSide: 744 }))).toBe(false);
    expect(isDuoInnerScreen(screenInfo(980, 1750, 0, { screenShortSide: 390 }))).toBe(false);
  });

  it("still fits the whole picture when a phone is turned mid-game", () => {
    expect(pictureScale({ width: 720, height: 1280 }, { width: 1280, height: 720 }, false)).toBeCloseTo(720 / 1280);
    expect(pictureScale({ width: 1280, height: 720 }, { width: 720, height: 1280 }, true)).toBeCloseTo(720 / 1280);
  });
});

describe("tap-to-follow mapping", () => {
  it.each([-90, 0, 90] as VideoRotation[])("agrees with canvas rotate(%i) and inverts", rotation => {
    const rad = (rotation * Math.PI) / 180;
    for (const [x, y] of [[0.1, 0.2], [0.9, 0.3], [0.5, 0.5]]) {
      // What ctx.rotate does to a point measured from the centre.
      const cx = x - 0.5, cy = y - 0.5;
      const drawn = { x: cx * Math.cos(rad) - cy * Math.sin(rad) + 0.5, y: cx * Math.sin(rad) + cy * Math.cos(rad) + 0.5 };
      const turned = frameToTurned(x, y, rotation);
      expect(turned.x).toBeCloseTo(drawn.x);
      expect(turned.y).toBeCloseTo(drawn.y);
      const back = turnedToFrame(turned.x, turned.y, rotation);
      expect(back.x).toBeCloseTo(x);
      expect(back.y).toBeCloseTo(y);
    }
  });
});

describe("recording screen", () => {
  const WIDE = { width: 1280, height: 720 };
  const TALL = { width: 720, height: 1280 };
  const DUO_FILM = { width: 1080, height: 608 };
  const DUO_FRAME = { width: 1080, height: 1920 };
  // Preview box beside (or above) the scoring panel, then film and picture.
  const cases = [
    ["iPad on its side", { width: 894, height: 760 }, WIDE, WIDE, false],
    ["large iPad on its side", { width: 1076, height: 950 }, WIDE, WIDE, false],
    ["iPad upright", { width: 834, height: 900 }, TALL, TALL, false],
    ["iPad turned upright mid-game", { width: 834, height: 900 }, WIDE, TALL, false],
    ["iPhone on its side", { width: 549, height: 390 }, WIDE, WIDE, false],
    ["iPhone upright", { width: 390, height: 400 }, TALL, TALL, false],
    ["open Duo on its side", { width: 551, height: 669 }, DUO_FILM, DUO_FRAME, true],
  ] as const;

  it.each(cases)("%s: shows the whole film, as large as fits", (_name, box, canvas, turned, duo) => {
    const { film } = previewPicture(box, canvas, turned, duo);
    expect(film.width / film.height).toBeCloseTo(canvas.width / canvas.height, 5);
    expect(film.left).toBeGreaterThanOrEqual(-1e-9);
    expect(film.top).toBeGreaterThanOrEqual(-1e-9);
    expect(Math.min(film.left, film.top)).toBeCloseTo(0);
    expect(film.left * 2 + film.width).toBeCloseTo(box.width);
    expect(film.top * 2 + film.height).toBeCloseTo(box.height);
  });

  it.each(cases)("%s: Fill leaves no bars around the film and trims one way only", (_name, box, canvas, turned, duo) => {
    const { film } = previewPicture(box, canvas, turned, duo, true);
    expect(film.width / film.height).toBeCloseTo(canvas.width / canvas.height, 5);
    expect(film.left).toBeLessThanOrEqual(1e-9);
    expect(film.top).toBeLessThanOrEqual(1e-9);
    expect(Math.max(film.left, film.top)).toBeCloseTo(0);
    expect(film.left * 2 + film.width).toBeCloseTo(box.width);
    expect(film.top * 2 + film.height).toBeCloseTo(box.height);
  });

  const bothViews = cases.flatMap(([name, ...rest]) => [[name, false, ...rest], [`${name}, filled`, true, ...rest]] as const);
  it.each(bothViews)("%s: a tap lands on the same spot of the film", (_name, fill, box, canvas, turned, duo) => {
    const placed = previewPicture(box, canvas, turned, duo, fill);
    const inFilm = pictureScale(turned, canvas, duo);
    for (const [fx, fy] of [[0.5, 0.5], [0.4, 0.3], [0.6, 0.7]]) {
      const tap = tapToTurned(placed.film.left + fx * placed.film.width, placed.film.top + fy * placed.film.height, placed)!;
      // Where startDrawLoop() draws that point in the film.
      expect(canvas.width / 2 + (tap.x - 0.5) * turned.width * inFilm).toBeCloseTo(fx * canvas.width);
      expect(canvas.height / 2 + (tap.y - 0.5) * turned.height * inFilm).toBeCloseTo(fy * canvas.height);
      // And back to the ring's place on the screen.
      expect(placed.picture.left + tap.x * placed.picture.width).toBeCloseTo(placed.film.left + fx * placed.film.width);
      expect(placed.picture.top + tap.y * placed.picture.height).toBeCloseTo(placed.film.top + fy * placed.film.height);
    }
  });

  it("ignores taps on the black bars", () => {
    const placed = previewPicture({ width: 894, height: 760 }, WIDE, WIDE, false);
    expect(tapToTurned(447, 20, placed)).toBeNull();
    expect(tapToTurned(447, 740, placed)).toBeNull();
    expect(tapToTurned(5, 380, placed)).not.toBeNull();
    // Bars inside the film after a mid-game turn.
    const turnedMidGame = previewPicture({ width: 834, height: 900 }, WIDE, TALL, false);
    expect(tapToTurned(20, 450, turnedMidGame)).toBeNull();
    expect(tapToTurned(417, 450, turnedMidGame)).not.toBeNull();
    // Floor and ceiling trimmed off the film on the open Duo.
    const duo = previewPicture({ width: 551, height: 669 }, DUO_FILM, DUO_FRAME, true);
    expect(tapToTurned(275, 60, duo)).toBeNull();
    // Nothing is bar once the screen is filled.
    const filled = previewPicture({ width: 894, height: 760 }, WIDE, WIDE, false, true);
    expect(tapToTurned(447, 20, filled)).not.toBeNull();
  });
});
