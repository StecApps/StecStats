import { PENDING_VIDEO_UPLOAD_KEY, PENDING_VIDEO_UPLOADS_KEY } from "./backgroundUpload";
import { getOrderedChunks } from "./recordingStore";
import type { RecordingSession } from "./recordingVideo";

export type PendingEntry = {
  gameId: number; opponent: string; sessionId: string; mimeType: string | null; savedAt: number;
  sessions?: RecordingSession[];
  previousVideoObjectPath?: string | null;
  expectedRecordingDurationMs?: number;
};

type RecoveryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function pendingRecordingSessions(pending: PendingEntry): RecordingSession[] {
  const sessions = pending.sessions?.length ? pending.sessions : [pending];
  return sessions.filter((session, index) =>
    sessions.findIndex(other => other.sessionId === session.sessionId) === index,
  );
}

/** Failure is explicit: never navigate away assuming an unwritten retry marker exists. */
export function queuePendingRecording(pending: PendingEntry, storage: RecoveryStorage = localStorage) {
  const entries = JSON.parse(storage.getItem(PENDING_VIDEO_UPLOADS_KEY) ?? "[]");
  if (!Array.isArray(entries)) throw new Error("The recording recovery queue is unreadable");
  storage.setItem(PENDING_VIDEO_UPLOADS_KEY, JSON.stringify([
    ...entries.filter(entry => entry?.gameId !== pending.gameId), pending,
  ]));
}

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
  | { kind: "ready"; blob: Blob; parts: Blob[] };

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
  if (typeof game.videoObjectPath === "string" && game.videoObjectPath.length > 0 &&
      game.videoObjectPath !== pending.previousVideoObjectPath) {
    return { kind: "attached" };
  }
  const parts: Blob[] = [];
  for (const session of pendingRecordingSessions(pending)) {
    const chunks = await loadChunks(session.sessionId);
    if (!chunks.length || !chunks.some(chunk => chunk.size > 0)) return { kind: "deferred" };
    parts.push(new Blob(chunks, { type: session.mimeType || chunks[0].type || "video/webm" }));
  }
  // Keep blob for legacy single-session consumers; multi-session upload uses parts.
  return { kind: "ready", blob: parts[0], parts };
}
