import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import {
  db,
  gamesTable,
  gameEventsTable,
  liveRecordingJobsTable,
  liveSessionsTable,
} from "@workspace/db";
import { ObjectStorageService } from "./objectStorage";
import {
  getDailyRecording,
  listDailyRecordings,
  downloadDailyRecording,
  stopDailyRecording,
  type DailyRecording,
} from "./daily";
import { attachFilmToCombinedPart, findCombinePart } from "./gameCombines";
import { scheduleVideoDurationProbe } from "./videoDuration";
import { retainGameMasterFilm } from "./gameFilmRetention";
import { logger } from "./logger";
import {
  cancelHighlightGeneration,
  countLowlightMoments,
  generateHighlight,
  generateLowlight,
} from "./highlightGenerator";
import { launchReelJob } from "./reelLease";
import { assessRecordingEvents, chooseLiveFilmSource } from "./recordingIntegrity";
import { scanVideoPackets } from "./videoPacketScan";
import {
  captureAndInvalidateHighlight,
  captureAndInvalidateLowlight,
  cleanupCapturedHighlightDerivatives,
  cleanupCapturedLowlightDerivatives,
} from "./highlightDerivatives";
import { createOneShotWakeup, getBackgroundSweepIntervalMs } from "./backgroundWorkerTiming";

const LEASE_MS = 5 * 60 * 1000;
let sweepTimer: NodeJS.Timeout | undefined;
let running = false;
let rerunRequested = false;
let workerStarted = false;
const retryWakeup = createOneShotWakeup(
  () => pollOnce(),
  (error) => logger.warn({ err: error }, "Daily recording retry wake-up failed"),
);

const highlightRunner = { generate: generateHighlight, cancelRun: () => {} };
const lowlightRunner = { generate: generateLowlight, cancelRun: () => {} };

async function inspectLocalMaster(game: {
  id: number;
  videoObjectPath: string | null;
  expectedRecordingDurationMs: number | null;
  videoOffsetMs: number | null;
  videoHalf2StartMs: number | null;
  videoHalftimeGapMs: number | null;
}) {
  if (!game.videoObjectPath) return { status: "missing", evidence: null as null };
  try {
    const file = await new ObjectStorageService().getObjectEntityFile(game.videoObjectPath);
    const evidence = await scanVideoPackets(file.createReadStream());
    if (!evidence) return { status: "uncertain", evidence: null as null };
    const events = await db.query.gameEventsTable.findMany({
      where: eq(gameEventsTable.gameId, game.id),
    });
    const status = assessRecordingEvents({
      ...game,
      videoPacketEvidence: { objectPath: game.videoObjectPath, ...evidence },
    }, events).recordingStatus;
    return {
      status,
      evidence: { objectPath: game.videoObjectPath, ...evidence },
    };
  } catch (error) {
    logger.warn({ err: error, gameId: game.id }, "Uploaded local master could not be verified");
    return { status: "uncertain", evidence: null as null };
  }
}

export async function enqueueDailyRecordingImport(input: {
  liveSessionId: number;
  gameId: number;
  ownerId: number;
  dailyRoomName: string;
  dailyRecordingId?: string | null;
}): Promise<void> {
  await db.insert(liveRecordingJobsTable).values({
    ...input,
    dailyRecordingId: input.dailyRecordingId ?? null,
    status: "queued",
  }).onConflictDoNothing();
  if (workerStarted) void pollOnce();
}

async function claimJob() {
  const token = randomUUID();
  const rows = await db.execute(sql`
    UPDATE live_recording_jobs
    SET status = 'processing',
        lease_token = ${token},
        lease_expires_at = NOW() + INTERVAL '5 minutes',
        attempts = attempts + 1,
        updated_at = NOW()
    WHERE id = (
      SELECT id FROM live_recording_jobs
      WHERE status IN ('queued', 'processing')
        AND next_attempt_at <= NOW()
        AND (lease_expires_at IS NULL OR lease_expires_at < NOW())
      ORDER BY id
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING id, live_session_id, game_id, owner_id, daily_room_name,
      daily_recording_id, object_path, lease_token, attempts
  `);
  return (rows.rows[0] as {
    id: number; live_session_id: number; game_id: number; owner_id: number;
    daily_room_name: string; daily_recording_id: string | null; object_path: string | null;
    lease_token: string; attempts: number;
  } | undefined);
}

