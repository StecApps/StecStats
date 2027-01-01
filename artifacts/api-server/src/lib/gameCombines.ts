import { createHash, randomUUID } from "node:crypto";
import { PassThrough } from "node:stream";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  db,
  gameCombinePartsTable,
  gameCombinesTable,
  gameEventsTable,
  gamesTable,
  liveRecordingJobsTable,
  playerGameStatsTable,
} from "@workspace/db";
import { queueUploadedGameReels } from "./autoGameReels";
import { createOneShotWakeup, getBackgroundSweepIntervalMs } from "./backgroundWorkerTiming";
import {
  buildCombineLayout,
  relayoutCombinedEvents,
  toPartTime,
  type CombineLayout,
  type PartEvent,
  type PartTiming,
} from "./gameCombineLayout";
import { assembleFilm, copyFilms, encodeFilms, sharedFormat, type FilmLength, type JoinSource, type SegmentStore } from "./gameFilmJoin";
import { buildFilmIndex } from "./filmIndex";
import { retainGameMasterFilm } from "./gameFilmRetention";
import { clearGamePlaybackCache } from "./gamePlaybackCache";
import {
  captureAndInvalidateHighlight,
  captureAndInvalidateLowlight,
  cleanupCapturedHighlightDerivatives,
  cleanupCapturedLowlightDerivatives,
} from "./highlightDerivatives";
import { cancelHighlightGeneration, cancelProxyBuild, withObjectRangeServer } from "./highlightGenerator";
import { logger } from "./logger";
import { ObjectStorageService } from "./objectStorage";
import { eventFilmTime, eventsForFilmTimeline, type PacketEvidence } from "./recordingIntegrity";
import { probeStoredVideoDurationMs, scheduleVideoDurationProbe } from "./videoDuration";
import { scanVideoPackets } from "./videoPacketScan";

const storage = new ObjectStorageService();
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type GameRow = typeof gamesTable.$inferSelect;
type StatRow = typeof playerGameStatsTable.$inferSelect;
type EventRow = typeof gameEventsTable.$inferSelect;
type PartRow = typeof gameCombinePartsTable.$inferSelect;

export const MAX_COMBINE_PARTS = 10;
const MAX_JOIN_ATTEMPTS = 3;
const PIECES_RETRY_MS = process.env.NODE_ENV === "test" ? 1 : 2_000;
const LEASE = sql`NOW() + INTERVAL '5 minutes'`;

export const STAT_FIELDS = [
  "ftMade", "ftAttempted", "twoMade", "twoAttempted", "threeMade", "threeAttempted",
  "assists", "rebounds", "steals", "turnovers", "blocks",
  "goals", "shots", "shotsOffTarget", "saves", "yellowCards", "redCards",
] as const;
export type StatLine = { playerId: number } & Record<(typeof STAT_FIELDS)[number], number>;
export type SavedEvent = Pick<EventRow, "playerId" | "statField" | "delta" | "videoTimestampMs" | "dailyVideoTimestampMs">;

/** Everything about a part that combining changes, so Separate can put it back. */
export type PartSnapshot = {
  result: GameRow["result"];
  teamScore: number;
  opponentScore: number;
  date: string;
  opponent: string;
  videoObjectPath: string | null;
  videoDurationMs: number | null;
  videoPacketEvidence: PacketEvidence | null;
  expectedRecordingDurationMs: number | null;
  videoOffsetMs: number | null;
  videoHalf2StartMs: number | null;
  videoHalftimeGapMs: number | null;
  stats: StatLine[];
  events: SavedEvent[];
};

