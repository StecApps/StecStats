import { and, asc, eq, inArray } from "drizzle-orm";
import { db, gameCombinePartsTable, gameCombinesTable, gameEventsTable, gamesTable, playerGameStatsTable } from "@workspace/db";
import type { CombineLayout } from "./gameCombineLayout";
import { STAT_FIELDS, addStats, afterFilmChange, noReels, statLine, type PartSnapshot, type SavedEvent, type StatLine } from "./gameCombines";
import { captureAndInvalidateHighlight, captureAndInvalidateLowlight, cleanupCapturedHighlightDerivatives, cleanupCapturedLowlightDerivatives } from "./highlightDerivatives";
import { cancelHighlightGeneration } from "./highlightGenerator";
import { queueUploadedGameReels } from "./autoGameReels";
import { logger } from "./logger";
import { eventFilmTime } from "./recordingIntegrity";

/**
 * Games merged by the old code when only the later part had a film. That code
 * shifted the later part's plays by the first part's length even though its
 * film was not there, so every clip was cut from the wrong moment, and it kept
 * no record of the parts. `splitMs` is that shift: plays before it belong to
 * the game itself, plays from it on belong to the part.
 */
const LEGACY_MERGES = [{ gameId: 314, partGameId: 316, splitMs: 974_795 }];

/** A make is saved as one play but counts as a make and an attempt. */
function statsFromEvents(events: SavedEvent[]): StatLine[] {
  const attempts: Record<string, (typeof STAT_FIELDS)[number]> = { ftMade: "ftAttempted", twoMade: "twoAttempted", threeMade: "threeAttempted" };
  return addStats(events.map((e) => {
    const line = statLine({ playerId: e.playerId } as StatLine);
    const field = e.statField as (typeof STAT_FIELDS)[number];
    line[field] += e.delta;
    if (attempts[field]) line[attempts[field]] += e.delta;
    return line;
  }));
}

/**
 * Splits today's box score between the parts. It may have been corrected since
 * the merge, so it wins over the plays: the later part gets what its plays
 * show, never more than is there, and the first part gets the rest.
 */
function splitStats(total: StatLine[], laterPlays: StatLine[]): { first: StatLine[]; later: StatLine[] } {
  const later = total.map((line) => {
    const played = laterPlays.find((p) => p.playerId === line.playerId);
    const share = statLine({ playerId: line.playerId } as StatLine);
    if (played) for (const f of STAT_FIELDS) share[f] = Math.min(line[f], played[f]);
    return share;
  });
  const first = total.map((line, i) => {
    const rest = { ...line };
    for (const f of STAT_FIELDS) rest[f] -= later[i][f];
    return rest;
  });
  return { first, later };
}

