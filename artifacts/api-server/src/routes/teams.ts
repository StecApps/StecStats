import { assessRecordingEvents } from "../lib/recordingIntegrity";
import { Router, type IRouter } from "express";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  db,
  teamsTable,
  gamesTable,
  playerGameStatsTable,
  playersTable,
  gameEventsTable,
} from "@workspace/db";
import {
  ListTeamsResponse,
  CreateTeamBody,
  CreateTeamResponse,
  GetTeamParams,
  GetTeamResponse,
  UpdateTeamParams,
  UpdateTeamBody,
  UpdateTeamResponse,
  DeleteTeamParams,
  ListTeamGamesParams,
  ListTeamGamesResponse,
  GetTeamHighlightParams,
  GetTeamHighlightResponse,
} from "@workspace/api-zod";
import { computePoints } from "../lib/stats";
import { requireAuth } from "../middlewares/requireAuth";
import { getEntitlementsForUser, getEntitlements, isPro } from "../lib/entitlements";
import { getCurrentSeasonStartDate } from "../lib/season";
import { gte } from "drizzle-orm";
import {
  countEligibleMomentsForTeam,
  generateTeamHighlight,
  maybeSendTeamHighlightNotification,
  GENERATOR_VERSION,
  PROXY_VERSION,
  MAX_PROXY_BUILD_DURATION_SEC,
} from "../lib/highlightGenerator";

const router: IRouter = Router();

// Free tier is limited to "current season only" -- modeled as a single team
// (season) per account. Enforced server-side (source of truth) -- the UI
// gate is cosmetic only.
const FREE_TEAM_LIMIT = 1;

// Guards against launching a second season-highlight generation while one is
// already running for the same team (survives concurrent requests).
const teamHighlightInFlight = new Set<number>();
// A DB status of "processing" older than this is considered abandoned (e.g.
// the server restarted mid-job) and may be retried. Must exceed MAX_JOB_MS:
// a legitimate first run may build per-game proxy videos, which can take an
// hour+. During deploy overlap the new instance must not stamp "failed" over
// a job still running on the old instance.
const STALE_PROCESSING_MS = 140 * 60 * 1000;
// Hard watchdog for a single season-highlight job (mirrors highlights.ts).
const MAX_JOB_MS = 130 * 60 * 1000;

function selectGameEventsForGames(gameIds: number[]) {
  return db
    .select({
      gameId: gameEventsTable.gameId,
      playerId: gameEventsTable.playerId,
      statField: gameEventsTable.statField,
      delta: gameEventsTable.delta,
      videoTimestampMs: gameEventsTable.videoTimestampMs,
      // Read the additive field through the row's JSON representation so
      // older databases without this column keep serving game lists. Once the
      // nullable column exists, PostgreSQL returns its stored value here.
      dailyVideoTimestampMs: sql<number | null>`(to_jsonb(${gameEventsTable}) ->> 'daily_video_timestamp_ms')::integer`,
    })
    .from(gameEventsTable)
    .where(inArray(gameEventsTable.gameId, gameIds))
    .orderBy(asc(gameEventsTable.videoTimestampMs));
}

function normalizeHighlightStatus(raw: string | null): "idle" | "processing" | "ready" | "failed" {
  if (raw === "processing" || raw === "ready" || raw === "failed") return raw;
  return "idle";
}

router.get("/teams", requireAuth, async (req, res) => {
  const teams = await db
    .select()
    .from(teamsTable)
    .where(eq(teamsTable.ownerId, req.appUser!.id))
    .orderBy(desc(teamsTable.createdAt));
  res.json(ListTeamsResponse.parse(teams));
});

