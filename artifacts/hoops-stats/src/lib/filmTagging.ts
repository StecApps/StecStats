import { uploadVideoBlob } from "./videoUpload";

/**
 * Upload-and-tag: a parent picks game film they already have (phone video,
 * a camcorder file, film the team shared), plays it back, and taps stats as
 * they happen. Each tap is stored with its position on the film, so the
 * server cuts clips and reels from the uploaded file exactly as it does for
 * a live recording.
 */

export const MAX_FILM_BYTES = 4 * 1024 * 1024 * 1024;
export const FILM_DRAFT_KEY = "stec:film-tag-draft";
const FILM_DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export type TagKind = "made" | "miss" | "other";

export interface TagButton {
  /** Event statField sent to the server (same names the live scorer uses). */
  statField: string;
  label: string;
  kind: TagKind;
  points: number;
}

// Order is the on-screen grid order (3 columns): shot types down the left,
// misses in the middle, the rest on the right.
export const TAG_BUTTONS: TagButton[] = [
  { statField: "twoMade", label: "2PT Made", kind: "made", points: 2 },
  { statField: "twoAttempted", label: "2PT Miss", kind: "miss", points: 0 },
  { statField: "rebounds", label: "Rebound", kind: "other", points: 0 },
  { statField: "threeMade", label: "3PT Made", kind: "made", points: 3 },
  { statField: "threeAttempted", label: "3PT Miss", kind: "miss", points: 0 },
  { statField: "assists", label: "Assist", kind: "other", points: 0 },
  { statField: "ftMade", label: "FT Made", kind: "made", points: 1 },
  { statField: "ftAttempted", label: "FT Miss", kind: "miss", points: 0 },
  { statField: "steals", label: "Steal", kind: "other", points: 0 },
  { statField: "blocks", label: "Block", kind: "other", points: 0 },
  { statField: "turnovers", label: "Turnover", kind: "other", points: 0 },
];

const BUTTON_BY_FIELD = new Map(TAG_BUTTONS.map(b => [b.statField, b]));

export function tagButtonFor(statField: string): TagButton | undefined {
  return BUTTON_BY_FIELD.get(statField);
}

export interface FilmTag {
  id: string;
  playerId: number;
  statField: string;
  /** Position on the uploaded film, in ms. */
  videoTimestampMs: number;
}

export interface FilmStatLine {
  playerId: number;
  ftMade: number; ftAttempted: number;
  twoMade: number; twoAttempted: number;
  threeMade: number; threeAttempted: number;
  assists: number; rebounds: number; steals: number;
  turnovers: number; blocks: number;
  goals: number; shots: number; shotsOffTarget: number;
  saves: number; yellowCards: number; redCards: number;
}

function emptyLine(playerId: number): FilmStatLine {
  return {
    playerId,
    ftMade: 0, ftAttempted: 0, twoMade: 0, twoAttempted: 0, threeMade: 0, threeAttempted: 0,
    assists: 0, rebounds: 0, steals: 0, turnovers: 0, blocks: 0,
    goals: 0, shots: 0, shotsOffTarget: 0, saves: 0, yellowCards: 0, redCards: 0,
  };
}

const ATTEMPT_FOR_MADE: Record<string, keyof FilmStatLine> = {
  twoMade: "twoAttempted",
  threeMade: "threeAttempted",
  ftMade: "ftAttempted",
};

/**
 * Box score for each player, derived from the tags alone. A made shot also
 * counts as an attempt; a miss tag is an attempt only (matches the live scorer).
 */
export function statLinesFromTags(tags: FilmTag[], playerIds: number[]): FilmStatLine[] {
  const lines = new Map<number, FilmStatLine>();
  for (const id of playerIds) lines.set(id, emptyLine(id));
  for (const tag of tags) {
    const line = lines.get(tag.playerId) ?? emptyLine(tag.playerId);
    lines.set(tag.playerId, line);
    const counts = line as unknown as Record<string, number>;
    const field = tag.statField;
    if (!(field in counts) || field === "playerId") continue;
    counts[field] += 1;
    const attempt = ATTEMPT_FOR_MADE[field];
    if (attempt) counts[attempt] += 1;
  }
  return [...lines.values()];
}

export function pointsFromTags(tags: FilmTag[], playerId?: number): number {
  return tags.reduce((sum, tag) => {
    if (playerId !== undefined && tag.playerId !== playerId) return sum;
    return sum + (tagButtonFor(tag.statField)?.points ?? 0);
  }, 0);
}

