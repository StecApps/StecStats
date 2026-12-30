export type VideoTimelineClock = {
  accumulatedMs: number;
  segmentStartedAtMs: number | null;
  /** Film time at which the newest segment began; null once it is finalized. */
  segmentBaseMs?: number | null;
};

export function createVideoTimelineClock(): VideoTimelineClock {
  return { accumulatedMs: 0, segmentStartedAtMs: null };
}

export function startVideoTimelineSegment(clock: VideoTimelineClock, nowMs = Date.now()): void {
  if (clock.segmentStartedAtMs === null) {
    clock.segmentStartedAtMs = nowMs;
    clock.segmentBaseMs = clock.accumulatedMs;
  }
}

export function stopVideoTimelineSegment(clock: VideoTimelineClock, nowMs = Date.now()): void {
  if (clock.segmentStartedAtMs === null) return;
  clock.accumulatedMs += Math.max(0, nowMs - clock.segmentStartedAtMs);
  clock.segmentStartedAtMs = null;
}

export function readVideoTimelineMs(clock: VideoTimelineClock, nowMs = Date.now()): number {
  if (clock.segmentStartedAtMs === null) return clock.accumulatedMs;
  return clock.accumulatedMs + Math.max(0, nowMs - clock.segmentStartedAtMs);
}

/**
 * Closes a segment with the length of the movie file it produced. The native
 * "finished" event arrives after the file is finalized, up to a second later
 * than its last frame, so timing segments by events alone runs ahead of the
 * joined film a little more with every restart. Files that were thrown away
 * (`usable: false`) add nothing, because the film doesn't contain them.
 */
export function finishVideoTimelineSegment(
  clock: VideoTimelineClock,
  movie: { usable?: boolean; durationSeconds?: number },
  nowMs = Date.now(),
): void {
  const durationMs = movie.usable === false ? 0 : (movie.durationSeconds ?? 0) * 1000;
  if (movie.usable !== false && !(Number.isFinite(durationMs) && durationMs > 0)) {
    // Older native builds don't report a length: keep the event timing.
    stopVideoTimelineSegment(clock, nowMs);
    clock.segmentBaseMs = null;
    return;
  }
  clock.accumulatedMs = (clock.segmentBaseMs ?? clock.accumulatedMs) + durationMs;
  clock.segmentStartedAtMs = null;
  clock.segmentBaseMs = null;
}
