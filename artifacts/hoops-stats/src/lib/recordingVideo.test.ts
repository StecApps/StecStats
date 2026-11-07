import { afterEach, describe, expect, it, vi } from "vitest";
import { selectRecordingParts, uploadRecordingParts } from "./recordingVideo";
import { uploadVideoBlob } from "./videoUpload";

vi.mock("./videoUpload", () => ({ uploadVideoBlob: vi.fn() }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.mocked(uploadVideoBlob).mockReset(); });

describe("recording part selection", () => {
  const first = new Blob(["first"], { type: "video/mp4" });
  const second = new Blob(["second"], { type: "video/mp4" });
  it("keeps the sole segment when saving a paused game", () => {
    expect(selectRecordingParts([first], null)).toEqual([first]);
  });
  it("keeps active footage without a previous pause", () => {
    expect(selectRecordingParts([], first)).toEqual([first]);
  });
  it("keeps resumed and split sessions in timeline order", () => {
    expect(selectRecordingParts([first], second)).toEqual([first, second]);
  });
  it("does not describe a zero-byte recording as captured video", () => {
    expect(selectRecordingParts([], new Blob())).toEqual([]);
  });
  it("uploads a sole paused segment without invoking a merge", async () => {
    vi.mocked(uploadVideoBlob).mockResolvedValue("/objects/paused");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await uploadRecordingParts([first])).toBe("/objects/paused");
    expect(uploadVideoBlob).toHaveBeenCalledWith(first, undefined, undefined);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("merges independent segments instead of concatenating their bytes", async () => {
    vi.mocked(uploadVideoBlob).mockResolvedValueOnce("/objects/first").mockResolvedValueOnce("/objects/second");
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ videoObjectPath: "/objects/merged" }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await uploadRecordingParts([first, second])).toBe("/objects/merged");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ segmentPaths: ["/objects/first", "/objects/second"] });
    expect(uploadVideoBlob).toHaveBeenCalledTimes(2);
  });
  it("fails explicitly on an empty recording", async () => {
    await expect(uploadRecordingParts([])).rejects.toThrow("not ready");
    expect(uploadVideoBlob).not.toHaveBeenCalled();
  });
  it("does not report completion after a failed merge", async () => {
    vi.mocked(uploadVideoBlob).mockResolvedValue("/objects/segment");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 503 })));
    await expect(uploadRecordingParts([first, second])).rejects.toThrow("Failed to merge");
  });
});
