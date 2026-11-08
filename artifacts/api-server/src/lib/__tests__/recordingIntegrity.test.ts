import { describe, expect, it } from "vitest";
import { recordingAssessment, assessRecordingEvents, hasContinuousPacketEvidence, eventFilmTime, type RecordingGame } from "../recordingIntegrity";

const path = "/objects/original.webm";
const game = (overrides: Partial<RecordingGame> = {}): RecordingGame => ({
  videoObjectPath: path,
  expectedRecordingDurationMs: 3_540_000,
  videoPacketEvidence: { objectPath: path, durationMs: 175_000, coveredDurationMs: 175_000 },
  ...overrides,
});
const event = (ms: number, delta = 1) => ({ videoTimestampMs: ms, statField: "twoMade", delta });

describe("saved recording integrity", () => {
  it("flags the short Warriors-style recording without changing stats or footage", () => {
    const source = game();
    const events = [event(3_530_000)];
    const before = JSON.stringify({ source, events });
    const assessment = recordingAssessment(source, events);
    expect(assessment.recordingStatus).toBe("incomplete");
    expect(assessment.recordingMessage).toContain("2.9 minutes");
    expect(assessment.recordingMessage).toContain("59.0 minutes");
    expect(JSON.stringify({ source, events })).toBe(before);
  });
  it("uses the latest eligible event even without expected capture metadata", () => {
    expect(recordingAssessment(game({ expectedRecordingDurationMs: null }), [event(3_530_000)]).recordingStatus).toBe("incomplete");
  });
  it("detects short capture even when there were no late tagged plays", () => {
    expect(recordingAssessment(game(), [event(50_000)]).recordingStatus).toBe("incomplete");
  });
  it("does not trust bitrate/container duration as evidence of missing footage", () => {
    const estimated = { ...game({ videoPacketEvidence: null }), videoDurationMs: 175_000 };
    expect(recordingAssessment(estimated, [event(3_530_000)]).recordingStatus).toBe("uncertain");
  });
  it("does not trust evidence for a replaced source", () => {
    expect(recordingAssessment(game({ videoObjectPath: "/objects/replacement.mp4" }), []).recordingStatus).toBe("uncertain");
  });
  it("flags sparse packet timelines even when their last timestamp looks long enough", () => {
    const sparse = game({ videoPacketEvidence: {
      objectPath: path, durationMs: 3_540_000, coveredDurationMs: 175_000,
    } });
    expect(recordingAssessment(sparse, []).recordingStatus).toBe("incomplete");
    expect(hasContinuousPacketEvidence(sparse)).toBe(false);
    expect(hasContinuousPacketEvidence(game())).toBe(true);
  });
  it("verifies a matching complete recording and tolerates frame/cluster boundaries", () => {
    expect(recordingAssessment(game({ expectedRecordingDurationMs: 180_000 }), [event(178_000)]).recordingStatus).toBe("verified");
  });
  it("maps offset and removed halftime gaps just like reels, without retiming events", () => {
    const source = game({ expectedRecordingDurationMs: null, videoOffsetMs: 5000, videoHalf2StartMs: 190_000, videoHalftimeGapMs: 60_000 });
    expect(eventFilmTime(240_000, source)).toBe(175_000);
    expect(recordingAssessment(source, [event(240_000)]).recordingStatus).toBe("verified");
  });
  it("ignores negative stat adjustments as duration targets", () => {
    expect(recordingAssessment(game({ expectedRecordingDurationMs: 175_000 }), [event(3_500_000, -1)]).recordingStatus).toBe("verified");
  });
  it("only compares genuine reel-eligible events, including missed shots", () => {
    expect(assessRecordingEvents(game({ expectedRecordingDurationMs: 175_000 }), [
      { ...event(3_500_000), statField: "notAReelStat" },
    ]).recordingStatus).toBe("verified");
    expect(assessRecordingEvents(game({ expectedRecordingDurationMs: 175_000 }), [
      { ...event(3_500_000), statField: "ftAttempted" },
    ]).recordingStatus).toBe("incomplete");
  });
  it("keeps stats-only recovery visibly uncertain", () => {
    expect(recordingAssessment(game({ videoObjectPath: null }), []).recordingStatus).toBe("uncertain");
    expect(recordingAssessment(game({ videoObjectPath: null, expectedRecordingDurationMs: 0 }), []).recordingStatus).toBe("uncertain");
  });
  it("does not mark intentional stats-only games as broken", () => {
    expect(recordingAssessment(game({ videoObjectPath: null, expectedRecordingDurationMs: null }), []).recordingStatus).toBe("none");
  });
  it("stays uncertain if no expected timeline exists for comparison", () => {
    expect(recordingAssessment(game({ expectedRecordingDurationMs: null }), []).recordingStatus).toBe("uncertain");
  });
});
