import { PENDING_VIDEO_UPLOAD_KEY, PENDING_VIDEO_UPLOADS_KEY } from "./backgroundUpload";
import { getOrderedChunks } from "./recordingStore";

export type PendingEntry = {
  gameId: number; opponent: string; sessionId: string; mimeType: string | null; savedAt: number;
};

type RecoveryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

// Reading is non-destructive: a failed recovery must also retain legacy markers.
export function readPendingQueue(storage: RecoveryStorage = localStorage): PendingEntry[] {
  const results: PendingEntry[] = [];
  try {
    const entries = JSON.parse(storage.getItem(PENDING_VIDEO_UPLOADS_KEY) ?? "[]");
    if (Array.isArray(entries)) results.push(...entries);
  } catch { /* Keep unreadable storage intact for recovery. */ }
  try {
    const legacy = JSON.parse(storage.getItem(PENDING_VIDEO_UPLOAD_KEY) ?? "null");
    if (legacy?.gameId && !results.some(entry => entry.gameId === legacy.gameId)) results.push(legacy);
  } catch { /* Keep unreadable storage intact for recovery. */ }
  return results.filter(entry => entry && Number.isInteger(entry.gameId) && entry.gameId > 0 &&
    typeof entry.sessionId === "string" && entry.sessionId.length > 0);
}

// Call only after the server confirms this game's video attachment.
export function removePendingEntry(gameId: number, storage: RecoveryStorage = localStorage) {
  try {
    const entries = JSON.parse(storage.getItem(PENDING_VIDEO_UPLOADS_KEY) ?? "[]");
    if (Array.isArray(entries)) {
      const remaining = entries.filter(entry => entry?.gameId !== gameId);
      if (remaining.length) storage.setItem(PENDING_VIDEO_UPLOADS_KEY, JSON.stringify(remaining));
      else storage.removeItem(PENDING_VIDEO_UPLOADS_KEY);
    }
    const legacy = JSON.parse(storage.getItem(PENDING_VIDEO_UPLOAD_KEY) ?? "null");
    if (legacy?.gameId === gameId) storage.removeItem(PENDING_VIDEO_UPLOAD_KEY);
  } catch { /* Retaining a completed marker is safer than losing unfinished work. */ }
}

type PreparedRecording =
  | { kind: "deferred" }
  | { kind: "attached" }
  | { kind: "ready"; blob: Blob };

/** Never interpret an authentication failure, outage or missing chunks as permission to delete footage. */
export async function preparePendingRecording(
  pending: PendingEntry,
  loadGame: typeof fetch = fetch,
  loadChunks: typeof getOrderedChunks = getOrderedChunks,
): Promise<PreparedRecording> {
  const response = await loadGame(`/api/games/${pending.gameId}`);
  if (!response.ok) return { kind: "deferred" };
  const game = await response.json();
  if (game.id !== pending.gameId) return { kind: "deferred" };
  if (typeof game.videoObjectPath === "string" && game.videoObjectPath.length > 0) {
    return { kind: "attached" };
  }
  const chunks = await loadChunks(pending.sessionId);
  if (!chunks.length) return { kind: "deferred" };
  return { kind: "ready", blob: new Blob(chunks, { type: pending.mimeType || chunks[0].type || "video/webm" }) };
}
