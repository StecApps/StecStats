import { describe, expect, it, vi } from "vitest";
import { PENDING_VIDEO_UPLOAD_KEY, PENDING_VIDEO_UPLOADS_KEY } from "./backgroundUpload";
import { pendingRecordingSessions, preparePendingRecording, queuePendingRecording, readPendingQueue, removePendingEntry } from "./pendingVideoRecovery";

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
  it("retains expected capture duration through reload and attached-upload replay", async () => {
    const storage = storageFor({});
    queuePendingRecording({ ...pending, expectedRecordingDurationMs: 3_540_000 }, storage);
    const [recovered] = readPendingQueue(storage);
    const load = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      id: pending.gameId, videoObjectPath: "/objects/uploaded.webm", recordingStatus: "uncertain",
    })));
    expect(await preparePendingRecording(recovered, load)).toEqual({ kind: "attached" });
    expect(recovered.expectedRecordingDurationMs).toBe(3_540_000);
    expect(readPendingQueue(storage)).toHaveLength(1);
  });
  it("queues every paused/split session and preserves other games", () => {
    const storage = storageFor({});
    queuePendingRecording(pending, storage);
    const next = { ...pending, gameId: 241, sessions: [
      { sessionId: "half-one", mimeType: "video/mp4" },
      { sessionId: "half-two", mimeType: "video/mp4" },
    ] };
    queuePendingRecording(next, storage);
    expect(readPendingQueue(storage)).toEqual([pending, next]);
    removePendingEntry(241, storage);
    expect(readPendingQueue(storage)).toEqual([pending]);
  });

  it("never silently replaces a corrupt queue or swallows a full-storage error", () => {
    const storage = storageFor({ [PENDING_VIDEO_UPLOADS_KEY]: "corrupt" });
    expect(() => queuePendingRecording(pending, storage)).toThrow();
    expect(storage.getItem(PENDING_VIDEO_UPLOADS_KEY)).toBe("corrupt");
    const fullStorage = storageFor({});
    fullStorage.setItem = () => { throw new Error("Storage full"); };
    expect(() => queuePendingRecording(pending, fullStorage)).toThrow("Storage full");
  });

  it("does not mistake an edited game's old video for confirmation of its new recording", async () => {
    const game = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 240, videoObjectPath: "/objects/old-film" }));
    const loadChunks = vi.fn(async () => [new Blob(["new-film"])]);
    const result = await preparePendingRecording({ ...pending, previousVideoObjectPath: "/objects/old-film" }, game, loadChunks);
    expect(result.kind).toBe("ready");
    expect(loadChunks).toHaveBeenCalledWith(pending.sessionId);
  });

  it("loads all segments after a reload without raw MP4 concatenation", async () => {
    const entry = { ...pending, sessions: [
      { sessionId: "first", mimeType: "video/mp4" },
      { sessionId: "second", mimeType: "video/mp4" },
    ] };
    const game = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 240, videoObjectPath: null }));
    const chunks = vi.fn(async (id: string) => [new Blob([id])]);
    const result = await preparePendingRecording(entry, game, chunks);
    expect(result.kind).toBe("ready");
    if (result.kind === "ready") {
      expect(await Promise.all(result.parts.map(part => part.text()))).toEqual(["first", "second"]);
      expect(result.parts.every(part => part.type === "video/mp4")).toBe(true);
    }
  });

  it("defers the whole video if any saved segment is missing", async () => {
    const entry = { ...pending, sessions: [
      { sessionId: "first", mimeType: "video/mp4" },
      { sessionId: "missing", mimeType: "video/mp4" },
    ] };
    const game = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 240, videoObjectPath: null }));
    expect(await preparePendingRecording(entry, game, async id => id === "first" ? [new Blob(["film"])] : []))
      .toEqual({ kind: "deferred" });
  });

  it("keeps old single-session markers compatible and deduplicates new session lists", () => {
    expect(pendingRecordingSessions(pending)).toEqual([pending]);
    const session = { sessionId: "first", mimeType: "video/mp4" };
    expect(pendingRecordingSessions({ ...pending, sessions: [session, session] })).toEqual([session]);
  });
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
