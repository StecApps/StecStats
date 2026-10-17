import { describe, expect, it, vi } from "vitest";
import { PENDING_VIDEO_UPLOAD_KEY, PENDING_VIDEO_UPLOADS_KEY } from "./backgroundUpload";
import { preparePendingRecording, readPendingQueue, removePendingEntry } from "./pendingVideoRecovery";

const pending = { gameId: 240, opponent: "Test opponent", sessionId: "test-recording", mimeType: "video/mp4", savedAt: 1 };
function storageFor(entries: Record<string, string>) {
  const data = new Map(Object.entries(entries));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: vi.fn((key: string) => { data.delete(key); }),
  };
}

describe("non-destructive recording recovery", () => {
  it.each([401, 403, 404, 429, 500, 503])("defers recovery on HTTP %s without touching chunks or markers", async status => {
    const storage = storageFor({ [PENDING_VIDEO_UPLOAD_KEY]: JSON.stringify(pending) });
    const [entry] = readPendingQueue(storage);
    const loadChunks = vi.fn();
    const loadGame = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status }));
    expect(await preparePendingRecording(entry, loadGame, loadChunks)).toEqual({ kind: "deferred" });
    expect(loadChunks).not.toHaveBeenCalled();
    expect(storage.removeItem).not.toHaveBeenCalled();
    expect(readPendingQueue(storage)).toEqual([pending]);
  });

  it("keeps recordings older than seven days in the recoverable queue", () => {
    expect(readPendingQueue(storageFor({
      [PENDING_VIDEO_UPLOADS_KEY]: JSON.stringify([pending]),
    }))).toEqual([pending]);
  });

  it("does not discard a legacy marker when reading or when another game completes", () => {
    const storage = storageFor({ [PENDING_VIDEO_UPLOAD_KEY]: JSON.stringify(pending) });
    readPendingQueue(storage);
    removePendingEntry(241, storage);
    expect(readPendingQueue(storage)).toEqual([pending]);
    removePendingEntry(240, storage);
    expect(readPendingQueue(storage)).toEqual([]);
  });

  it("preserves the marker if chunks are not available", async () => {
    const game = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 240, videoObjectPath: null }));
    expect(await preparePendingRecording(pending, game, async () => [])).toEqual({ kind: "deferred" });
  });

  it("reassembles pending footage with its MP4 content type", async () => {
    const game = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 240, videoObjectPath: null }));
    const result = await preparePendingRecording(pending, game, async () => [new Blob(["video-bytes"])]);
    expect(result.kind).toBe("ready");
    if (result.kind === "ready") {
      expect(result.blob.type).toBe("video/mp4");
      expect(await result.blob.text()).toBe("video-bytes");
    }
  });

  it("only reports already-attached footage for the exact saved game", async () => {
    const chunks = vi.fn();
    const game = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 240, videoObjectPath: "/objects/test" }));
    expect(await preparePendingRecording(pending, game, chunks)).toEqual({ kind: "attached" });
    expect(chunks).not.toHaveBeenCalled();
    game.mockResolvedValue(Response.json({ id: 241, videoObjectPath: "/objects/other" }));
    expect(await preparePendingRecording(pending, game, chunks)).toEqual({ kind: "deferred" });
  });
});
