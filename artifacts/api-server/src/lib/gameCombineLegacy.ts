import { and, asc, eq, inArray } from "drizzle-orm";
import { db, gameCombinePartsTable, gameCombinesTable, gameEventsTable, gamesTable, playerGameStatsTable } from "@workspace/db";
import type { CombineLayout } from "./gameCombineLayout";
import { STAT_FIELDS, addStats, afterFilmChange, noReels, statLine, type PartSnapshot, type SavedEvent, type StatLine } from "./gameCombines";
import { logger } from "./logger";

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