/** Gives an old merge its parts back, so its clips line up and a late film finds its place. Safe to run on every start. */
export async function adoptLegacyMerge(fix: { gameId: number; partGameId: number; splitMs: number }): Promise<boolean> {
  const { gameId, partGameId, splitMs } = fix;
  const ownerId = await db.transaction(async (tx) => {
    const rows = await tx.select().from(gamesTable).where(inArray(gamesTable.id, [gameId, partGameId])).orderBy(asc(gamesTable.id)).for("update");
    const game = rows.find((r) => r.id === gameId);
    const part = rows.find((r) => r.id === partGameId);
    if (!game?.ownerId || !part || part.ownerId !== game.ownerId || part.mergedIntoGameId !== gameId) return null;
    if (!game.videoObjectPath || game.videoObjectPath !== part.videoObjectPath || game.videoOffsetMs) return null;
    const done = await tx.select({ id: gameCombinesTable.gameId }).from(gameCombinesTable).where(eq(gameCombinesTable.gameId, gameId));
    if (done.length) return null;
    const events = await tx.select().from(gameEventsTable).where(eq(gameEventsTable.gameId, gameId)).orderBy(asc(gameEventsTable.videoTimestampMs));
    const stats = (await tx.select().from(playerGameStatsTable).where(eq(playerGameStatsTable.gameId, gameId))).map(statLine);
    const saved = (e: (typeof events)[number], shift: number): SavedEvent =>
      ({ playerId: e.playerId, statField: e.statField, delta: e.delta, videoTimestampMs: e.videoTimestampMs - shift, dailyVideoTimestampMs: null });
    const before = events.filter((e) => e.videoTimestampMs < splitMs).map((e) => saved(e, 0));
    const after = events.filter((e) => e.videoTimestampMs >= splitMs).map((e) => saved(e, splitMs));
    const split = splitStats(stats, statsFromEvents(after));
    const filmMs = part.videoDurationMs ?? game.videoDurationMs;
    const teamScore = game.teamScore - part.teamScore;
    const opponentScore = game.opponentScore - part.opponentScore;
    const first: PartSnapshot = {
      result: teamScore > opponentScore ? "W" : "L", teamScore, opponentScore, date: game.date, opponent: game.opponent,
      videoObjectPath: null, videoDurationMs: null, videoPacketEvidence: null, expectedRecordingDurationMs: null,
      videoOffsetMs: null, videoHalf2StartMs: null, videoHalftimeGapMs: null,
      stats: split.first, events: before,
    };
    const second: PartSnapshot = {
      result: part.result, teamScore: part.teamScore, opponentScore: part.opponentScore, date: part.date, opponent: part.opponent,
      videoObjectPath: part.videoObjectPath, videoDurationMs: part.videoDurationMs, videoPacketEvidence: part.videoPacketEvidence,
      expectedRecordingDurationMs: part.expectedRecordingDurationMs, videoOffsetMs: part.videoOffsetMs,
      videoHalf2StartMs: part.videoHalf2StartMs, videoHalftimeGapMs: part.videoHalftimeGapMs,
      stats: split.later, events: after,
    };
    const layout: CombineLayout = { version: 1, offsetMs: splitMs, parts: [
      { gameId, filmStartMs: null, filmDurationMs: null, offStartMs: 0, offEndMs: splitMs, offShiftMs: 0 },
      { gameId: partGameId, filmStartMs: splitMs, filmDurationMs: filmMs, offStartMs: null, offEndMs: null, offShiftMs: null },
    ] };
    await tx.insert(gameCombinePartsTable).values([
      { gameId, partGameId: gameId, ownerId: game.ownerId, position: 0, snapshot: first },
      { gameId, partGameId, ownerId: game.ownerId, position: 1, snapshot: second,
        filmObjectPath: part.videoObjectPath, filmDurationMs: filmMs, filmDurationMeasured: part.videoPacketEvidence?.objectPath === part.videoObjectPath },
    ]);
    await tx.insert(gameCombinesTable).values({ gameId, ownerId: game.ownerId, status: "ready", progress: 100, layout });
    await tx.update(gamesTable).set({ videoOffsetMs: splitMs, ...noReels,
      highlightObjectPath: null, highlightClipManifest: null, highlightPlaybackVersion: null, highlightStatus: "idle", highlightError: null, highlightRunToken: null, highlightLeaseExpiresAt: null,
    }).where(and(eq(gamesTable.id, gameId)));
    return game.ownerId;
  });
  if (ownerId == null) return false;
  await afterFilmChange(gameId, ownerId, false);
  logger.info({ gameId }, "Old merge corrected: its plays line up with its film again");
  return true;
}

export async function adoptLegacyMerges(): Promise<void> {
  for (const fix of LEGACY_MERGES) {
    await adoptLegacyMerge(fix).catch((err) => logger.error({ err, gameId: fix.gameId }, "Old merge could not be corrected"));
  }
}

/**
 * Plays tapped under one player whose box score was then moved to another by
 * hand. The box score was corrected but the plays were not, so their clips
 * carry the wrong name. Only the plays change here, never the box score.
 */
const MISFILED_PLAYS = [{ gameId: 314, fromPlayerId: 5, toPlayerId: 6 }];

