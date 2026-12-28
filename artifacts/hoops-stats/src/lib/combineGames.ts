import type { Game } from "@workspace/api-client-react";

export type CombinedGame = {
  gameId: number;
  status: "joining" | "ready" | "failed";
  progress: number;
  error: string | null;
  parts: Array<{ gameId: number; hasFilm: boolean; durationMs: number | null; teamScore: number; opponentScore: number }>;
};
export type FinalScore = { teamScore: number; opponentScore: number };

const DAY_MS = 24 * 60 * 60 * 1000;
const SUGGEST_FOR_MS = 14 * DAY_MS;
/** Two halves are saved close together. The same teams meeting again later in the day are not one game. */
const SAME_GAME_MS = 3 * 60 * 60 * 1000;

const sameName = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
export const savedAt = (game: Game) => new Date(game.createdAt).getTime();
export const inPlayingOrder = (games: Game[]) => [...games].sort((a, b) => savedAt(a) - savedAt(b) || a.id - b.id);

/** Remembered as a "not the same game" answer. */
export const suggestionKey = (games: Game[]) => games.map((g) => g.id).sort((a, b) => a - b).join("-");

/** The newest set of saved games that look like one game in pieces: same team, day and opponent, saved close together. */
export function suggestParts(games: Game[], combined: CombinedGame[], dismissed: string[], now = Date.now()): Game[] | null {
  const taken = new Set(combined.map((c) => c.gameId));
  const groups = new Map<string, Game[]>();
  for (const game of games) {
    if (now - savedAt(game) > SUGGEST_FOR_MS || !sameName(game.opponent)) continue;
    const key = [game.teamId, game.date.slice(0, 10), sameName(game.opponent)].join("|");
    groups.set(key, [...(groups.get(key) ?? []), game]);
  }
  const found: Game[][] = [];
  for (const group of groups.values()) {
    // Adding to a combined game means separating it first, so don't suggest it.
    if (group.length < 2 || group.some((g) => taken.has(g.id))) continue;
    const ordered = inPlayingOrder(group);
    const close = ordered.every((g, i) => i === 0 || savedAt(g) - savedAt(ordered[i - 1]) <= SAME_GAME_MS);
    if (close && ordered.length <= 4 && !dismissed.includes(suggestionKey(ordered))) found.push(ordered);
  }
  return found.sort((a, b) => savedAt(b[b.length - 1]) - savedAt(a[a.length - 1]))[0] ?? null;
}

/**
 * People save a second half either with just its own points or with the running
 * score. Offer both when they differ, so nobody has to do the sum.
 */
export function scoreChoices(ordered: Game[]): { added: FinalScore; last: FinalScore | null } {
  const added = ordered.reduce<FinalScore>((sum, g) => ({ teamScore: sum.teamScore + g.teamScore, opponentScore: sum.opponentScore + g.opponentScore }), { teamScore: 0, opponentScore: 0 });
  const final = ordered[ordered.length - 1];
  const running = !!final && ordered.every((g) => g.teamScore <= final.teamScore && g.opponentScore <= final.opponentScore);
  const differs = !!final && (final.teamScore !== added.teamScore || final.opponentScore !== added.opponentScore);
  return { added, last: running && differs ? { teamScore: final.teamScore, opponentScore: final.opponentScore } : null };
}

/** Why these can't be combined, in words for the person; null when they can. */
export function combineProblem(selected: Game[], combined: CombinedGame[]): string | null {
  if (selected.length < 2) return "Pick at least two recordings.";
  if (new Set(selected.map((g) => g.teamId)).size > 1) return "All the parts have to be on the same team.";
  if (selected.some((g) => combined.some((c) => c.gameId === g.id))) return "One of these is already a combined game. Separate it first, then combine all the parts together.";
  return null;
}

export function filmLength(ms: number | null | undefined): string | null {
  if (!ms || ms < 1000) return null;
  const minutes = Math.round(ms / 60_000);
  return minutes < 1 ? `${Math.round(ms / 1000)} sec` : `${minutes} min`;
}

async function send(url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, init);
  const body = await response.json().catch(() => ({})) as { error?: unknown };
  if (!response.ok) {
    // 4xx explain what to change; anything else is ours.
    throw new Error(response.status < 500 && typeof body.error === "string" ? body.error : "That didn't go through. Your recordings are safe. Try again in a minute.");
  }
  return body;
}
const post = (body?: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });

export const fetchCombines = async () => ((await send("/api/games/combines")) as { combines: CombinedGame[] }).combines;
export const requestCombine = (ordered: Game[], score: FinalScore) => {
  const [first, ...rest] = ordered.map((g) => g.id);
  return send("/api/games/merge", post({ primaryGameId: first, secondaryGameIds: rest, partOrder: [first, ...rest], ...score }));
};
export const requestSeparate = (gameId: number) => send(`/api/games/${gameId}/separate`, post());
export const requestRetryJoin = (gameId: number) => send(`/api/games/${gameId}/combine/retry`, post());
