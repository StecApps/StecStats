export const RECORDING_CHUNK_STALL_THRESHOLD_MS = 15_000;

export function hasRecordingChunkStalled(
  nowMs: number,
  lastChunkAtMs: number,
  thresholdMs = RECORDING_CHUNK_STALL_THRESHOLD_MS,
): boolean {
  return nowMs - lastChunkAtMs >= thresholdMs;
}
