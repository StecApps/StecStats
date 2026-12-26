import type { GameEvent, StatLine } from './saveGame';

/**
 * Upload film: a parent plays back game film they already have and taps each
 * play. Nothing is detected automatically. Same buttons, names and rules as
 * the website's lib/filmTagging.ts (filmTagging.test.ts keeps the two in step),
 * so a game scored on either one comes out the same.
 */
export const MAX_FILM_BYTES = 4 * 1024 * 1024 * 1024;

export type TagKind = 'made' | 'miss' | 'other';
export interface TagButton { statField: keyof StatLine; label: string; kind: TagKind; points: number }

// Three columns: shots made, shots missed, everything else.
export const TAG_BUTTONS: TagButton[] = [
  { statField: 'twoMade', label: '2PT Made', kind: 'made', points: 2 },
  { statField: 'twoAttempted', label: '2PT Miss', kind: 'miss', points: 0 },
  { statField: 'rebounds', label: 'Rebound', kind: 'other', points: 0 },
  { statField: 'threeMade', label: '3PT Made', kind: 'made', points: 3 },
  { statField: 'threeAttempted', label: '3PT Miss', kind: 'miss', points: 0 },
  { statField: 'assists', label: 'Assist', kind: 'other', points: 0 },
  { statField: 'ftMade', label: 'FT Made', kind: 'made', points: 1 },
  { statField: 'ftAttempted', label: 'FT Miss', kind: 'miss', points: 0 },
  { statField: 'steals', label: 'Steal', kind: 'other', points: 0 },
  { statField: 'blocks', label: 'Block', kind: 'other', points: 0 },
  { statField: 'turnovers', label: 'Turnover', kind: 'other', points: 0 },
];

const BUTTONS = new Map<string, TagButton>(TAG_BUTTONS.map((button) => [button.statField, button]));
export const tagButtonFor = (statField: string) => BUTTONS.get(statField);

export interface FilmTag {
  id: string;
  playerId: number;
  statField: keyof StatLine;
  /** Position on the film, in ms. */
  videoTimestampMs: number;
}

const emptyLine = (): StatLine => ({
  ftMade: 0, ftAttempted: 0, twoMade: 0, twoAttempted: 0, threeMade: 0, threeAttempted: 0,
  assists: 0, rebounds: 0, steals: 0, turnovers: 0, blocks: 0,
});
const ATTEMPT_FOR_MADE: Partial<Record<keyof StatLine, keyof StatLine>> = {
  twoMade: 'twoAttempted', threeMade: 'threeAttempted', ftMade: 'ftAttempted',
};

/** A made shot is also an attempt; a miss is an attempt only. */
export function statsFromTags(tags: FilmTag[], playerIds: number[]): Record<number, StatLine> {
  const stats: Record<number, StatLine> = {};
  for (const id of playerIds) stats[id] = emptyLine();
  for (const tag of tags) {
    const line = (stats[tag.playerId] ??= emptyLine());
    line[tag.statField] += 1;
    const attempt = ATTEMPT_FOR_MADE[tag.statField];
    if (attempt) line[attempt] += 1;
  }
  return stats;
}

export function pointsFromTags(tags: FilmTag[], playerId?: number): number {
  return tags.reduce((sum, tag) => (
    playerId !== undefined && tag.playerId !== playerId ? sum : sum + (tagButtonFor(tag.statField)?.points ?? 0)
  ), 0);
}

export function eventsFromTags(tags: FilmTag[]): GameEvent[] {
  return [...tags]
    .sort((a, b) => a.videoTimestampMs - b.videoTimestampMs)
    .map((tag) => ({
      playerId: tag.playerId,
      statField: tag.statField,
      delta: 1,
      videoTimestampMs: Math.max(0, Math.round(tag.videoTimestampMs)),
    }));
}

export function formatFilmClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const ss = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export function filmSizeLabel(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}

// ── Game date: film is often from days or weeks ago ──────────────────────────

const pad = (n: number) => String(n).padStart(2, '0');
export const isoFromDate = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

export function shiftIsoDate(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return isoFromDate(new Date(y, m - 1, d + days));
}

export function dateFieldFromIso(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${m}/${d}/${y}`;
}

/** Reads 12/6/2026, 12-06-26 and the like. Null when it isn't a real past day. */
export function isoFromDateField(text: string, today = new Date()): string | null {
  const match = text.trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
  if (!match) return null;
  const month = Number(match[1]);
  const day = Number(match[2]);
  const year = match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  if (year < 2000 || isoFromDate(date) > isoFromDate(today)) return null;
  return isoFromDate(date);
}
