/**
 * Offline queue utilities for the scorekeeper screen.
 *
 * Two concerns:
 *  1. **Draft autosave** — snapshot the in-progress game state to AsyncStorage
 *     so a crash or force-quit never loses stats.
 *  2. **Offline game queue** — when the network is gone at "End Game" time,
 *     serialise the completed game here and flush it automatically once the
 *     device comes back online.
 *
 * Connectivity is detected by a lightweight HEAD request to the API's
 * health endpoint — no native NetInfo module required.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { type StatLine, type GameEvent } from './saveGame';

// ── Storage keys ─────────────────────────────────────────────────────────────

export const SCOREKEEPER_DRAFT_KEY = 'stec:scorekeeper-draft';
export const OFFLINE_GAME_QUEUE_KEY = 'stec:offline-game-queue';

// ── Types ─────────────────────────────────────────────────────────────────────

/** In-progress game snapshot autosaved during a scoring session. */
export interface ScorekeeperDraft {
  teamId: number;
  teamName: string;
  opponent: string;
  date: string;
  stats: Record<number, StatLine>;
  events: GameEvent[];
  opponentScore: number;
  teamScoreAdj: number;
  half: 1 | 2;
  seconds: number;
  savedAt: string;
}

/** A completed game that couldn't reach the server — queued for sync. */
export interface QueuedGame {
  /** Client-generated UUID used for server-side idempotency. */
  clientId: string;
  teamId: number;
  opponent: string;
  date: string;
  result: 'W' | 'L';
  teamScore: number;
  opponentScore: number;
  stats: Array<{ playerId: number } & StatLine>;
  events: GameEvent[];
  /** Daily recording session to associate when this queued game syncs. */
  liveSessionCode?: string;
  expectedRecordingDurationMs?: number;
  queuedAt: string;
}

// ── Draft helpers ─────────────────────────────────────────────────────────────

