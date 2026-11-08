export const RECORDING_CHUNK_STALL_THRESHOLD_MS = 15_000;

export function hasRecordingChunkStalled(
  nowMs: number,
  lastChunkAtMs: number,
  thresholdMs = RECORDING_CHUNK_STALL_THRESHOLD_MS,
): boolean {
  return nowMs - lastChunkAtMs >= thresholdMs;
}

export type RecordingCaptureStall = "media-data" | "camera-frames";

/**
 * A recorder's state and a wall-clock timer do not prove media is arriving.
 * This only warns; delayed Safari chunk delivery must never cause us to stop
 * the recorder or discard the footage that is still being captured.
 */
export function watchRecordingCapture(
  recorder: MediaRecorder,
  getCameraVideo: () => HTMLVideoElement | null,
  onStall: (reason: RecordingCaptureStall) => void,
): () => void {
  let lastChunkAt = performance.now();
  let lastCameraFrameAt = lastChunkAt;
  let observedVideo: HTMLVideoElement | null = null;
  let lastCameraTime = 0;
  let frameCallbackId: number | null = null;
  let disposed = false;

  const observeFrame = () => {
    if (disposed || !observedVideo) return;
    lastCameraFrameAt = performance.now();
    frameCallbackId = observedVideo.requestVideoFrameCallback(observeFrame);
  };

  const onData = (event: BlobEvent) => {
    if (event.data.size > 0) lastChunkAt = performance.now();
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearInterval(interval);
    if (frameCallbackId != null) observedVideo?.cancelVideoFrameCallback(frameCallbackId);
    recorder.removeEventListener("dataavailable", onData);
    recorder.removeEventListener("stop", dispose);
  };

  const interval = setInterval(() => {
    if (recorder.state === "inactive") {
      dispose();
      return;
    }
    const now = performance.now();
    const video = getCameraVideo();
    if (video !== observedVideo) {
      if (frameCallbackId != null) observedVideo?.cancelVideoFrameCallback(frameCallbackId);
      observedVideo = video;
      frameCallbackId = null;
      lastCameraTime = video?.currentTime ?? 0;
      lastCameraFrameAt = now;
      if (video && typeof video.requestVideoFrameCallback === "function") {
        frameCallbackId = video.requestVideoFrameCallback(observeFrame);
      }
    } else if (video && frameCallbackId == null && video.currentTime !== lastCameraTime) {
      // Older browsers cannot report individual frames; advancing media time
      // is the best available liveness signal, not proof of saved video.
      lastCameraTime = video.currentTime;
      lastCameraFrameAt = now;
    }

    const reason = hasRecordingChunkStalled(now, lastChunkAt)
      ? "media-data"
      : video && hasRecordingChunkStalled(now, lastCameraFrameAt)
        ? "camera-frames"
        : null;
    if (reason) {
      dispose();
      onStall(reason);
    }
  }, 1000);

  recorder.addEventListener("dataavailable", onData);
  recorder.addEventListener("stop", dispose);
  return dispose;
}
