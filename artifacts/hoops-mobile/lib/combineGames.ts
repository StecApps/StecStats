import { ApiError, customFetch, type Game } from '@workspace/api-client-react';

// Same rules as the website (hoops-stats/src/lib/combineGames.ts).
export type CombinedGame = {
  gameId: number;
  status: 'joining' | 'ready' | 'failed';
  progress: number;
  error: string | null;
  parts: { gameId: number; hasFilm: boolean; durationMs: number | null; teamScore: number; opponentScore: number }[];
};
export type FinalScore = { teamScore: number; opponentScore: number };

const DAY_MS = 24 * 60 * 60 * 1000;
const SUGGEST_FOR_MS = 14 * DAY_MS;
const SAME_GAME_MS = 3 * 60 * 60 * 1000;

const sameName = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
const savedAt = (game: Game) => new Date(game.createdAt).getTime();
export const inPlayingOrder = (games: Game[]) => [...games].sort((a, b) => savedAt(a) - savedAt(b) || a.id - b.id);
export const suggestionKey = (games: Game[]) => games.map((g) => g.id).sort((a, b) => a - b).join('-');

/** The newest saved games that look like one game in pieces: same team, day and opponent, saved close together. */
export function suggestParts(games: Game[], combined: CombinedGame[], dismissed: string[], now = Date.now()): Game[] | null {
  const taken = new Set(combined.map((c) => c.gameId));
  const groups = new Map<string, Game[]>();
  for (const game of games) {
    if (now - savedAt(game) > SUGGEST_FOR_MS || !sameName(game.opponent)) continue;
    const key = [game.teamId, game.date.slice(0, 10), sameName(game.opponent)].join('|');
    groups.set(key, [...(groups.get(key) ?? []), game]);
  }
  const found = [...groups.values()].map(inPlayingOrder).filter((g) =>
    g.length >= 2 && g.length <= 4 && !g.some((x) => taken.has(x.id)) && !dismissed.includes(suggestionKey(g))
    && g.every((x, i) => i === 0 || savedAt(x) - savedAt(g[i - 1]) <= SAME_GAME_MS));
  return found.sort((a, b) => savedAt(b[b.length - 1]) - savedAt(a[a.length - 1]))[0] ?? null;
}

/** A second half is saved with its own points or with the running score. Offer both when they differ. */
export function scoreChoices(ordered: Game[]): { added: FinalScore; last: FinalScore | null } {
  const added = ordered.reduce<FinalScore>((sum, g) => ({ teamScore: sum.teamScore + g.teamScore, opponentScore: sum.opponentScore + g.opponentScore }), { teamScore: 0, opponentScore: 0 });
  const final = ordered[ordered.length - 1];
  const running = !!final && ordered.every((g) => g.teamScore <= final.teamScore && g.opponentScore <= final.opponentScore);
  const differs = !!final && (final.teamScore !== added.teamScore || final.opponentScore !== added.opponentScore);
  return { added, last: running && differs ? { teamScore: final.teamScore, opponentScore: final.opponentScore } : null };
}

export const fetchCombines = async () => (await customFetch<{ combines: CombinedGame[] }>('/api/games/combines')).combines;
const post = (url: string, body: unknown = {}) => customFetch<unknown>(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
export const requestCombine = (ordered: Game[], score: FinalScore) => {
  const [first, ...rest] = ordered.map((g) => g.id);
  return post('/api/games/merge', { primaryGameId: first, secondaryGameIds: rest, partOrder: [first, ...rest], ...score });
};
export const requestSeparate = (gameId: number) => post(`/api/games/${gameId}/separate`);
export const requestRetryJoin = (gameId: number) => post(`/api/games/${gameId}/combine/retry`);

/** 4xx answers say what to change; anything else is ours. */
export function combineErrorText(error: unknown): string {
  if (error instanceof ApiError && error.status < 500) {
    const message = (error.data as { error?: unknown } | null)?.error;
    if (typeof message === 'string') return message;
  }
  return "That didn't go through. Your recordings are safe. Try again in a minute.";
}