/** A reason the person can act on. Everything else is a server error. */
export class CombineError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export async function applyGameCombineSchema(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS game_combines (
      game_id integer PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,
      owner_id integer NOT NULL,
      status text NOT NULL,
      progress integer NOT NULL DEFAULT 0,
      error text,
      layout jsonb NOT NULL,
      attempts integer NOT NULL DEFAULT 0,
      run_token uuid,
      lease_expires_at timestamptz,
      next_attempt_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT NOW(),
      updated_at timestamptz NOT NULL DEFAULT NOW()
    )`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS game_combine_parts (
      id serial PRIMARY KEY,
      game_id integer NOT NULL REFERENCES games(id) ON DELETE CASCADE,
      part_game_id integer NOT NULL,
      owner_id integer NOT NULL,
      position integer NOT NULL,
      film_object_path text,
      film_duration_ms integer,
      film_duration_measured boolean NOT NULL DEFAULT false,
      snapshot jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT NOW()
    )`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS game_combine_parts_part_unique ON game_combine_parts (part_game_id)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS game_combine_parts_game_idx ON game_combine_parts (game_id)`);
}

export const statLine = (row: StatLine | StatRow): StatLine =>
  Object.fromEntries([["playerId", row.playerId], ...STAT_FIELDS.map((f) => [f, row[f] ?? 0])]) as StatLine;

const savedEvent = (row: EventRow): SavedEvent => ({
  playerId: row.playerId, statField: row.statField, delta: row.delta,
  videoTimestampMs: row.videoTimestampMs, dailyVideoTimestampMs: row.dailyVideoTimestampMs,
});

export function addStats(lines: StatLine[]): StatLine[] {
  const byPlayer = new Map<number, StatLine>();
  for (const line of lines) {
    const total = byPlayer.get(line.playerId);
    if (!total) byPlayer.set(line.playerId, { ...line });
    else for (const field of STAT_FIELDS) total[field] += line[field];
  }
  return [...byPlayer.values()];
}

/** Film columns that describe one object. Never mix them between films. */
export const noReels = {
  lowlightObjectPath: null, lowlightStatus: "idle", lowlightError: null, lowlightStartedAt: null,
  lowlightProgressStage: null, lowlightProgressCompleted: null, lowlightProgressTotal: null,
  lowlightGeneratorVersion: null, lowlightRunToken: null, lowlightLeaseExpiresAt: null,
} as const;
const noProxy = { videoProxyObjectPath: null, videoProxyVersion: null } as const;

function measured(game: Pick<GameRow, "videoObjectPath" | "videoPacketEvidence">): number | null {
  const evidence = game.videoPacketEvidence;
  return evidence && evidence.objectPath === game.videoObjectPath && evidence.durationMs > 0 ? evidence.durationMs : null;
}

function estimate(snapshot: Pick<PartSnapshot, "videoDurationMs" | "expectedRecordingDurationMs">, times: number[]): number {
  return snapshot.videoDurationMs
    || snapshot.expectedRecordingDurationMs
    || Math.max(0, ...times) + 30_000;
}

/** Which films are on the timeline right now: all of them once joined, otherwise the one that plays. */
function timings(parts: PartRow[], use: "first" | "all"): PartTiming[] {
  const withFilm = parts.filter((p) => p.filmObjectPath);
  const used = new Set((use === "all" ? withFilm : withFilm.slice(0, 1)).map((p) => p.partGameId));
  return parts.map((p) => ({ gameId: p.partGameId, filmDurationMs: used.has(p.partGameId) ? p.filmDurationMs! : null }));
}

async function lockParts(tx: Tx, gameId: number): Promise<PartRow[]> {
  return tx.select().from(gameCombinePartsTable)
    .where(eq(gameCombinePartsTable.gameId, gameId))
    .orderBy(asc(gameCombinePartsTable.position)).for("update");
}

async function writeEvents(tx: Tx, gameId: number, events: Array<{ event: Pick<SavedEvent, "playerId" | "statField" | "delta">; videoTimestampMs: number }>) {
  await tx.delete(gameEventsTable).where(eq(gameEventsTable.gameId, gameId));
  if (events.length === 0) return;
  await tx.insert(gameEventsTable).values(events.map(({ event, videoTimestampMs }) => ({
    gameId, playerId: event.playerId, statField: event.statField, delta: event.delta, videoTimestampMs,
  })));
}

async function writeStats(tx: Tx, gameId: number, stats: StatLine[]) {
  await tx.delete(playerGameStatsTable).where(eq(playerGameStatsTable.gameId, gameId));
  if (stats.length > 0) await tx.insert(playerGameStatsTable).values(stats.map((line) => ({ ...line, gameId })));
}

/** The combined game plays one part's film until (or unless) there is something to join. */
function singleFilmColumns(part: PartRow | undefined, evidence: PacketEvidence | null, offsetMs: number) {
  if (!part?.filmObjectPath) {
    return { videoObjectPath: null, videoDurationMs: null, videoPacketEvidence: null, videoOffsetMs: null,
      expectedRecordingDurationMs: null, videoHalf2StartMs: null, videoHalftimeGapMs: null, ...noProxy };
  }
  const snapshot = part.snapshot as PartSnapshot;
  const own = snapshot.videoObjectPath === part.filmObjectPath;
  return {
    videoObjectPath: part.filmObjectPath,
    videoDurationMs: part.filmDurationMeasured ? part.filmDurationMs : null,
    videoPacketEvidence: evidence?.objectPath === part.filmObjectPath ? evidence : null,
    expectedRecordingDurationMs: own ? snapshot.expectedRecordingDurationMs : null,
    videoOffsetMs: offsetMs > 0 ? offsetMs : null,
    videoHalf2StartMs: null, videoHalftimeGapMs: null,
    ...noProxy,
  };
}

export type CombineInput = {
  ownerId: number;
  primaryGameId: number;
  secondaryGameIds: number[];
  /** Playing order. Defaults to the order the parts were saved in. */
  partOrder?: number[];
  /** Final score. Defaults to the parts' scores added together. */
  score?: { teamScore: number; opponentScore: number };
};

export async function combineGames(input: CombineInput): Promise<{ joining: boolean }> {
  const { ownerId, primaryGameId, secondaryGameIds, partOrder, score } = input;
  const ids = [primaryGameId, ...secondaryGameIds];
  if (new Set(ids).size !== ids.length) throw new CombineError(400, "Each part can only be picked once.");
  if (ids.length < 2) throw new CombineError(400, "Pick at least two recordings to combine.");
  if (ids.length > MAX_COMBINE_PARTS) throw new CombineError(400, `You can combine up to ${MAX_COMBINE_PARTS} parts.`);
  if (partOrder && (partOrder.length !== ids.length || [...partOrder].sort().join() !== [...ids].sort().join())) {
    throw new CombineError(400, "The playing order must list every part once.");
  }

  for (const id of ids) { cancelHighlightGeneration(id); cancelProxyBuild(id); }
  const cleanups: Array<() => Promise<unknown>> = [];

  const joining = await db.transaction(async (tx) => {
    const games = await tx.select().from(gamesTable)
      .where(and(inArray(gamesTable.id, ids), eq(gamesTable.ownerId, ownerId)))
      .orderBy(asc(gamesTable.id)).for("update");
    if (games.length !== ids.length) throw new CombineError(404, "One of these games could not be found.");
    if (games.some((g) => g.mergedIntoGameId != null)) throw new CombineError(409, "One of these recordings is already part of another game.");
    if (new Set(games.map((g) => g.teamId)).size > 1) throw new CombineError(400, "The parts must all be on the same team.");
    const already = await tx.select({ id: gameCombinesTable.gameId }).from(gameCombinesTable).where(inArray(gameCombinesTable.gameId, ids));
    if (already.length) throw new CombineError(409, "One of these games is already combined. Separate it first, then combine all the parts together.");

    const ordered = partOrder
      ? partOrder.map((id) => games.find((g) => g.id === id)!)
      : [...games].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id);

    const [stats, events, dailyJobs] = await Promise.all([
      tx.select().from(playerGameStatsTable).where(inArray(playerGameStatsTable.gameId, ids)),
      tx.select().from(gameEventsTable).where(inArray(gameEventsTable.gameId, ids)).orderBy(asc(gameEventsTable.videoTimestampMs), asc(gameEventsTable.id)),
      tx.select({ gameId: liveRecordingJobsTable.gameId, objectPath: liveRecordingJobsTable.objectPath })
        .from(liveRecordingJobsTable).where(inArray(liveRecordingJobsTable.gameId, ids)),
    ]);

    const partEvents: Array<PartEvent<EventRow>> = [];
    const parts: PartRow[] = [];
    for (const [position, game] of ordered.entries()) {
      const own = events.filter((e) => e.gameId === game.id);
      const daily = !!game.videoObjectPath && dailyJobs.some((j) => j.gameId === game.id && j.objectPath === game.videoObjectPath);
      const timed = eventsForFilmTimeline(own, daily).map((event) => ({
        gameId: game.id,
        partTimeMs: game.videoObjectPath ? eventFilmTime(event.videoTimestampMs, game) : event.videoTimestampMs,
        event,
      }));
      partEvents.push(...timed);
      const snapshot: PartSnapshot = {
        result: game.result, teamScore: game.teamScore, opponentScore: game.opponentScore, date: game.date, opponent: game.opponent,
        videoObjectPath: game.videoObjectPath, videoDurationMs: game.videoDurationMs, videoPacketEvidence: game.videoPacketEvidence,
        expectedRecordingDurationMs: game.expectedRecordingDurationMs, videoOffsetMs: game.videoOffsetMs,
        videoHalf2StartMs: game.videoHalf2StartMs, videoHalftimeGapMs: game.videoHalftimeGapMs,
        stats: stats.filter((s) => s.gameId === game.id).map(statLine), events: own.map(savedEvent),
      };
      const length = measured(game);
      const [part] = await tx.insert(gameCombinePartsTable).values({
        gameId: primaryGameId, partGameId: game.id, ownerId, position, snapshot,
        filmObjectPath: game.videoObjectPath,
        filmDurationMs: game.videoObjectPath ? length ?? estimate(snapshot, timed.map((e) => e.partTimeMs)) : null,
        filmDurationMeasured: length != null,
      }).returning();
      parts.push(part);
      if (game.videoObjectPath) await retainGameMasterFilm(tx, ownerId, game.id, game.videoObjectPath);
      const highlight = await captureAndInvalidateHighlight(tx, game.id, ownerId);
      const lowlight = await captureAndInvalidateLowlight(tx, game.id, ownerId);
      cleanups.push(() => cleanupCapturedHighlightDerivatives(highlight), () => cleanupCapturedLowlightDerivatives(lowlight));
    }

    const films = parts.filter((p) => p.filmObjectPath);
    const needsJoin = films.length > 1;
    const { layout, events: placed } = buildCombineLayout(timings(parts, "first"), partEvents);
    const teamScore = score?.teamScore ?? games.reduce((sum, g) => sum + g.teamScore, 0);
    const opponentScore = score?.opponentScore ?? games.reduce((sum, g) => sum + g.opponentScore, 0);
    const source = games.find((g) => g.id === films[0]?.partGameId);
    await tx.update(gamesTable).set({
      teamScore, opponentScore, result: teamScore > opponentScore ? "W" : "L",
      ...singleFilmColumns(films[0], source?.videoPacketEvidence ?? null, layout.offsetMs), ...noReels,
    }).where(eq(gamesTable.id, primaryGameId));
    await writeStats(tx, primaryGameId, addStats(stats.map(statLine)));
    await writeEvents(tx, primaryGameId, placed);
    await tx.delete(playerGameStatsTable).where(inArray(playerGameStatsTable.gameId, secondaryGameIds));
    await tx.delete(gameEventsTable).where(inArray(gameEventsTable.gameId, secondaryGameIds));
    // The other parts stay in the database with their own films, only hidden.
    await tx.update(gamesTable).set({ mergedIntoGameId: primaryGameId, ...noReels }).where(inArray(gamesTable.id, secondaryGameIds));
    await tx.insert(gameCombinesTable).values({ gameId: primaryGameId, ownerId, status: needsJoin ? "joining" : "ready", layout });
    return needsJoin;
  });

  await Promise.allSettled(cleanups.map((run) => run()));
  await afterFilmChange(primaryGameId, ownerId, joining);
  return { joining };
}

/** Old streaming copies are named by game, so drop them; then measure, make reels, or join. */
export async function afterFilmChange(gameId: number, ownerId: number, joining: boolean): Promise<void> {
  await clearGamePlaybackCache(ownerId, gameId).catch((err) => logger.error({ err, gameId }, "Could not clear old playback copies of a combined game"));
  const game = await db.query.gamesTable.findFirst({ where: eq(gamesTable.id, gameId), columns: { videoObjectPath: true, videoPacketEvidence: true } });
  if (game?.videoObjectPath && measured(game) == null) scheduleVideoDurationProbe(gameId, game.videoObjectPath);
  // Reels wait for the whole film, so nobody gets a half-game reel first.
  if (joining) wakeJoinWorker();
  else if (game?.videoObjectPath) await queueUploadedGameReels(gameId).catch((err) => logger.warn({ err, gameId }, "Reels for a combined game were not queued"));
}

export function findCombinePart(partGameId: number, ownerId: number) {
  return db.query.gameCombinePartsTable.findFirst({
    where: and(eq(gameCombinePartsTable.partGameId, partGameId), eq(gameCombinePartsTable.ownerId, ownerId)),
  });
}

/** True when this path is one of the original films of an already combined game (a stale page may resend it). */
export async function isCombinedPartFilm(gameId: number, objectPath: string): Promise<boolean> {
  return !!await db.query.gameCombinePartsTable.findFirst({
    where: and(eq(gameCombinePartsTable.gameId, gameId), eq(gameCombinePartsTable.filmObjectPath, objectPath)),
  });
}

/**
 * A phone or browser finished uploading a part's film after the parts were
 * combined. It belongs in that part's place, never over the other half.
 * Returns false when the game is not part of a combined game.
 */
export async function attachFilmToCombinedPart(input: {
  partGameId: number; ownerId: number; objectPath: string;
  expectedDurationMs?: number | null; dailyTimeline?: boolean;
}): Promise<boolean> {
  const { partGameId, ownerId, objectPath, expectedDurationMs, dailyTimeline } = input;
  const found = await findCombinePart(partGameId, ownerId);
  if (!found) return false;
  const gameId = found.gameId;
  const cleanups: Array<() => Promise<unknown>> = [];
  const outcome = await db.transaction(async (tx) => {
    const [game] = await tx.select().from(gamesTable).where(eq(gamesTable.id, gameId)).for("update");
    const [combine] = await tx.select().from(gameCombinesTable).where(eq(gameCombinesTable.gameId, gameId)).for("update");
    const parts = await lockParts(tx, gameId);
    const part = parts.find((p) => p.partGameId === partGameId);
    if (!game || !combine || !part) return "gone" as const; // separated meanwhile
    // Upload retries resend the same film, and may resend the joined one.
    if (part.filmObjectPath === objectPath || game.videoObjectPath === objectPath) return "same" as const;

    const snapshot = part.snapshot as PartSnapshot;
    const current = await tx.select().from(gameEventsTable).where(eq(gameEventsTable.gameId, gameId))
      .orderBy(asc(gameEventsTable.videoTimestampMs), asc(gameEventsTable.id));
    const previous = combine.layout as CombineLayout;
    const dailyTimes = new Map(dailyTimeline
      ? snapshot.events.filter((e) => e.dailyVideoTimestampMs != null)
        .map((e) => [`${e.playerId}:${e.statField}:${e.videoTimestampMs}`, e.dailyVideoTimestampMs!])
      : []);
    const partEvents = current.map((event) => {
      const at = toPartTime(previous, event.videoTimestampMs);
      const daily = at.gameId === partGameId ? dailyTimes.get(`${event.playerId}:${event.statField}:${at.partTimeMs}`) : undefined;
      return { ...at, partTimeMs: daily ?? at.partTimeMs, event };
    });
    const length = expectedDurationMs || estimate({ videoDurationMs: null, expectedRecordingDurationMs: snapshot.expectedRecordingDurationMs },
      partEvents.filter((e) => e.gameId === partGameId).map((e) => e.partTimeMs));
    await tx.update(gameCombinePartsTable).set({ filmObjectPath: objectPath, filmDurationMs: length, filmDurationMeasured: false })
      .where(eq(gameCombinePartsTable.id, part.id));
    Object.assign(part, { filmObjectPath: objectPath, filmDurationMs: length, filmDurationMeasured: false });
    await retainGameMasterFilm(tx, ownerId, partGameId, objectPath);
    // Keep the part's own row pointing at its own film; Separate relies on it.
    if (partGameId !== gameId) {
      await tx.update(gamesTable).set({ videoObjectPath: objectPath, videoDurationMs: null, videoPacketEvidence: null, ...noProxy })
        .where(eq(gamesTable.id, partGameId));
    }

    const films = parts.filter((p) => p.filmObjectPath);
    const joining = films.length > 1;
    // Until the join is done the film that already plays keeps playing, with
    // its plays where they are. Only the very first film changes anything now.
    if (joining && dailyTimes.size > 0) {
      // This part's plays now read the cloud recording's clock. Store that,
      // keeping the film that is playing exactly where it is.
      const inUse = previous.parts.map((p) => ({ gameId: p.gameId, filmDurationMs: p.filmStartMs == null ? null : p.filmDurationMs }));
      const { layout, events } = buildCombineLayout(inUse, partEvents);
      await writeEvents(tx, gameId, events);
      await tx.update(gamesTable).set({ videoOffsetMs: layout.offsetMs > 0 ? layout.offsetMs : null }).where(eq(gamesTable.id, gameId));
      await tx.update(gameCombinesTable).set({ layout }).where(eq(gameCombinesTable.gameId, gameId));
    }
    if (!joining) {
      const { layout, events } = buildCombineLayout(timings(parts, "first"), partEvents);
      const highlight = await captureAndInvalidateHighlight(tx, gameId, ownerId);
      const lowlight = await captureAndInvalidateLowlight(tx, gameId, ownerId);
      cleanups.push(() => cleanupCapturedHighlightDerivatives(highlight), () => cleanupCapturedLowlightDerivatives(lowlight));
      await writeEvents(tx, gameId, events);
      await tx.update(gamesTable).set({ ...singleFilmColumns(films[0], null, layout.offsetMs), expectedRecordingDurationMs: expectedDurationMs ?? null, ...noReels })
        .where(eq(gamesTable.id, gameId));
      await tx.update(gameCombinesTable).set({ layout }).where(eq(gameCombinesTable.gameId, gameId));
    }
    await tx.update(gameCombinesTable).set({
      status: joining ? "joining" : "ready", progress: 0, error: null, attempts: 0,
      runToken: null, leaseExpiresAt: null, nextAttemptAt: null, updatedAt: new Date(),
    }).where(eq(gameCombinesTable.gameId, gameId));
    return joining ? "joining" as const : "playing" as const;
  });
  if (outcome === "gone") return false;
  if (outcome === "same") return true;
  await Promise.allSettled(cleanups.map((run) => run()));
  logger.info({ gameId, partGameId, outcome }, "Late film attached to its part of a combined game");
  if (outcome === "joining") { abortJoin(gameId); wakeJoinWorker(); }
  else await afterFilmChange(gameId, ownerId, false);
  return true;
}

export async function separateGame(gameId: number, ownerId: number): Promise<number[]> {
  cancelHighlightGeneration(gameId);
  cancelProxyBuild(gameId);
  const cleanups: Array<() => Promise<unknown>> = [];
  const restored = await db.transaction(async (tx) => {
    const [game] = await tx.select().from(gamesTable).where(and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId))).for("update");
    const [combine] = await tx.select().from(gameCombinesTable).where(eq(gameCombinesTable.gameId, gameId)).for("update");
    if (!game || !combine) throw new CombineError(404, "This game is not a combined game.");
    const parts = await lockParts(tx, gameId);
    const highlight = await captureAndInvalidateHighlight(tx, gameId, ownerId);
    const lowlight = await captureAndInvalidateLowlight(tx, gameId, ownerId);
    cleanups.push(() => cleanupCapturedHighlightDerivatives(highlight), () => cleanupCapturedLowlightDerivatives(lowlight));
    if (game.videoObjectPath) await retainGameMasterFilm(tx, ownerId, gameId, game.videoObjectPath);
    for (const part of parts) {
      const { stats, events, ...saved } = part.snapshot as PartSnapshot;
      const lateFilm = part.filmObjectPath !== saved.videoObjectPath;
      await tx.update(gamesTable).set({
        ...saved,
        ...(lateFilm ? { videoObjectPath: part.filmObjectPath, videoDurationMs: null, videoPacketEvidence: null, videoOffsetMs: null, videoHalf2StartMs: null, videoHalftimeGapMs: null } : {}),
        ...noProxy, ...noReels, mergedIntoGameId: null,
      }).where(and(eq(gamesTable.id, part.partGameId), eq(gamesTable.ownerId, ownerId)));
      await writeStats(tx, part.partGameId, stats);
      await tx.delete(gameEventsTable).where(eq(gameEventsTable.gameId, part.partGameId));
      if (events.length) await tx.insert(gameEventsTable).values(events.map((e) => ({ ...e, gameId: part.partGameId })));
    }
    await tx.delete(gameCombinePartsTable).where(eq(gameCombinePartsTable.gameId, gameId));
    await tx.delete(gameCombinesTable).where(eq(gameCombinesTable.gameId, gameId));
    return parts.map((p) => p.partGameId);
  });
  abortJoin(gameId);
  await Promise.allSettled(cleanups.map((run) => run()));
  for (const id of restored) await afterFilmChange(id, ownerId, false);
  return restored;
}

export async function retryJoin(gameId: number, ownerId: number): Promise<boolean> {
  const rows = await db.update(gameCombinesTable).set({
    status: "joining", progress: 0, error: null, attempts: 0, runToken: null, leaseExpiresAt: null, nextAttemptAt: null, updatedAt: new Date(),
  }).where(and(eq(gameCombinesTable.gameId, gameId), eq(gameCombinesTable.ownerId, ownerId), eq(gameCombinesTable.status, "failed")))
    .returning({ id: gameCombinesTable.gameId });
  if (rows.length) wakeJoinWorker();
  return rows.length > 0;
}

export type CombinedGameInfo = {
  gameId: number;
  status: "joining" | "ready" | "failed";
  progress: number;
  error: string | null;
  parts: Array<{ gameId: number; hasFilm: boolean; durationMs: number | null; teamScore: number; opponentScore: number }>;
};

export async function listCombinedGames(ownerId: number): Promise<CombinedGameInfo[]> {
  const combines = await db.select().from(gameCombinesTable).where(eq(gameCombinesTable.ownerId, ownerId));
  if (combines.length === 0) return [];
  const parts = await db.select({
    gameId: gameCombinePartsTable.gameId, partGameId: gameCombinePartsTable.partGameId,
    film: gameCombinePartsTable.filmObjectPath, durationMs: gameCombinePartsTable.filmDurationMs,
    teamScore: sql<number>`(${gameCombinePartsTable.snapshot}->>'teamScore')::int`,
    opponentScore: sql<number>`(${gameCombinePartsTable.snapshot}->>'opponentScore')::int`,
  }).from(gameCombinePartsTable).where(eq(gameCombinePartsTable.ownerId, ownerId)).orderBy(asc(gameCombinePartsTable.position));
  return combines.map((c) => ({
    gameId: c.gameId, status: c.status as CombinedGameInfo["status"], progress: c.progress, error: c.error,
    parts: parts.filter((p) => p.gameId === c.gameId).map((p) => ({
      gameId: p.partGameId, hasFilm: !!p.film, durationMs: p.durationMs, teamScore: p.teamScore, opponentScore: p.opponentScore,
    })),
  }));
}

// ── Joining several films into one ───────────────────────────────────────────

let working: Promise<void> | null = null;
let runAgain = false;
let active: { gameId: number; controller: AbortController } | null = null;
let sweepTimer: NodeJS.Timeout | undefined;
const retryWakeup = createOneShotWakeup(() => runJoinWorkerOnce(), (err) => logger.warn({ err }, "Film join wake-up failed"));

function abortJoin(gameId: number) {
  if (active?.gameId === gameId) active.controller.abort();
}
function wakeJoinWorker() {
  void runJoinWorkerOnce().catch((err) => logger.error({ err }, "Film join worker failed"));
}

export function startGameCombineWorker(): void {
  if (sweepTimer) return;
  // A back-up: drainJoins() already wakes itself when a cut-off join's lease ends.
  sweepTimer = setInterval(wakeJoinWorker, getBackgroundSweepIntervalMs());
  sweepTimer.unref();
  wakeJoinWorker();
}

/** One film at a time: the production server has a single CPU. */
export function runJoinWorkerOnce(): Promise<void> {
  runAgain = true;
  working ??= drainJoins().finally(() => { working = null; });
  return working;
}

async function drainJoins(): Promise<void> {
  while (runAgain) {
    runAgain = false;
    while (await joinNext()) { /* keep going until nothing is due */ }
  }
  const next = await db.execute(sql`
    SELECT MIN(GREATEST(COALESCE(lease_expires_at, 'epoch'), COALESCE(next_attempt_at, 'epoch'))) AS at
    FROM game_combines WHERE status = 'joining'`);
  if (next.rows[0]?.at) retryWakeup.scheduleAt(new Date(String(next.rows[0].at)));
}

async function measureFilm(objectPath: string): Promise<number | null> {
  const file = await storage.getObjectEntityFile(objectPath);
  const packets = await scanVideoPackets(file.createReadStream());
  return packets?.durationMs ?? await probeStoredVideoDurationMs(objectPath);
}

async function withFilmUrls<T>(paths: string[], signal: AbortSignal, work: (urls: string[]) => Promise<T>, urls: string[] = []): Promise<T> {
  if (urls.length === paths.length) return work(urls);
  return withObjectRangeServer(paths[urls.length], signal, (url) => withFilmUrls(paths, signal, work, [...urls, url]));
}

class WrongLengthError extends Error {
  constructor() { super("The joined film is not as long as its parts"); }
}

function segmentStore(folder: string, signal: AbortSignal, onSaved: () => void): SegmentStore {
  const at = (index: number) => `${folder}${String(index).padStart(6, "0")}.ts`;
  return {
    async saved() {
      let count = 0;
      while (await storage.checkObjectEntityExists(at(count))) count++;
      return count;
    },
    async put(index, localPath) {
      await storage.uploadLocalFileToObjectPath(localPath, at(index), "video/mp2t", signal);
      onSaved();
    },
    async read(index) { return (await storage.getObjectEntityFile(at(index))).createReadStream(); },
  };
}

/** Named after what goes in, so another try finds the pieces and other films never do. */
function piecesFolder(ownerId: number, parts: Pick<PartRow, "filmObjectPath" | "filmDurationMs">[]): string {
  const name = createHash("sha256").update(JSON.stringify(parts.map((p) => [p.filmObjectPath, p.filmDurationMs]))).digest("hex").slice(0, 24);
  return `/objects/uploads/${ownerId}/join-${name}/`;
}

/** One dropped connection used to leave the rest behind, gigabytes of it. */
async function removePieces(folder: string, gameId: number): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try { return await storage.deleteObjectEntityPrefix(folder); } catch (err) {
      if (attempt >= 5) return void logger.warn({ err, gameId }, "Join pieces not removed; the next server start tries again");
      await new Promise((done) => setTimeout(done, attempt * PIECES_RETRY_MS));
    }
  }
}

/** Lets players and the clip maker jump to any moment of a joined film. Returns false when there is nothing to do. */
async function indexFilm(objectPath: string, ownerId: number, durationMs: number): Promise<boolean> {
  const file = await storage.getObjectEntityFile(objectPath);
  const [{ size }] = await file.getMetadata();
  const index = await buildFilmIndex(Number(size), durationMs, async (start, end) => {
    const chunks: Buffer[] = [];
    for await (const chunk of file.createReadStream({ start, end })) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  });
  if (!index) return false;
  await storage.wrapObjectEntity(objectPath, ownerId, index.head, index.tail);
  return true;
}

/** Joined films made before films got an index, or whose index didn't get saved. */
export async function indexJoinedFilms(): Promise<void> {
  const films = await db.select({ gameId: gamesTable.id, ownerId: gameCombinesTable.ownerId, path: gamesTable.videoObjectPath, evidence: gamesTable.videoPacketEvidence, parts: sql<string[]>`ARRAY(SELECT film_object_path FROM game_combine_parts p WHERE p.game_id = ${gamesTable.id})` })
    .from(gameCombinesTable).innerJoin(gamesTable, eq(gamesTable.id, gameCombinesTable.gameId)).where(eq(gameCombinesTable.status, "ready"));
  for (const { gameId, ownerId, path, evidence, parts } of films) {
    // Only the joined copy: a recording as it was saved is never touched.
    if (!path || evidence?.objectPath !== path || parts.includes(path)) continue;
    await indexFilm(path, ownerId, evidence.durationMs)
      .then((done) => { if (done) logger.info({ gameId }, "Joined film indexed"); })
      .catch((err) => logger.warn({ err, gameId }, "Joined film could not be indexed"));
  }
}

/** Reels of a combined game that broke off for a technical reason get another go when the server starts, usually with a new version. */
export async function restartBrokenReels(): Promise<void> {
  const broken = (status: typeof gamesTable.highlightStatus | typeof gamesTable.lowlightStatus, error: typeof gamesTable.highlightError | typeof gamesTable.lowlightError) =>
    and(eq(status, "failed"), sql`${error} LIKE '% generation failed. Please try again.'`);
  const combined = inArray(gamesTable.id, db.select({ id: gameCombinesTable.gameId }).from(gameCombinesTable).where(eq(gameCombinesTable.status, "ready")));
  const rows = [
    ...await db.update(gamesTable).set({ highlightStatus: "idle", highlightError: null }).where(and(combined, broken(gamesTable.highlightStatus, gamesTable.highlightError))).returning({ id: gamesTable.id }),
    ...await db.update(gamesTable).set({ lowlightStatus: "idle", lowlightError: null }).where(and(combined, broken(gamesTable.lowlightStatus, gamesTable.lowlightError))).returning({ id: gamesTable.id }),
  ];
  for (const gameId of new Set(rows.map((r) => r.id))) {
    logger.info({ gameId }, "Making a combined game's reels again");
    await queueUploadedGameReels(gameId).catch((err) => logger.warn({ err, gameId }, "Reels for a combined game were not queued"));
  }
}

/** Clears pieces an earlier run could not remove. Only finished games: a waiting join still needs its own. */
export async function removeLeftoverPieces(): Promise<void> {
  const rows = await db.select({ gameId: gameCombinePartsTable.gameId, ownerId: gameCombinePartsTable.ownerId, filmObjectPath: gameCombinePartsTable.filmObjectPath, filmDurationMs: gameCombinePartsTable.filmDurationMs })
    .from(gameCombinePartsTable).innerJoin(gameCombinesTable, eq(gameCombinesTable.gameId, gameCombinePartsTable.gameId))
    .where(eq(gameCombinesTable.status, "ready")).orderBy(asc(gameCombinePartsTable.gameId), asc(gameCombinePartsTable.position));
  for (const gameId of new Set(rows.map((r) => r.gameId))) {
    const films = rows.filter((r) => r.gameId === gameId && r.filmObjectPath);
    if (films.length > 1) await removePieces(piecesFolder(films[0].ownerId, films), gameId);
  }
}

async function joinNext(): Promise<boolean> {
  const token = randomUUID();
  const claimed = await db.execute(sql`
    UPDATE game_combines SET run_token = ${token}::uuid, lease_expires_at = ${LEASE}, attempts = attempts + 1, progress = 0, updated_at = NOW()
    WHERE game_id = (
      SELECT c.game_id FROM game_combines c JOIN users u ON u.id = c.owner_id AND u.deletion_status = 'active'
      WHERE c.status = 'joining' AND (c.lease_expires_at IS NULL OR c.lease_expires_at < NOW())
        AND (c.next_attempt_at IS NULL OR c.next_attempt_at <= NOW())
      ORDER BY c.updated_at LIMIT 1 FOR UPDATE OF c SKIP LOCKED)
    RETURNING game_id, owner_id, attempts`);
  const job = claimed.rows[0];
  if (!job) return false;
  const gameId = Number(job.game_id);
  const ownerId = Number(job.owner_id);
  const controller = new AbortController();
  active = { gameId, controller };
  let percent = 0;
  let output: string | null = null;
  let published = false;
  let advanced = false;
  let pieces: string | null = null;
  const heartbeat = setInterval(() => {
    void db.execute(sql`
      UPDATE game_combines SET lease_expires_at = ${LEASE}, progress = ${percent}
      WHERE game_id = ${gameId} AND run_token = ${token}::uuid RETURNING game_id`)
      .then((r) => { if (r.rows.length === 0) controller.abort(); })
      .catch((err) => logger.warn({ err, gameId }, "Film join heartbeat failed"));
  }, 10_000);
  try {
    const rows = await db.select().from(gameCombinePartsTable).where(eq(gameCombinePartsTable.gameId, gameId)).orderBy(asc(gameCombinePartsTable.position));
    const parts = rows.filter((p) => p.filmObjectPath);
    for (const part of parts) {
      if (part.filmDurationMeasured) continue;
      const length = await measureFilm(part.filmObjectPath!);
      controller.signal.throwIfAborted();
      if (!length) throw new Error("One of the recordings has no readable length");
      part.filmDurationMs = length;
      part.filmDurationMeasured = true;
      await db.update(gameCombinePartsTable).set({ filmDurationMs: length, filmDurationMeasured: true })
        .where(and(eq(gameCombinePartsTable.id, part.id), eq(gameCombinePartsTable.filmObjectPath, part.filmObjectPath!)));
    }
    const expectedMs = parts.reduce((sum, p) => sum + p.filmDurationMs!, 0);
    logger.info({ gameId, parts: parts.length, expectedMs }, "Joining a combined game's films");
    const saveFilm = async (contentType: string, write: (stream: PassThrough) => Promise<FilmLength>) => {
      const stream = new PassThrough({ highWaterMark: 256 * 1024 });
      const upload = storage.uploadReadableStreamAsObjectEntity(stream, ownerId, contentType);
      upload.catch((err) => stream.destroy(err));
      let packets: FilmLength;
      try { packets = await write(stream); } catch (err) {
        await upload.then((p) => storage.deleteObjectEntity(p)).catch(() => {});
        throw err;
      }
      output = await upload;
      if (Math.abs(packets.durationMs - expectedMs) > 2_000) {
        logger.warn({ gameId, expectedMs, ...packets }, "The joined film has the wrong length");
        await storage.deleteObjectEntity(output).catch(() => {});
        output = null;
        throw new WrongLengthError();
      }
      // The film is whole and plays without it, only slowly, so this never fails the join.
      await indexFilm(output, ownerId, packets.durationMs).catch((err) => logger.warn({ err, gameId }, "The joined film has no index yet; the next server start tries again"));
      return packets;
    };
    const onProgress = (n: number) => { percent = n; };
    const { signal } = controller;
    const packets = await withFilmUrls(parts.map((p) => p.filmObjectPath!), signal, async (urls) => {
      const sources: JoinSource[] = urls.map((url, i) => ({ url, durationMs: parts[i].filmDurationMs! }));
      const folder = piecesFolder(ownerId, parts);
      const format = await sharedFormat(urls, signal);
      signal.throwIfAborted();
      if (format) {
        try {
          const made = await saveFilm(format.container === "webm" ? "video/webm" : "video/mp4", (output) => copyFilms({ sources, format, output, signal, onProgress }));
          pieces = folder; // an earlier try may have left some
          return made;
        } catch (err) {
          signal.throwIfAborted();
          logger.warn({ err, gameId }, "Films could not be put end to end as they are; re-encoding them");
          percent = 0;
        }
      }
      const store = segmentStore(folder, signal, () => { advanced = true; });
      try {
        const { segments } = await encodeFilms({ sources, store, signal, onProgress });
        const made = await saveFilm("video/mp4", (output) => assembleFilm({ store, segments, output, signal }));
        pieces = folder;
        return made;
      } catch (err) {
        // Pieces that add up to the wrong film, or to one nobody wants any more, are no use to the next try.
        if (err instanceof WrongLengthError) { pieces = folder; advanced = false; }
        if (signal.aborted) pieces = folder;
        throw err;
      }
    });
    published = await publishJoinedFilm(gameId, ownerId, token, parts, output!, packets);
    if (published) logger.info({ gameId, durationMs: packets.durationMs }, "Combined game's film is ready");
  } catch (err) {
    const superseded = controller.signal.aborted;
    logger.warn({ err, gameId, superseded }, "Joining a combined game's films stopped");
    // A try that saved new pieces got further, so it doesn't count towards giving up.
    const final = !advanced && Number(job.attempts) >= MAX_JOIN_ATTEMPTS;
    // The token check leaves a job alone when a newer film or Separate took over.
    await db.execute(sql`
      UPDATE game_combines SET run_token = NULL, lease_expires_at = NULL, progress = 0, updated_at = NOW(),
        status = ${final ? "failed" : "joining"},
        error = ${final ? "The videos could not be joined." : null},
        ${advanced ? sql`attempts = 0,` : sql``}
        next_attempt_at = ${final ? null : sql`NOW() + INTERVAL '1 minute' * ${Number(job.attempts)}`}
      WHERE game_id = ${gameId} AND run_token = ${token}::uuid`).catch((e) => logger.error({ err: e, gameId }, "Film join status not saved"));
  } finally {
    clearInterval(heartbeat);
    active = null;
    if (pieces) await removePieces(pieces, gameId);
    if (output && !published) await storage.deleteObjectEntity(output).catch((err) => logger.warn({ err, gameId }, "Unused joined film not removed"));
  }
  return true;
}

async function publishJoinedFilm(
  gameId: number, ownerId: number, token: string, used: PartRow[], objectPath: string,
  packets: { durationMs: number; coveredDurationMs: number },
): Promise<boolean> {
  cancelHighlightGeneration(gameId);
  cancelProxyBuild(gameId);
  const cleanups: Array<() => Promise<unknown>> = [];
  const ok = await db.transaction(async (tx) => {
    const [game] = await tx.select().from(gamesTable).where(and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId))).for("update");
    const [combine] = await tx.select().from(gameCombinesTable).where(eq(gameCombinesTable.gameId, gameId)).for("update");
    if (!game || !combine || combine.runToken !== token) return false;
    const parts = await lockParts(tx, gameId);
    const usedPaths = used.map((p) => p.filmObjectPath).join("|");
    if (parts.filter((p) => p.filmObjectPath).map((p) => p.filmObjectPath).join("|") !== usedPaths) return false;
    const current = await tx.select().from(gameEventsTable).where(eq(gameEventsTable.gameId, gameId))
      .orderBy(asc(gameEventsTable.videoTimestampMs), asc(gameEventsTable.id));
    const { layout, events } = relayoutCombinedEvents(combine.layout as CombineLayout, timings(parts, "all"), current);
    const highlight = await captureAndInvalidateHighlight(tx, gameId, ownerId);
    const lowlight = await captureAndInvalidateLowlight(tx, gameId, ownerId);
    cleanups.push(() => cleanupCapturedHighlightDerivatives(highlight), () => cleanupCapturedLowlightDerivatives(lowlight));
    if (game.videoObjectPath) await retainGameMasterFilm(tx, ownerId, gameId, game.videoObjectPath);
    await retainGameMasterFilm(tx, ownerId, gameId, objectPath);
    await writeEvents(tx, gameId, events);
    await tx.update(gamesTable).set({
      videoObjectPath: objectPath, videoDurationMs: packets.durationMs, videoPacketEvidence: { objectPath, ...packets },
      expectedRecordingDurationMs: used.reduce((sum, p) => sum + p.filmDurationMs!, 0),
      videoOffsetMs: layout.offsetMs > 0 ? layout.offsetMs : null, videoHalf2StartMs: null, videoHalftimeGapMs: null,
      ...noProxy, ...noReels,
    }).where(eq(gamesTable.id, gameId));
    await tx.update(gameCombinesTable).set({
      status: "ready", progress: 100, error: null, layout, runToken: null, leaseExpiresAt: null, nextAttemptAt: null, updatedAt: new Date(),
    }).where(eq(gameCombinesTable.gameId, gameId));
    return true;
  });
  if (!ok) return false;
  await Promise.allSettled(cleanups.map((run) => run()));
  await afterFilmChange(gameId, ownerId, false);
  return true;
}
