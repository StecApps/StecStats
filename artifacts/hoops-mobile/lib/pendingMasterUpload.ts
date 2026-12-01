import AsyncStorage from '@react-native-async-storage/async-storage';
import { concatSegmentsWithTimeout } from './concatSegmentsWithTimeout';
import { uploadVideoFile } from './uploadVideoFile';
import { type GameEvent, type StatLine } from './saveGame';
import { deleteAttachedRecordings, readRecordingJournals } from './durableRecordings';
import { startGameReels } from './reelStart';
import { serializeGameEvents } from './serializeGameEvents';
import type { RecordingUploadContext } from './uploadVideoFile';

/** Durable marker for a recorded full-game master. Never remove before attach. */
export const PENDING_UPLOAD_KEY = 'stec:pending-mobile-upload';
// Foreground saving and recovery of the SAME game must not overlap. Different
// games can be saved while an earlier master is uploading.
const pendingMasterLeases = new Set<string>();
const activeRecordings = new Set<string>();
// A cancelled foreground transfer waits for the user's retry/exit decision.
// Automatic recovery must not finish and delete its source underneath that UI.
const foregroundRetryHolds = new Set<string>();
export function setPendingUploadRetryHeld(clientId: string, held: boolean): void {
  if (held) foregroundRetryHolds.add(clientId);
  else foregroundRetryHolds.delete(clientId);
}
export function setPendingRecordingActive(clientId: string, active: boolean): void {
  if (active) activeRecordings.add(clientId);
  else activeRecordings.delete(clientId);
}
let storageWrite: Promise<void> = Promise.resolve();

export function tryAcquirePendingMasterLease(clientId: string): boolean {
  if (pendingMasterLeases.has(clientId)) return false;
  pendingMasterLeases.add(clientId);
  return true;
}

export function releasePendingMasterLease(clientId: string): void {
  pendingMasterLeases.delete(clientId);
}

export interface PendingUpload {
  uris: string[];
  teamId: number;
  teamName: string;
  opponent: string;
  date: string;
  teamScore: number;
  opponentScore: number;
  stats: Record<number, StatLine>;
  events: GameEvent[];
  liveSessionCode?: string;
  expectedRecordingDurationMs?: number;
  /** Stable across relaunches so creating the game is idempotent. */
  clientId: string;
  /** Persisted as soon as metadata creation is acknowledged. */
  gameId?: number;
  /** Avoid uploading already-completed segments after an interrupted retry. */
  uploadedPaths?: string[];
  videoObjectPath?: string;
  savedAt: string;
  /** Active clips are durable but must not upload until End Game or relaunch. */
  capturing?: boolean;
  attached?: boolean;
  highlightAccepted?: boolean;
  lowlightAccepted?: boolean;
}

export interface PendingMasterUploadDeps {
  apiBase: string;
  getToken: () => Promise<string | null>;
  requestUploadUrl: (body: { name: string; size: number; contentType: string } & RecordingUploadContext) => Promise<{ uploadURL: string; objectPath: string }>;
  onProgress?: (percent: number) => void;
}

function validatePending(value: Partial<PendingUpload>): PendingUpload {
  if (!Array.isArray(value.uris) || !value.clientId || !value.teamId) {
    throw new Error('Pending master recording is invalid.');
  }
  return value as PendingUpload;
}

export async function loadPendingMasterUploads(): Promise<PendingUpload[]> {
  const raw = await AsyncStorage.getItem(PENDING_UPLOAD_KEY);
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  // Existing installations have a single object. Migrate it on the next write.
  return (Array.isArray(parsed) ? parsed : [parsed]).map((item) =>
    validatePending(item as Partial<PendingUpload>),
  );
}

function mutatePending(
  change: (items: PendingUpload[]) => PendingUpload[],
): Promise<void> {
  const next = storageWrite.then(async () => {
    const current = await loadPendingMasterUploads();
    const updated = change(current);
    if (updated.length) {
      await AsyncStorage.setItem(PENDING_UPLOAD_KEY, JSON.stringify(updated));
    } else {
      await AsyncStorage.removeItem(PENDING_UPLOAD_KEY);
    }
  });
  // Do not poison the next mutation if AsyncStorage rejects this one.
  storageWrite = next.catch(() => {});
  return next;
}

