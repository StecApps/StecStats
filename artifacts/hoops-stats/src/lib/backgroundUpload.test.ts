import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backgroundUpload, waitForUploadConnection } from "./backgroundUpload";

beforeEach(() => {
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("navigator", { onLine: true });
  vi.useFakeTimers();
});
afterEach(() => {
  backgroundUpload.dismiss();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("upload connectivity", () => {
  it("keeps an incomplete recording result visible after upload success", async () => {
    await backgroundUpload.start(42, "Opponent", async () => "/objects/video", async () => ({
      recordingStatus: "incomplete", recordingMessage: "Only 175 seconds were captured",
    }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(backgroundUpload.getSnapshot()).toMatchObject({ status: "done", recordingStatus: "incomplete", recordingMessage: "Only 175 seconds were captured" });
  });
  it("does not equate successful legacy attachment with verified coverage", async () => {
    await backgroundUpload.start(42, "Opponent", async () => "/objects/video", async () => {});
    await vi.advanceTimersByTimeAsync(10_000);
    expect(backgroundUpload.getSnapshot()).toMatchObject({ status: "done", recordingStatus: "uncertain" });
  });
  it("waits offline and resumes automatically on the online event", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    let resumed = false;
    const waiting = waitForUploadConnection(new AbortController().signal).then(() => { resumed = true; });
    await Promise.resolve();
    expect(resumed).toBe(false);
    window.dispatchEvent(new Event("online"));
    await waiting;
    expect(resumed).toBe(true);
  });
  it("can cancel an offline wait without uploading", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    const controller = new AbortController();
    const waiting = waitForUploadConnection(controller.signal);
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
  });
  it("does not acknowledge completion until attachment and queueing succeed", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    const upload = vi.fn().mockResolvedValue("/objects/game.mp4");
    const attach = vi.fn().mockRejectedValue(new Error("queue unavailable"));
    const finished = backgroundUpload.start(42, "Opponent", upload, attach);
    expect(backgroundUpload.getSnapshot()?.status).toBe("waiting");
    expect(upload).not.toHaveBeenCalled();
    vi.stubGlobal("navigator", { onLine: true });
    window.dispatchEvent(new Event("online"));
    await finished;
    expect(attach).toHaveBeenCalledWith("/objects/game.mp4");
    expect(backgroundUpload.getSnapshot()?.status).toBe("failed");
    attach.mockResolvedValue(undefined);
    await backgroundUpload.start(42, "Opponent", upload, attach);
    expect(backgroundUpload.getSnapshot()?.status).toBe("done");
  });
});
