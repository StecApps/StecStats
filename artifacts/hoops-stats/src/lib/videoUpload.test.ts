import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uploadVideoBlob, UPLOAD_IDLE_TIMEOUT_MS } from "./videoUpload";

class FakeXHR {
  static latest: FakeXHR;
  upload = { onprogress: null as any, onload: null as any };
  onload: any;
  onerror: any;
  ontimeout: any;
  onabort: any;
  timeout = 0;
  status = 200;
  abort = vi.fn(() => this.onabort?.());
  constructor() { FakeXHR.latest = this; }
  open() {}
  setRequestHeader() {}
  send() {}
  progress(loaded: number) {
    this.upload.onprogress?.({ loaded, total: 100, lengthComputable: true });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("XMLHttpRequest", FakeXHR);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ uploadURL: "https://storage.invalid/upload", objectPath: "/objects/test" }),
  }));
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function start(signal?: AbortSignal) {
  const pending = uploadVideoBlob(new Blob(["video"]), undefined, signal);
  // Allow URL acquisition to settle before driving the simulated transfer.
  await vi.advanceTimersByTimeAsync(0);
  return { pending, xhr: FakeXHR.latest };
}

describe("full-game upload timeout", () => {
  it("allows a progressing transfer to run longer than ten minutes", async () => {
    const { pending, xhr } = await start();
    for (let minute = 1; minute <= 15; minute++) {
      await vi.advanceTimersByTimeAsync(60_000);
      xhr.progress(minute);
    }
    expect(xhr.timeout).toBe(0);
    expect(xhr.abort).not.toHaveBeenCalled();
    xhr.onload();
    await expect(pending).resolves.toBe("/objects/test");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops a stalled transfer and preserves the stall error", async () => {
    const { pending, xhr } = await start();
    const rejected = expect(pending).rejects.toThrow("Upload stalled");
    await vi.advanceTimersByTimeAsync(UPLOAD_IDLE_TIMEOUT_MS);
    await rejected;
    expect(xhr.abort).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not reset the idle deadline for duplicate byte counts", async () => {
    const { pending, xhr } = await start();
    const rejected = expect(pending).rejects.toThrow("Upload stalled");
    xhr.progress(10);
    await vi.advanceTimersByTimeAsync(UPLOAD_IDLE_TIMEOUT_MS - 1);
    xhr.progress(10);
    await vi.advanceTimersByTimeAsync(1);
    await rejected;
  });

  it("cancels immediately and clears the inactivity timer", async () => {
    const controller = new AbortController();
    const { pending, xhr } = await start(controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow("Upload cancelled");
    expect(xhr.abort).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cleans up after storage rejects the upload", async () => {
    const { pending, xhr } = await start();
    xhr.status = 403;
    xhr.onload();
    await expect(pending).rejects.toThrow("Upload failed (403)");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects network failures without leaving a timer", async () => {
    const { pending, xhr } = await start();
    xhr.onerror();
    await expect(pending).rejects.toThrow("Network error");
    expect(vi.getTimerCount()).toBe(0);
  });
});
