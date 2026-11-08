import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasRecordingChunkStalled,
  RECORDING_CHUNK_STALL_THRESHOLD_MS,
  watchRecordingCapture,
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

class RecorderStub extends EventTarget {
  state: RecordingState = "recording";
  chunk(size = 1) {
    const event = new Event("dataavailable");
    Object.defineProperty(event, "data", { value: new Blob([new Uint8Array(size)]) });
    this.dispatchEvent(event);
  }
  stop() {
    this.state = "inactive";
    this.dispatchEvent(new Event("stop"));
  }
}

describe("watchRecordingCapture", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("warns once when the recorder says recording but no data arrives", () => {
    const recorder = new RecorderStub();
    const onStall = vi.fn();
    watchRecordingCapture(recorder as unknown as MediaRecorder, () => null, onStall);
    vi.advanceTimersByTime(30_000);
    expect(onStall).toHaveBeenCalledExactlyOnceWith("media-data");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not treat empty chunks as captured media", () => {
    const recorder = new RecorderStub();
    const onStall = vi.fn();
    watchRecordingCapture(recorder as unknown as MediaRecorder, () => null, onStall);
    for (let second = 0; second < 15; second++) {
      recorder.chunk(0);
      vi.advanceTimersByTime(1000);
    }
    expect(onStall).toHaveBeenCalledExactlyOnceWith("media-data");
  });

  it("warns about a frozen camera even while media chunks keep arriving", () => {
    const recorder = new RecorderStub();
    const video = { currentTime: 0 } as HTMLVideoElement;
    const onStall = vi.fn();
    watchRecordingCapture(recorder as unknown as MediaRecorder, () => video, onStall);
    for (let second = 0; second < 16; second++) {
      recorder.chunk();
      vi.advanceTimersByTime(1000);
    }
    expect(onStall).toHaveBeenCalledExactlyOnceWith("camera-frames");
  });

  it("keeps watching without warnings when camera time and media chunks advance", () => {
    const recorder = new RecorderStub();
    const video = { currentTime: 0 } as HTMLVideoElement;
    const onStall = vi.fn();
    const dispose = watchRecordingCapture(recorder as unknown as MediaRecorder, () => video, onStall);
    for (let second = 0; second < 60; second++) {
      video.currentTime++;
      recorder.chunk();
      vi.advanceTimersByTime(1000);
    }
    expect(onStall).not.toHaveBeenCalled();
    dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("uses new-frame callbacks when supported and cancels them on stop", () => {
    const recorder = new RecorderStub();
    let callback: (() => void) | undefined;
    const video = {
      currentTime: 0,
      requestVideoFrameCallback: vi.fn((next: () => void) => { callback = next; return 1; }),
      cancelVideoFrameCallback: vi.fn(),
    };
    const onStall = vi.fn();
    watchRecordingCapture(recorder as unknown as MediaRecorder, () => video as unknown as HTMLVideoElement, onStall);
    vi.advanceTimersByTime(1000);
    for (let second = 0; second < 30; second++) {
      callback?.();
      recorder.chunk();
      vi.advanceTimersByTime(1000);
    }
    recorder.stop();
    expect(onStall).not.toHaveBeenCalled();
    expect(video.cancelVideoFrameCallback).toHaveBeenCalledWith(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not warn after intentional stop or pause-by-segment-stop", () => {
    const recorder = new RecorderStub();
    const onStall = vi.fn();
    watchRecordingCapture(recorder as unknown as MediaRecorder, () => null, onStall);
    recorder.stop();
    vi.advanceTimersByTime(60_000);
    expect(onStall).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
