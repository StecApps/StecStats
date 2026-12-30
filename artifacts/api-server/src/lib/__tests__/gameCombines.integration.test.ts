import { execFileSync } from "node:child_process";
import { copyFileSync, createReadStream, createWriteStream, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray } from "drizzle-orm";

// Film storage is a temp folder; the database, ffmpeg and every query are real.
const { dir, queued, uploads, removals } = vi.hoisted(() => ({ dir: { path: "" }, queued: [] as number[], uploads: { fail: 0 }, removals: { fail: 0 } }));
const local = (objectPath: string) => path.join(dir.path, objectPath.replaceAll("/", "_"));
vi.mock("../objectStorage", () => {
  class ObjectNotFoundError extends Error {}
  class ObjectStorageService {
    normalizeObjectEntityPath(p: string) { return p; }
    async getObjectEntityFile(p: string) {
      if (!existsSync(local(p))) throw new ObjectNotFoundError();
      return {
        getMetadata: async () => [{ size: statSync(local(p)).size, contentType: "video/mp4" }],
        createReadStream: (range?: { start?: number; end?: number }) => createReadStream(local(p), range),
      };
    }
    async uploadReadableStreamAsObjectEntity(source: NodeJS.ReadableStream, ownerId: number) {
      if (uploads.fail > 0) { uploads.fail--; throw new Error("socket hang up"); }
      const p = `/objects/uploads/${ownerId}/joined-${Math.random().toString(36).slice(2)}`;
      await pipeline(source, createWriteStream(local(p)));
      return p;
    }
    async deleteObjectEntity(p: string) { rmSync(local(p), { force: true }); }
    async deleteObjectEntityPrefix(prefix: string) {
      if (removals.fail > 0) { removals.fail--; throw new Error("socket hang up"); }
      const start = path.basename(local(prefix));
      for (const f of readdirSync(dir.path)) if (f.startsWith(start)) rmSync(path.join(dir.path, f));
    }
    async wrapObjectEntity(p: string, _ownerId: number, head: Buffer, tail: Buffer) { writeFileSync(local(p), Buffer.concat([head, readFileSync(local(p)), tail])); }
    async checkObjectEntityExists(p: string) { return existsSync(local(p)); }
    async uploadLocalFileToObjectPath(from: string, p: string) { copyFileSync(from, local(p)); }
  }
  return { ObjectStorageService, ObjectNotFoundError };
});
vi.mock("../autoGameReels", () => ({ queueUploadedGameReels: async (id: number) => { queued.push(id); } }));
vi.mock("../videoDuration", async (original) => ({ ...(await original<object>()), scheduleVideoDurationProbe: () => {} }));

import { db, gameCombinePartsTable, gameCombinesTable, gameEventsTable, gamesTable, playerGameStatsTable, playersTable, retainedGameFilmsTable, teamsTable, usersTable } from "@workspace/db";
import { adoptLegacyMerge, LATE_PLAYS, refilePlays, retimePlays } from "../gameCombineLegacy";
import { applyGameCombineSchema, attachFilmToCombinedPart, combineGames, CombineError, indexJoinedFilms, listCombinedGames, removeLeftoverPieces, restartBrokenReels, retryJoin, runJoinWorkerOnce, separateGame } from "../gameCombines";
import { makeHlsChunkGcsPath, makeHlsSentinelGcsPath } from "../highlightGenerator";
import { eventFilmTime } from "../recordingIntegrity";

let ownerId = 0, teamId = 0, playerId = 0;
const film = (name: string) => `/objects/uploads/${ownerId}/${name}`;
const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);

