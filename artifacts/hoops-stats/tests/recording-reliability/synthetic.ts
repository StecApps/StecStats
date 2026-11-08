/**
 * Runs in the browser before React. Real canvas frames, real MediaRecorder,
 * real IndexedDB. Only getUserMedia and chunk delivery timing are substituted.
 */
export function installSyntheticCapture() {
  const state = {
    startedAt: performance.now(), frameStall: false, dataStall: false,
    emptyCount: 0, delayedCount: 0, stopCount: 0, starts: [] as number[],
    stops: [] as number[], recorders: [] as MediaRecorder[],
  };
  (window as any).__capture = state;
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 360;
  const ctx = canvas.getContext("2d")!;
  // Encode wall time as 16 black/white cells. FFmpeg decodes the cells after
  // upload/merge/reel generation, independently of all JS timing assertions.
  const draw = () => {
    if (state.frameStall) return;
    const ms = performance.now() - state.startedAt;
    const tick = Math.floor(ms / 100);
    ctx.fillStyle = `hsl(${Math.floor(ms / 1000) * 31 % 360},70%,35%)`;
    ctx.fillRect(0, 0, 640, 360);
    ctx.fillStyle = "white";
    ctx.font = "32px monospace";
    ctx.fillText(`SYNTHETIC ${(ms / 1000).toFixed(1)}s`, 30, 110);
    // Wide centered cells survive record.tsx's default 1.3x digital zoom.
    for (let bit = 0; bit < 16; bit++) {
      ctx.fillStyle = tick & (1 << bit) ? "white" : "black";
      ctx.fillRect(120 + bit * 25, 170, 25, 20);
    }
  };
  draw();
  setInterval(draw, 100);
  const nativeCapture = HTMLCanvasElement.prototype.captureStream;
  const stream = nativeCapture.call(canvas, 10);
  const audio = new AudioContext();
  const oscillator = audio.createOscillator();
  const destination = audio.createMediaStreamDestination();
  oscillator.connect(destination);
  oscillator.start();
  stream.addTrack(destination.stream.getAudioTracks()[0]);
  Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: async () => {
    await audio.resume();
    // Let the generated source/audio settle before the production page opens
    // its encoder. Module/JIT startup is not part of the capture under test.
    await new Promise(resolve => setTimeout(resolve, 750));
    return stream;
  } });
  Object.defineProperty(navigator.mediaDevices, "enumerateDevices", { value: async () => [] });

  const NativeRecorder = window.MediaRecorder;
  class SyntheticDeliveryRecorder extends NativeRecorder {
    static isTypeSupported(type: string) {
      // Force the MP4 branch used by Safari, but retain the native encoder.
      return !type.startsWith("video/webm") && NativeRecorder.isTypeSupported(type);
    }
    constructor(input: MediaStream, options?: MediaRecorderOptions) {
      super(input, options);
      state.recorders.push(this);
      // Intercept native events, not encoded bytes. Preserve order and dispatch
      // all held data BEFORE stop, matching the MediaRecorder event contract.
      let held: Blob[] = [];
      let forwarding = false;
      let nativeStop = false;
      const deliver = (blob: Blob) => {
        forwarding = true;
        this.dispatchEvent(new BlobEvent("dataavailable", { data: blob }));
        forwarding = false;
      };
      const flush = () => { for (const blob of held) deliver(blob); held = []; };
      this.addEventListener("dataavailable", event => {
        if (forwarding) return;
        event.stopImmediatePropagation();
        if (state.dataStall) {
          held.push(event.data);
          state.delayedCount++;
          deliver(new Blob([], { type: this.mimeType }));
          state.emptyCount++;
        } else {
          flush();
          deliver(event.data);
        }
      });
      this.addEventListener("stop", event => {
        if (nativeStop) return;
        event.stopImmediatePropagation();
        // Expose async finalization races without blocking the real encoder.
        setTimeout(() => {
          flush();
          nativeStop = true;
          this.dispatchEvent(new Event("stop"));
        }, 1800);
      });
    }
    start(timeslice?: number) { state.starts.push(performance.now()); super.start(timeslice); }
    stop() {
      state.stopCount++;
      state.stops.push(performance.now());
      super.stop();
    }
  }
  window.MediaRecorder = SyntheticDeliveryRecorder;
  // Video frame callback stall without changing the encoded stream: validates
  // the independent source-frame warning while data continues arriving.
  const requestFrame = HTMLVideoElement.prototype.requestVideoFrameCallback;
  HTMLVideoElement.prototype.requestVideoFrameCallback = function(callback) {
    return requestFrame.call(this, (now, metadata) => {
      if (!state.frameStall) callback(now, metadata);
    });
  };
}