router.post("/teams", requireAuth, async (req, res) => {
  const body = CreateTeamBody.parse(req.body);
  const ownerId = req.appUser!.id;

  const entitlements = await getEntitlementsForUser(req.appUser!);

  // Soccer teams require the Soccer add-on subscription.
  if (body.sport === "soccer" && !entitlements.hasSoccer) {
    res.status(403).json({
      error: "Soccer stat tracking requires the Soccer add-on ($5/mo). Add it from the Billing page.",
      code: "SOCCER_UPGRADE_REQUIRED",
    });
    return;
  }

  if (entitlements.plan === "free") {
    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(teamsTable)
      .where(eq(teamsTable.ownerId, ownerId));
    if (count >= FREE_TEAM_LIMIT) {
      res.status(403).json({
        error: `Free plan is limited to the current season (${FREE_TEAM_LIMIT} team). Upgrade to Pro for unlimited seasons.`,
        code: "UPGRADE_REQUIRED",
      });
      return;
    }
  }

  const [team] = await db
    .insert(teamsTable)
    .values({ ...body, ownerId })
    .returning();
  res.status(201).json(CreateTeamResponse.parse(team));
});

router.get("/teams/:teamId", requireAuth, async (req, res) => {
  const { teamId } = GetTeamParams.parse(req.params);
  const team = await db.query.teamsTable.findFirst({
    where: and(eq(teamsTable.id, teamId), eq(teamsTable.ownerId, req.appUser!.id)),
  });
  if (!team) {
    res.status(404).json({ error: "Team not found" });
    return;
  }
  res.json(GetTeamResponse.parse(team));
});

router.patch("/teams/:teamId", requireAuth, async (req, res) => {
  const { teamId } = UpdateTeamParams.parse(req.params);
  const body = UpdateTeamBody.parse(req.body);
  const [team] = await db
    .update(teamsTable)
    .set(body)
    .where(and(eq(teamsTable.id, teamId), eq(teamsTable.ownerId, req.appUser!.id)))
    .returning();
  if (!team) {
    res.status(404).json({ error: "Team not found" });
    return;
  }
  res.json(UpdateTeamResponse.parse(team));
});

router.delete("/teams/:teamId", requireAuth, async (req, res) => {
  const { teamId } = DeleteTeamParams.parse(req.params);
  await db
    .delete(teamsTable)
    .where(and(eq(teamsTable.id, teamId), eq(teamsTable.ownerId, req.appUser!.id)));
  res.status(204).send();
});