async function failJob(job: { id: number; lease_token: string }, error: unknown): Promise<void> {
  await db.update(liveRecordingJobsTable).set({
    status: "queued",
    lastError: error instanceof Error ? error.message.slice(0, 1000) : String(error).slice(0, 1000),
    nextAttemptAt: new Date(Date.now() + 60_000),
    leaseToken: null,
    leaseExpiresAt: null,
    updatedAt: new Date(),
  }).where(and(eq(liveRecordingJobsTable.id, job.id), eq(liveRecordingJobsTable.leaseToken, job.lease_token)));
  retryWakeup.scheduleIn(60_000);
}

async function processJob(job: NonNullable<Awaited<ReturnType<typeof claimJob>>>): Promise<void> {
  const heartbeat = setInterval(() => {
    void db.update(liveRecordingJobsTable).set({
      leaseExpiresAt: new Date(Date.now() + LEASE_MS),
      updatedAt: new Date(),
    }).where(and(
      eq(liveRecordingJobsTable.id, job.id),
      eq(liveRecordingJobsTable.leaseToken, job.lease_token),
    )).catch((error) => logger.warn({ err: error, jobId: job.id }, "Daily import lease heartbeat failed"));
  }, Math.max(10_000, Math.floor(LEASE_MS / 2)));
  heartbeat.unref();
  const assertLease = async (): Promise<void> => {
    const rows = await db.select({ id: liveRecordingJobsTable.id })
      .from(liveRecordingJobsTable)
      .where(and(eq(liveRecordingJobsTable.id, job.id), eq(liveRecordingJobsTable.leaseToken, job.lease_token)))
      .limit(1);
    if (!rows[0]) throw new Error("Daily recording import lease was lost");
  };
  try {
  // If Daily never finalizes, only stop retrying when the local master itself
  // has a complete packet timeline. An incomplete upload must not suppress the
  // Daily fallback.
  if (job.attempts >= 10) {
    const localGame = await db.query.gamesTable.findFirst({
      where: and(eq(gamesTable.id, job.game_id), eq(gamesTable.ownerId, job.owner_id)),
    });
    if (localGame?.videoObjectPath) {
      const local = await inspectLocalMaster(localGame);
      const source = chooseLiveFilmSource({
        localObjectPath: localGame.videoObjectPath,
        dailyObjectPath: null,
        localRecordingStatus: local.status,
      });
      if (source?.kind === "local" && local.status === "verified") {
        await stopDailyRecording(job.daily_room_name);
        await db.update(gamesTable).set({
          videoDurationMs: local.evidence?.durationMs ?? localGame.videoDurationMs,
          videoPacketEvidence: local.evidence,
        }).where(and(
          eq(gamesTable.id, localGame.id),
          eq(gamesTable.ownerId, job.owner_id),
          eq(gamesTable.videoObjectPath, localGame.videoObjectPath),
        ));
        await db.transaction(async (tx) => {
          await tx.update(liveSessionsTable).set({
            dailyRecordingStatus: "local_fallback",
          }).where(eq(liveSessionsTable.id, job.live_session_id));
          await tx.update(liveRecordingJobsTable).set({
            status: "complete",
            lastError: "Daily recording did not finalize; verified local master retained",
            leaseToken: null,
            leaseExpiresAt: null,
            updatedAt: new Date(),
          }).where(and(
            eq(liveRecordingJobsTable.id, job.id),
            eq(liveRecordingJobsTable.leaseToken, job.lease_token),
          ));
        });
        logger.warn({
          gameId: job.game_id,
          attempts: job.attempts,
        }, "Daily recording abandoned after repeated finalization failures; verified local master retained");
        return;
      }
    }
  }

  let recording: DailyRecording | undefined;
  if (job.daily_recording_id) {
    recording = await getDailyRecording(job.daily_recording_id);
  } else {
    const recordings = await listDailyRecordings(job.daily_room_name);
    recording = recordings
      .filter((item) => item.status === "finished")
      .sort((a, b) => (b.start_ts ?? 0) - (a.start_ts ?? 0))[0];
    if (!recording) {
      // A client or an earlier server path may have marked the session stopped
      // without Daily receiving the stop command. Repeating the idempotent stop
      // here guarantees that a queued game eventually gets a finalized master.
      await stopDailyRecording(job.daily_room_name);
      throw new Error("Daily recording is not finalized yet");
    }
    await db.update(liveRecordingJobsTable).set({
      dailyRecordingId: recording.id,
      updatedAt: new Date(),
    }).where(and(eq(liveRecordingJobsTable.id, job.id), eq(liveRecordingJobsTable.leaseToken, job.lease_token)));
  }
  await assertLease();
  await db.update(liveSessionsTable).set({
    dailyRecordingId: recording.id,
    dailyRecordingStatus: "finished",
  }).where(eq(liveSessionsTable.id, job.live_session_id));
  if (!recording || (recording.status && recording.status !== "finished")) {
    throw new Error("Daily recording is not finalized yet");
  }

  await assertLease();
  let objectPath = job.object_path;
  if (!objectPath) {
    const response = await downloadDailyRecording(recording);
    const contentType = response.headers.get("content-type")?.split(";")[0] || "video/mp4";
    objectPath = await new ObjectStorageService().uploadReadableStreamAsObjectEntity(
      response.body!,
      job.owner_id,
      contentType,
    );
    await db.update(liveRecordingJobsTable).set({
      objectPath,
      updatedAt: new Date(),
    }).where(and(eq(liveRecordingJobsTable.id, job.id), eq(liveRecordingJobsTable.leaseToken, job.lease_token)));
  }
  await assertLease();

  // The game may have been combined with another part while this recording was
  // being finalized. The film then belongs to that part, not to the whole game.
  const part = await findCombinePart(job.game_id, job.owner_id);
  if (part) {
    if (!part.filmObjectPath) {
      await attachFilmToCombinedPart({
        partGameId: job.game_id, ownerId: job.owner_id, objectPath, dailyTimeline: true,
        expectedDurationMs: recording.duration != null ? Math.round(recording.duration * 1000) : null,
      });
    }
    await db.update(liveRecordingJobsTable).set({
      status: "complete", objectPath, leaseToken: null, leaseExpiresAt: null, updatedAt: new Date(),
    }).where(and(eq(liveRecordingJobsTable.id, job.id), eq(liveRecordingJobsTable.leaseToken, job.lease_token)));
    logger.info({ gameId: job.game_id, objectPath }, "Daily recording attached to its part of a combined game");
    return;
  }

  const game = await db.query.gamesTable.findFirst({
    where: and(eq(gamesTable.id, job.game_id), eq(gamesTable.ownerId, job.owner_id)),
  });
  if (!game) throw new Error("Game is missing or is not owned by broadcaster");
  const local = await inspectLocalMaster(game);
  const selectedSource = chooseLiveFilmSource({
    localObjectPath: game.videoObjectPath,
    dailyObjectPath: objectPath,
    localRecordingStatus: local.status,
  });
  if (!selectedSource) throw new Error("Neither a local nor Daily master film is available");

  let capturedHighlight: Awaited<ReturnType<typeof captureAndInvalidateHighlight>> = null;
  let capturedLowlight: Awaited<ReturnType<typeof captureAndInvalidateLowlight>> = null;
  if (game.videoObjectPath !== selectedSource.objectPath) {
    cancelHighlightGeneration(game.id);
    await db.transaction(async (tx) => {
      if (game.videoObjectPath) {
        await retainGameMasterFilm(tx, job.owner_id, game.id, game.videoObjectPath);
      }
      capturedHighlight = await captureAndInvalidateHighlight(tx, game.id, job.owner_id);
      capturedLowlight = await captureAndInvalidateLowlight(tx, game.id, job.owner_id);
      await tx.update(gamesTable).set({
        videoObjectPath: selectedSource.objectPath,
        videoDurationMs: selectedSource.kind === "local" ? local.evidence?.durationMs ?? null : null,
        videoPacketEvidence: selectedSource.kind === "local" ? local.evidence : null,
        expectedRecordingDurationMs: selectedSource.kind === "daily" && recording.duration != null
          ? Math.round(recording.duration * 1000)
          : game.expectedRecordingDurationMs,
        videoOffsetMs: selectedSource.kind === "daily" ? 0 : game.videoOffsetMs,
        videoHalf2StartMs: selectedSource.kind === "daily" ? null : game.videoHalf2StartMs,
        videoHalftimeGapMs: selectedSource.kind === "daily" ? null : game.videoHalftimeGapMs,
      }).where(and(eq(gamesTable.id, game.id), eq(gamesTable.ownerId, job.owner_id)));
    });
    await Promise.all([
      cleanupCapturedHighlightDerivatives(capturedHighlight),
      cleanupCapturedLowlightDerivatives(capturedLowlight),
    ]);
    if (selectedSource.kind === "daily") scheduleVideoDurationProbe(game.id, objectPath);
  } else if (selectedSource.kind === "local" && local.evidence) {
    await db.update(gamesTable).set({
      videoDurationMs: local.evidence.durationMs,
      videoPacketEvidence: local.evidence,
    }).where(and(
      eq(gamesTable.id, game.id),
      eq(gamesTable.ownerId, job.owner_id),
      eq(gamesTable.videoObjectPath, selectedSource.objectPath),
    ));
  } else if (selectedSource.kind === "daily") {
    await db.update(gamesTable).set({
      expectedRecordingDurationMs: recording.duration != null
        ? Math.round(recording.duration * 1000)
        : game.expectedRecordingDurationMs,
      videoOffsetMs: 0,
      videoHalf2StartMs: null,
      videoHalftimeGapMs: null,
    }).where(and(
      eq(gamesTable.id, game.id),
      eq(gamesTable.ownerId, job.owner_id),
      eq(gamesTable.videoObjectPath, selectedSource.objectPath),
    ));
    scheduleVideoDurationProbe(game.id, objectPath);
  }

  await assertLease();
  // Reel launch is intentionally before completion: retries are safe because the
  // lease-backed reel jobs are themselves idempotent.
  await launchReelJob(job.game_id, "highlight", {}, undefined, highlightRunner);
  if (await countLowlightMoments(job.game_id) > 0) {
    await launchReelJob(job.game_id, "lowlight", {}, undefined, lowlightRunner);
  }
  await db.update(liveRecordingJobsTable).set({
    status: "complete",
    objectPath,
    leaseToken: null,
    leaseExpiresAt: null,
    updatedAt: new Date(),
  }).where(and(eq(liveRecordingJobsTable.id, job.id), eq(liveRecordingJobsTable.leaseToken, job.lease_token)));

  logger.info({
    gameId: job.game_id,
    objectPath,
    selectedFilm: selectedSource.kind,
  }, "Daily recording imported and reel jobs queued");
  } finally {
    clearInterval(heartbeat);
  }
}

