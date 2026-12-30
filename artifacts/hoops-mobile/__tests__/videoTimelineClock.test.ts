import {
  finishVideoTimelineSegment,
  createVideoTimelineClock,
  readVideoTimelineMs,
  startVideoTimelineSegment,
  stopVideoTimelineSegment,
} from '../lib/videoTimelineClock';

describe('video timeline clock', () => {
  test('counts only time represented by recorded segments', () => {
    const clock = createVideoTimelineClock();

    startVideoTimelineSegment(clock, 1_000);
    expect(readVideoTimelineMs(clock, 6_000)).toBe(5_000);
    stopVideoTimelineSegment(clock, 8_000);

    // Camera finalization/switch time is absent from the concatenated movie.
    expect(readVideoTimelineMs(clock, 20_000)).toBe(7_000);

    startVideoTimelineSegment(clock, 25_000);
    expect(readVideoTimelineMs(clock, 28_500)).toBe(10_500);
    stopVideoTimelineSegment(clock, 30_000);
    expect(readVideoTimelineMs(clock, 60_000)).toBe(12_000);
  });

  test('start and stop are idempotent for an active segment', () => {
    const clock = createVideoTimelineClock();
    startVideoTimelineSegment(clock, 100);
    startVideoTimelineSegment(clock, 500);
    stopVideoTimelineSegment(clock, 1_100);
    stopVideoTimelineSegment(clock, 2_000);

    expect(readVideoTimelineMs(clock, 5_000)).toBe(1_000);
  });

  test('stays on the film through many restarts with slow finalization', () => {
    const clock = createVideoTimelineClock();
    let now = 0;
    let film = 0;
    for (let i = 0; i < 40; i += 1) {
      startVideoTimelineSegment(clock, now);
      now += 42_500 + 600; // the finished event comes 0.6 s after the last frame
      finishVideoTimelineSegment(clock, { usable: true, durationSeconds: 42.5 }, now);
      film += 42_500;
      now += 400;
      expect(readVideoTimelineMs(clock, now)).toBe(film);
    }
    startVideoTimelineSegment(clock, now);
    expect(readVideoTimelineMs(clock, now + 5_000)).toBe(film + 5_000);
  });

  test('corrects a segment that an interruption already stopped', () => {
    const clock = createVideoTimelineClock();
    startVideoTimelineSegment(clock, 1_000);
    stopVideoTimelineSegment(clock, 12_000);
    finishVideoTimelineSegment(clock, { usable: true, durationSeconds: 9.5 }, 13_000);
    expect(readVideoTimelineMs(clock, 20_000)).toBe(9_500);
  });

  test('counts a tiny kept file that never reported a start, and skips a discarded one', () => {
    const clock = createVideoTimelineClock();
    finishVideoTimelineSegment(clock, { usable: true, durationSeconds: 0.2 }, 500);
    expect(readVideoTimelineMs(clock, 900)).toBeCloseTo(200);
    startVideoTimelineSegment(clock, 1_000);
    finishVideoTimelineSegment(clock, { usable: false, durationSeconds: 0.05 }, 1_400);
    expect(readVideoTimelineMs(clock, 2_000)).toBeCloseTo(200);
  });

  test('keeps event timing when the native build reports no length', () => {
    const clock = createVideoTimelineClock();
    startVideoTimelineSegment(clock, 1_000);
    finishVideoTimelineSegment(clock, {}, 6_000);
    expect(readVideoTimelineMs(clock, 9_000)).toBe(5_000);
  });
});