export async function saveDraft(draft: ScorekeeperDraft): Promise<void> {
  try {
    await AsyncStorage.setItem(SCOREKEEPER_DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // Non-fatal — the in-memory state is still intact
  }
}

/**
 * Returns true when `value` is a plain object (not null, not an array).
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** All numeric fields present in a StatLine. */
const STAT_LINE_FIELDS = [
  'ftMade', 'ftAttempted',
  'twoMade', 'twoAttempted',
  'threeMade', 'threeAttempted',
  'assists', 'rebounds',
  'steals', 'turnovers', 'blocks',
] as const;

/**
 * Returns true when `value` is a well-formed StatLine: a plain object whose
 * every required numeric field is present and is a number.
 */
function isValidStatLine(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  return STAT_LINE_FIELDS.every((f) => typeof value[f] === 'number');
}

/**
 * Returns true when `value` is a well-formed GameEvent: a plain object with
 * playerId/delta/videoTimestampMs as numbers and statField as a string.
 */
function isValidEvent(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  return (
    typeof value.playerId         === 'number' &&
    typeof value.statField        === 'string' &&
    typeof value.delta            === 'number' &&
    typeof value.videoTimestampMs === 'number'
  );
}

/**
 * Validates the complete runtime shape of a parsed ScorekeeperDraft.
 *
 * A truncated or partially-written autosave can produce valid JSON that is
 * missing fields the scorekeeper assumes are present.  We validate every
 * field — including the contents of `stats` and `events` — so that accepting
 * a malformed draft cannot crash the next render.
 */
function isValidDraft(value: unknown): value is ScorekeeperDraft {
  if (!isPlainObject(value)) return false;
  const v = value as Record<string, unknown>;

  if (
    typeof v.teamId        !== 'number'  ||
    typeof v.teamName      !== 'string'  ||
    typeof v.opponent      !== 'string'  ||
    typeof v.date          !== 'string'  ||
    typeof v.opponentScore !== 'number'  ||
    typeof v.teamScoreAdj  !== 'number'  ||
    (v.half !== 1 && v.half !== 2)       ||
    typeof v.seconds       !== 'number'  ||
    typeof v.savedAt       !== 'string'
  ) {
    return false;
  }

  // stats must be a plain object whose every entry is a valid StatLine.
  if (!isPlainObject(v.stats)) return false;
  if (!Object.values(v.stats).every(isValidStatLine)) return false;

  // events must be an array whose every entry is a valid GameEvent.
  if (!Array.isArray(v.events)) return false;
  if (!v.events.every(isValidEvent)) return false;

  return true;
}

export async function loadDraft(): Promise<ScorekeeperDraft | null> {
  try {
    const raw = await AsyncStorage.getItem(SCOREKEEPER_DRAFT_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    // Validate the full contract — corrupt or truncated writes may produce
    // valid JSON that is missing fields the scorekeeper reads after restore.
    // Return null rather than a partial object so we never crash on reopen.
    if (!isValidDraft(parsed)) return null;
    return parsed;
  } catch {
    // JSON.parse threw (malformed / truncated write) — treat as no draft.
    return null;
  }
}

export async function clearDraft(): Promise<void> {
  try {
    await AsyncStorage.removeItem(SCOREKEEPER_DRAFT_KEY);
  } catch {
    // Non-fatal
  }
}

/**
 * Single source of truth for draft-recovery eligibility.
 *
 * Loads the autosaved draft and checks whether it belongs to the game
 * currently being opened (matched on teamId, opponent, and date — the same
 * three fields the scorekeeper embeds when it calls saveDraft).
 *
 * Returns the draft when it matches, so the caller can offer a "Resume?"
 * prompt without re-reading AsyncStorage.
 *
 * Side-effects:
 *  - If a draft exists but does NOT match (stale from a different game), it
 *    is deleted from AsyncStorage before returning null, so it never reappears.
 *  - If no draft exists, returns null immediately with no side-effects.
 *
 * Both scorekeeper.tsx and its unit tests call this helper so the matching
 * predicate is never duplicated.
 */
export async function resolveDraft(
  teamId: number,
  opponent: string,
  date: string,
): Promise<ScorekeeperDraft | null> {
  const draft = await loadDraft();
  if (!draft) return null;

  if (
    draft.teamId   !== teamId   ||
    draft.opponent !== opponent ||
    draft.date     !== date
  ) {
    // Stale draft from a different game — silently discard
    await clearDraft();
    return null;
  }

  return draft;
}

// ── Offline game queue helpers ────────────────────────────────────────────────

/**
 * Reads the offline game queue from AsyncStorage.
 *
 * THROWS on any failure:
 *  - AsyncStorage read error (I/O failure, quota exceeded, etc.)
 *  - Malformed / non-array JSON (corrupted storage)
 *
 * Callers that are writing (queueGame, removeQueuedGame) MUST use this so they
 * never silently overwrite a readable queue with fewer entries than it actually
 * contains.  Read-only callers (display, sync) should catch and handle failures
 * gracefully without masking the underlying problem.
 */
export async function loadQueuedGames(): Promise<QueuedGame[]> {
  // Propagate I/O errors — do NOT swallow them.
  const raw = await AsyncStorage.getItem(OFFLINE_GAME_QUEUE_KEY);
  if (!raw) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (parseError) {
    throw new Error(
      `Offline queue is corrupted (JSON parse failed): ${(parseError as Error).message}`,
    );
  }

  if (!Array.isArray(parsed)) {
    throw new Error(
      `Offline queue is corrupted: expected an array, got ${typeof parsed}`,
    );
  }

  return parsed as QueuedGame[];
}

/**
 * Persists a completed game to the offline queue.
 *
 * THROWS on any failure (read, parse, or write) — callers must catch and
 * tell the coach their data was NOT saved rather than silently proceeding.
 * A read/parse failure before the write means we refuse to overwrite the
 * existing queue with just the new entry and risk losing older games.
 */
export async function queueGame(game: QueuedGame): Promise<void> {
  // loadQueuedGames throws on I/O or parse errors — do not catch here.
  const existing = await loadQueuedGames();
  const updated = [...existing, game];
  await AsyncStorage.setItem(OFFLINE_GAME_QUEUE_KEY, JSON.stringify(updated));
}

export async function removeQueuedGame(clientId: string): Promise<void> {
  try {
    // loadQueuedGames throws on I/O or parse errors.  A failed remove is
    // non-fatal — the entry will stay in the queue and be re-synced next
    // time (the server deduplicates via clientGameId), so just log and bail.
    const existing = await loadQueuedGames();
    const updated = existing.filter((g) => g.clientId !== clientId);
    await AsyncStorage.setItem(OFFLINE_GAME_QUEUE_KEY, JSON.stringify(updated));
  } catch (err) {
    console.warn('[OfflineQueue] removeQueuedGame failed:', (err as Error).message);
  }
}

// ── Connectivity probe ────────────────────────────────────────────────────────

/**
 * Returns true if the API is reachable.
 * A lightweight GET to /api/healthz — any HTTP response means we're online;
 * a network-level error (TypeError) means we're offline.
 */
export async function checkConnectivity(apiBase: string): Promise<boolean> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const url = apiBase ? `${apiBase}/api/healthz` : '/api/healthz';
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('Connectivity probe timed out'));
      }, 4000);
    });
    // Race explicitly as well as passing AbortSignal. Some React Native fetch
    // implementations have failed to settle promptly after aborting a request.
    const res = await Promise.race([
      fetch(url, { method: 'GET', signal: controller.signal }),
      deadline,
    ]);
    return res.status < 600; // any HTTP response = network is up
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ── Client ID generator ───────────────────────────────────────────────────────

/** Generate a simple RFC-4122 v4 UUID without external dependencies. */
export function generateClientId(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}
