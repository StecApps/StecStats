import AsyncStorage from '@react-native-async-storage/async-storage';
import { recordingDirectory } from './durableRecordings';
import { enqueuePendingMasterUpload, loadPendingMasterUploads } from './pendingMasterUpload';
import { queueGame } from './offlineQueue';
import { eventsFromTags, statsFromTags, type FilmTag } from './filmTagging';

export const FILM_DRAFT_KEY = 'stec:film-tag-draft';
const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** Left free after copying, so the phone itself keeps working. */
const SPARE_BYTES = 300 * 1024 * 1024;

export interface PickedFilm {
  uri: string;
  size: number;
  mov: boolean;
  filmedAt: number | null;
  /** WebM or MKV: browser recordings have no length or skip index, so Android can only play them from the start. */
  webRecording?: boolean;
}

export class FilmSpaceError extends Error {
  constructor(public neededBytes: number) { super('Not enough free space for this film.'); this.name = 'FilmSpaceError'; }
}

const legacyFs = () => require('expo-file-system/legacy') as typeof import('expo-file-system/legacy');

/**
 * Opens Android's own file picker and reads the film where it already is, so a
 * 3 GB game starts playing right away and isn't copied for someone on Free.
 * Android remembers the permission, so a saved draft can reopen the same film.
 */
export async function pickFilm(): Promise<PickedFilm | null> {
  const { File } = require('expo-file-system') as typeof import('expo-file-system');
  let picked;
  try {
    picked = await File.pickFileAsync(undefined, 'video/*');
  } catch (error: any) {
    if (error?.code === 'ERR_PICKER_CANCELLED' || /cancel/i.test(String(error?.message))) return null;
    throw error;
  }
  const file = Array.isArray(picked) ? picked[0] : picked;
  return file ? describeFilm(file.uri) : null;
}

export function describeFilm(uri: string): PickedFilm | null {
  const { File } = require('expo-file-system') as typeof import('expo-file-system');
  try {
    const file = new File(uri);
    if (!file.exists) return null;
    const modified = Number(file.modificationTime);
    return {
      uri,
      size: file.size ?? 0,
      mov: file.type === 'video/quicktime' || /\.mov$/i.test(decodeURIComponent(uri)),
      filmedAt: Number.isFinite(modified) && modified > 0 ? modified : null,
      webRecording: /^video\/(webm|x-matroska|matroska)$/i.test(file.type ?? '') || /\.(webm|mkv)$/i.test(decodeURIComponent(uri)),
    };
  } catch {
    return null;
  }
}

// ── Draft: an hour of tapping must survive a call, a crash or a dead battery ──

export interface FilmDraft {
  version: 1;
  userId: string;
  savedAt: number;
  clientId: string;
  film: PickedFilm;
  durationMs: number;
  positionMs: number;
  teamId: number;
  teamName: string;
  opponent: string;
  date: string;
  playerIds: number[];
  tags: FilmTag[];
}

let draftWrites: Promise<void> = Promise.resolve();
function writeDraft(run: () => Promise<void>): Promise<void> {
  // One at a time and in order, so an older save can't land over a newer one.
  draftWrites = draftWrites.then(run).catch((error) => console.warn('[UploadFilm] Draft not saved:', error));
  return draftWrites;
}

export function saveFilmDraft(draft: Omit<FilmDraft, 'version' | 'savedAt'>): Promise<void> {
  const value = JSON.stringify({ ...draft, version: 1, savedAt: Date.now() });
  return writeDraft(() => AsyncStorage.setItem(FILM_DRAFT_KEY, value));
}

export async function readFilmDraft(userId: string, now = Date.now()): Promise<FilmDraft | null> {
  try {
    const draft = JSON.parse((await AsyncStorage.getItem(FILM_DRAFT_KEY)) ?? 'null') as FilmDraft | null;
    if (draft?.version !== 1 || draft.userId !== userId || !Array.isArray(draft.tags) || draft.tags.length === 0) return null;
    return now - draft.savedAt > DRAFT_MAX_AGE_MS ? null : draft;
  } catch {
    return null;
  }
}

export const clearFilmDraft = () => writeDraft(() => AsyncStorage.removeItem(FILM_DRAFT_KEY));

// ── Saving ───────────────────────────────────────────────────────────────────

/** Remove copies that never made it into the upload queue. */
export async function removeUnusedFilmCopies(): Promise<void> {
  try {
    const fs = legacyFs();
    const directory = await recordingDirectory();
    const waiting = new Set((await loadPendingMasterUploads()).flatMap((item) => item.uris));
    for (const name of await fs.readDirectoryAsync(directory)) {
      if (/^film-[\w-]+\.(mp4|mov)(\.partial)?$/.test(name) && !waiting.has(`${directory}${name}`)) {
        await fs.deleteAsync(`${directory}${name}`, { idempotent: true });
      }
    }
  } catch (error) {
    console.warn('[UploadFilm] Could not tidy unused copies:', error);
  }
}

