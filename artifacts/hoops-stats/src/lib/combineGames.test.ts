import type { Game } from "@workspace/api-client-react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { combineProblem, filmLength, requestCombine, scoreChoices, suggestionKey, suggestParts, type CombinedGame } from "./combineGames";

const NOW = Date.UTC(2026, 10, 1, 23);
const saved = (id: number, minutes: number, extra: Partial<Game> = {}) => ({
  id, teamId: 1, teamName: "Northside", opponent: "East Ridge", date: "2026-11-01", result: "W", teamScore: 0, opponentScore: 0,
  createdAt: new Date(Date.UTC(2026, 10, 1, 20, minutes)).toISOString(), ...extra,
}) as Game;
const combinedOf = (gameId: number) => ({ gameId, status: "ready", progress: 100, error: null, parts: [] }) as CombinedGame;
const ids = (games: Game[] | null) => games?.map((g) => g.id) ?? null;

describe("spotting one game saved in parts", () => {
  it("finds two halves saved close together, first half first", () => {
    expect(ids(suggestParts([saved(12, 54), saved(11, 1, { opponent: "east ridge " })], [], [], NOW))).toEqual([11, 12]);
  });
  it.each([
    ["another opponent", { opponent: "Lakeview" }],
    ["another team", { teamId: 2 }],
    ["another day", { date: "2026-10-31" }],
    ["a rematch much later that day", { createdAt: new Date(Date.UTC(2026, 10, 1, 13)).toISOString() }],
  ])("leaves out %s", (_name, extra) => {
    expect(suggestParts([saved(11, 1), saved(12, 54, extra as Partial<Game>)], [], [], NOW)).toBeNull();
  });
  it("stays quiet about old games, combined games and pairs already answered", () => {
    const pair = [saved(11, 1), saved(12, 54)];
    expect(suggestParts(pair, [], [], NOW + 30 * 24 * 3600_000)).toBeNull();
    expect(suggestParts(pair, [combinedOf(11)], [], NOW)).toBeNull();
    expect(suggestParts(pair, [], [suggestionKey(pair)], NOW)).toBeNull();
  });
});

describe("final score", () => {
  it("offers the running score when the last part has one", () => {
    expect(scoreChoices([saved(1, 0, { teamScore: 20, opponentScore: 18 }), saved(2, 40, { teamScore: 37, opponentScore: 30 })]))
      .toEqual({ added: { teamScore: 57, opponentScore: 48 }, last: { teamScore: 37, opponentScore: 30 } });
  });
  it("offers only the sum when there is nothing to choose", () => {
    expect(scoreChoices([saved(1, 0), saved(2, 40, { teamScore: 57, opponentScore: 48 })]).last).toBeNull();
    expect(scoreChoices([saved(1, 0, { teamScore: 20, opponentScore: 18 }), saved(2, 40, { teamScore: 15, opponentScore: 12 })]).last).toBeNull();
  });
});

describe("combining", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("says what to change before anything is sent", () => {
    expect(combineProblem([saved(1, 0)], [])).toMatch("at least two");
    expect(combineProblem([saved(1, 0), saved(2, 1, { teamId: 9 })], [])).toMatch("same team");
    expect(combineProblem([saved(1, 0), saved(2, 1)], [combinedOf(2)])).toMatch("Separate it first");
    expect(combineProblem([saved(1, 0), saved(2, 1)], [])).toBeNull();
  });
  it("sends the parts in playing order with the chosen score", async () => {
    const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await requestCombine([saved(7, 0), saved(5, 40)], { teamScore: 57, opponentScore: 48 });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/games/merge");
    expect(JSON.parse(String(init.body))).toEqual({ primaryGameId: 7, secondaryGameIds: [5], partOrder: [7, 5], teamScore: 57, opponentScore: 48 });
  });
  it("shows the server's reason, and never its internal errors", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Already part of another game." }), { status: 409 })));
    await expect(requestCombine([saved(1, 0), saved(2, 1)], { teamScore: 1, opponentScore: 0 })).rejects.toThrow("Already part of another game.");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "column x does not exist" }), { status: 500 })));
    await expect(requestCombine([saved(1, 0), saved(2, 1)], { teamScore: 1, opponentScore: 0 })).rejects.toThrow("Your recordings are safe");
  });
  it("reads film lengths the way people say them", () => {
    expect([filmLength(2_910_655), filmLength(41_000), filmLength(0), filmLength(null)]).toEqual(["49 min", "1 min", null, null]);
    expect(filmLength(20_000)).toBe("20 sec");
  });
});
