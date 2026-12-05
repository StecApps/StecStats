import { randomUUID } from "node:crypto";
import { PassThrough } from "node:stream";
import { and, eq, sql } from "drizzle-orm";
import { db, brandedFilmExportsTable, gamesTable, usersTable } from "@workspace/db";
import { ObjectStorageService } from "./objectStorage";
import { runFfmpegQueued, withObjectRangeServer } from "./highlightGenerator";
import { brandedFilmArgs } from "./brandedFilmEncoding";
import { logger } from "./logger";
import { createOneShotWakeup, getBackgroundSweepIntervalMs } from "./backgroundWorkerTiming";

const storage = new ObjectStorageService();
const running = new Map<number, AbortController>();
const queuedGameIds = new Set<number>();
let sweepTimer: NodeJS.Timeout | undefined;
let sweepRunning = false;
let sweepRequested = false;
let workerStarted = false;
const retryWakeup = createOneShotWakeup(
  () => sweepBrandedFilmQueue(),
  (error) => logger.warn({ err: error }, "Branded film retry wake-up failed"),
);

export async function applyBrandedFilmSchema() {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS branded_film_exports (
      game_id integer PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,
      owner_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source_object_path text NOT NULL, source_generation text NOT NULL,
      status text NOT NULL, object_path text, error text,
      progress_seconds double precision NOT NULL DEFAULT 0,
      run_token uuid, lease_expires_at timestamptz,
      attempts integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT NOW(),
      updated_at timestamptz NOT NULL DEFAULT NOW()
    )
  `);
}

export function readBrandedFilm(gameId: number, ownerId: number) {
  return db.query.brandedFilmExportsTable.findFirst({
    where: and(eq(brandedFilmExportsTable.gameId, gameId), eq(brandedFilmExportsTable.ownerId, ownerId)),
  });
}

export async function queueBrandedFilm(gameId: number, ownerId: number, source: string, generation: string) {
  await db.execute(sql`
    INSERT INTO branded_film_exports
      (game_id, owner_id, source_object_path, source_generation, status)
    VALUES (${gameId}, ${ownerId}, ${source}, ${generation}, 'queued')
    ON CONFLICT (game_id) DO UPDATE SET
      source_object_path = EXCLUDED.source_object_path,
      source_generation = EXCLUDED.source_generation, status = 'queued',
      object_path = NULL, error = NULL, progress_seconds = 0,
      run_token = NULL, lease_expires_at = NULL, attempts = 0,
      created_at = NOW(), updated_at = NOW()
    WHERE branded_film_exports.owner_id = EXCLUDED.owner_id AND (
      branded_film_exports.source_object_path <> EXCLUDED.source_object_path OR
      branded_film_exports.source_generation <> EXCLUDED.source_generation OR
      branded_film_exports.status = 'failed'
    )
  `);
  queuedGameIds.add(gameId);
  void processQueuedBrandedFilms();
}

async function processQueuedBrandedFilms(): Promise<void> {
  if (running.size) return;
  const next = queuedGameIds.values().next().value as number | undefined;
  if (next === undefined) return;
  queuedGameIds.delete(next);
  await runBrandedFilm(next);
  if (queuedGameIds.size) void processQueuedBrandedFilms();
}

async function runBrandedFilm(gameId: number) {
  // One export per process, sharing the existing global ffmpeg queue with reels.
  if (running.size) return;
  const controller = new AbortController();
  running.set(gameId, controller);
  const token = randomUUID();
  let output: string | null = null;
  let heartbeat: NodeJS.Timeout | undefined;
  let published = false;
  try {
    const claim = await db.execute(sql`
      UPDATE branded_film_exports e SET run_token = ${token}::uuid, status='queued',
        lease_expires_at = NOW() + INTERVAL '10 minutes',
        attempts = attempts + 1, progress_seconds = 0, updated_at = NOW()
      WHERE game_id = ${gameId} AND status IN ('queued','processing')
        AND (lease_expires_at IS NULL OR lease_expires_at < NOW()) AND attempts < 3
        AND EXISTS (SELECT 1 FROM users u WHERE u.id = e.owner_id AND u.deletion_status = 'active')
        AND EXISTS (SELECT 1 FROM games g WHERE g.id = e.game_id AND g.owner_id = e.owner_id
                    AND g.video_object_path = e.source_object_path)
      RETURNING owner_id
    `);
    if (!claim.rows.length) return;
    const ownerId = Number(claim.rows[0].owner_id);
    const job = await readBrandedFilm(gameId, ownerId);
    if (!job) return;
    const sourceFile = await storage.getObjectEntityFile(job.sourceObjectPath);
    const [sourceMeta] = await sourceFile.getMetadata();
    if (String(sourceMeta.generation) !== job.sourceGeneration) throw new Error("Recording changed. Prepare the branded copy again.");
    const game = await db.query.gamesTable.findFirst({
      where: and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId)),
      columns: { videoDurationMs: true },
    });
    const expectedSeconds = game?.videoDurationMs ? game.videoDurationMs / 1000 : null;

    let seconds = 0;
    let renewing = false;
    async function renew() {
      if (renewing) return;
      renewing = true;
      try {
        const result = await db.execute(sql`
          UPDATE branded_film_exports e SET lease_expires_at = NOW() + INTERVAL '10 minutes',
            progress_seconds = ${seconds}, updated_at = NOW()
          WHERE game_id = ${gameId} AND run_token = ${token}::uuid
            AND status IN ('queued','processing')
            AND EXISTS (SELECT 1 FROM users u WHERE u.id=e.owner_id AND u.deletion_status='active')
            AND EXISTS (SELECT 1 FROM games g WHERE g.id=e.game_id AND g.owner_id=e.owner_id
                        AND g.video_object_path=e.source_object_path)
          RETURNING game_id
        `);
        if (!result.rows.length) controller.abort();
      } catch { controller.abort(); }
      finally { renewing = false; }
    }
    heartbeat = setInterval(() => void renew(), 10_000);
    heartbeat.unref();

    await withObjectRangeServer(job.sourceObjectPath, controller.signal, async url => {
      const stream = new PassThrough({ highWaterMark: 256 * 1024 });
      const abort = () => stream.destroy(new Error("Branded film cancelled"));
      controller.signal.addEventListener("abort", abort, { once: true });
      let uploading: Promise<string> | undefined;
      let progressBuffer = "";
      try {
        const encoding = runFfmpegQueued(brandedFilmArgs(url), 4 * 60 * 60 * 1000, controller.signal, {
          niceLevel: 5, stallTimeoutMs: 5 * 60 * 1000, stdoutDestination: stream,
          onStarted: async () => {
            const result = await db.execute(sql`
              UPDATE branded_film_exports SET status='processing', progress_seconds=0, updated_at=NOW()
              WHERE game_id=${gameId} AND run_token=${token}::uuid AND status IN ('queued','processing')
              RETURNING game_id
            `);
            if (!result.rows.length || controller.signal.aborted) throw new Error("Export ownership lost");
            uploading = storage.uploadReadableStreamAsObjectEntity(stream, ownerId, "video/mp4")
              .then(uri => { output = uri; return uri; });
            void uploading.catch(() => controller.abort());
          },
          onStderr: chunk => {
            progressBuffer += chunk;
            const lines = progressBuffer.split("\n");
            progressBuffer = lines.pop()!.slice(-2048);
            let advanced = false;
            for (const line of lines) {
              const match = /^out_time_us=(\d+)$/.exec(line);
              if (match && Number(match[1]) / 1e6 > seconds) { seconds = Number(match[1]) / 1e6; advanced = true; }
            }
            return advanced;
          },
        });
        try { await encoding; }
        catch (err) { controller.abort(); throw err; }
        if (!uploading) throw new Error("Video upload did not start");
        await uploading;
      } finally {
        // Settle the transfer before cleaning up an unpublishable generated copy.
        if (uploading) await uploading.catch(() => {});
        stream.destroy();
        controller.signal.removeEventListener("abort", abort);
      }
    });
    if (controller.signal.aborted || !output) throw new Error("Branded film cancelled");
    if (seconds <= 0 || (expectedSeconds && seconds + Math.max(3, expectedSeconds * 0.02) < expectedSeconds)) {
      throw new Error("Branded copy ended before the complete recording. The original is unchanged.");
    }
    // Source generation and owner are checked again BEFORE publishing the copy.
    const [latestMeta] = await sourceFile.getMetadata();
    if (String(latestMeta.generation) !== job.sourceGeneration) throw new Error("Recording changed during processing");
    const [exportMeta] = await (await storage.getObjectEntityFile(output)).getMetadata();
    if (Number(exportMeta.size) < 1024) throw new Error("Branded copy is incomplete");
    const committed = await db.execute(sql`
      UPDATE branded_film_exports e SET status='ready', object_path=${output},
        progress_seconds=${seconds}, run_token=NULL, lease_expires_at=NULL, error=NULL, updated_at=NOW()
      WHERE game_id=${gameId} AND run_token=${token}::uuid AND status='processing'
        AND EXISTS (SELECT 1 FROM users u WHERE u.id=e.owner_id AND u.deletion_status='active')
        AND EXISTS (SELECT 1 FROM games g WHERE g.id=e.game_id AND g.owner_id=e.owner_id
                    AND g.video_object_path=e.source_object_path)
      RETURNING game_id
    `);
    published = committed.rows.length > 0;
    if (published) logger.info({ gameId, seconds }, "Branded full film ready");
  } catch (err) {
    logger.warn({ err, gameId }, "Branded full film preparation stopped");
    await db.execute(sql`
      UPDATE branded_film_exports SET status='failed',
        error=${err instanceof Error ? err.message.slice(0, 300) : "Preparation failed. Try again."},
        run_token=NULL, lease_expires_at=NULL, updated_at=NOW()
      WHERE game_id=${gameId} AND run_token=${token}::uuid AND status IN ('queued','processing')
    `).catch(() => {});
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    controller.abort();
    if (output && !published) await storage.deleteObjectEntity(output).catch(err =>
      logger.warn({ err, gameId }, "Could not remove incomplete branded film"));
    running.delete(gameId);
    if (queuedGameIds.size) void processQueuedBrandedFilms();
    if (sweepRequested) void sweepBrandedFilmQueue();
  }
}

async function scheduleNextBrandedFilmWakeup(): Promise<void> {
  const result = await db.execute(sql`
    SELECT MIN(lease_expires_at) AS next_at
    FROM branded_film_exports
    WHERE status IN ('queued','processing')
      AND attempts < 3
      AND lease_expires_at > NOW()
  `);
  const value = result.rows[0]?.next_at;
  if (value) retryWakeup.scheduleAt(value instanceof Date ? value : new Date(String(value)));
}

async function sweepBrandedFilmQueue(): Promise<void> {
  if (sweepRunning || running.size) {
    sweepRequested = true;
    return;
  }
  sweepRunning = true;
  try {
    while (true) {
      sweepRequested = false;
      if (running.size) break;
      await db.execute(sql`
        UPDATE branded_film_exports SET status='failed', run_token=NULL, lease_expires_at=NULL,
          error='Preparation was interrupted repeatedly. Tap Retry branded video.', updated_at=NOW()
        WHERE status IN ('queued','processing') AND attempts>=3
          AND (lease_expires_at IS NULL OR lease_expires_at < NOW())
      `);
      const pending = await db.execute(sql`
        SELECT e.game_id FROM branded_film_exports e
        JOIN games g ON g.id=e.game_id AND g.owner_id=e.owner_id AND g.video_object_path=e.source_object_path
        JOIN users u ON u.id=e.owner_id AND u.deletion_status='active'
        WHERE e.status IN ('queued','processing') AND e.attempts<3
          AND (e.lease_expires_at IS NULL OR e.lease_expires_at < NOW())
        ORDER BY e.created_at LIMIT 1
      `);
      if (!pending.rows.length) break;
      await runBrandedFilm(Number(pending.rows[0].game_id));
    }
  } catch (err) {
    logger.warn({ err }, "Branded film recovery sweep failed");
  } finally {
    sweepRunning = false;
    void scheduleNextBrandedFilmWakeup().catch((error) =>
      logger.warn({ err: error }, "Could not schedule the next branded film retry"),
    );
    if (sweepRequested) {
      sweepRequested = false;
      void sweepBrandedFilmQueue();
    }
  }
}

export function startBrandedFilmWorker() {
  if (workerStarted) return;
  workerStarted = true;
  sweepTimer = setInterval(() => void sweepBrandedFilmQueue(), getBackgroundSweepIntervalMs());
  sweepTimer.unref();
  void sweepBrandedFilmQueue();
}