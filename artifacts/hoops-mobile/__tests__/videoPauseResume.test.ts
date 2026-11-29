import {
  createVideoTimelineClock,
  readVideoTimelineMs,
  startVideoTimelineSegment,
  stopVideoTimelineSegment,
} from '../lib/videoTimelineClock';

describe('manual video pause and resume timeline', () => {
  test('excludes the pause gap and keeps later stat timestamps aligned to concatenated segments', () => {
    const timeline = createVideoTimelineClock();

    startVideoTimelineSegment(timeline, 1_000);
    expect(readVideoTimelineMs(timeline, 6_000)).toBe(5_000);
    stopVideoTimelineSegment(timeline, 6_000);
    expect(readVideoTimelineMs(timeline, 20_000)).toBe(5_000);

    // A quarter break is not represented in the concatenated film.
    startVideoTimelineSegment(timeline, 20_000);
    expect(readVideoTimelineMs(timeline, 24_000)).toBe(9_000);
    stopVideoTimelineSegment(timeline, 24_000);
    expect(readVideoTimelineMs(timeline, 50_000)).toBe(9_000);
  });
});
