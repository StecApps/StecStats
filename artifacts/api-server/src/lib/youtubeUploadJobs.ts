import { randomUUID } from "node:crypto";
import { sql, eq, and } from "drizzle-orm";
import { db, usersTable, gamesTable } from "@workspace/db";
import { encryptToken, decryptToken } from "./tokenEncryption";
import { ObjectStorageService } from "./objectStorage";
import { createYoutubeRequest, YouTubeAuthError } from "./youtubeClient";
import { uploadResumable, YouTubeUploadError } from "./youtubeResumable";
import { logger } from "./logger";
import { createOneShotWakeup, getBackgroundSweepIntervalMs } from "./backgroundWorkerTiming";

export type YoutubeMediaKind = "highlight" | "lowlight" | "film";
type Job = {
  game_id: number; owner_id: number; kind: YoutubeMediaKind; object_path: string;
  title: string; description: string; privacy_status: string; status: string;
  progress: number; youtube_url: string | null; error: string | null;
  session: string | null; attempts: number; run_token: string | null;
};
const storage = new ObjectStorageService();
let working = false;
let requestedRuns = 0;
let workerStarted = false;
let sweepTimer: NodeJS.Timeout | undefined;
const retryWakeup = createOneShotWakeup(
  () => runYoutubeUploadWorkerOnce(),
  (error) => logger.error({ err: error }, "YouTube retry wake-up failed"),
);

async function scheduleNextYoutubeWakeup(): Promise<void> {
  const result = await db.execute(sql`
    SELECT MIN(next_attempt_at) AS next_at FROM youtube_upload_jobs
    WHERE (status = 'queued' AND next_attempt_at > now())
       OR (status = 'uploading' AND lease_expires_at > now())
  `);
  const value = result.rows[0]?.next_at;
  if (value) retryWakeup.scheduleAt(value instanceof Date ? value : new Date(String(value)));
}

export async function applyYoutubeUploadSchema() {
  await db.execute(sql`CREATE TABLE IF NOT EXISTS youtube_upload_jobs (
    game_id integer NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    owner_id integer NOT NULL, kind text NOT NULL CHECK (kind IN ('highlight','lowlight','film')),
    object_path text NOT NULL, title text NOT NULL, description text NOT NULL, privacy_status text NOT NULL,
    status text NOT NULL DEFAULT 'queued', progress integer NOT NULL DEFAULT 0,
    youtube_url text, error text, session text, attempts integer NOT NULL DEFAULT 0,
    run_token text, lease_expires_at timestamptz, next_attempt_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (game_id, kind)
  )`);
}
export function publicYoutubeJob(row: Job) {
  return { kind: row.kind, status: row.status, progress: row.progress, youtubeUrl: row.youtube_url, error: row.error };
}
export async function listYoutubeJobs(gameId: number, ownerId: number) {
  const result = await db.execute(sql`SELECT kind,status,progress,youtube_url,error FROM youtube_upload_jobs WHERE game_id=${gameId} AND owner_id=${ownerId}`);
  return (result.rows as unknown as Job[]).map(publicYoutubeJob);
}
export async function enqueueYoutubeUpload(input: {
  gameId: number; ownerId: number; kind: YoutubeMediaKind; objectPath: string;
  title: string; description: string; privacyStatus: string;
}) {
  const { gameId, ownerId, kind, objectPath, title, description, privacyStatus } = input;
  const result = await db.execute(sql`INSERT INTO youtube_upload_jobs (game_id,owner_id,kind,object_path,title,description,privacy_status)
    VALUES (${gameId},${ownerId},${kind},${objectPath},${title},${description},${privacyStatus})
    ON CONFLICT (game_id,kind) DO UPDATE SET status='queued', error=NULL, attempts=0, next_attempt_at=now(),
      title=excluded.title, description=excluded.description, privacy_status=excluded.privacy_status,
      session=CASE WHEN youtube_upload_jobs.object_path=excluded.object_path THEN youtube_upload_jobs.session ELSE NULL END,
      progress=CASE WHEN youtube_upload_jobs.object_path=excluded.object_path THEN youtube_upload_jobs.progress ELSE 0 END,
      object_path=excluded.object_path, youtube_url=NULL, run_token=NULL, lease_expires_at=NULL, updated_at=now()
    WHERE youtube_upload_jobs.owner_id=excluded.owner_id AND
      (youtube_upload_jobs.status='failed' OR
       (youtube_upload_jobs.status='complete' AND youtube_upload_jobs.object_path<>excluded.object_path))
    RETURNING kind,status,progress,youtube_url,error`);
  const row = result.rows[0] as unknown as Job | undefined;
  if (workerStarted) void runYoutubeUploadWorkerOnce().catch((error) =>
    logger.error({ err: error }, "YouTube upload could not start immediately"),
  );
  if (row) return publicYoutubeJob(row);
  return (await listYoutubeJobs(gameId, ownerId)).find(job => job.kind === kind)!;
}

