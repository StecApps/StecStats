import { describe, expect, it } from "vitest";
import {
  chooseLiveFilmSource,
  eventsForFilmTimeline,
  recordingAssessment,
  assessRecordingEvents,
  hasContinuousPacketEvidence,
  eventFilmTime,
  RECORDING_FINALIZATION_TOLERANCE_MS,
  type RecordingGame,
} from "../recordingIntegrity";

const path = "/objects/original.webm";
const game = (overrides: Partial<RecordingGame> = {}): RecordingGame => ({
  videoObjectPath: path,
  expectedRecordingDurationMs: 3_540_000,
  videoPacketEvidence: { objectPath: path, durationMs: 175_000, coveredDurationMs: 175_000 },
  ...overrides,
});
const event = (ms: number, delta = 1) => ({ videoTimestampMs: ms, statField: "twoMade", delta });

describe("saved recording integrity", () => {
  it("prefers only a verified local Live master and otherwise selects Daily", () => {
    expect(chooseLiveFilmSource({
      localObjectPath: "/local.mp4",
      dailyObjectPath: "/daily.mp4",
      localRecordingStatus: "verified",
    })).toEqual({ kind: "local", objectPath: "/local.mp4" });
    for (const status of ["incomplete", "uncertain", "missing"]) {
      expect(chooseLiveFilmSource({
        localObjectPath: "/local.mp4",
        dailyObjectPath: "/daily.mp4",
        localRecordingStatus: status,
      })).toEqual({ kind: "daily", objectPath: "/daily.mp4" });
    }
    expect(chooseLiveFilmSource({
      localObjectPath: "/local.mp4",
      dailyObjectPath: null,
      localRecordingStatus: "incomplete",
    })).toBeNull();
  });

  it("uses the selected film timeline across paused local segments", () => {
    const events = [
      { videoTimestampMs: 25_000, dailyVideoTimestampMs: 25_000, statField: "twoMade" },
      // Local time excludes the pause; Daily's continuous film includes it.
      { videoTimestampMs: 75_000, dailyVideoTimestampMs: 195_000, statField: "threeMade" },
    ];
    expect(eventsForFilmTimeline(events, false).map(event => event.videoTimestampMs))
      .toEqual([25_000, 75_000]);
    expect(eventsForFilmTimeline(events, true).map(event => event.videoTimestampMs))
      .toEqual([25_000, 195_000]);
  });

  it("keeps legacy Daily-only game timestamps unchanged without alternate timestamps", () => {
    const legacyDailyEvents = [{ videoTimestampMs: 72_000, statField: "twoMade" }];
    expect(eventsForFilmTimeline(legacyDailyEvents, true)).toEqual(legacyDailyEvents);
  });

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
    expect(recordingAssessment(game({ expectedRecordingDurationMs: 175_800 }), [event(175_500)]).recordingStatus).toBe("verified");
  });
  it("does not verify a one-hour recording missing its final minute", () => {
    const truncated = game({
      expectedRecordingDurationMs: 3_600_000,
      videoPacketEvidence: { objectPath: path, durationMs: 3_540_000, coveredDurationMs: 3_540_000 },
    });
    expect(recordingAssessment(truncated, []).recordingStatus).toBe("incomplete");
    // The last eligible play also catches the loss without capture metadata.
    expect(recordingAssessment({ ...truncated, expectedRecordingDurationMs: null }, [event(3_600_000)]).recordingStatus).toBe("incomplete");
  });
  it("does not verify a one-hour timeline with a missing internal minute", () => {
    const gapped = game({
      expectedRecordingDurationMs: 3_600_000,
      videoPacketEvidence: { objectPath: path, durationMs: 3_600_000, coveredDurationMs: 3_540_000 },
    });
    expect(recordingAssessment(gapped, []).recordingStatus).toBe("incomplete");
    expect(hasContinuousPacketEvidence(gapped)).toBe(false);
  });
  it.each([60_000, 3_600_000, 7_200_000])("keeps the finalization allowance fixed at %i ms of capture", durationMs => {
    const margin = RECORDING_FINALIZATION_TOLERANCE_MS;
    const edge = game({
      expectedRecordingDurationMs: durationMs,
      videoPacketEvidence: { objectPath: path, durationMs: durationMs - margin, coveredDurationMs: durationMs - margin },
    });
    expect(recordingAssessment(edge, []).recordingStatus).toBe("verified");
    const beyond = { ...edge, expectedRecordingDurationMs: durationMs + 1 };
    expect(recordingAssessment(beyond, []).recordingStatus).toBe("incomplete");

    const gapEdge = game({
      expectedRecordingDurationMs: durationMs,
      videoPacketEvidence: { objectPath: path, durationMs, coveredDurationMs: durationMs - margin },
    });
    expect(recordingAssessment(gapEdge, []).recordingStatus).toBe("verified");
    expect(hasContinuousPacketEvidence(gapEdge)).toBe(true);
    const gapBeyond = { ...gapEdge, videoPacketEvidence: {
      objectPath: path, durationMs, coveredDurationMs: durationMs - margin - 1,
    } };
    expect(recordingAssessment(gapBeyond, []).recordingStatus).toBe("incomplete");
    expect(hasContinuousPacketEvidence(gapBeyond)).toBe(false);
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
