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
  const { width, height, horizontalInset = 0, previewVisible = true, recordVideo = true } = input;
  const fontScale = Math.min(Math.max(input.fontScale ?? 1, 1), 3);
  const shortEdge = Math.min(width, height);
  const isLandscape = width > height;
  const isTablet = shortEdge >= TABLET_MIN_EDGE;

  const minTarget = isTablet ? 52 : MIN_COURTSIDE_TARGET;
  const primaryTarget = isTablet ? 72 : PRIMARY_COURTSIDE_TARGET;

  const cameraFraction = isTablet ? 0.58 : 0.5;
  const splitLandscape = recordVideo && previewVisible && isLandscape;
  const isSmallPhone = !isTablet && height <= 667;
  const portraitRatio = isTablet ? 0.42 : isSmallPhone ? 0.3 : 0.36;
  const portraitCameraHeight = Math.round(height * portraitRatio);

  const statsPanelWidth = Math.floor(
    (splitLandscape ? width * (1 - cameraFraction) : width) - horizontalInset,
  );
  const contentPadding = isTablet ? 14 : 10;
  const gap = isTablet ? 10 : 6;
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
