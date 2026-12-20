/**
 * Pure layout metrics for the courtside scorekeeper.
 *
 * A parent is filming and tagging at the same time, so every control must be
 * reachable without looking: nothing below MIN_COURTSIDE_TARGET on either axis,
 * and the hot-path controls (make/miss, counting +/-, players, clock, camera
 * tools) aim for PRIMARY_COURTSIDE_TARGET. These numbers feed makeStyles in
 * app/scorekeeper.tsx directly.
 */

export const TABLET_MIN_EDGE = 600;
export const MIN_COURTSIDE_TARGET = 44;
export const PRIMARY_COURTSIDE_TARGET = 60;

export type CourtsideLayoutInput = {
  width: number;
  height: number;
  fontScale?: number;
  /** Top safe-area inset included in the portrait camera section. */
  topInset?: number;
  /** Horizontal safe-area inset that the stats panel must clear (left + right). */
  horizontalInset?: number;
  /** Camera preview showing (landscape splits the screen only when visible). */
  previewVisible?: boolean;
  /** Recording mode renders a camera column/strip. */
  recordVideo?: boolean;
};

export type CourtsideLayout = {
  isTablet: boolean;
  isLandscape: boolean;
  shortEdge: number;
  fontScale: number;
  minTarget: number;
  primaryTarget: number;
  /** Landscape: fraction of width given to the camera when split. */
  cameraFraction: number;
  /** Whether the screen is split side-by-side (camera | stats). */
  splitLandscape: boolean;
  portraitCameraHeight: number;
  statsPanelWidth: number;
  contentPadding: number;
  contentWidth: number;
  gap: number;
  shootColumnWidth: number;
  /** Undo buttons stack vertically when two would not fit side by side. */
  undoStacked: boolean;
  countColumns: number;
  countCardWidth: number;
  countCardPadding: number;
  countButtonWidth: number;
  toolButtonSize: number;
};

export function isTabletDimensions(width: number, height: number): boolean {
  return Math.min(width, height) >= TABLET_MIN_EDGE;
}

export function computeCourtsideLayout(input: CourtsideLayoutInput): CourtsideLayout {
  const {
    width,
    height,
    topInset = 0,
    horizontalInset = 0,
    previewVisible = true,
    recordVideo = true,
  } = input;
  const fontScale = Math.min(Math.max(input.fontScale ?? 1, 1), 3);
  const shortEdge = Math.min(width, height);
  const isLandscape = width > height;
  const isTablet = shortEdge >= TABLET_MIN_EDGE;

  const minTarget = isTablet ? 52 : MIN_COURTSIDE_TARGET;
  const primaryTarget = isTablet ? 72 : PRIMARY_COURTSIDE_TARGET;

  const contentPadding = isTablet ? 14 : 10;
  const gap = isTablet ? 10 : 6;
  // One rounding pixel keeps the computed panel from landing just under the
  // target after the width is floored for the rendered column.
  const minPhoneStatsWidth = contentPadding * 2 + primaryTarget * 3 + gap * 2 + 1;
  // Landscape gives video about 70% on phones and tablets (Steven, Dec 20),
  // as long as the scoring panel can still fit three tappable shot columns.
  // Narrow screens keep more stats width rather than shrinking those controls
  // below their tested touch target.
  const cameraFraction = isLandscape
    ? Math.min(0.7, Math.max(0, 1 - (minPhoneStatsWidth + horizontalInset) / width))
    : 0.7;
  const splitLandscape = recordVideo && previewVisible && isLandscape;
  // Portrait gives video about 55% so the clock, score rows and player
  // buttons still fit under it (Steven, Dec 20; 70% squeezed them).
  const portraitRatio = 0.55;
  // cameraSectionPort adds topInset back in, so keep the full section near the
  // target share of the screen instead of accidentally growing past it.
  const portraitCameraHeight = Math.max(
    MIN_COURTSIDE_TARGET + 12,
    Math.round(height * portraitRatio - (isTablet ? 0 : topInset)),
  );

  const statsPanelWidth = Math.floor(
    (splitLandscape ? width * (1 - cameraFraction) : width) - horizontalInset,
  );
  const contentWidth = Math.max(0, statsPanelWidth - contentPadding * 2);

  const shootColumnWidth = Math.floor((contentWidth - gap * 2) / 3);
  // Full cards have their own padding/border in addition to column spacing.
  const shootCardInset = isTablet ? 22 : 14;
  const undoStacked = shootColumnWidth - shootCardInset < minTarget * 2 + 4;

  const countCardPadding = isTablet ? 10 : 8;
  const countCardMinWidth = Math.max(
    primaryTarget * 2 + gap + countCardPadding * 2 + 2,
    Math.round(56 * fontScale) + countCardPadding * 2,
  );
  const countColumns = Math.max(
    1,
    Math.min(5, Math.floor((contentWidth + gap) / (countCardMinWidth + gap))),
  );
  const countCardWidth = Math.floor((contentWidth - gap * (countColumns - 1)) / countColumns);
  const countButtonWidth = Math.floor((countCardWidth - countCardPadding * 2 - gap - 2) / 2);

  return {
    isTablet,
    isLandscape,
    shortEdge,
    fontScale,
    minTarget,
    primaryTarget,
    cameraFraction,
    splitLandscape,
    portraitCameraHeight,
    statsPanelWidth,
    contentPadding,
    contentWidth,
    gap,
    shootColumnWidth,
    undoStacked,
    countColumns,
    countCardWidth,
    countCardPadding,
    countButtonWidth,
    toolButtonSize: primaryTarget,
  };
}
