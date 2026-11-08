export type PacketEvidence = { objectPath: string; durationMs: number; coveredDurationMs: number };
export type RecordingGame = {
  videoObjectPath: string | null;
  expectedRecordingDurationMs?: number | null;
  videoPacketEvidence?: PacketEvidence | null;
  videoOffsetMs?: number | null;
  videoHalf2StartMs?: number | null;
  videoHalftimeGapMs?: number | null;
};
export type RecordingEvent = { videoTimestampMs: number; delta: number; statField: string };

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

/** Shared by reel selection and recording assessment, including made-shot pairing. */
export function isTrueLowlight(
  e: { statField: string; delta: number; videoTimestampMs: number | null },
  allEvents: { statField: string; delta: number; videoTimestampMs: number | null }[],
): boolean {
  if (!(e.delta > 0 && LOWLIGHT_FIELDS.has(e.statField))) return false;
  const make = MAKE_PAIR[e.statField];
  return !make || !allEvents.some(m => m.statField === make && m.delta > 0 &&
    Math.abs((m.videoTimestampMs ?? 0) - (e.videoTimestampMs ?? 0)) <= 15_000);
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
