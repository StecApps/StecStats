import type { IRouter, RequestHandler } from "express";
import { and, eq, isNull } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { db, gamesTable, usersTable, teamsTable } from "@workspace/db";
import { GetGameParams } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { getEntitlementsForUser, isPro } from "../lib/entitlements";
import { ObjectStorageService } from "../lib/objectStorage";
import { queueBrandedFilm, readBrandedFilm } from "../lib/brandedFilmExports";
import { brandedHeaderTransform, getBrandedHeaderPatches } from "../lib/brandedFilmPlayback";
import { getBrandedHls } from "../lib/brandedFilmHls";
import { getBrandedInit } from "../lib/brandedFilmInit";

const storage = new ObjectStorageService();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const mediaBuckets = new Map<string, { count: number; resetAt: number }>();
// HLS needs a range request roughly every two seconds. Do not share the
// low-volume game-JSON limiter with segments (including families on one Wi-Fi).
const filmMediaRateLimit: RequestHandler = (req, res, next) => {
  const ip = String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "unknown").split(",")[0].trim();
  const now = Date.now(), prior = mediaBuckets.get(ip);
  if (!prior || prior.resetAt <= now) {
    if (mediaBuckets.size >= 4096) mediaBuckets.delete(mediaBuckets.keys().next().value!);
    mediaBuckets.set(ip, { count: 1, resetAt: now + 60_000 });
  } else if (++prior.count > 600) {
    res.setHeader("Retry-After", Math.ceil((prior.resetAt - now) / 1000));
    return void res.status(429).json({ error: "Too many video requests. Retry shortly." });
  }
  next();
};

