/**
 * Where the live viewer page puts the picture, the score and the latest plays.
 *
 * The rule: the score, the plays and the buttons never sit on top of the
 * picture. They go in the black space the video leaves anyway, and where there
 * isn't enough of it the picture gives up the little they need. Three
 * arrangements are tried and the one with the biggest picture wins:
 *
 *  - stack: score above the picture, plays and buttons below it (upright
 *           phones and tablets)
 *  - rail:  everything in a column on the left (phones on their side, which
 *           are wider than the video, so this often costs nothing; laptops)
 *  - strip: one bar along the bottom (TVs, tablets on their side, and an upright
 *           video on an upright phone)
 */

export type Size = { width: number; height: number };
export type Rect = { x: number; y: number; width: number; height: number };

export type WatchLayout = {
  mode: "stack" | "rail" | "strip";
  /** The box the picture is confined to, also while filled or zoomed in. */
  stage: Rect;
  /** Where the whole picture lands inside the stage before any zoom. */
  picture: Rect;
  /** stack: the score. rail and strip: everything. */
  score: Rect;
  /** stack: plays and buttons. rail and strip: the same box as `score`. */
  info: Rect;
  /** True when `info` is tall enough for a list instead of a single row. */
  playsAsList: boolean;
  /** How many plays fit in the list. */
  maxPlays: number;
};

export const SCORE_BAR = 44;
export const INFO_ROW = 48;
export const STRIP_BAR = 52;
export const STRIP_MIN_WIDTH = 320;
export const RAIL_MIN = 104;
export const RAIL_MAX = 260;
/** Height of one play in the list, gap included. */
export const PLAY_ROW = 36;
/** Rail plays put the name under the stat. */
export const RAIL_PLAY_ROW = 42;
/** Rail space taken by the score block and the buttons. */
const RAIL_FIXED = 200;
const MAX_LIST = 8;

const DEFAULT_VIDEO: Size = { width: 16, height: 9 };

function contain(box: Rect, video: Size): Rect {
  const scale = Math.min(box.width / video.width, box.height / video.height);
  const width = Math.max(0, video.width * scale);
  const height = Math.max(0, video.height * scale);
  return { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height };
}

const area = (r: Rect) => r.width * r.height;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

export function watchLayout(
  screen: Size,
  videoSize: Size | null,
  { fill = false, zoomed = false }: { fill?: boolean; zoomed?: boolean } = {},
): WatchLayout {
  const video = videoSize && videoSize.width > 0 && videoSize.height > 0 ? videoSize : DEFAULT_VIDEO;
  const w = Math.max(1, screen.width);
  const h = Math.max(1, screen.height);

  const stackStage: Rect = { x: 0, y: SCORE_BAR, width: w, height: Math.max(1, h - SCORE_BAR - INFO_ROW) };

  // Whatever the full-height picture leaves free is the column's to use.
  const free = w - h * (video.width / video.height);
  const railWidth = Math.min(w - 1, Math.round(clamp(free, RAIL_MIN, RAIL_MAX)));
  const railStage: Rect = { x: railWidth, y: 0, width: w - railWidth, height: h };

  const stripStage: Rect = { x: 0, y: 0, width: w, height: Math.max(1, h - STRIP_BAR) };

  // Always picked on the whole picture, so tapping Fill or zooming never moves
  // the score to another side of the screen.
  let mode: WatchLayout["mode"] = "stack";
  let best = area(contain(stackStage, video));
  const consider = (candidate: WatchLayout["mode"], stage: Rect) => {
    const size = area(contain(stage, video));
    // 1% so a hair's difference doesn't beat the roomier arrangement.
    if (size > best * 1.01) {
      mode = candidate;
      best = size;
    }
  };
  if (w > h) consider("rail", railStage);
  if (w >= STRIP_MIN_WIDTH) consider("strip", stripStage);

  if ((mode as WatchLayout["mode"]) === "rail") {
    const width = fill ? Math.min(w - 1, RAIL_MIN) : railWidth;
    const stage: Rect = { x: width, y: 0, width: w - width, height: h };
    const rail: Rect = { x: 0, y: 0, width, height: h };
    return {
      mode: "rail",
      stage,
      picture: fill ? stage : contain(stage, video),
      score: rail,
      info: rail,
      playsAsList: true,
      maxPlays: clamp(Math.floor((h - RAIL_FIXED) / RAIL_PLAY_ROW), 1, MAX_LIST),
    };
  }

  if ((mode as WatchLayout["mode"]) === "strip") {
    const strip: Rect = { x: 0, y: h - STRIP_BAR, width: w, height: STRIP_BAR };
    return {
      mode: "strip",
      stage: stripStage,
      picture: fill ? stripStage : contain(stripStage, video),
      score: strip,
      info: strip,
      playsAsList: false,
      maxPlays: MAX_LIST,
    };
  }

  // Filled or zoomed in, the picture can reach every edge of the stage, so the
  // score and the plays shrink back to their bars.
  const picture = fill ? stackStage : contain(stackStage, video);
  const compact = fill || zoomed;
  const scoreHeight = compact ? SCORE_BAR : Math.floor(picture.y);
  const infoTop = compact ? h - INFO_ROW : Math.ceil(picture.y + picture.height);
  const infoHeight = h - infoTop;
  const rows = Math.floor((infoHeight - INFO_ROW - 8) / PLAY_ROW);
  return {
    mode: "stack",
    stage: stackStage,
    picture,
    score: { x: 0, y: 0, width: w, height: scoreHeight },
    info: { x: 0, y: infoTop, width: w, height: infoHeight },
    playsAsList: rows >= 2,
    maxPlays: rows >= 2 ? Math.min(rows, MAX_LIST) : MAX_LIST,
  };
}