/** Safe to run on every start: it does nothing unless the box score clearly says the plays belong to the other player. */
export async function refilePlays(fix: { gameId: number; fromPlayerId: number; toPlayerId: number }): Promise<boolean> {
  const { gameId, fromPlayerId, toPlayerId } = fix;
  const cleanups: Array<() => Promise<unknown>> = [];
  const ownerId = await db.transaction(async (tx) => {
    const [game] = await tx.select().from(gamesTable).where(eq(gamesTable.id, gameId)).for("update");
    const [combine] = await tx.select({ status: gameCombinesTable.status }).from(gameCombinesTable).where(eq(gameCombinesTable.gameId, gameId)).for("update");
    // A running join rewrites the plays when it finishes, so wait for the next start.
    if (!game?.ownerId || combine?.status !== "ready") return null;
    const events = await tx.select().from(gameEventsTable).where(eq(gameEventsTable.gameId, gameId));
    const moved = events.filter((e) => e.playerId === fromPlayerId);
    if (!moved.length) return null;
    const box = (await tx.select().from(playerGameStatsTable).where(eq(playerGameStatsTable.gameId, gameId))).map(statLine);
    const from = box.find((l) => l.playerId === fromPlayerId);
    const to = box.find((l) => l.playerId === toPlayerId);
    const [played] = statsFromEvents(events.filter((e) => e.playerId === fromPlayerId || e.playerId === toPlayerId)
      .map((e) => ({ ...e, playerId: toPlayerId })));
    if (!to || (from && STAT_FIELDS.some((f) => from[f] !== 0)) || STAT_FIELDS.some((f) => to[f] < played[f])) {
      logger.warn({ gameId }, "Plays left as they are: the box score doesn't say they belong to the other player");
      return null;
    }
    await tx.update(gameEventsTable).set({ playerId: toPlayerId })
      .where(and(eq(gameEventsTable.gameId, gameId), eq(gameEventsTable.playerId, fromPlayerId)));
    // Same for the saved parts, so Separate doesn't bring the wrong name back.
    for (const part of await tx.select().from(gameCombinePartsTable).where(eq(gameCombinePartsTable.gameId, gameId))) {
      const snapshot = part.snapshot as PartSnapshot;
      const own = snapshot.stats.find((l) => l.playerId === fromPlayerId);
      if (own && STAT_FIELDS.some((f) => own[f] !== 0)) continue;
      await tx.update(gameCombinePartsTable).set({
        snapshot: { ...snapshot, events: snapshot.events.map((e) => (e.playerId === fromPlayerId ? { ...e, playerId: toPlayerId } : e)) },
      }).where(eq(gameCombinePartsTable.id, part.id));
    }
    cancelHighlightGeneration(gameId);
    const highlight = await captureAndInvalidateHighlight(tx, gameId, game.ownerId);
    const lowlight = await captureAndInvalidateLowlight(tx, gameId, game.ownerId);
    cleanups.push(() => cleanupCapturedHighlightDerivatives(highlight), () => cleanupCapturedLowlightDerivatives(lowlight));
    await tx.update(gamesTable).set(noReels).where(eq(gamesTable.id, gameId));
    return game.ownerId;
  });
  if (ownerId == null) return false;
  await Promise.allSettled(cleanups.map((run) => run()));
  await queueUploadedGameReels(gameId).catch((err) => logger.warn({ err, gameId }, "Reels were not queued after moving plays"));
  logger.info({ gameId }, "Plays moved to the player the box score gives them to");
  return true;
}

export async function refileMisfiledPlays(): Promise<void> {
  for (const fix of MISFILED_PLAYS) {
    await refilePlays(fix).catch((err) => logger.error({ err, gameId: fix.gameId }, "Plays could not be moved"));
  }
}

/**
 * Plays saved by a phone whose play clock ran ahead of its film (each restart
 * of the recording added a little). `moves` gives each saved time and the
 * moment the play really happens in the film, read off the film itself.
 */
export type RetimeFix = { gameId: number; partGameId: number; moves: Array<{ fromMs: number; toMs: number }> };

