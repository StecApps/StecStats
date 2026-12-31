import type { IRouter, RequestHandler } from "express";
import { and, eq } from "drizzle-orm";
import { db, gamesTable } from "@workspace/db";
import { requireAuth } from "../middlewares/requireAuth";
import { getEntitlementsForUser, isPro } from "../lib/entitlements";
import {
  claimFilmZoom, failFilmZoom, filmZoomEnabled, finishFilmZoom, isFilmZoomWorker, parseFilmZoomSettings,
  queueFilmZoom, readFilmZoom, reportFilmZoom, startFilmZoomUpload,
} from "../lib/filmZooms";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const shortText = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : null);

export function registerFilmZoomRoutes(router: IRouter): void {
  const switchedOn: RequestHandler = (_req, res, next) => {
    if (!filmZoomEnabled()) return void res.status(404).json({ error: "Not found" });
    res.setHeader("Cache-Control", "no-store");
    next();
  };

  const forGame: RequestHandler = async (req, res) => {
    const gameId = Number(req.params.gameId);
    if (!Number.isInteger(gameId) || gameId <= 0) return void res.status(400).json({ error: "Invalid gameId" });
    const ownerId = req.appUser!.id;
    const game = await db.query.gamesTable.findFirst({
      where: and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId)), columns: { videoObjectPath: true },
    });
    if (!game?.videoObjectPath) return void res.status(404).json({ error: "This game has no full recording." });
    if (!isPro(await getEntitlementsForUser(req.appUser!))) return void res.status(403).json({ error: "UPGRADE_REQUIRED" });
    if (req.method === "POST") {
      const settings = parseFilmZoomSettings(req.body);
      if (typeof settings === "string") return void res.status(400).json({ error: settings });
      if (!await queueFilmZoom(gameId, ownerId, game.videoObjectPath, settings)) {
        return void res.status(409).json({ error: "A zoomed copy of this game is already being made." });
      }
      req.log.info({ gameId, filmed: settings.filmed }, "Zoomed copy requested");
    }
    res.json(await readFilmZoom(gameId, ownerId, game.videoObjectPath));
  };
  router.get("/games/:gameId/film-zoom", switchedOn, requireAuth, forGame);
  router.post("/games/:gameId/film-zoom", switchedOn, requireAuth, forGame);

  // The computer that makes the copies. It holds one key and can only do these four things.
  const worker: RequestHandler = (req, res, next) => {
    if (!isFilmZoomWorker(req.headers.authorization)) return void res.status(401).json({ error: "Unauthorized" });
    next();
  };
  router.post("/film-zoom/claim", switchedOn, worker, async (_req, res) => {
    const job = await claimFilmZoom();
    if (!job) return void res.sendStatus(204);
    res.json(job);
  });
  router.post("/film-zoom/:gameId/:step", switchedOn, worker, async (req, res) => {
    const gameId = Number(req.params.gameId);
    const { runToken, progress, note, error, final } = (req.body ?? {}) as Record<string, unknown>;
    if (!Number.isInteger(gameId) || typeof runToken !== "string" || !uuid.test(runToken)) {
      return void res.status(400).json({ error: "Invalid job" });
    }
    const gone = () => void res.status(409).json({ error: "This job is no longer yours." });
    switch (req.params.step) {
      case "progress":
        return await reportFilmZoom(gameId, runToken, Number(progress) || 0) ? void res.json({ ok: true }) : gone();
      case "upload": {
        const uploadUrl = await startFilmZoomUpload(gameId, runToken);
        return uploadUrl ? void res.json({ uploadUrl }) : gone();
      }
      case "done":
        return await finishFilmZoom(gameId, runToken, shortText(note)) ? void res.json({ ok: true }) : gone();
      case "failed":
        return await failFilmZoom(gameId, runToken, shortText(error) ?? "The zoomed copy could not be made.", final === true)
          ? void res.json({ ok: true }) : gone();
      default:
        return void res.status(404).json({ error: "Not found" });
    }
  });
}