async function checkSpace(film: PickedFilm): Promise<void> {
  const free = await legacyFs().getFreeDiskStorageAsync().catch(() => Number.POSITIVE_INFINITY);
  if (free < film.size + SPARE_BYTES) throw new FilmSpaceError(film.size + SPARE_BYTES - free);
}

/** The upload runs from our own copy: it must outlive the picker's permission and the original. */
export async function copyFilm(film: PickedFilm, clientId: string): Promise<string> {
  const fs = legacyFs();
  await checkSpace(film);
  const target = `${await recordingDirectory()}film-${clientId}.${film.mov ? 'mov' : 'mp4'}`;
  const partial = `${target}.partial`;
  await fs.deleteAsync(partial, { idempotent: true });
  try {
    await fs.copyAsync({ from: film.uri, to: partial });
    const copied = await fs.getInfoAsync(partial);
    if (!copied.exists || !copied.size || (film.size > 0 && copied.size !== film.size)) {
      throw new Error('The film was not copied in full.');
    }
    await fs.moveAsync({ from: partial, to: target });
    return target;
  } catch (error) {
    await fs.deleteAsync(partial, { idempotent: true }).catch(() => {});
    throw error;
  }
}

export interface FilmGame {
  clientId: string;
  film: PickedFilm;
  durationMs: number;
  teamId: number;
  teamName: string;
  opponent: string;
  date: string;
  teamScore: number;
  opponentScore: number;
  playerIds: number[];
  tags: FilmTag[];
}

export interface SavedFilmGame {
  /** Missing when there was no signal: the phone sends the game later. */
  gameId?: number;
  film: 'uploading' | 'not-kept' | 'failed';
  filmError?: unknown;
}

function isNoSignal(error: any): boolean {
  return error instanceof TypeError || /network|failed to fetch/i.test(String(error?.message ?? ''));
}

/**
 * A full phone is caught before anything is sent (FilmSpaceError), because a
 * film can't be added to a game that is already saved. The taps stay in the
 * draft, so the parent can make room and save both, or save the stats alone.
 *
 * Then stats first: they are safe on the server (or queued) before the film is
 * touched, so a failed copy never costs an hour of tapping.
 * The film then joins the same queue as recorded games. It is one file, so it
 * skips the step that joins a recording's pieces together.
 */
export async function saveFilmGame(
  game: FilmGame,
  withFilm: boolean,
  createGame: (data: object) => Promise<{ id: number }>,
): Promise<SavedFilmGame> {
  if (withFilm) await checkSpace(game.film);
  const stats = statsFromTags(game.tags, game.playerIds);
  const events = eventsFromTags(game.tags);
  const details = {
    clientId: game.clientId,
    teamId: game.teamId,
    opponent: game.opponent,
    date: game.date,
    result: game.teamScore > game.opponentScore ? 'W' as const : 'L' as const,
    teamScore: game.teamScore,
    opponentScore: game.opponentScore,
    stats: Object.entries(stats).map(([playerId, line]) => ({ playerId: Number(playerId), ...line })),
    events,
    ...(withFilm && game.durationMs > 0 ? { expectedRecordingDurationMs: Math.round(game.durationMs) } : {}),
  };

  let gameId: number | undefined;
  try {
    gameId = (await createGame(details)).id;
  } catch (error) {
    if (!isNoSignal(error)) throw error;
    // The clientId makes sending it again safe even if this one did arrive.
    if (!withFilm) await queueGame({ ...details, queuedAt: new Date().toISOString() });
  }
  if (!withFilm) return { gameId, film: 'not-kept' };

  try {
    const uri = await copyFilm(game.film, game.clientId);
    await enqueuePendingMasterUpload({
      uris: [uri],
      teamId: game.teamId, teamName: game.teamName, opponent: game.opponent, date: game.date,
      teamScore: game.teamScore, opponentScore: game.opponentScore,
      stats, events,
      clientId: game.clientId,
      ...(gameId ? { gameId } : {}),
      ...(game.durationMs > 0 ? { expectedRecordingDurationMs: Math.round(game.durationMs) } : {}),
      savedAt: new Date().toISOString(),
      capturing: false,
    });
    return { gameId, film: 'uploading' };
  } catch (filmError) {
    if (!gameId) await queueGame({ ...details, queuedAt: new Date().toISOString() });
    return { gameId, film: 'failed', filmError };
  }
}