export async function enqueuePendingMasterUpload(pending: PendingUpload): Promise<void> {
  await mutatePending((items) => {
    const index = items.findIndex((item) => item.clientId === pending.clientId);
    if (index < 0) return [...items, pending];
    return items.map((item, i) => i === index ? { ...item, ...pending } : item);
  });
}

/** Native sidecars cover finalization while the JS runtime is suspended. */
export async function recoverRecordingJournals(): Promise<void> {
  const records = await readRecordingJournals(activeRecordings);
  await mutatePending((items) => {
    const merged = [...items];
    for (const record of records) {
      const index = merged.findIndex((item) => item.clientId === record.clientId);
      if (index < 0) merged.push({ ...record, capturing: false });
      else {
        const current = merged[index];
        const newest = record.savedAt > current.savedAt ? record : current;
        merged[index] = {
          ...newest, ...current,
          // Preserve newer stats but never lose durable server acknowledgements.
          stats: newest.stats, events: newest.events,
          teamScore: newest.teamScore, opponentScore: newest.opponentScore,
          uris: [...new Set([...current.uris, ...record.uris])],
          capturing: false,
        };
      }
    }
    return merged.map((item) => ({ ...item, capturing: false }));
  });
}

export async function appendPendingClip(pending: PendingUpload, uri: string): Promise<void> {
  await mutatePending((items) => {
    const current = items.find((item) => item.clientId === pending.clientId);
    const updated = {
      ...current, ...pending,
      uris: [...new Set([...(current?.uris ?? []), uri])],
    };
    return [...items.filter((item) => item.clientId !== pending.clientId), updated];
  });
}

export async function removePendingMasterUpload(clientId: string): Promise<void> {
  await mutatePending((items) => items.filter((item) => item.clientId !== clientId));
}

/** Persist a foreground transition without changing any other game's marker. */
export async function updatePendingMasterUpload(
  clientId: string,
  update: Partial<Pick<PendingUpload, 'gameId' | 'uploadedPaths' | 'videoObjectPath' | 'attached' | 'highlightAccepted' | 'lowlightAccepted' | 'capturing'>>,
): Promise<void> {
  await mutatePending((items) => items.map((item) =>
    item.clientId === clientId ? { ...item, ...update } : item,
  ));
}

function gamePayload(pending: PendingUpload, videoObjectPath?: string) {
  const stats = Object.entries(pending.stats).map(([playerId, line]) => ({
    playerId: Number(playerId),
    ...line,
  }));
  return {
    clientId: pending.clientId,
    teamId: pending.teamId,
    opponent: pending.opponent,
    date: pending.date,
    result: pending.teamScore > pending.opponentScore ? 'W' : 'L',
    teamScore: pending.teamScore,
    opponentScore: pending.opponentScore,
    stats,
    events: serializeGameEvents(pending.events),
    ...(pending.liveSessionCode ? { liveSessionCode: pending.liveSessionCode } : {}),
    ...(pending.expectedRecordingDurationMs != null
      ? { expectedRecordingDurationMs: pending.expectedRecordingDurationMs }
      : {}),
    ...(videoObjectPath ? { videoObjectPath } : {}),
  };
}