async function pollOnce(): Promise<void> {
  if (running) {
    rerunRequested = true;
    return;
  }
  running = true;
  try {
    while (true) {
      const job = await claimJob();
      if (!job) {
        if (rerunRequested) {
          rerunRequested = false;
          continue;
        }
        break;
      }
      try {
        await processJob(job);
      } catch (error) {
        logger.warn({ err: error, jobId: job.id }, "Daily recording import will retry");
        await failJob(job, error);
      }
    }
  } finally {
    running = false;
    void scheduleNextDailyWakeup().catch((error) =>
      logger.warn({ err: error }, "Could not schedule the next Daily recording retry"),
    );
    if (rerunRequested) {
      rerunRequested = false;
      void pollOnce();
    }
  }
}

async function scheduleNextDailyWakeup(): Promise<void> {
  const result = await db.execute(sql`
    SELECT MIN(CASE WHEN status = 'queued' THEN next_attempt_at ELSE lease_expires_at END) AS next_at
    FROM live_recording_jobs
    WHERE (status = 'queued' AND next_attempt_at > NOW())
       OR (status = 'processing' AND lease_expires_at > NOW())
  `);
  const value = result.rows[0]?.next_at;
  if (value) retryWakeup.scheduleAt(value instanceof Date ? value : new Date(String(value)));
}

export function startDailyRecordingImportWorker(): void {
  if (workerStarted) return;
  workerStarted = true;
  void pollOnce();
  sweepTimer = setInterval(() => void pollOnce(), getBackgroundSweepIntervalMs());
  sweepTimer.unref();
}