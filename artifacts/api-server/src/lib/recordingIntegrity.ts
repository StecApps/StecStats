export type PacketEvidence = { objectPath: string; durationMs: number; coveredDurationMs: number };
export type RecordingGame = {
  videoObjectPath: string | null;
  expectedRecordingDurationMs?: number | null;
  videoPacketEvidence?: PacketEvidence | null;
  videoOffsetMs?: number | null;
  videoHalf2StartMs?: number | null;
  videoHalftimeGapMs?: number | null;
};
export type RecordingEvent = { playerId?: number | null; videoTimestampMs: number; delta: number; statField: string };
export type LiveFilmSource = { kind: "local" | "daily"; objectPath: string };

/** Prefer the local master only when its packet timeline verifies as complete. */
export function chooseLiveFilmSource(input: {
  localObjectPath: string | null | undefined;
  dailyObjectPath: string | null | undefined;
  localRecordingStatus: string | null | undefined;
}): LiveFilmSource | null {
  if (input.localObjectPath && input.localRecordingStatus === "verified") {
    return { kind: "local", objectPath: input.localObjectPath };
  }
  if (input.dailyObjectPath) return { kind: "daily", objectPath: input.dailyObjectPath };
  if (input.localObjectPath) return { kind: "local", objectPath: input.localObjectPath };
  return null;
}

/** Select the timestamp that belongs to the active master film. */
export function eventsForFilmTimeline<T extends {
  videoTimestampMs: number;
  dailyVideoTimestampMs?: number | null;
}>(events: T[], useDailyTimeline: boolean): T[] {
  if (!useDailyTimeline) return events;
  return events.map(event => event.dailyVideoTimestampMs == null
    ? event
    : { ...event, videoTimestampMs: event.dailyVideoTimestampMs });
}

// Frame/cluster finalization is a bounded edge effect, not a percentage of a
// game's length. Scaling this allowance can hide entire missing minutes.
export const RECORDING_FINALIZATION_TOLERANCE_MS = 1_250;

export function hasContinuousPacketEvidence(game: RecordingGame): boolean {
  const evidence = game.videoPacketEvidence;
  return !!evidence && evidence.objectPath === game.videoObjectPath &&
    evidence.durationMs > 0 &&
    evidence.durationMs - evidence.coveredDurationMs <= RECORDING_FINALIZATION_TOLERANCE_MS;
}
export const HIGHLIGHT_FIELDS = new Set(["twoMade", "threeMade", "ftMade", "rebounds", "assists", "steals", "blocks"]);
export const LOWLIGHT_FIELDS = new Set(["ftAttempted", "twoAttempted", "threeAttempted", "turnovers"]);
const MAKE_PAIR: Record<string, string> = { ftAttempted: "ftMade", twoAttempted: "twoMade", threeAttempted: "threeMade" };

type LowlightEvent = {
  playerId?: number | null;
  statField: string;
  delta: number;
  videoTimestampMs: number | null;
};

/**
 * Mobile and current web scorers log an attempted event only for an explicit
 * miss. A nearby make is a separate shot, not evidence that this miss was made.
 * Older paired records can share the exact player, timestamp and shot count.
 * Only that strict pair is redundant; missing identity/time is not a match.
 */
export function isTrueLowlight(
  e: LowlightEvent,
  allEvents: LowlightEvent[],
): boolean {
  if (!(e.delta > 0 && LOWLIGHT_FIELDS.has(e.statField))) return false;
  const make = MAKE_PAIR[e.statField];
  return !make || !allEvents.some(m =>
    m.statField === make &&
    m.delta === e.delta &&
    e.playerId != null && Number.isFinite(e.playerId) &&
    m.playerId === e.playerId &&
    e.videoTimestampMs != null && Number.isFinite(e.videoTimestampMs) &&
    m.videoTimestampMs === e.videoTimestampMs,
  );
}

export function assessRecordingEvents(game: RecordingGame, events: RecordingEvent[]) {
  return recordingAssessment(game, events.filter(e =>
    (e.delta > 0 && HIGHLIGHT_FIELDS.has(e.statField)) || isTrueLowlight(e, events)));
}

/** Same offset/gap mapping as reel extraction. Never changes saved events. */
export function eventFilmTime(ts: number, game: RecordingGame): number {
  const gap = game.videoHalf2StartMs != null && ts >= game.videoHalf2StartMs
    ? game.videoHalftimeGapMs ?? 0 : 0;
  return ts - (game.videoOffsetMs ?? 0) - gap;
}

export function recordingAssessment(game: RecordingGame, eligibleEvents: RecordingEvent[]) {
  const expected = game.expectedRecordingDurationMs ?? 0;
  const latest = Math.max(0, ...eligibleEvents
    .filter(e => e.delta > 0 && Number.isFinite(e.videoTimestampMs))
    .map(e => eventFilmTime(e.videoTimestampMs, game)));
  const target = Math.max(expected, latest);
  const evidence = game.videoPacketEvidence;
  if (!game.videoObjectPath) {
    return game.expectedRecordingDurationMs != null
      ? { recordingStatus: "uncertain" as const, recordingMessage: "Recording recovery pending. Stats are saved; video has not been verified." }
      : { recordingStatus: "none" as const, recordingMessage: null };
  }
  if (!evidence || evidence.objectPath !== game.videoObjectPath) {
    return { recordingStatus: "uncertain" as const, recordingMessage: "Recording unverified — upload is stored, but playable footage coverage has not been confirmed. Reels may omit tagged plays. All source footage and stats are retained." };
  }
  // A small final-cluster/frame difference is not proof of lost footage.
  const tolerance = RECORDING_FINALIZATION_TOLERANCE_MS;
  const missingEnd = target - evidence.durationMs > tolerance;
  const missingPackets = Math.max(target, evidence.durationMs) - evidence.coveredDurationMs > tolerance;
  if (missingEnd || missingPackets) {
    const minutes = (ms: number) => (ms / 60_000).toFixed(1);
    return {
      recordingStatus: "incomplete" as const,
      recordingMessage: `Incomplete recording — about ${minutes(evidence.coveredDurationMs)} minutes of video packets were found; capture time or tagged plays reach ${minutes(Math.max(target, evidence.durationMs))} minutes. Full-game video and reels may be missing plays. All source footage and stats are retained.`,
    };
  }
  if (target <= 0) {
    return { recordingStatus: "uncertain" as const, recordingMessage: "Recording unverified — playable footage was measured, but expected capture time and eligible event times are unavailable. Source footage and stats are retained." };
  }
  return { recordingStatus: "verified" as const, recordingMessage: null };
}