export async function runYoutubeUploadWorkerOnce() {
  if (working) {
    requestedRuns += 1;
    return;
  }
  working = true;
  let job: Job | undefined;
  const token = randomUUID();
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let lostLease = false;
  let connectionToken: string | undefined;
  const controller = new AbortController();
  try {
    const claimed = await db.execute(sql`UPDATE youtube_upload_jobs SET status='uploading',run_token=${token},
      lease_expires_at=now()+interval '2 minutes', attempts=attempts+1, updated_at=now()
      WHERE (game_id,kind)=(SELECT game_id,kind FROM youtube_upload_jobs
        WHERE (status='queued' AND next_attempt_at<=now()) OR (status='uploading' AND lease_expires_at<now())
        ORDER BY updated_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`);
    job = claimed.rows[0] as unknown as Job | undefined;
    if (!job) return;
    const current = job;
    const renew = async () => {
      const result = await db.execute(sql`UPDATE youtube_upload_jobs SET lease_expires_at=now()+interval '2 minutes',updated_at=now()
        WHERE game_id=${current.game_id} AND kind=${current.kind} AND run_token=${token} AND status='uploading' RETURNING game_id`);
      if (!result.rows.length) { lostLease = true; controller.abort(); throw new Error("Upload ownership changed"); }
    };
    heartbeat = setInterval(() => { void renew().catch(() => { lostLease = true; controller.abort(); }); }, 20_000);
    heartbeat.unref();
    const user = await db.query.usersTable.findFirst({ where: eq(usersTable.id, job.owner_id) });
    const game = await db.query.gamesTable.findFirst({ where: and(eq(gamesTable.id, job.game_id), eq(gamesTable.ownerId, job.owner_id)) });
    if (!game || !user?.youtubeRefreshToken || user.deletionStatus !== "active") throw new YouTubeUploadError("YouTube is not connected. Reconnect in Profile.", "YOUTUBE_NOT_CONNECTED");
    connectionToken = user.youtubeRefreshToken;
    const currentPath = job.kind === "film" ? game.videoObjectPath : job.kind === "highlight" ? game.highlightObjectPath : game.lowlightObjectPath;
    if (currentPath !== job.object_path) throw new YouTubeUploadError("This recording or reel changed. Start a new upload.", "SOURCE_CHANGED");
    const file = await storage.getObjectEntityFile(job.object_path);
    const [metadata] = await file.getMetadata();
    const size = Number(metadata.size);
    if (!Number.isFinite(size) || size <= 0 || size > 256 * 1024 ** 3) throw new YouTubeUploadError("YouTube requires a saved video no larger than 256 GB.", "INVALID_VIDEO_SIZE");
    const request = createYoutubeRequest(decryptToken(user.youtubeRefreshToken));
    const read = async (start: number, end: number) => {
      const chunks: Buffer[] = [];
      let count = 0;
      const stream = file.createReadStream({ start, end });
      const abort = () => { stream.destroy(new Error("Source read interrupted")); };
      const deadline = setTimeout(abort, 60_000);
      controller.signal.addEventListener("abort", abort, { once: true });
      try {
        for await (const chunk of stream) {
          if (controller.signal.aborted) throw new Error("Upload stopped");
          count += chunk.length;
          if (count > end - start + 1) throw new Error("Storage returned more bytes than requested");
          chunks.push(Buffer.from(chunk));
        }
        return Buffer.concat(chunks);
      } finally {
        clearTimeout(deadline);
        controller.signal.removeEventListener("abort", abort);
        stream.destroy();
      }
    };
    const mimeType = metadata.contentType?.startsWith("video/") ? metadata.contentType :
      (await read(0, Math.min(15, size - 1))).subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) ? "video/webm" : "video/mp4";
    const youtubeUrl = await uploadResumable({
      request: async (url, init) => {
        await renew();
        return request(url, { ...init, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]) });
      },
      size, mimeType,
      title: job.title, description: job.description, privacyStatus: job.privacy_status,
      sessionUrl: job.session ? decryptToken(job.session) : null,
      saveSession: async url => {
        await renew();
        await db.execute(sql`UPDATE youtube_upload_jobs SET session=${encryptToken(url)} WHERE game_id=${current.game_id} AND kind=${current.kind} AND run_token=${token}`);
      },
      read,
      progress: async bytes => {
        await renew();
        await db.execute(sql`UPDATE youtube_upload_jobs SET progress=${Math.min(99, Math.floor(bytes / size * 100))}
          WHERE game_id=${current.game_id} AND kind=${current.kind} AND run_token=${token}`);
      },
    });
    await db.transaction(async tx => {
      const completed = await tx.execute(sql`UPDATE youtube_upload_jobs SET status='complete',progress=100,youtube_url=${youtubeUrl},
        error=NULL,run_token=NULL,lease_expires_at=NULL,session=NULL,updated_at=now()
        WHERE game_id=${current.game_id} AND kind=${current.kind} AND run_token=${token} AND status='uploading' RETURNING game_id`);
      if (completed.rows.length && current.kind === "highlight") {
        await tx.update(gamesTable).set({ highlightYoutubeUrl: youtubeUrl }).where(and(eq(gamesTable.id, current.game_id), eq(gamesTable.ownerId, current.owner_id), eq(gamesTable.highlightObjectPath, current.object_path)));
      }
    });
  } catch (error) {
    if (job && !lostLease) {
      const auth = error instanceof YouTubeAuthError;
      const retry = !auth && (!(error instanceof YouTubeUploadError) || error.retryable) && job.attempts < 5;
      const retryDelayMs = Math.min(900, 20 * 2 ** job.attempts) * 1_000;
      const message = auth ? "Your YouTube connection expired. Reconnect in Profile." :
        error instanceof YouTubeUploadError ? error.message : "The connection to YouTube was interrupted. Please try again.";
      if (auth && connectionToken) await db.update(usersTable).set({ youtubeRefreshToken: null }).where(and(
        eq(usersTable.id, job.owner_id), eq(usersTable.youtubeRefreshToken, connectionToken),
        sql`EXISTS (SELECT 1 FROM youtube_upload_jobs WHERE game_id=${job.game_id} AND kind=${job.kind} AND run_token=${token} AND status='uploading')`,
      ));
      const discardSession = auth || error instanceof YouTubeUploadError && !error.retryable;
      await db.execute(sql`UPDATE youtube_upload_jobs SET status=${retry ? "queued" : "failed"},error=${message},
        session=CASE WHEN ${discardSession} THEN NULL ELSE session END,
        next_attempt_at=now()+(${retryDelayMs / 1_000} * interval '1 second'),run_token=NULL,lease_expires_at=NULL,updated_at=now()
        WHERE game_id=${job.game_id} AND kind=${job.kind} AND run_token=${token}`);
      if (retry) retryWakeup.scheduleIn(retryDelayMs);
      logger.warn({ gameId: job.game_id, kind: job.kind, retry }, "YouTube upload attempt did not complete");
    } else if (!job) logger.error("Could not claim YouTube upload job");
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    working = false;
    void scheduleNextYoutubeWakeup().catch((error) =>
      logger.warn({ err: error }, "Could not schedule the next YouTube upload retry"),
    );
    if (requestedRuns > 0) {
      requestedRuns -= 1;
      void runYoutubeUploadWorkerOnce().catch(() => logger.error("YouTube worker could not persist its result"));
    }
  }
}
export function startYoutubeUploadWorker() {
  if (workerStarted) return;
  workerStarted = true;
  sweepTimer = setInterval(() => {
    void runYoutubeUploadWorkerOnce().catch(() => logger.error("YouTube worker could not persist its result"));
  }, getBackgroundSweepIntervalMs());
  sweepTimer.unref();
  void runYoutubeUploadWorkerOnce().catch(() => logger.error("YouTube worker could not persist its result"));
}