router.get("/teams/:teamId/games", requireAuth, async (req, res) => {
  const { teamId } = ListTeamGamesParams.parse(req.params);
  const team = await db.query.teamsTable.findFirst({
    where: and(eq(teamsTable.id, teamId), eq(teamsTable.ownerId, req.appUser!.id)),
  });
  if (!team) {
    res.status(404).json({ error: "Team not found" });
    return;
  }

  // Free plan: "current season only" -- a single team record can span
  // multiple real-world seasons of recorded games, so filter by date too.
  // Enforced server-side (source of truth) -- the UI gate is cosmetic only.
  const isFree = (await getEntitlementsForUser(req.appUser!)).plan === "free";
  const seasonStart = getCurrentSeasonStartDate();

  const games = await db
    .select()
    .from(gamesTable)
    .where(
      isFree
        ? and(
            eq(gamesTable.teamId, teamId),
            eq(gamesTable.ownerId, req.appUser!.id),
            gte(gamesTable.date, seasonStart),
            isNull(gamesTable.mergedIntoGameId),
          )
        : and(
            eq(gamesTable.teamId, teamId),
            eq(gamesTable.ownerId, req.appUser!.id),
            isNull(gamesTable.mergedIntoGameId),
          ),
    )
    .orderBy(gamesTable.date);

  const gameIds = games.map((g) => g.id);

  const statRows = gameIds.length
    ? await db
        .select({ stat: playerGameStatsTable, playerName: playersTable.name })
        .from(playerGameStatsTable)
        .innerJoin(
          playersTable,
          and(
            eq(playerGameStatsTable.playerId, playersTable.id),
            eq(playersTable.ownerId, req.appUser!.id),
          ),
        )
        .where(inArray(playerGameStatsTable.gameId, gameIds))
    : [];

  const statsByGame = new Map<number, typeof statRows>();
  for (const row of statRows) {
    const list = statsByGame.get(row.stat.gameId) ?? [];
    list.push(row);
    statsByGame.set(row.stat.gameId, list);
  }

  const eventRows = gameIds.length ? await selectGameEventsForGames(gameIds) : [];

  const eventsByGame = new Map<number, typeof eventRows>();
  for (const event of eventRows) {
    const list = eventsByGame.get(event.gameId) ?? [];
    list.push(event);
    eventsByGame.set(event.gameId, list);
  }

  const response = games.map((game) => ({
    ...assessRecordingEvents(game, eventsByGame.get(game.id) ?? []),
    expectedRecordingDurationMs: game.expectedRecordingDurationMs ?? null,
    id: game.id,
    teamId: game.teamId,
    teamName: team.name,
    opponent: game.opponent,
    date: game.date,
    result: game.result,
    teamScore: game.teamScore,
    opponentScore: game.opponentScore,
    videoObjectPath: game.videoObjectPath,
    highlightObjectPath: game.highlightObjectPath ?? null,
    highlightStatus: game.highlightStatus ?? null,
    highlightError: game.highlightError ?? null,
    videoProcessing: (() => {
      if (!game.videoObjectPath) return false;
      const durSec = (game.videoDurationMs ?? 0) / 1000;
      if (durSec <= 0 || durSec > MAX_PROXY_BUILD_DURATION_SEC) return false;
      return !(game.videoProxyObjectPath && (game.videoProxyVersion === PROXY_VERSION || game.videoProxyVersion === 6));
    })(),
    createdAt: game.createdAt,
    stats: (statsByGame.get(game.id) ?? []).map(({ stat, playerName }) => ({
      playerId: stat.playerId,
      playerName,
      ftMade: stat.ftMade,
      ftAttempted: stat.ftAttempted,
      twoMade: stat.twoMade,
      twoAttempted: stat.twoAttempted,
      threeMade: stat.threeMade,
      threeAttempted: stat.threeAttempted,
      points: computePoints(stat),
      assists: stat.assists,
      rebounds: stat.rebounds,
      steals: stat.steals,
      turnovers: stat.turnovers,
      blocks: stat.blocks,
      goals: stat.goals,
      shots: stat.shots,
      shotsOffTarget: stat.shotsOffTarget,
      saves: stat.saves,
      yellowCards: stat.yellowCards,
      redCards: stat.redCards,
    })),
    events: (eventsByGame.get(game.id) ?? []).map((event) => ({
      playerId: event.playerId,
      statField: event.statField,
      delta: event.delta,
      videoTimestampMs: event.videoTimestampMs,
      dailyVideoTimestampMs: event.dailyVideoTimestampMs,
    })),
  }));

  res.json(ListTeamGamesResponse.parse(response));
});