export function registerFilmRoutes(
  router: IRouter,
  publicRateLimit: RequestHandler,
  mintDownload: (game: { id: number; ownerId: number; videoObjectPath: string }) => string,
) {
  // Download capability is scoped to the ORIGINAL master, never an HLS playlist.
  const brandedFilm: RequestHandler = async (req, res) => {
    const { gameId } = GetGameParams.parse(req.params);
    const game = await db.query.gamesTable.findFirst({
      where: and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, req.appUser!.id)),
    });
    if (!game?.videoObjectPath) return void res.status(404).json({ error: "Full recording not available" });
    if (!isPro(await getEntitlementsForUser(req.appUser!))) return void res.status(403).json({ error: "UPGRADE_REQUIRED" });
    res.setHeader("Cache-Control", "no-store");
    let job = await readBrandedFilm(gameId, req.appUser!.id);
    let generation: string | undefined;
    if (req.method === "POST" || job?.status === "ready") {
      const [meta] = await (await storage.getObjectEntityFile(game.videoObjectPath)).getMetadata();
      if (!meta.generation) return void res.status(503).json({ error: "Cannot verify recording version. Try again." });
      generation = String(meta.generation);
    }
    if (req.method === "POST") {
      await queueBrandedFilm(gameId, req.appUser!.id, game.videoObjectPath, generation!);
      job = await readBrandedFilm(gameId, req.appUser!.id);
    }
    if (!job || job.sourceObjectPath !== game.videoObjectPath ||
        (generation && job.sourceGeneration !== generation)) {
      return void res.json({ status: "not_started", progressSeconds: 0, totalSeconds: game.videoDurationMs ? game.videoDurationMs / 1000 : null });
    }
    const ready = job.status === "ready" && !!job.objectPath;
    res.json({
      status: job.status, progressSeconds: job.progressSeconds,
      totalSeconds: game.videoDurationMs ? game.videoDurationMs / 1000 : null, error: job.error,
      ...(ready ? {
        fileName: `StecStats-branded-full-game-${game.id}.mp4`,
        url: mintDownload({ id: game.id, ownerId: req.appUser!.id, videoObjectPath: job.objectPath! }),
      } : {}),
    });
  };
  router.get("/games/:gameId/branded-film", requireAuth, brandedFilm);
  router.post("/games/:gameId/branded-film", requireAuth, brandedFilm);

  router.get("/games/:gameId/film-download", requireAuth, async (req, res) => {
    const { gameId } = GetGameParams.parse(req.params);
    const game = await db.query.gamesTable.findFirst({
      where: and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, req.appUser!.id)),
    });
    if (!game?.videoObjectPath) return void res.status(404).json({ error: "Full recording not available" });
    if (!isPro(await getEntitlementsForUser(req.appUser!))) {
      return void res.status(403).json({ error: "UPGRADE_REQUIRED" });
    }
    const file = await storage.getObjectEntityFile(game.videoObjectPath);
    const [metadata] = await file.getMetadata();
    const contentType = metadata.contentType ?? "application/octet-stream";
    const extension = contentType.includes("webm") ? "webm" : contentType.includes("quicktime") ? "mov" : "mp4";
    const fileName = `StecStats-full-game-${game.id}.${extension}`;
    const url = mintDownload({ id: game.id, ownerId: req.appUser!.id, videoObjectPath: game.videoObjectPath });
    res.setHeader("Cache-Control", "no-store");
    res.json({ objectPath: game.videoObjectPath, contentType, fileName, url });
  });

  router.post("/games/:gameId/film-share", requireAuth, async (req, res) => {
    const { gameId } = GetGameParams.parse(req.params);
    const game = await db.query.gamesTable.findFirst({
      where: and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, req.appUser!.id)),
    });
    if (!game?.videoObjectPath) return void res.status(404).json({ error: "Full recording not available" });
    if (!isPro(await getEntitlementsForUser(req.appUser!))) return void res.status(403).json({ error: "UPGRADE_REQUIRED" });
    const branded = await readBrandedFilm(game.id, req.appUser!.id);
    if (branded?.status !== "ready" || !branded.objectPath || branded.sourceObjectPath !== game.videoObjectPath) {
      return void res.status(409).json({ error: "Prepare the branded video before creating a share link." });
    }
    const [sourceMeta] = await (await storage.getObjectEntityFile(game.videoObjectPath)).getMetadata();
    if (String(sourceMeta.generation) !== branded.sourceGeneration) {
      return void res.status(409).json({ error: "The recording has changed. Prepare a new branded copy before sharing." });
    }
    if (!game.filmShareToken) {
      await db.update(gamesTable).set({ filmShareToken: randomUUID() }).where(and(
        eq(gamesTable.id, gameId), eq(gamesTable.ownerId, req.appUser!.id), isNull(gamesTable.filmShareToken),
      ));
    }
    const current = await db.query.gamesTable.findFirst({
      where: and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, req.appUser!.id)),
    });
    if (!current?.filmShareToken) return void res.status(404).json({ error: "Game not found" });
    res.setHeader("Cache-Control", "no-store");
    res.json({ shareToken: current.filmShareToken });
  });

  router.delete("/games/:gameId/film-share", requireAuth, async (req, res) => {
    const { gameId } = GetGameParams.parse(req.params);
    const rows = await db.update(gamesTable).set({ filmShareToken: null }).where(and(
      eq(gamesTable.id, gameId), eq(gamesTable.ownerId, req.appUser!.id),
    )).returning({ id: gamesTable.id });
    if (!rows.length) return void res.status(404).json({ error: "Game not found" });
    res.sendStatus(204);
  });

  // A public capability is looked up each time; disabling sharing/account deletion revokes it.
  router.get("/games/public/:shareToken/film", publicRateLimit, async (req, res) => {
    const token = String(req.params.shareToken);
    if (!uuid.test(token)) return void res.status(404).json({ error: "Not found" });
    const game = await db.query.gamesTable.findFirst({ where: eq(gamesTable.filmShareToken, token) });
    if (!game?.videoObjectPath || !game.ownerId) return void res.status(404).json({ error: "Full film not available" });
    const owner = await db.query.usersTable.findFirst({ where: eq(usersTable.id, game.ownerId) });
    if (!owner || owner.deletionStatus !== "active") return void res.status(404).json({ error: "Not found" });
    const team = await db.query.teamsTable.findFirst({ where: eq(teamsTable.id, game.teamId) });
    const branded = await readBrandedFilm(game.id, game.ownerId);
    if (branded?.status !== "ready" || !branded.objectPath || branded.sourceObjectPath !== game.videoObjectPath) {
      return void res.status(404).json({ error: "Branded full film not available" });
    }
    const [sourceMeta] = await (await storage.getObjectEntityFile(game.videoObjectPath)).getMetadata();
    if (String(sourceMeta.generation) !== branded.sourceGeneration) {
      return void res.status(404).json({ error: "Branded full film not available" });
    }
    res.setHeader("Cache-Control", "no-store");
    let hlsUrl: string | undefined;
    try {
      const file = await storage.getObjectEntityFile(branded.objectPath);
      const [meta] = await file.getMetadata();
      const key = `${branded.objectPath}:${meta.generation}:${meta.size}`;
      await Promise.all([
        getBrandedHls(key, Number(meta.size), (start, end) => file.createReadStream({ start, end })),
        getBrandedInit(key, Number(meta.size), (start, end) => file.createReadStream({ start, end })),
      ]);
      hlsUrl = `/api/games/public/${token}/film-hls.m3u8`;
    } catch (err) { req.log.warn({ err }, "Branded HLS index unavailable; retaining branded MP4 playback"); }
    res.json({
      teamName: team?.name ?? "", opponent: game.opponent, date: game.date,
      result: game.result, teamScore: game.teamScore, opponentScore: game.opponentScore,
      // Serve the branded copy with range-safe legacy header correction, not a download URL.
      videoUrl: `/api/games/public/${token}/film-file`,
      hlsUrl,
      brandedAvailable: true,
    });
  });

  router.get(["/games/public/:shareToken/film-file", "/games/public/:shareToken/film-branded-file",
    "/games/public/:shareToken/film-stream.mp4", "/games/public/:shareToken/film-init.mp4",
    "/games/public/:shareToken/film-hls.m3u8"], filmMediaRateLimit, async (req, res) => {
    const token = String(req.params.shareToken);
    if (!uuid.test(token)) return void res.status(404).json({ error: "Not found" });
    const game = await db.query.gamesTable.findFirst({ where: eq(gamesTable.filmShareToken, token) });
    if (!game?.videoObjectPath || !game.ownerId) return void res.status(404).json({ error: "Not found" });
    const owner = await db.query.usersTable.findFirst({ where: eq(usersTable.id, game.ownerId) });
    if (!owner || owner.deletionStatus !== "active") return void res.status(404).json({ error: "Not found" });
    const branded = await readBrandedFilm(game.id, game.ownerId);
    if (!branded || branded.status !== "ready" || !branded.objectPath || branded.sourceObjectPath !== game.videoObjectPath) {
      return void res.status(404).json({ error: "Branded full film not available" });
    }
    const [sourceMeta] = await (await storage.getObjectEntityFile(game.videoObjectPath)).getMetadata();
    if (String(sourceMeta.generation) !== branded.sourceGeneration) {
      return void res.status(404).json({ error: "Branded full film not available" });
    }
    const file = await storage.getObjectEntityFile(branded.objectPath);
    const [meta] = await file.getMetadata();
    const size = Number(meta.size);
    if (!Number.isSafeInteger(size) || size <= 0) return void res.status(404).json({ error: "Recording unavailable" });
    if (req.path.endsWith("/film-init.mp4")) {
      try {
        const init = await getBrandedInit(`${branded.objectPath}:${meta.generation}:${meta.size}`, size,
          (start, end) => file.createReadStream({ start, end }));
        res.setHeader("Cache-Control", "private, no-store");
        res.type("video/mp4").send(init);
      } catch (err) {
        req.log.warn({ err }, "Could not serve branded initialization");
        res.status(503).json({ error: "Video initialization is unavailable. Please retry." });
      }
      return;
    }
    if (req.path.endsWith("/film-hls.m3u8")) {
      try {
        const playlist = await getBrandedHls(`${branded.objectPath}:${meta.generation}:${meta.size}`, size,
          (start, end) => file.createReadStream({ start, end }));
        res.setHeader("Cache-Control", "private, no-store");
        res.type("application/vnd.apple.mpegurl").send(playlist);
      } catch (err) {
        req.log.warn({ err }, "Could not serve branded HLS index");
        res.status(503).json({ error: "Video streaming is unavailable. Please retry." });
      }
      return;
    }
    const range = String(req.headers.range ?? "");
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (range && (!match || (!match[1] && !match[2]) || (!match[1] && Number(match[2]) <= 0))) { res.setHeader("Content-Range", `bytes */${size}`); return void res.sendStatus(416); }
    const start = match ? (match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))) : 0;
    const end = match ? (match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1) : size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) {
      res.setHeader("Content-Range", `bytes */${size}`); return void res.sendStatus(416);
    }
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Type", meta.contentType ?? "video/mp4");
    res.setHeader("Accept-Ranges", "bytes");
    if (req.query.download === "1") {
      const extension = String(meta.contentType).includes("webm") ? "webm" : String(meta.contentType).includes("quicktime") ? "mov" : "mp4";
      res.setHeader("Content-Disposition", `attachment; filename="StecStats-branded-full-game-${game.id}.${extension}"`);
    }
    res.setHeader("Content-Length", end - start + 1);
    if (match) { res.status(206); res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`); }
    if (req.method === "HEAD") return void res.end();
    try {
      const patches = await getBrandedHeaderPatches(
        `${branded.objectPath}:${meta.generation}`, size,
        (from, to) => file.createReadStream({ start: from, end: to }),
        () => getBrandedInit(`${branded.objectPath}:${meta.generation}:${meta.size}`, size,
          (from, to) => file.createReadStream({ start: from, end: to })),
      );
      await pipeline(file.createReadStream({ start, end }), brandedHeaderTransform(start, patches), res);
    }
    catch (err) { if (!res.destroyed) res.destroy(); req.log.warn({ err }, "Shared film transfer ended"); }
  });
}