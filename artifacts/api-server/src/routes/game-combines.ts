import type { IRouter } from "express";
import { MergeGamesBody, MergeGamesResponse } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { CombineError, combineGames, listCombinedGames, retryJoin, separateGame } from "../lib/gameCombines";

const isScore = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 999;

/** Extras the generated client does not know about yet: playing order and the final score. */
function combineOptions(body: unknown): { partOrder?: number[]; score?: { teamScore: number; opponentScore: number } } {
  const { partOrder, teamScore, opponentScore } = (body ?? {}) as Record<string, unknown>;
  if (partOrder !== undefined && !(Array.isArray(partOrder) && partOrder.every((id) => Number.isInteger(id)))) {
    throw new CombineError(400, "The playing order must list every part once.");
  }
  if ((teamScore !== undefined || opponentScore !== undefined) && !(isScore(teamScore) && isScore(opponentScore))) {
    throw new CombineError(400, "Enter both final scores as numbers from 0 to 999.");
  }
  return {
    ...(partOrder ? { partOrder: partOrder as number[] } : {}),
    ...(isScore(teamScore) && isScore(opponentScore) ? { score: { teamScore, opponentScore } } : {}),
  };
}

/** Registered before /games/:gameId, so "combines" is never read as a game id. */
export function registerCombineRoutes(router: IRouter, serializeGame: (gameId: number, ownerId: number) => Promise<unknown>): void {
  router.get("/games/combines", requireAuth, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ combines: await listCombinedGames(req.appUser!.id) });
  });

  /**
   * Combine 2-10 separately saved parts into one game. The stats and plays are
   * together straight away; several films are joined in the background and the
   * game shows how far along that is. Every part is kept and can be separated.
   */
  router.post("/games/merge", requireAuth, async (req, res) => {
    const body = MergeGamesBody.parse(req.body);
    const ownerId = req.appUser!.id;
    try {
      await combineGames({
        ownerId, primaryGameId: body.primaryGameId, secondaryGameIds: body.secondaryGameIds, ...combineOptions(req.body),
      });
    } catch (err) {
      if (err instanceof CombineError) return void res.status(err.status).json({ error: err.message });
      throw err;
    }
    req.log.info({ gameId: body.primaryGameId, parts: body.secondaryGameIds.length + 1 }, "Games combined");
    res.json(MergeGamesResponse.parse(await serializeGame(body.primaryGameId, ownerId)));
  });

  router.post("/games/:gameId/combine/retry", requireAuth, async (req, res) => {
    const gameId = Number(req.params.gameId);
    if (!Number.isInteger(gameId)) return void res.status(400).json({ error: "Invalid gameId" });
    if (!await retryJoin(gameId, req.appUser!.id)) return void res.status(409).json({ error: "There is no failed video join to retry." });
    res.status(202).json({ ok: true });
  });

  router.post("/games/:gameId/separate", requireAuth, async (req, res) => {
    const gameId = Number(req.params.gameId);
    if (!Number.isInteger(gameId)) return void res.status(400).json({ error: "Invalid gameId" });
    try {
      res.json({ gameIds: await separateGame(gameId, req.appUser!.id) });
    } catch (err) {
      if (err instanceof CombineError) return void res.status(err.status).json({ error: err.message });
      throw err;
    }
  });
}