async function authenticatedFetch(deps: PendingMasterUploadDeps, url: string, init: RequestInit) {
  const token = await deps.getToken();
  if (!token) throw new Error('Sign in is required to upload this recording.');
  const res = await fetch(`${deps.apiBase}${url}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`Server error (${res.status})`);
  return res;
}

/**
 * Recovers a complete game master after offline end-game, relaunch, or a failed
 * upload. Every durable transition is written before the next network step.
 * The marker is removed only after PATCH has confirmed videoObjectPath attach.
 */
export async function syncPendingMasterUpload(
  initial: PendingUpload,
  deps: PendingMasterUploadDeps,
): Promise<{ gameId: number }> {
  let pending = initial;
  if (pending.capturing) throw new Error('Recording is still active.');

  // Creating metadata first makes the game visible in Filming and gives retries
  // a stable server row. POST is safely deduplicated by clientId.
  if (!pending.gameId) {
    const created = await authenticatedFetch(deps, '/api/games', {
      method: 'POST',
      body: JSON.stringify(gamePayload(pending)),
    });
    const game = await created.json() as { id: number };
    if (!game.id) throw new Error('Game metadata was not acknowledged by the server.');
    pending = { ...pending, gameId: game.id };
    await enqueuePendingMasterUpload(pending);
  }

  let uploadedPaths = pending.uploadedPaths ?? [];
  for (let index = uploadedPaths.length; !pending.attached && index < pending.uris.length; index++) {
    const path = await uploadVideoFile(
      pending.uris[index],
      deps.requestUploadUrl,
      (pct) => deps.onProgress?.(Math.round(((index + pct / 100) / pending.uris.length) * 90)),
      undefined,
      undefined,
      undefined,
      {
        clientId: pending.clientId,
        ...(pending.gameId ? { gameId: pending.gameId } : {}),
        ...(pending.liveSessionCode ? { liveSessionCode: pending.liveSessionCode } : {}),
      },
    );
    uploadedPaths = [...uploadedPaths, path];
    pending = { ...pending, uploadedPaths };
    await enqueuePendingMasterUpload(pending);
  }

  let videoObjectPath = pending.videoObjectPath;
  if (!videoObjectPath) {
    if (uploadedPaths.length === 0) throw new Error('No local recording was available to upload.');
    if (uploadedPaths.length === 1) {
      videoObjectPath = uploadedPaths[0];
    } else {
      const token = await deps.getToken();
      const merged = await concatSegmentsWithTimeout({
        apiBase: deps.apiBase,
        token,
        segmentPaths: uploadedPaths,
        clientId: pending.clientId,
        ...(pending.gameId ? { gameId: pending.gameId } : {}),
        ...(pending.liveSessionCode ? { liveSessionCode: pending.liveSessionCode } : {}),
        onRetry: () => {},
        onSaveWithoutVideo: () => {},
      });
      if (merged.timedOut) throw new Error('Video merge is still pending; the master remains saved on this device.');
      videoObjectPath = merged.videoObjectPath;
    }
    pending = { ...pending, videoObjectPath };
    await enqueuePendingMasterUpload(pending);
  }

  // This owner-scoped endpoint changes only the master attachment. Do not use
  // the full game PUT here: a relaunch must never rewrite completed stats.
  if (!pending.attached) {
    const attachResponse = await authenticatedFetch(deps, `/api/games/${pending.gameId}/video`, {
    method: 'PATCH',
    body: JSON.stringify({ videoObjectPath }),
  });
    if (attachResponse.status !== 200) {
      throw new Error(`Video attachment was not confirmed (HTTP ${attachResponse.status}).`);
    }
    pending = { ...pending, attached: true };
    await updatePendingMasterUpload(pending.clientId, { attached: true });
  }

  // The server endpoints coalesce already-processing jobs, so retries are safe.
  // Do this after attach; failure here never causes the local master to vanish.
  await requestPendingReels(pending, deps);
  await deleteAttachedRecordings(pending);
  await removePendingMasterUpload(pending.clientId);
  return { gameId: pending.gameId! };
}

export async function requestPendingReels(pending: PendingUpload, deps: PendingMasterUploadDeps): Promise<void> {
  if (!pending.gameId) throw new Error('Game ID is required before generating reels.');
  await startGameReels(pending.gameId, async (kind) => {
    const token = await deps.getToken();
    if (!token) throw new Error('Sign in to start reels.');
    return fetch(`${deps.apiBase}/api/games/${pending.gameId}/${kind}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: '{}',
    });
  }, { highlight: pending.highlightAccepted, lowlight: pending.lowlightAccepted }, async (kind) => {
    await updatePendingMasterUpload(pending.clientId, kind === 'highlight' ? { highlightAccepted: true } : { lowlightAccepted: true });
  });
}

/** Lease-aware entry point used exclusively by automatic recovery. */
export async function syncPendingMasterUploadIfAvailable(
  pending: PendingUpload,
  deps: PendingMasterUploadDeps,
): Promise<{ gameId: number } | null> {
  if (activeRecordings.has(pending.clientId) || foregroundRetryHolds.has(pending.clientId)) return null;
  if (!tryAcquirePendingMasterLease(pending.clientId)) return null;
  try {
    // A foreground save may have progressed or removed this game since the
    // worker took its snapshot. Never replay that stale snapshot.
    const current = (await loadPendingMasterUploads())
      .find((item) => item.clientId === pending.clientId);
    if (foregroundRetryHolds.has(pending.clientId)) return null;
    return current ? await syncPendingMasterUpload(current, deps) : null;
  } finally {
    releasePendingMasterLease(pending.clientId);
  }
}

export async function loadPendingMasterUpload(): Promise<PendingUpload | null> {
  return (await loadPendingMasterUploads())[0] ?? null;
}