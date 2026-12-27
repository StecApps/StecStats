import { Router, type IRouter } from "express";
import { and, eq, gte, inArray, isNull, lt } from "drizzle-orm";
import { db, gamesTable, playerGameStatsTable, playersTable, teamsTable, usersTable } from "@workspace/db";
import { CreateSeasonExportBody, CreateSeasonExportResponse } from "@workspace/api-zod";
import { buildSeasonWorkbook, seasonFileName, seasonRows } from "@workspace/season-export";
import { computePoints } from "../lib/stats";
import { createSeasonExportToken, readSeasonExportToken } from "../lib/seasonExportToken";
import { requireAuth } from "../middlewares/requireAuth";

const router: IRouter = Router();

const EXCEL = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

router.post("/exports/season", requireAuth, async (req, res) => {
  const { seasonYear, teamId, playerId } = CreateSeasonExportBody.parse(req.body);
  const ownerId = req.appUser!.id;
  const player = playerId === undefined ? undefined : await db.query.playersTable.findFirst({
    where: and(eq(playersTable.id, playerId), eq(playersTable.ownerId, ownerId)),
  });
  if (playerId !== undefined && !player) {
    res.status(404).json({ error: "Player not found" });
    return;
  }
  res.json(CreateSeasonExportResponse.parse({
    path: `/api/exports/season/${createSeasonExportToken({ ownerId, seasonYear, teamId, playerId })}`,
    fileName: seasonFileName(seasonYear, player?.name),
  }));
});

// Opened by the phone's own browser, so the signed link is the permission.
router.get("/exports/season/:token", async (req, res) => {
  const request = readSeasonExportToken(String(req.params.token));
  if (!request) {
    res.status(410).type("text/plain").send("This download link has expired. Go back to StecStats and tap Excel again.");
    return;
  }
  const { ownerId, seasonYear, teamId, playerId } = request;
  const owner = await db.query.usersTable.findFirst({ where: eq(usersTable.id, ownerId) });
  if (!owner || owner.deletionStatus !== "active") {
    res.sendStatus(404);
    return;
  }

  // Every read below is limited to the account the link was made for.
  const teams = (await db.select().from(teamsTable).where(and(
    eq(teamsTable.ownerId, ownerId),
    ...(teamId === undefined ? [] : [eq(teamsTable.id, teamId)]),
  ))).filter((team) => team.sport !== "soccer");
  const teamNames = new Map(teams.map((team) => [team.id, team.name]));
  const games = teams.length ? await db.select().from(gamesTable).where(and(
    eq(gamesTable.ownerId, ownerId),
    inArray(gamesTable.teamId, [...teamNames.keys()]),
    isNull(gamesTable.mergedIntoGameId),
    // Seasons run August 1 through July 31, the same as in both apps.
    ...(seasonYear === undefined ? [] : [gte(gamesTable.date, `${seasonYear}-08-01`), lt(gamesTable.date, `${seasonYear + 1}-08-01`)]),
  )) : [];
  const lines = games.length ? await db
    .select({ stat: playerGameStatsTable, playerName: playersTable.name })
    .from(playerGameStatsTable)
    .innerJoin(playersTable, and(eq(playerGameStatsTable.playerId, playersTable.id), eq(playersTable.ownerId, ownerId)))
    .where(inArray(playerGameStatsTable.gameId, games.map((game) => game.id))) : [];

  const rows = seasonRows(games.map((game) => ({
    ...game,
    teamName: teamNames.get(game.teamId) ?? "",
    stats: lines
      .filter(({ stat }) => stat.gameId === game.id && !stat.goals && !stat.saves)
      .map(({ stat, playerName }) => ({ ...stat, playerName, points: computePoints(stat) })),
  })), playerId);
  const playerName = playerId === undefined ? undefined : lines.find(({ stat }) => stat.playerId === playerId)?.playerName;

  const file = await (await buildSeasonWorkbook(rows)).xlsx.writeBuffer();
  res.set("Cache-Control", "private, no-store");
  res.set("X-Robots-Tag", "noindex");
  res.attachment(seasonFileName(seasonYear, playerName));
  res.type(EXCEL).send(Buffer.from(file));
});

export default router;
