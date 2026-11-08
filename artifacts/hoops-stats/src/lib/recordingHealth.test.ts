import { describe, expect, it } from "vitest";
import {
  hasRecordingChunkStalled,
  RECORDING_CHUNK_STALL_THRESHOLD_MS,
} from "./recordingHealth";

describe("hasRecordingChunkStalled", () => {
  it("does not report a stall before the threshold", () => {
    expect(hasRecordingChunkStalled(14_999, 0)).toBe(false);
  });

  it("reports a stall at the threshold", () => {
    expect(hasRecordingChunkStalled(RECORDING_CHUNK_STALL_THRESHOLD_MS, 0)).toBe(true);
  });

  it("uses the latest non-empty chunk time", () => {
    expect(hasRecordingChunkStalled(20_000, 6_000)).toBe(false);
    expect(hasRecordingChunkStalled(21_000, 6_000)).toBe(true);
  });
});
