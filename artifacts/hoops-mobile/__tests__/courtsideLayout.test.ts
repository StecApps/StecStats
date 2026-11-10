import {
  computeCourtsideLayout,
  isTabletDimensions,
  MIN_COURTSIDE_TARGET,
  PRIMARY_COURTSIDE_TARGET,
  TABLET_MIN_EDGE,
} from '../lib/courtsideLayout';

const devices: Array<[string, number, number]> = [
  ['SE 320 portrait', 320, 568],
  ['SE 320 landscape', 568, 320],
  ['iPhone 375 portrait', 375, 667],
  ['iPhone 375 landscape', 667, 375],
  ['iPhone 390 portrait', 390, 844],
  ['iPhone 390 landscape', 844, 390],
  ['iPad portrait', 820, 1180],
  ['iPad landscape', 1180, 820],
];

describe('courtsideLayout', () => {
  it('exports the courtside constants', () => {
    expect(TABLET_MIN_EDGE).toBe(600);
    expect(MIN_COURTSIDE_TARGET).toBe(44);
    expect(PRIMARY_COURTSIDE_TARGET).toBe(60);
  });

  it('uses a short edge >= 600 tablet rule', () => {
    expect(isTabletDimensions(599, 1000)).toBe(false);
    expect(isTabletDimensions(1000, 600)).toBe(true);
    expect(computeCourtsideLayout({ width: 568, height: 320 }).isTablet).toBe(false);
    expect(computeCourtsideLayout({ width: 1180, height: 820 }).isTablet).toBe(true);
  });

  for (const fontScale of [1, 2]) {
    for (const [name, width, height] of devices) {
      for (const previewVisible of [true, false]) {
        it(`${name} fontScale ${fontScale} preview ${previewVisible} keeps targets >= minimums`, () => {
          const l = computeCourtsideLayout({ width, height, fontScale, previewVisible, horizontalInset: width > height && width >= 812 ? 47 : 0 });
          expect(l.minTarget).toBeGreaterThanOrEqual(MIN_COURTSIDE_TARGET);
          expect(l.primaryTarget).toBeGreaterThanOrEqual(PRIMARY_COURTSIDE_TARGET);
          expect(l.toolButtonSize).toBeGreaterThanOrEqual(PRIMARY_COURTSIDE_TARGET);
          // Counting +/- buttons fit side by side in each wrapped card.
          expect(l.countButtonWidth).toBeGreaterThanOrEqual(PRIMARY_COURTSIDE_TARGET);
          expect(l.countCardWidth * l.countColumns + l.gap * (l.countColumns - 1)).toBeLessThanOrEqual(l.contentWidth);
          // Primary make/miss columns stay wide enough to hit.
          expect(l.shootColumnWidth).toBeGreaterThanOrEqual(PRIMARY_COURTSIDE_TARGET);
          // Undo buttons: side by side only if each is >= the min target.
          const undoWidth = l.undoStacked ? l.shootColumnWidth : (l.shootColumnWidth - 4) / 2;
          expect(undoWidth).toBeGreaterThanOrEqual(l.minTarget);
        });
      }
    }
  }

  it('large text widens counting cards into fewer columns', () => {
    const normal = computeCourtsideLayout({ width: 375, height: 667, fontScale: 1 });
    const large = computeCourtsideLayout({ width: 375, height: 667, fontScale: 3 });
    expect(large.countColumns).toBeLessThanOrEqual(normal.countColumns);
  });

  it('only splits landscape when the preview is visible', () => {
    expect(computeCourtsideLayout({ width: 844, height: 390 }).cameraFraction).toBe(0.6);
    expect(computeCourtsideLayout({ width: 1180, height: 820 }).cameraFraction).toBe(0.6);
    expect(computeCourtsideLayout({ width: 844, height: 390, previewVisible: true }).splitLandscape).toBe(true);
    expect(computeCourtsideLayout({ width: 844, height: 390, previewVisible: false }).splitLandscape).toBe(false);
    expect(computeCourtsideLayout({ width: 390, height: 844, previewVisible: true }).splitLandscape).toBe(false);
  });
});