type Play = [field: string, ms: number];
async function saveGame(input: { film?: string; seconds?: number; plays?: Play[]; score?: [number, number]; minutesLater?: number }) {
  const [game] = await db.insert(gamesTable).values({
    teamId, ownerId, opponent: "Test Rival", date: "2026-11-01", result: "W",
    teamScore: input.score?.[0] ?? 0, opponentScore: input.score?.[1] ?? 0,
    videoObjectPath: input.film ? film(input.film) : null,
    ...(input.film && input.seconds ? {
      videoDurationMs: input.seconds * 1000,
      videoPacketEvidence: { objectPath: film(input.film), durationMs: input.seconds * 1000, coveredDurationMs: input.seconds * 1000 },
    } : {}),
    createdAt: new Date(Date.UTC(2026, 10, 1, 15, input.minutesLater ?? 0)),
  }).returning();
  const plays = input.plays ?? [];
  const count = (f: string) => plays.filter(([field]) => field === f).length;
  await db.insert(playerGameStatsTable).values({ gameId: game.id, playerId, rebounds: count("rebounds"), turnovers: count("turnovers"), twoMade: count("twoMade"), twoAttempted: count("twoMade") });
  if (plays.length) await db.insert(gameEventsTable).values(plays.map(([statField, videoTimestampMs]) => ({ gameId: game.id, playerId, statField, delta: 1, videoTimestampMs })));
  return game.id;
}
const game = async (id: number) => (await db.query.gamesTable.findFirst({ where: eq(gamesTable.id, id) }))!;
const plays = async (id: number) => (await db.select().from(gameEventsTable).where(eq(gameEventsTable.gameId, id)).orderBy(asc(gameEventsTable.videoTimestampMs)));
const stats = async (id: number) => (await db.query.playerGameStatsTable.findFirst({ where: eq(playerGameStatsTable.gameId, id) }))!;
/** When each play is in the film that the game plays now; null = no footage of it. */
async function filmTimes(id: number) {
  const row = await game(id);
  return (await plays(id)).map((e) => { const t = eventFilmTime(e.videoTimestampMs, row); return t >= 0 ? `${e.statField}@${t}` : `${e.statField}@none`; });
}
function colourAt(objectPath: string, seconds: number) {
  const [r, , b] = execFileSync("ffmpeg", ["-v", "error", "-ss", String(seconds), "-i", local(objectPath), "-frames:v", "1", "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
  return r > 150 ? "red" : b > 150 ? "blue" : "other";
}

beforeAll(async () => {
  dir.path = mkdtempSync(path.join(os.tmpdir(), "combine-"));
  await applyGameCombineSchema();
  await applyGameCombineSchema(); // every server start runs it again
  const tag = `combine-${Date.now()}`;
  [{ id: ownerId }] = await db.insert(usersTable).values({ clerkUserId: tag, email: `${tag}@example.com` }).returning({ id: usersTable.id });
  [{ id: teamId }] = await db.insert(teamsTable).values({ name: tag, sport: "basketball", ownerId }).returning({ id: teamsTable.id });
  [{ id: playerId }] = await db.insert(playersTable).values({ name: "Jordan Lee", ownerId }).returning({ id: playersTable.id });
  for (const [name, colour, seconds] of [["red", "red", 6], ["blue", "blue", 4]] as const) {
    ffmpeg("-f", "lavfi", "-i", `color=${colour}:s=320x180:r=30:d=${seconds}`, "-c:v", "libx264", "-preset", "ultrafast", "-f", "mp4", local(film(name)));
  }
}, 30_000);
afterAll(async () => {
  await db.delete(gamesTable).where(eq(gamesTable.ownerId, ownerId));
  await db.delete(retainedGameFilmsTable).where(eq(retainedGameFilmsTable.ownerId, ownerId));
  await db.delete(playersTable).where(eq(playersTable.ownerId, ownerId));
  await db.delete(teamsTable).where(eq(teamsTable.ownerId, ownerId));
  await db.delete(usersTable).where(eq(usersTable.id, ownerId));
  rmSync(dir.path, { recursive: true, force: true });
});
beforeEach(() => { queued.length = 0; });

describe("combining separately saved recordings", () => {
  it("joins two films into one game whose plays land on the right footage, and separates them again", async () => {
    const one = await saveGame({ film: "red", seconds: 6, plays: [["rebounds", 2_000], ["twoMade", 5_000]], score: [20, 18] });
    const two = await saveGame({ film: "blue", seconds: 4, plays: [["turnovers", 1_000]], score: [15, 12], minutesLater: 40 });
    const { joining } = await combineGames({ ownerId, primaryGameId: one, secondaryGameIds: [two] });
    expect(joining).toBe(true);
    // Straight away: stats together, first film playing, nothing cut from the wrong half.
    expect((await game(one)).teamScore).toBe(35);
    expect(await stats(one)).toMatchObject({ rebounds: 1, turnovers: 1, twoMade: 1, twoAttempted: 1 });
    expect((await game(one)).videoObjectPath).toBe(film("red"));
    expect(await filmTimes(one)).toEqual(["turnovers@none", "rebounds@2000", "twoMade@5000"]);
    expect((await game(two)).mergedIntoGameId).toBe(one);

    await runJoinWorkerOnce();
    const joined = await game(one);
    expect(await filmTimes(one)).toEqual(["rebounds@2000", "twoMade@5000", "turnovers@7000"]);
    expect(colourAt(joined.videoObjectPath!, 5)).toBe("red");
    expect(colourAt(joined.videoObjectPath!, 7)).toBe("blue");
    expect(Math.abs(joined.videoDurationMs! - 10_000)).toBeLessThan(100);
    expect(joined.videoPacketEvidence!.objectPath).toBe(joined.videoObjectPath);
    expect(readdirSync(dir.path).filter((f) => f.includes("join-"))).toEqual([]); // working pieces are cleared
    expect(queued).toContain(one);
    expect((await listCombinedGames(ownerId)).find((c) => c.gameId === one)).toMatchObject({
      status: "ready", progress: 100, parts: [{ gameId: one, hasFilm: true, teamScore: 20 }, { gameId: two, hasFilm: true, teamScore: 15 }],
    });
    expect(existsSync(local(film("red"))) && existsSync(local(film("blue")))).toBe(true);

    expect(await separateGame(one, ownerId)).toEqual([one, two]);
    expect(await game(one)).toMatchObject({ teamScore: 20, opponentScore: 18, videoObjectPath: film("red"), videoDurationMs: 6_000, videoOffsetMs: null });
    expect(await game(two)).toMatchObject({ teamScore: 15, mergedIntoGameId: null, videoObjectPath: film("blue") });
    expect((await plays(two)).map((e) => e.videoTimestampMs)).toEqual([1_000]);
    expect(await stats(one)).toMatchObject({ rebounds: 1, turnovers: 0, twoMade: 1 });
    // The joined film stays in the retention list: footage is never thrown away.
    expect(await db.query.retainedGameFilmsTable.findFirst({ where: eq(retainedGameFilmsTable.objectPath, joined.videoObjectPath!) })).toBeTruthy();
  }, 30_000);

  it("puts a first half that uploads late in front of the second half, not over it", async () => {
    const one = await saveGame({ plays: [["rebounds", 2_000]], score: [0, 0] });
    const two = await saveGame({ film: "blue", seconds: 4, plays: [["turnovers", 1_000]], score: [57, 48], minutesLater: 40 });
    expect(await combineGames({ ownerId, primaryGameId: one, secondaryGameIds: [two] })).toEqual({ joining: false });
    expect(await filmTimes(one)).toEqual(["rebounds@none", "turnovers@1000"]);
    expect(await game(one)).toMatchObject({ videoObjectPath: film("blue"), videoDurationMs: 4_000, teamScore: 57 });

    expect(await attachFilmToCombinedPart({ partGameId: one, ownerId, objectPath: film("red") })).toBe(true);
    // The second half keeps playing until the join is done.
    expect((await game(one)).videoObjectPath).toBe(film("blue"));
    expect(await filmTimes(one)).toEqual(["rebounds@none", "turnovers@1000"]);
    await runJoinWorkerOnce();
    const joined = await game(one);
    expect(await filmTimes(one)).toEqual(["rebounds@2000", "turnovers@7000"]);
    expect(colourAt(joined.videoObjectPath!, 3)).toBe("red");
    expect(colourAt(joined.videoObjectPath!, 8)).toBe("blue");
    // The phone retries its last step; nothing starts over.
    expect(await attachFilmToCombinedPart({ partGameId: one, ownerId, objectPath: film("red") })).toBe(true);
    expect((await game(one)).videoObjectPath).toBe(joined.videoObjectPath);
    await separateGame(one, ownerId);
    expect(await game(one)).toMatchObject({ videoObjectPath: film("red"), teamScore: 0 });
  }, 30_000);

  it("keeps stats edited while the films are being joined", async () => {
    const one = await saveGame({ film: "red", seconds: 6, plays: [["rebounds", 2_000]] });
    const two = await saveGame({ film: "blue", seconds: 4, plays: [["turnovers", 1_000]], minutesLater: 40 });
    await combineGames({ ownerId, primaryGameId: one, secondaryGameIds: [two] });
    await db.delete(gameEventsTable).where(and(eq(gameEventsTable.gameId, one), eq(gameEventsTable.statField, "rebounds")));
    await runJoinWorkerOnce();
    expect(await filmTimes(one)).toEqual(["turnovers@7000"]);
  }, 30_000);

  it("stops after three tries with both halves intact, and can be tried again", async () => {
    const one = await saveGame({ film: "red", seconds: 6 });
    const two = await saveGame({ film: "missing", seconds: 4, minutesLater: 40 });
    await combineGames({ ownerId, primaryGameId: one, secondaryGameIds: [two] });
    await runJoinWorkerOnce(); // the combine itself started the first try
    for (let i = 0; i < 2; i++) {
      await db.update(gameCombinesTable).set({ nextAttemptAt: null }).where(eq(gameCombinesTable.gameId, one));
      await runJoinWorkerOnce();
    }
    expect((await listCombinedGames(ownerId)).find((c) => c.gameId === one)).toMatchObject({ status: "failed", error: "The videos could not be joined." });
    expect((await game(one)).videoObjectPath).toBe(film("red"));
    expect((await game(two)).videoObjectPath).toBe(film("missing"));
    execFileSync("cp", [local(film("blue")), local(film("missing"))]);
    expect(await retryJoin(one, ownerId)).toBe(true);
    await vi.waitFor(async () => expect((await listCombinedGames(ownerId)).find((c) => c.gameId === one)?.status).toBe("ready"), 15_000);
  }, 40_000);

  it("clears the old film's streaming copy, which is named by game", async () => {
    const one = await saveGame({ plays: [] });
    const two = await saveGame({ film: "blue", seconds: 4, minutesLater: 40 });
    for (const p of [makeHlsSentinelGcsPath(ownerId, one), makeHlsChunkGcsPath(ownerId, one, 0), makeHlsChunkGcsPath(ownerId, one, 1)]) execFileSync("cp", [local(film("red")), local(p)]);
    await combineGames({ ownerId, primaryGameId: one, secondaryGameIds: [two] });
    expect(readdirSync(dir.path).filter((f) => f.includes("hls") && f.includes(`_${one}`))).toEqual([]);
  });

  it("uses the chosen order and final score", async () => {
    const late = await saveGame({ film: "blue", seconds: 4, plays: [["turnovers", 1_000]], score: [37, 30] });
    const early = await saveGame({ film: "red", seconds: 6, plays: [["rebounds", 2_000]], score: [20, 18], minutesLater: 40 });
    await combineGames({ ownerId, primaryGameId: early, secondaryGameIds: [late], partOrder: [early, late], score: { teamScore: 37, opponentScore: 38 } });
    await runJoinWorkerOnce();
    expect(await game(early)).toMatchObject({ teamScore: 37, opponentScore: 38, result: "L" });
    expect(await filmTimes(early)).toEqual(["rebounds@2000", "turnovers@7000"]);
  }, 30_000);

  it("explains what is wrong instead of combining", async () => {
    const one = await saveGame({}), two = await saveGame({ minutesLater: 40 }), three = await saveGame({ minutesLater: 50 });
    const attempt = (primaryGameId: number, secondaryGameIds: number[], owner = ownerId) => combineGames({ ownerId: owner, primaryGameId, secondaryGameIds });
    await expect(attempt(one, [one])).rejects.toThrow("only be picked once");
    await expect(attempt(one, [two], ownerId + 1_000_000)).rejects.toMatchObject({ status: 404 });
    await attempt(one, [two]);
    await expect(attempt(three, [two])).rejects.toThrow("already part of another game");
    await expect(attempt(three, [one])).rejects.toThrow("Separate it first");
    await expect(separateGame(three, ownerId)).rejects.toBeInstanceOf(CombineError);
    expect(await attachFilmToCombinedPart({ partGameId: three, ownerId, objectPath: film("red") })).toBe(false);
  });
});

describe("a game merged by the old code when only one half had video", () => {
  async function oldMerge() {
    // Same shape as the real one: the later plays were pushed on by 32 s although the first film was missing.
    const one = await saveGame({ film: "blue", seconds: 4, plays: [["rebounds", 2_000], ["turnovers", 33_000]], score: [57, 48] });
    const two = await saveGame({ film: "blue", seconds: 4, score: [57, 48], minutesLater: 40 });
    await db.update(gamesTable).set({ mergedIntoGameId: one }).where(eq(gamesTable.id, two));
    await db.delete(playerGameStatsTable).where(eq(playerGameStatsTable.gameId, two));
    return { gameId: one, partGameId: two, splitMs: 32_000 };
  }

  it("lines the plays up again, then takes the late first half", async () => {
    const fix = await oldMerge();
    expect(await adoptLegacyMerge(fix)).toBe(true);
    expect(await adoptLegacyMerge(fix)).toBe(false); // the next server start changes nothing
    expect(await filmTimes(fix.gameId)).toEqual(["rebounds@none", "turnovers@1000"]);
    await attachFilmToCombinedPart({ partGameId: fix.gameId, ownerId, objectPath: film("red") });
    await runJoinWorkerOnce();
    expect(await filmTimes(fix.gameId)).toEqual(["rebounds@2000", "turnovers@7000"]);
    expect(await game(fix.gameId)).toMatchObject({ teamScore: 57, opponentScore: 48, videoOffsetMs: null });
    await separateGame(fix.gameId, ownerId);
    expect(await game(fix.gameId)).toMatchObject({ teamScore: 0, opponentScore: 0, videoObjectPath: film("red") });
    expect(await game(fix.partGameId)).toMatchObject({ teamScore: 57, videoObjectPath: film("blue"), mergedIntoGameId: null });
    expect(await stats(fix.partGameId)).toMatchObject({ turnovers: 1, rebounds: 0 });
  }, 30_000);

  it("carries on where it was when storage drops out, and that try doesn't count against it", async () => {
    const one = await saveGame({ film: "red", seconds: 6 });
    const two = await saveGame({ film: "blue", seconds: 4, minutesLater: 40 });
    await combineGames({ ownerId, primaryGameId: one, secondaryGameIds: [two] });
    uploads.fail = 3; // copying the parts, the re-encoded film after its pieces are saved, and copying again
    await runJoinWorkerOnce();
    const row = async () => (await db.select().from(gameCombinesTable).where(eq(gameCombinesTable.gameId, one)))[0];
    expect(await row()).toMatchObject({ status: "joining", attempts: 0 });
    expect(readdirSync(dir.path).some((f) => f.includes("join-"))).toBe(true);
    await db.update(gameCombinesTable).set({ nextAttemptAt: null }).where(eq(gameCombinesTable.gameId, one));
    await runJoinWorkerOnce();
    expect(await row()).toMatchObject({ status: "ready" });
    expect(colourAt((await game(one)).videoObjectPath!, 7)).toBe("blue");
    expect(readdirSync(dir.path).filter((f) => f.includes("join-"))).toEqual([]);
  }, 30_000);

  it("keeps a box score that was corrected after the merge, and still lines up the clips", async () => {
    const fix = await oldMerge();
    // The whole line moved to another player and a rebound was added; the plays still name the first player.
    const [other] = await db.insert(playersTable).values({ ownerId, name: "Riley Park" }).returning();
    await db.update(playerGameStatsTable).set({ playerId: other.id, rebounds: 9 }).where(eq(playerGameStatsTable.gameId, fix.gameId));
    expect(await adoptLegacyMerge(fix)).toBe(true);
    expect(await filmTimes(fix.gameId)).toEqual(["rebounds@none", "turnovers@1000"]);
    // The first half's film arrives from the phone: it goes in front, never over the second half's.
    expect(await attachFilmToCombinedPart({ partGameId: fix.gameId, ownerId, objectPath: film("red") })).toBe(true);
    await runJoinWorkerOnce();
    expect(await filmTimes(fix.gameId)).toEqual(["rebounds@2000", "turnovers@7000"]);
    expect(await stats(fix.gameId)).toMatchObject({ playerId: other.id, rebounds: 9, turnovers: 1 });
    await separateGame(fix.gameId, ownerId);
    const [a, b] = [await stats(fix.gameId), await stats(fix.partGameId)];
    expect(a.rebounds + b.rebounds).toBe(9);
    expect(a.turnovers + b.turnovers).toBe(1);
  }, 30_000);

  it("removes its pieces when storage drops out, at once or on the next server start", async () => {
    const pieces = () => readdirSync(dir.path).filter((f) => f.includes("join-"));
    for (const drops of [2, 5]) {
      const one = await saveGame({ film: "red", seconds: 6 });
      const two = await saveGame({ film: "blue", seconds: 4, minutesLater: 40 });
      await combineGames({ ownerId, primaryGameId: one, secondaryGameIds: [two] });
      uploads.fail = 1; // so it re-encodes in pieces
      removals.fail = drops;
      await runJoinWorkerOnce();
      expect((await game(one)).videoDurationMs).toBeGreaterThan(9_000);
      expect(pieces().length > 0).toBe(drops === 5);
    }
    await removeLeftoverPieces();
    expect(pieces()).toEqual([]);
  }, 30_000);

  it("moves plays to the player the box score gives them to, and only then", async () => {
    const [other] = await db.insert(playersTable).values({ ownerId, name: "Riley Park" }).returning();
    const one = await saveGame({ film: "red", seconds: 6, plays: [["rebounds", 2_000], ["turnovers", 3_000]] });
    const two = await saveGame({ film: "blue", seconds: 4, minutesLater: 40 });
    await combineGames({ ownerId, primaryGameId: one, secondaryGameIds: [two] });
    const fix = { gameId: one, fromPlayerId: playerId, toPlayerId: other.id };
    const box = () => db.select().from(playerGameStatsTable).where(eq(playerGameStatsTable.gameId, one)).orderBy(asc(playerGameStatsTable.playerId));
    expect(await refilePlays(fix)).toBe(false); // still joining
    await runJoinWorkerOnce();
    expect(await refilePlays(fix)).toBe(false); // the box score gives them to the first player
    await db.update(playerGameStatsTable).set({ rebounds: 0, turnovers: 0 }).where(eq(playerGameStatsTable.gameId, one));
    await db.insert(playerGameStatsTable).values({ gameId: one, playerId: other.id, rebounds: 1 });
    expect(await refilePlays(fix)).toBe(false); // it has no turnover for the other player
    await db.update(playerGameStatsTable).set({ turnovers: 1 }).where(eq(playerGameStatsTable.playerId, other.id));
    const before = await box();
    queued.length = 0;
    expect(await refilePlays(fix)).toBe(true);
    expect(await refilePlays(fix)).toBe(false); // the next server start changes nothing
    expect((await plays(one)).map((e) => [e.playerId, e.statField, e.videoTimestampMs])).toEqual([[other.id, "rebounds", 2_000], [other.id, "turnovers", 3_000]]);
    expect(await box()).toEqual(before);
    expect(queued).toEqual([one]);
  }, 30_000);

  it("moves plays that a phone saved too late, once, and keeps them there", async () => {
    const one = await saveGame({ film: "red", seconds: 6, plays: [["rebounds", 5_200], ["turnovers", 1_000]] });
    const two = await saveGame({ film: "blue", seconds: 4, plays: [["rebounds", 1_500]], minutesLater: 40 });
    await combineGames({ ownerId, primaryGameId: one, secondaryGameIds: [two] });
    const fix = { gameId: one, partGameId: one, moves: [{ fromMs: 5_200, toMs: 3_100 }] };
    expect(await retimePlays(fix)).toBe(false); // still joining
    await runJoinWorkerOnce();
    const box = await stats(one);
    const before = await filmTimes(one);
    expect(before).toContain("rebounds@5200");
    queued.length = 0;
    expect(await retimePlays({ ...fix, partGameId: two })).toBe(false); // that part doesn't start the film
    expect(await retimePlays(fix)).toBe(true);
    expect(await retimePlays(fix)).toBe(false); // the next server start changes nothing
    expect((await filmTimes(one)).sort()).toEqual(before.map((t) => t.replace("@5200", "@3100")).sort());
    expect(await stats(one)).toEqual(box);
    expect(queued).toEqual([one]);
    await separateGame(one, ownerId);
    expect(await filmTimes(one)).toEqual(["turnovers@1000", "rebounds@3100"]);
  }, 30_000);

  it("never moves a late play onto another saved time, so a second start can't move it again", () => {
    for (const { moves } of LATE_PLAYS) {
      const from = new Set(moves.map((m) => m.fromMs));
      expect(moves.some((m) => from.has(m.toMs) || m.toMs >= m.fromMs)).toBe(false);
    }
  });

  it("gives joined films an index, also those made before there was one", async () => {
    const one = await saveGame({ film: "red", seconds: 6 });
    const two = await saveGame({ film: "blue", seconds: 4, minutesLater: 40 });
    await combineGames({ ownerId, primaryGameId: one, secondaryGameIds: [two] });
    await runJoinWorkerOnce();
    const joined = local((await game(one)).videoObjectPath!);
    const made = readFileSync(joined);
    expect(made.subarray(0, 4_000).includes("sidx")).toBe(true);
    // As an earlier version left it: the part inside the wrapper, without the new tail.
    const wrapped = made.indexOf("free", 0, "latin1") + 4;
    const tail = made.readUInt32BE(made.length - 4);
    writeFileSync(joined, made.subarray(wrapped, made.length - tail));
    const halves = [readFileSync(local(film("red"))), readFileSync(local(film("blue")))];
    await indexJoinedFilms();
    expect(readFileSync(joined).equals(made)).toBe(true);
    await indexJoinedFilms(); // the next server start changes nothing
    expect(readFileSync(joined).equals(made)).toBe(true);
    expect([readFileSync(local(film("red"))), readFileSync(local(film("blue")))]).toEqual(halves);
    expect(colourAt((await game(one)).videoObjectPath!, 7)).toBe("blue");
  }, 30_000);

  it("makes reels again that broke off, and leaves the others", async () => {
    const one = await saveGame({ film: "red", seconds: 6 });
    const two = await saveGame({ film: "blue", seconds: 4, minutesLater: 40 });
    await combineGames({ ownerId, primaryGameId: one, secondaryGameIds: [two] });
    await runJoinWorkerOnce();
    const single = await saveGame({ film: "red", seconds: 6 });
    await db.update(gamesTable).set({ highlightStatus: "failed", highlightError: "Highlight generation failed. Please try again.", lowlightStatus: "failed", lowlightError: "No qualifying lowlight moments in this game" })
      .where(inArray(gamesTable.id, [one, single]));
    queued.length = 0;
    await restartBrokenReels();
    expect(queued).toEqual([one]);
    expect(await game(one)).toMatchObject({ highlightStatus: "idle", highlightError: null, lowlightStatus: "failed" });
    expect(await game(single)).toMatchObject({ highlightStatus: "failed" });
  }, 30_000);
});
