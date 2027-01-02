import { timingSafeEqual } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, gameFilmZoomsTable, gamesTable, type FilmZoomSettings } from "@workspace/db";
import { getBackgroundSweepIntervalMs } from "./backgroundWorkerTiming";
import { logger } from "./logger";
import { ObjectStorageService } from "./objectStorage";

/**
 * Zoomed copies of game film. The heavy work runs on another computer
 * (services/film-zoom), so it never slows down reels or the website. That
 * computer asks for a job, downloads the film, and sends back a second film.
 * This file only keeps track. It never writes to the game or its recording.
 */

const storage = new ObjectStorageService();
const LEASE = sql`NOW() + INTERVAL '10 minutes'`;
const MAX_ATTEMPTS = 3;
const FILM_LINK_SEC = 6 * 60 * 60;
const WATCH_LINK_SEC = 4 * 60 * 60;

export const TEAM_COLORS = ["white", "gray", "black", "red", "orange", "gold", "green", "teal", "light blue", "blue", "navy", "purple", "pink"] as const;

/** Off until the worker's key is set, so merging this changes nothing on the site. */
export function filmZoomEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env["FILM_ZOOM_WORKER_KEY"] ?? "").length >= 32;
}

export function isFilmZoomWorker(authorization: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!filmZoomEnabled(env)) return false;
  const expected = Buffer.from(`Bearer ${env["FILM_ZOOM_WORKER_KEY"]}`);
  const given = Buffer.from(authorization ?? "");
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export async function applyFilmZoomSchema(): Promise<void> {
  if (!filmZoomEnabled()) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS game_film_zooms (
      game_id integer PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,
      owner_id integer NOT NULL,
      source_object_path text NOT NULL,
      settings jsonb NOT NULL,
      status text NOT NULL,
      progress double precision NOT NULL DEFAULT 0,
      object_path text,
      upload_object_path text,
      note text,
      error text,
      attempts integer NOT NULL DEFAULT 0,
      run_token uuid,
      lease_expires_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT NOW(),
      updated_at timestamptz NOT NULL DEFAULT NOW()
    )`);
}

/** What the page sent, checked. Returns the reason when it can't be used. */
export function parseFilmZoomSettings(body: unknown): FilmZoomSettings | string {
  const { filmed, outline, teams } = (body ?? {}) as Record<string, unknown>;
  if (filmed === "stand") {
    const isShare = (v: unknown): v is number => typeof v === "number" && v >= 0 && v <= 1;
    if (!Array.isArray(outline) || outline.length < 3 || outline.length > 12
      || !outline.every((p) => Array.isArray(p) && p.length === 2 && p.every(isShare))) {
      return "Tap at least three corners of the court on the video.";
    }
    const corners = outline as Array<[number, number]>;
    const area = Math.abs(corners.reduce((sum, [x, y], i) => {
      const [nx, ny] = corners[(i + 1) % corners.length];
      return sum + x * ny - nx * y;
    }, 0)) / 2;
    if (area < 0.03) return "That outline is too small. Tap the corners of the whole court.";
    return { filmed, outline: corners };
  }
  if (filmed === "hand") {
    const picked = teams ?? [];
    if (!Array.isArray(picked) || picked.length > 2 || new Set(picked).size !== picked.length
      || !picked.every((t) => (TEAM_COLORS as readonly unknown[]).includes(t))) {
      return "Pick up to two jersey colors.";
    }
    return { filmed, teams: picked as string[] };
  }
  return "Say if the phone was on a stand or held by hand.";
}

export type FilmZoomView = {
  status: "none" | "queued" | "processing" | "ready" | "failed";
  progress: number;
  settings: FilmZoomSettings | null;
  note: string | null;
  error: string | null;
  url: string | null;
};

export async function readFilmZoom(gameId: number, ownerId: number, filmPath: string): Promise<FilmZoomView> {
  const row = await db.query.gameFilmZoomsTable.findFirst({
    where: and(eq(gameFilmZoomsTable.gameId, gameId), eq(gameFilmZoomsTable.ownerId, ownerId)),
  });
  if (!row || row.sourceObjectPath !== filmPath) {
    return { status: "none", progress: 0, settings: row?.settings ?? null, note: null, error: null, url: null };
  }
  const url = row.status === "ready" && row.objectPath ? await storage.getObjectEntitySignedURL(row.objectPath, WATCH_LINK_SEC) : null;
  return {
    status: row.status as FilmZoomView["status"], progress: row.progress, settings: row.settings,
    note: row.note, error: row.error, url,
  };
}

/** Asks for a copy. False when one is already being made. */
export async function queueFilmZoom(gameId: number, ownerId: number, filmPath: string, settings: FilmZoomSettings): Promise<boolean> {
  const before = await db.query.gameFilmZoomsTable.findFirst({ where: eq(gameFilmZoomsTable.gameId, gameId) });
  const { rows } = await db.execute(sql`
    INSERT INTO game_film_zooms (game_id, owner_id, source_object_path, settings, status)
    VALUES (${gameId}, ${ownerId}, ${filmPath}, ${JSON.stringify(settings)}::jsonb, 'queued')
    ON CONFLICT (game_id) DO UPDATE SET
      owner_id = EXCLUDED.owner_id, source_object_path = EXCLUDED.source_object_path, settings = EXCLUDED.settings,
      status = 'queued', progress = 0, object_path = NULL, upload_object_path = NULL, note = NULL, error = NULL,
      attempts = 0, run_token = NULL, lease_expires_at = NULL, updated_at = NOW()
    WHERE game_film_zooms.status IN ('ready', 'failed')
      OR game_film_zooms.source_object_path <> EXCLUDED.source_object_path
    RETURNING game_id`);
  if (!rows.length) return false;
  wakeFilmZoomQueue();
  await removeCopies(before?.objectPath, before?.uploadObjectPath);
  return true;
}

/** Deletes zoomed copies only. The path must be one this feature saved, never a recording. */
async function removeCopies(...paths: Array<string | null | undefined>): Promise<void> {
  for (const path of paths) {
    if (path) await storage.deleteObjectEntity(path).catch((err) => logger.warn({ err, path }, "Old zoomed copy was not deleted"));
  }
}

/** Call before the game row is deleted; run the returned step after. */
export async function captureFilmZoomForDeletion(gameId: number, ownerId: number): Promise<() => Promise<void>> {
  if (!filmZoomEnabled()) return async () => {};
  const row = await db.query.gameFilmZoomsTable.findFirst({
    where: and(eq(gameFilmZoomsTable.gameId, gameId), eq(gameFilmZoomsTable.ownerId, ownerId)),
  });
  return () => removeCopies(row?.objectPath, row?.uploadObjectPath);
}

// The worker asks for a job every minute. Each look at the database keeps it awake and billed, so after
// finding nothing we answer from memory until a copy is asked for, a job's lease ends, or the back-up sweep.
let quietUntil = 0;
let asks = 0;
export function wakeFilmZoomQueue(): void {
  quietUntil = 0;
  asks += 1;
}

export type FilmZoomJob = { gameId: number; runToken: string; filmUrl: string; settings: FilmZoomSettings };

/** Gives the oldest waiting job to the worker. A job whose worker went quiet is given out again. */
export async function claimFilmZoom(): Promise<FilmZoomJob | null> {
  if (Date.now() < quietUntil) return null;
  const asksBefore = asks;
  await db.execute(sql`
    UPDATE game_film_zooms SET status = 'failed', run_token = NULL, lease_expires_at = NULL, updated_at = NOW(),
      error = 'The zoomed copy could not be finished. Your recording is safe.'
    WHERE status = 'processing' AND lease_expires_at < NOW() AND attempts >= ${MAX_ATTEMPTS}`);
  const { rows } = await db.execute(sql`
    UPDATE game_film_zooms SET status = 'processing', progress = 0, attempts = attempts + 1,
      run_token = gen_random_uuid(), lease_expires_at = ${LEASE}, updated_at = NOW()
    WHERE game_id = (
      SELECT z.game_id FROM game_film_zooms z
      JOIN games g ON g.id = z.game_id AND g.owner_id = z.owner_id AND g.video_object_path = z.source_object_path
      JOIN users u ON u.id = z.owner_id AND u.deletion_status = 'active'
      WHERE z.status = 'queued' OR (z.status = 'processing' AND z.lease_expires_at < NOW() AND z.attempts < ${MAX_ATTEMPTS})
      ORDER BY z.updated_at LIMIT 1 FOR UPDATE OF z SKIP LOCKED)
    RETURNING game_id, run_token, source_object_path, settings`);
  const job = rows[0];
  if (!job) {
    const { rows: [next] } = await db.execute(sql`
      SELECT EXTRACT(EPOCH FROM MIN(lease_expires_at) - NOW()) * 1000 AS ms FROM game_film_zooms
      WHERE status = 'processing' AND lease_expires_at > NOW() - INTERVAL '2 minutes'`);
    const wait = Math.min(getBackgroundSweepIntervalMs(), next?.ms == null ? Infinity : Math.max(0, Number(next.ms)));
    if (asks === asksBefore) quietUntil = Date.now() + wait;
    return null;
  }
  try {
    return {
      gameId: Number(job.game_id), runToken: String(job.run_token), settings: job.settings as FilmZoomSettings,
      filmUrl: await storage.getObjectEntitySignedURL(String(job.source_object_path), FILM_LINK_SEC),
    };
  } catch (err) {
    logger.error({ err, gameId: job.game_id }, "Film for a zoomed copy could not be opened");
    await failFilmZoom(Number(job.game_id), String(job.run_token), "The recording could not be opened.", true);
    return null;
  }
}

const running = (gameId: number, runToken: string) =>
  and(eq(gameFilmZoomsTable.gameId, gameId), eq(gameFilmZoomsTable.runToken, runToken), eq(gameFilmZoomsTable.status, "processing"));

/** Keeps the job alive. False tells the worker to stop: the job was replaced, or the game or its film is gone. */
export async function reportFilmZoom(gameId: number, runToken: string, progress: number): Promise<boolean> {
  const { rows } = await db.execute(sql`
    UPDATE game_film_zooms z SET progress = ${Math.min(0.99, Math.max(0, progress))}, lease_expires_at = ${LEASE}, updated_at = NOW()
    WHERE z.game_id = ${gameId} AND z.run_token = ${runToken}::uuid AND z.status = 'processing'
      AND EXISTS (SELECT 1 FROM games g WHERE g.id = z.game_id AND g.video_object_path = z.source_object_path)
      AND EXISTS (SELECT 1 FROM users u WHERE u.id = z.owner_id AND u.deletion_status = 'active')
    RETURNING game_id`);
  return rows.length > 0;
}

/** A place to save the finished copy, inside the owner's own private folder. The link starts working at once and only briefly. */
export async function startFilmZoomUpload(gameId: number, runToken: string): Promise<string | null> {
  const row = await db.query.gameFilmZoomsTable.findFirst({ where: running(gameId, runToken) });
  if (!row) return null;
  const uploadUrl = await storage.getObjectEntityUploadURL(row.ownerId);
  const path = storage.normalizeObjectEntityPath(uploadUrl);
  const saved = await db.update(gameFilmZoomsTable).set({ uploadObjectPath: path, leaseExpiresAt: LEASE, updatedAt: new Date() })
    .where(running(gameId, runToken)).returning({ id: gameFilmZoomsTable.gameId });
  await removeCopies(saved.length ? row.uploadObjectPath : path);
  return saved.length ? uploadUrl : null;
}

export async function finishFilmZoom(gameId: number, runToken: string, note: string | null): Promise<boolean> {
  const row = await db.query.gameFilmZoomsTable.findFirst({ where: running(gameId, runToken) });
  if (!row?.uploadObjectPath) return false;
  const file = await storage.getObjectEntityFile(row.uploadObjectPath);
  const [metadata] = await file.getMetadata();
  if (!(Number(metadata.size) > 0)) return false;
  if (metadata.contentType !== "video/mp4") await file.setMetadata({ contentType: "video/mp4" });
  const done = await db.update(gameFilmZoomsTable).set({
    status: "ready", progress: 1, objectPath: row.uploadObjectPath, uploadObjectPath: null, note, error: null,
    runToken: null, leaseExpiresAt: null, updatedAt: new Date(),
  }).where(running(gameId, runToken)).returning({ id: gameFilmZoomsTable.gameId });
  return done.length > 0;
}

/** `final` when trying again can't help, like a film with no people in it. */
export async function failFilmZoom(gameId: number, runToken: string, error: string, final: boolean): Promise<boolean> {
  const row = await db.query.gameFilmZoomsTable.findFirst({ where: running(gameId, runToken) });
  if (!row) return false;
  const again = !final && row.attempts < MAX_ATTEMPTS;
  await db.update(gameFilmZoomsTable).set({
    status: again ? "queued" : "failed", error: again ? null : error, progress: 0, uploadObjectPath: null,
    runToken: null, leaseExpiresAt: null, updatedAt: new Date(),
  }).where(running(gameId, runToken));
  if (again) wakeFilmZoomQueue();
  await removeCopies(row.uploadObjectPath);
  return true;
}