/** Events in the shape the games API takes, in film order. */
export function eventsFromTags(tags: FilmTag[]) {
  return [...tags]
    .sort((a, b) => a.videoTimestampMs - b.videoTimestampMs)
    .map(tag => ({
      playerId: tag.playerId,
      statField: tag.statField,
      delta: 1,
      videoTimestampMs: Math.max(0, Math.round(tag.videoTimestampMs)),
    }));
}

/** The clip the server will cut around a tag (seconds before and after). */
export function clipWindowMs(statField: string, timestampMs: number): { startMs: number; endMs: number } {
  const isFreeThrow = statField === "ftMade" || statField === "ftAttempted";
  const beforeMs = isFreeThrow ? 3000 : 9000;
  const afterMs = isFreeThrow ? 1000 : 2000;
  return { startMs: Math.max(0, timestampMs - beforeMs), endMs: timestampMs + afterMs };
}

export function formatFilmClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export function filmSizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}

// ── Draft: an hour of tagging must survive a refresh or a closed tab ─────────

export interface FilmTagDraft {
  version: 1;
  savedAt: number;
  fileName: string;
  fileSize: number;
  teamId: string;
  opponent: string;
  date: string;
  playerIds: number[];
  tags: FilmTag[];
}

export function saveFilmDraft(draft: Omit<FilmTagDraft, "version" | "savedAt">, storage: Storage = localStorage): void {
  try {
    storage.setItem(FILM_DRAFT_KEY, JSON.stringify({ ...draft, version: 1, savedAt: Date.now() }));
  } catch {
    // Storage full or blocked: tagging still works, it just won't survive a refresh.
  }
}

export function readFilmDraft(storage: Storage = localStorage, now = Date.now()): FilmTagDraft | null {
  try {
    const raw = storage.getItem(FILM_DRAFT_KEY);
    if (!raw) return null;
    const draft = JSON.parse(raw) as FilmTagDraft;
    if (draft?.version !== 1 || !Array.isArray(draft.tags)) return null;
    if (now - draft.savedAt > FILM_DRAFT_MAX_AGE_MS) {
      storage.removeItem(FILM_DRAFT_KEY);
      return null;
    }
    return draft;
  } catch {
    return null;
  }
}

export function clearFilmDraft(storage: Storage = localStorage): void {
  try { storage.removeItem(FILM_DRAFT_KEY); } catch { /* ignore */ }
}

export function draftMatchesFile(draft: FilmTagDraft | null, file: { name: string; size: number }): boolean {
  return !!draft && draft.fileName === file.name && draft.fileSize === file.size && draft.tags.length > 0;
}

/** False when the computer refuses the file itself, whatever its format. */
export async function canReadFilm(film: Blob): Promise<boolean> {
  try {
    return (await film.slice(0, 1024).arrayBuffer()).byteLength > 0;
  } catch {
    return false;
  }
}

// ── Early upload: Pro film starts uploading while the parent tags ───────────

type UploadFn = typeof uploadVideoBlob;

/**
 * Starts the film upload as soon as tagging begins, so by the time the parent
 * saves, most of the file is already up. Handed to backgroundUpload at save
 * time: the first attempt reuses the running transfer; a retry after a
 * failure or cancel starts a fresh one.
 */
export class EarlyFilmUpload {
  progress = 0;
  private promise: Promise<string> | null = null;
  private failed = false;
  private controller: AbortController | null = null;
  private listeners = new Set<() => void>();

  constructor(private readonly file: Blob, private readonly upload: UploadFn = uploadVideoBlob) {}

  get started(): boolean {
    return this.promise !== null;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit() {
    this.listeners.forEach(listener => listener());
  }

  start(): void {
    if (this.promise) return;
    this.controller = new AbortController();
    this.failed = false;
    this.promise = this.upload(this.file, pct => { this.progress = pct; this.emit(); }, this.controller.signal);
    this.promise.then(
      () => { this.progress = 100; this.emit(); },
      () => { this.failed = true; this.emit(); },
    );
  }

  cancel(): void {
    this.controller?.abort();
  }

  /** backgroundUpload's doUpload. */
  readonly doUpload = async (onProgress: (pct: number) => void, signal: AbortSignal): Promise<string> => {
    if (this.promise && !this.failed) {
      const running = this.promise;
      onProgress(this.progress);
      const unsubscribe = this.subscribe(() => onProgress(this.progress));
      const onAbort = () => this.cancel();
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        return await running;
      } finally {
        unsubscribe();
        signal.removeEventListener("abort", onAbort);
      }
    }
    return this.upload(this.file, onProgress, signal);
  };
}