// ── GET /api/games — all games across all teams for the current user ─────────
router.get("/games", requireAuth, async (req, res) => {
  const ownerId = req.appUser!.id;

  const teams = await db
    .select()
    .from(teamsTable)
    .where(eq(teamsTable.ownerId, ownerId));

  if (teams.length === 0) {
    res.json([]);
    return;
  }

  const teamIds = teams.map((t) => t.id);
  const teamById = new Map(teams.map((t) => [t.id, t]));

  // No season filter here — this endpoint powers the mobile coach film room.
  // Coaches must be able to access every game they ever recorded regardless of
  // subscription plan. The "current season only" restriction applies only to
  // the web analytics dashboard (GET /api/teams/:teamId/games).
  const games = await db
    .select()
    .from(gamesTable)
    .where(
      and(
        inArray(gamesTable.teamId, teamIds),
        eq(gamesTable.ownerId, ownerId),
        isNull(gamesTable.mergedIntoGameId),
      ),
    )
    .orderBy(desc(gamesTable.date));

  const gameIds = games.map((g) => g.id);

  const statRows = gameIds.length
    ? await db
        .select({ stat: playerGameStatsTable, playerName: playersTable.name })
        .from(playerGameStatsTable)
        .innerJoin(
          playersTable,
          and(
            eq(playerGameStatsTable.playerId, playersTable.id),
            eq(playersTable.ownerId, ownerId),
          ),
        )
        .where(inArray(playerGameStatsTable.gameId, gameIds))
    : [];

  const statsByGame = new Map<number, typeof statRows>();
  for (const row of statRows) {
    const list = statsByGame.get(row.stat.gameId) ?? [];
    list.push(row);
    statsByGame.set(row.stat.gameId, list);
  }

  const eventRows = gameIds.length ? await selectGameEventsForGames(gameIds) : [];

  const eventsByGame = new Map<number, typeof eventRows>();
  for (const event of eventRows) {
    const list = eventsByGame.get(event.gameId) ?? [];
    list.push(event);
    eventsByGame.set(event.gameId, list);
  }

  const response = games.map((game) => {
    const team = teamById.get(game.teamId);
    return {
      ...assessRecordingEvents(game, eventsByGame.get(game.id) ?? []),
      expectedRecordingDurationMs: game.expectedRecordingDurationMs ?? null,
      id: game.id,
      teamId: game.teamId,
      teamName: team?.name ?? "Unknown",
      opponent: game.opponent,
      date: game.date,
      result: game.result,
      teamScore: game.teamScore,
      opponentScore: game.opponentScore,
      videoObjectPath: game.videoObjectPath,
      highlightObjectPath: game.highlightObjectPath ?? null,
      highlightStatus: game.highlightStatus ?? null,
      highlightError: game.highlightError ?? null,
      videoProcessing: (() => {
        if (!game.videoObjectPath) return false;
        const durSec = (game.videoDurationMs ?? 0) / 1000;
        if (durSec <= 0 || durSec > MAX_PROXY_BUILD_DURATION_SEC) return false;
        return !(game.videoProxyObjectPath && (game.videoProxyVersion === PROXY_VERSION || game.videoProxyVersion === 6));
      })(),
      createdAt: game.createdAt,
      stats: (statsByGame.get(game.id) ?? []).map(({ stat, playerName }) => ({
        playerId: stat.playerId,
        playerName,
        ftMade: stat.ftMade,
        ftAttempted: stat.ftAttempted,
        twoMade: stat.twoMade,
        twoAttempted: stat.twoAttempted,
        threeMade: stat.threeMade,
        threeAttempted: stat.threeAttempted,
        points: computePoints(stat),
        assists: stat.assists,
        rebounds: stat.rebounds,
        steals: stat.steals,
        turnovers: stat.turnovers,
        blocks: stat.blocks,
        goals: stat.goals,
        shots: stat.shots,
        shotsOffTarget: stat.shotsOffTarget,
        saves: stat.saves,
        yellowCards: stat.yellowCards,
        redCards: stat.redCards,
      })),
      events: (eventsByGame.get(game.id) ?? []).map((event) => ({
        playerId: event.playerId,
        statField: event.statField,
        delta: event.delta,
        videoTimestampMs: event.videoTimestampMs,
        dailyVideoTimestampMs: event.dailyVideoTimestampMs,
      })),
    };
  });

  res.json(ListTeamGamesResponse.parse(response));
});