/** Safe to run on every start: a play is moved only while it still has its wrong time. */
export async function retimePlays(fix: RetimeFix): Promise<boolean> {
  const { gameId, partGameId } = fix;
  const moves = new Map(fix.moves.map((m) => [m.fromMs, m.toMs]));
  const cleanups: Array<() => Promise<unknown>> = [];
  const done = await db.transaction(async (tx) => {
    const [game] = await tx.select().from(gamesTable).where(eq(gamesTable.id, gameId)).for("update");
    const [combine] = await tx.select().from(gameCombinesTable).where(eq(gameCombinesTable.gameId, gameId)).for("update");
    // A running join rewrites the plays when it finishes, so wait for the next start.
    if (!game?.ownerId || combine?.status !== "ready") return false;
    // The times below are film times of the first part, so it has to start the film.
    const part = (combine.layout as CombineLayout | null)?.parts.find((p) => p.gameId === partGameId);
    if (part?.filmStartMs !== 0) return false;
    const events = await tx.select().from(gameEventsTable).where(eq(gameEventsTable.gameId, gameId));
    const wrong = events.filter((e) => moves.has(eventFilmTime(e.videoTimestampMs, game)));
    if (!wrong.length) return false;
    for (const e of wrong) {
      const filmMs = eventFilmTime(e.videoTimestampMs, game);
      await tx.update(gameEventsTable).set({ videoTimestampMs: e.videoTimestampMs + moves.get(filmMs)! - filmMs }).where(eq(gameEventsTable.id, e.id));
    }
    // Same for the saved part, so Separate or a new join doesn't bring the wrong times back.
    const [saved] = await tx.select().from(gameCombinePartsTable)
      .where(and(eq(gameCombinePartsTable.gameId, gameId), eq(gameCombinePartsTable.partGameId, partGameId)));
    if (saved) {
      const snapshot = saved.snapshot as PartSnapshot;
      await tx.update(gameCombinePartsTable).set({
        snapshot: { ...snapshot, events: snapshot.events.map((e) => ({ ...e, videoTimestampMs: moves.get(e.videoTimestampMs) ?? e.videoTimestampMs })) },
      }).where(eq(gameCombinePartsTable.id, saved.id));
    }
    cancelHighlightGeneration(gameId);
    const highlight = await captureAndInvalidateHighlight(tx, gameId, game.ownerId);
    const lowlight = await captureAndInvalidateLowlight(tx, gameId, game.ownerId);
    cleanups.push(() => cleanupCapturedHighlightDerivatives(highlight), () => cleanupCapturedLowlightDerivatives(lowlight));
    await tx.update(gamesTable).set(noReels).where(eq(gamesTable.id, gameId));
    return true;
  });
  if (!done) return false;
  await Promise.allSettled(cleanups.map((run) => run()));
  await queueUploadedGameReels(gameId).catch((err) => logger.warn({ err, gameId }, "Reels were not queued after moving play times"));
  logger.info({ gameId }, "Play times moved to where the plays are in the film");
  return true;
}

/**
 * Read off the film frame by frame. Each new time is a second or two after
 * the play, as a tap would be, so the usual clip window holds all of it.
 */
export const LATE_PLAYS: RetimeFix[] = [{ gameId: 314, partGameId: 314, moves: [
  { fromMs: 518_687, toMs: 512_500 },
  { fromMs: 519_987, toMs: 513_000 },
  { fromMs: 599_162, toMs: 591_000 },
  // First set to 851.5 s, which showed a teammate's rebound a second earlier.
  { fromMs: 862_868, toMs: 855_500 },
  { fromMs: 851_500, toMs: 855_500 },
  { fromMs: 944_795, toMs: 936_000 },
] }];

export async function retimeLatePlays(): Promise<void> {
  for (const fix of LATE_PLAYS) {
    await retimePlays(fix).catch((err) => logger.error({ err, gameId: fix.gameId }, "Play times could not be moved"));
  }
}