router.get("/teams/:teamId/highlight", requireAuth, async (req, res) => {
  const { teamId } = GetTeamHighlightParams.parse(req.params);
  const team = await db.query.teamsTable.findFirst({
    where: and(eq(teamsTable.id, teamId), eq(teamsTable.ownerId, req.appUser!.id)),
  });
  if (!team) {
    res.status(404).json({ error: "Team not found" });
    return;
  }

  // Detect stale "processing" — job was abandoned (e.g. server restarted mid-run).
  // Reset to "failed" so the client shows a retry button instead of a permanent spinner.
  let highlightStatus = team.highlightStatus;
  let highlightError = team.highlightError;
  const startedAtMs = team.highlightStartedAt ? new Date(team.highlightStartedAt).getTime() : 0;
  const isStale =
    highlightStatus === "processing" &&
    !teamHighlightInFlight.has(teamId) &&
    Date.now() - startedAtMs > STALE_PROCESSING_MS;
  if (isStale) {
    highlightStatus = "failed";
    highlightError = "Generation timed out — tap Try Again to rebuild.";
    await db
      .update(teamsTable)
      .set({ highlightStatus, highlightError })
      .where(eq(teamsTable.id, teamId));
  }

  // Invalidate reels built by older clip-timing code (e.g. clips that ended
  // before the play happened). Reset to idle so the UI offers a fresh
  // Generate button instead of forever serving the stale cached reel.
  let highlightObjectPath = team.highlightObjectPath;
  if (
    highlightStatus === "ready" &&
    (team.highlightGeneratorVersion ?? 0) < GENERATOR_VERSION
  ) {
    highlightStatus = null;
    highlightError = null;
    highlightObjectPath = null;
    await db
      .update(teamsTable)
      .set({
        highlightStatus: null,
        highlightError: null,
        highlightObjectPath: null,
        highlightStartedAt: null,
      })
      .where(eq(teamsTable.id, teamId));
  }

  // Post-restart recovery: reel finished but server died before the flag write.
  // Fire the notification now so coaches aren't silently skipped.
  // maybeSendTeamHighlightNotification is idempotent (checks the flag itself),
  // so calling it here is safe even if the flag was already set.
  if (highlightStatus === "ready" && !team.highlightNotificationSent) {
    void maybeSendTeamHighlightNotification(team);
  }

  const eligibleMoments = await countEligibleMomentsForTeam(teamId);
  res.json(
    GetTeamHighlightResponse.parse({
      status: normalizeHighlightStatus(highlightStatus),
      highlightObjectPath: highlightObjectPath ?? null,
      error: highlightError ?? null,
      eligibleMoments,
    }),
  );
});

router.post("/teams/:teamId/highlight", requireAuth, async (req, res) => {
  const { teamId } = GetTeamHighlightParams.parse(req.params);
  const team = await db.query.teamsTable.findFirst({
    where: and(eq(teamsTable.id, teamId), eq(teamsTable.ownerId, req.appUser!.id)),
  });
  if (!team) {
    res.status(404).json({ error: "Team not found" });
    return;
  }

  const entitlements = await getEntitlementsForUser(req.appUser!);
  if (!isPro(entitlements)) {
    res.status(403).json({ error: "UPGRADE_REQUIRED", message: "Season highlight reels are a Pro feature" });
    return;
  }

  const eligibleMoments = await countEligibleMomentsForTeam(teamId);
  if (eligibleMoments === 0) {
    res.status(400).json({
      error: "No highlight-worthy moments were tagged across this team's recorded games",
    });
    return;
  }

  const startedAtMs = team.highlightStartedAt
    ? new Date(team.highlightStartedAt).getTime()
    : 0;
  const staleProcessing =
    team.highlightStatus === "processing" && Date.now() - startedAtMs > STALE_PROCESSING_MS;
  const alreadyRunning =
    teamHighlightInFlight.has(teamId) || (team.highlightStatus === "processing" && !staleProcessing);
  if (!alreadyRunning) {
    teamHighlightInFlight.add(teamId);
    await db
      .update(teamsTable)
      .set({
        highlightStatus: "processing",
        highlightError: null,
        highlightStartedAt: new Date(),
        // Reset so the completion notification fires for this new generation.
        highlightNotificationSent: false,
      })
      .where(eq(teamsTable.id, teamId));

    // Fire-and-forget: generation continues after the response is sent.
    void Promise.race([
      generateTeamHighlight(teamId),
      new Promise<void>((_, reject) => setTimeout(() => reject(new Error("timeout")), MAX_JOB_MS)),
    ])
      .catch(async (err) => {
        // Only stamp the timeout message when the watchdog actually fired —
        // any other failure already wrote a specific error in generateTeamHighlight.
        if ((err as Error)?.message !== "timeout") return;
        try {
          await db.update(teamsTable)
            .set({ highlightStatus: "failed", highlightError: "Generation timed out — tap Try Again to rebuild." })
            .where(eq(teamsTable.id, teamId));
        } catch { /* best-effort */ }
      })
      .finally(() => teamHighlightInFlight.delete(teamId));
  }

  res.status(202).json(
    GetTeamHighlightResponse.parse({
      status: "processing",
      highlightObjectPath: team.highlightObjectPath ?? null,
      error: null,
      eligibleMoments,
    }),
  );
});

export default router;
