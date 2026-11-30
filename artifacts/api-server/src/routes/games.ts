import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { createHmac, randomUUID, timingSafeEqual } from "crypto";
import { and, asc, eq, gt, inArray, isNull } from "drizzle-orm";
import { execFile, spawn } from "child_process";
import { promises as fs, createWriteStream, createReadStream } from "fs";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import os from "os";
import path from "path";
import {
  db,
  gamesTable,
  playerGameStatsTable,
  playersTable,
  teamsTable,
  gameEventsTable,
  retainedGameFilmsTable,
  usersTable,
  liveSessionsTable,
  liveRecordingJobsTable,
} from "@workspace/db";
import {
  CreateGameBody,
  CreateGameResponse,
  GetGameParams,
  GetGameResponse,
  UpdateGameParams,
  UpdateGameBody,
  UpdateGameResponse,
  DeleteGameParams,
  MergeGamesBody,
  MergeGamesResponse,
} from "@workspace/api-zod";
import { type File as GCSFile } from "@google-cloud/storage";
import { computePoints } from "../lib/stats";
import { ObjectStorageService, ObjectNotFoundError } from "../lib/objectStorage";
import { getObjectAclPolicy, setObjectAclPolicy, ObjectPermission } from "../lib/objectAcl";
import { requireAuth } from "../middlewares/requireAuth";
import { normalizeGameEventTimestamps } from "../middlewares/normalizeGameEventTimestamps";
import { getEntitlementsForUser, getEntitlements, isPro } from "../lib/entitlements";
import { registerFilmRoutes } from "./film";
import { scheduleVideoDurationProbe } from "../lib/videoDuration";
import { assessRecordingEvents, eventsForFilmTimeline } from "../lib/recordingIntegrity";
import { retainGameMasterFilm } from "../lib/gameFilmRetention";
import { reelInputsChanged } from "../lib/reelInputs";
import { queueUploadedGameReels } from "../lib/autoGameReels";
import {
  buildContinuous720pEncodeArgs,
  buildContinuousConcatArgs,
  buildContinuousConcatList,
  assertContinuousVideoDurations,
} from "../lib/videoTimeline";
import { recordedFileDurationSeconds } from "../lib/recordedFileDuration";
import {
  captureAndInvalidateHighlight,
  cleanupCapturedHighlightDerivatives,
  cleanupReelHlsDerivative,
  readReelHlsManifest,
} from "../lib/highlightDerivatives";
import {
  PROXY_VERSION,
  PROXY_CHUNK_DURATION_SEC,
  HLS_SEGMENT_DURATION_SEC,
  makeProxyChunkGcsPath,
  makeHlsChunkGcsPath,
  makeHlsSegmentMetadataGcsPath,
  makeHlsSentinelGcsPath,
  getReadyProxyChunkCount,
  getPlayableProxyChunkCount,
  readHlsSentinel,
  readPlayableHlsSegmentDurations,
  acquireProxyChunkLocally,
  ensureAllProxyChunksInBackground,
  ensureGameProxyInBackground,
  cancelHighlightGeneration,
  cancelProxyBuild,
} from "../lib/highlightGenerator";

// (Idempotency for offline-queued games is now handled via the clientGameId
//  column on gamesTable — see POST /games handler below.)

// ── Rate limiter for public game endpoint ─────────────────────────────────────
const PUB_RATE_WINDOW_MS = 60_000;
const PUB_RATE_LIMIT = 60;
const pubRateBuckets = new Map<string, { count: number; resetAt: number }>();
function publicGameRateLimit(req: Request, res: Response, next: NextFunction): void {
  const ip =
    (req.headers["x-forwarded-for"] as string | undefined)?.split(",")[0]?.trim() ??
    req.socket.remoteAddress ??
    "unknown";
  const now = Date.now();
  const bucket = pubRateBuckets.get(ip);
  if (!bucket || now > bucket.resetAt) {
    pubRateBuckets.set(ip, { count: 1, resetAt: now + PUB_RATE_WINDOW_MS });
    return next();
  }
  bucket.count += 1;
  if (bucket.count > PUB_RATE_LIMIT) {
    res.status(429).json({ error: "Too many requests — try again in a minute" });
    return;
  }
  next();
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, b] of pubRateBuckets) {
    if (now > b.resetAt) pubRateBuckets.delete(ip);
  }
}, 5 * 60_000).unref();

const router: IRouter = Router();
const objectStorageService = new ObjectStorageService();

interface SegmentBoundary {
  /** Byte offset where the second segment starts (inside the combined file). */
  splitOffset: number;
  /** True when seg2 has no leading ftyp box; we must prepend ftypData before ffmpeg. */
  needsFtypPrepend: boolean;
  /** Raw bytes of the first ftyp box to prepend when needed. */
  ftypData: Buffer;
}

/**
 * Read exactly `length` bytes starting at `offset` from a GCS file using the
 * SDK's authenticated createReadStream — bypasses signed URLs entirely so
 * range requests are always reliable regardless of sidecar URL quirks.
 * Returns null if we're past the end of the file.
 */
async function readGCSBytes(file: GCSFile, offset: number, length: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    const stream = file.createReadStream({ start: offset, end: offset + length - 1 });
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    stream.on("end", () => resolve(chunks.length > 0 ? Buffer.concat(chunks) : null));
    stream.on("error", () => resolve(null));
  });
}

/**
 * Scan the top-level MP4 box structure via authenticated GCS range reads and
 * detect where a second raw-concatenated segment begins.
 *
 * Two common layouts produced by client-side Blob.concat on iOS recordings:
 *   A) [ftyp1][mdat1][moov1][ftyp2][mdat2][moov2]  – second ftyp present
 *   B) [ftyp][mdat1][moov1][mdat2][moov2]           – shared ftyp, no second ftyp
 *
 * In layout B we prepend a copy of seg1's ftyp to seg2 before handing it to
 * ffmpeg so it has a valid MP4 container header.
 *
 * Returns null when no second segment is detected (single-segment file).
 */
async function detectSegmentBoundary(file: GCSFile, log: any): Promise<SegmentBoundary | null> {
  let offset = 0;
  let seenMoov = false;
  let seenMdatBeforeMoov = false;
  let ftypData: Buffer | null = null;

  for (let iter = 0; iter < 60; iter++) {
    const buf = await readGCSBytes(file, offset, 16);
    if (!buf || buf.length < 8) break;

    const sizeField = buf.readUInt32BE(0);
    const boxType = buf.slice(4, 8).toString("ascii").replace(/[^\x20-\x7e]/g, "?");
    let boxSize: number;
    if (sizeField === 1 && buf.length >= 16) {
      boxSize = buf.readUInt32BE(8) * 4294967296 + buf.readUInt32BE(12);
    } else if (sizeField === 0 || sizeField < 8) {
      break;
    } else {
      boxSize = sizeField;
    }

    log.info({ iter, offset, boxType, boxSize }, "repair-video: box scan");

    if (seenMoov) {
      if (!seenMdatBeforeMoov && boxType === "mdat") {
        offset += boxSize;
        continue;
      }
      return {
        splitOffset: offset,
        needsFtypPrepend: boxType !== "ftyp",
        ftypData: ftypData ?? Buffer.alloc(0),
      };
    }

    if (boxType === "ftyp" && !ftypData) {
      const ftypBuf = await readGCSBytes(file, offset, boxSize);
      if (ftypBuf) {
        ftypData = ftypBuf;
        log.info({ ftypSize: ftypData.length }, "repair-video: captured ftyp");
      }
    }

    if (boxType === "mdat" && !seenMoov) seenMdatBeforeMoov = true;
    if (boxType === "moov") seenMoov = true;
    offset += boxSize;
  }

  return null;
}

/**
 * Scan a WebM/Matroska file for a second EBML header, indicating the file is a
 * raw concatenation of two recording sessions (e.g. "Start 2nd Half" on Chrome/
 * Android where MediaRecorder produces WebM). Returns the byte offset of the
 * second EBML element, or null if the file is a single segment.
 *
 * EBML header signature: 1A 45 DF A3
 * Verified by checking that "webm" or "matroska" appears within the next 120
 * bytes (the DocType string that follows every EBML header).
 */
/**
 * GCS-streaming version of the WebM split detector.  Reads 16 MB chunks
 * directly from GCS via authenticated createReadStream calls — no full-file
 * download required.  Uses the same verification logic as the local scanner.
 */
async function detectWebMSplitOffsetGCS(
  file: GCSFile,
  fileSize: number,
  log: any,
): Promise<number | null> {
  const EBML_MAGIC    = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
  const SEGMENT_ID    = Buffer.from([0x18, 0x53, 0x80, 0x67]);
  // 64 MB chunks → ~33 reads for a 2.3 GB file (vs 134 with 16 MB).
  // Fewer HTTP connections = much faster and less chance of a hanging read.
  const CHUNK         = 64 * 1024 * 1024;
  const VERIFY_WINDOW = 300;
  const MIN_START     = 50 * 1024 * 1024;
  // Per-chunk timeout: GCS createReadStream can hang indefinitely if the
  // underlying HTTP connection stalls with no error event.
  const READ_TIMEOUT_MS = 90_000;

  let candidatesFound = 0;
  let chunkIdx = 0;
  for (let offset = MIN_START; offset < fileSize; offset += CHUNK) {
    const length = Math.min(CHUNK + VERIFY_WINDOW, fileSize - offset);

    // Race the GCS read against a hard timeout so a hung stream doesn't
    // stall the repair forever.
    const slice = await Promise.race<Buffer | null>([
      readGCSBytes(file, offset, length),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), READ_TIMEOUT_MS)),
    ]);

    if (!slice || slice.length < 4) {
      log.warn(
        { chunkIdx, offset, fileSize },
        "repair-video: GCS scan chunk timed out or returned no data — aborting",
      );
      break;
    }

    if (chunkIdx % 5 === 0) {
      log.info(
        { chunkIdx, offsetMB: Math.round(offset / 1024 / 1024), fileSizeMB: Math.round(fileSize / 1024 / 1024) },
        "repair-video: GCS scan progress",
      );
    }
    chunkIdx++;

    let pos = 0;
    while (pos <= slice.length - 4) {
      const idx = slice.indexOf(EBML_MAGIC, pos);
      if (idx === -1) break;
      candidatesFound++;
      const candidateOffset = offset + idx;

      const verifyEnd = Math.min(slice.length, idx + VERIFY_WINDOW);
      const verifySlice = slice.slice(idx, verifyEnd);

      if (verifySlice.indexOf(SEGMENT_ID) !== -1) {
        log.info(
          { candidateOffset, candidatesFound, method: "segment-id" },
          "repair-video: GCS scan found second EBML+Segment header (two-half split)",
        );
        return candidateOffset;
      }

      const verifyStr = verifySlice.toString("binary");
      if (verifyStr.includes("webm") || verifyStr.includes("matroska")) {
        log.info(
          { candidateOffset, candidatesFound, method: "doctype" },
          "repair-video: GCS scan found second EBML header via doctype (two-half split)",
        );
        return candidateOffset;
      }

      pos = idx + 1;
    }
  }
  log.info(
    { candidatesFound, chunkIdx },
    candidatesFound === 0
      ? "repair-video: GCS scan — no EBML magic after MIN_START (single continuous recording)"
      : "repair-video: GCS scan — EBML magic(s) found but none passed verify (single recording)",
  );
  return null;
}

/**
 * Scan a LOCAL file (already downloaded to disk) for the byte offset of a
 * second EBML header — the signature of a raw-concatenated two-half WebM.
 * Uses fs.read so there are no GCS range-read reliability concerns.
 */
async function detectWebMSplitOffsetLocal(filePath: string, log: any): Promise<number | null> {
  const EBML_MAGIC  = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]); // EBML element ID
  const SEGMENT_ID  = Buffer.from([0x18, 0x53, 0x80, 0x67]); // Segment element ID
  const CHUNK       = 16 * 1024 * 1024;  // 16 MB reads
  // The verify window must be large enough to cover the EBML header (typically
  // 36 bytes for WebM) plus the Segment ID that follows it.  The old value of
  // 4 was only enough to bridge the EBML magic itself across a chunk boundary;
  // if the second EBML header landed in the last 116 bytes of any chunk the
  // doctype string fell outside the read buffer and detection silently failed.
  // 300 bytes covers the longest realistic EBML header with room to spare.
  const VERIFY_WINDOW = 300;
  const MIN_START   = 50 * 1024 * 1024;  // skip the first EBML header

  const stat = await fs.stat(filePath);
  const fileSize = stat.size;
  let candidatesFound = 0;
  const fh = await fs.open(filePath, "r");
  try {
    for (let offset = MIN_START; offset < fileSize; offset += CHUNK) {
      // Read CHUNK + VERIFY_WINDOW so that a header found at the very end of
      // the chunk still has its full verify window available in the buffer.
      const length = Math.min(CHUNK + VERIFY_WINDOW, fileSize - offset);
      const buf = Buffer.alloc(length);
      const { bytesRead } = await fh.read(buf, 0, length, offset);
      if (bytesRead < 4) break;
      const slice = buf.subarray(0, bytesRead);

      let pos = 0;
      while (pos <= slice.length - 4) {
        const idx = slice.indexOf(EBML_MAGIC, pos);
        if (idx === -1) break;
        candidatesFound++;
        const candidateOffset = offset + idx;

        const verifyEnd = Math.min(slice.length, idx + VERIFY_WINDOW);
        const verifySlice = slice.slice(idx, verifyEnd);

        // Primary check: the Segment element ID must appear within
        // VERIFY_WINDOW bytes — it always immediately follows the EBML header.
        if (verifySlice.indexOf(SEGMENT_ID) !== -1) {
          log.info(
            { candidateOffset, candidatesFound, method: "segment-id" },
            "repair-video: found second EBML+Segment header (WebM two-half split)",
          );
          return candidateOffset;
        }

        // Fallback: doctype string check (handles non-standard header layouts)
        const verifyStr = verifySlice.toString("binary");
        if (verifyStr.includes("webm") || verifyStr.includes("matroska")) {
          log.info(
            { candidateOffset, candidatesFound, method: "doctype" },
            "repair-video: found second EBML header via doctype (WebM two-half split)",
          );
          return candidateOffset;
        }

        pos = idx + 1;
      }
    }
    log.info(
      { candidatesFound },
      candidatesFound === 0
        ? "repair-video: no EBML magic found after MIN_START — single continuous recording"
        : "repair-video: EBML magic(s) found but none passed verify — treating as single recording",
    );
  } finally {
    await fh.close();
  }
  return null;
}

/**
 * Stream a byte range (or the full tail from start) from a GCS file to disk
 * using the SDK's authenticated stream — no signed URL needed.
 */
async function downloadGCSRange(
  file: GCSFile,
  destPath: string,
  start?: number,
  end?: number,
  prependData?: Buffer,
): Promise<void> {
  const ws = createWriteStream(destPath);
  if (prependData && prependData.length > 0) {
    await new Promise<void>((resolve, reject) =>
      ws.write(prependData, (err) => (err ? reject(err) : resolve())),
    );
  }
  const opts: { start?: number; end?: number } = {};
  if (start !== undefined) opts.start = start;
  if (end !== undefined) opts.end = end;
  await pipeline(file.createReadStream(opts), ws);
}

async function assertPlayersOwned(
  playerIds: number[],
  ownerId: number,
): Promise<boolean> {
  const uniqueIds = Array.from(new Set(playerIds));
  if (uniqueIds.length === 0) return true;
  const owned = await db.query.playersTable.findMany({
    where: and(inArray(playersTable.id, uniqueIds), eq(playersTable.ownerId, ownerId)),
  });
  return owned.length === uniqueIds.length;
}

/**
 * Claims an object path for a game's video, guarding against cross-tenant
 * object hijacking: a caller may only link an object that either has no ACL
 * policy yet (fresh, server-issued upload) or is already owned by them. This
 * prevents an attacker from referencing another tenant's already-uploaded
 * object path in their own game to reassign its ACL ownership to themselves.
 * ACL write failures are treated as request failures rather than logged and
 * ignored, so a game can never end up DB-linked to an object whose ACL
 * ownership doesn't actually match.
 *
 * DB linkage is checked in addition to the ACL policy: even if an object was
 * never given an ACL (e.g. a legacy row), we still reject the claim if any
 * *other* tenant's game or highlight already references this exact path.
 * This closes the gap where ACL-missing objects linked to another tenant
 * could otherwise be "claimed" by referencing their path.
 */
async function claimVideoObjectPath(objectPath: string, ownerId: number): Promise<void> {
  const [linkedByVideoPath, linkedByHighlightPath, linkedByLowlightPath] = await Promise.all([
    db.query.gamesTable.findFirst({ where: eq(gamesTable.videoObjectPath, objectPath) }),
    db.query.gamesTable.findFirst({ where: eq(gamesTable.highlightObjectPath, objectPath) }),
    db.query.gamesTable.findFirst({ where: eq(gamesTable.lowlightObjectPath, objectPath) }),
  ]);
  for (const linked of [linkedByVideoPath, linkedByHighlightPath, linkedByLowlightPath]) {
    if (linked && linked.ownerId != null && linked.ownerId !== ownerId) {
      throw new ObjectOwnershipConflictError();
    }
  }

  const objectFile = await objectStorageService.getObjectEntityFile(objectPath);
  const existingPolicy = await getObjectAclPolicy(objectFile);
  if (existingPolicy && existingPolicy.owner !== String(ownerId)) {
    throw new ObjectOwnershipConflictError();
  }
  await setObjectAclPolicy(objectFile, { owner: String(ownerId), visibility: "private" });
}

class ObjectOwnershipConflictError extends Error {
  constructor() {
    super("Object is already owned by another user");
    this.name = "ObjectOwnershipConflictError";
  }
}

async function serializeGame(gameId: number, ownerId: number) {
  const game = await db.query.gamesTable.findFirst({
    where: and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId)),
  });
  if (!game) return null;

  const team = await db.query.teamsTable.findFirst({
    where: and(eq(teamsTable.id, game.teamId), eq(teamsTable.ownerId, ownerId)),
  });

  const statRows = await db
    .select({ stat: playerGameStatsTable, playerName: playersTable.name })
    .from(playerGameStatsTable)
    .innerJoin(
      playersTable,
      and(eq(playerGameStatsTable.playerId, playersTable.id), eq(playersTable.ownerId, ownerId)),
    )
    .where(eq(playerGameStatsTable.gameId, gameId));

  const eventRows = await db.query.gameEventsTable.findMany({
    where: eq(gameEventsTable.gameId, gameId),
    orderBy: (events, { asc }) => [asc(events.videoTimestampMs)],
  });
  const dailyJob = game.videoObjectPath
    ? await db.query.liveRecordingJobsTable.findFirst({
        where: and(
          eq(liveRecordingJobsTable.gameId, gameId),
          eq(liveRecordingJobsTable.ownerId, ownerId),
          eq(liveRecordingJobsTable.objectPath, game.videoObjectPath),
        ),
        columns: { id: true },
      })
    : null;
  const assessmentEvents = eventsForFilmTimeline(eventRows, !!dailyJob);

  if (game.videoObjectPath && game.videoPacketEvidence?.objectPath !== game.videoObjectPath) {
    scheduleVideoDurationProbe(game.id, game.videoObjectPath);
  }
  return {
    ...assessRecordingEvents(game, assessmentEvents),
    expectedRecordingDurationMs: game.expectedRecordingDurationMs ?? null,
    id: game.id,
    teamId: game.teamId,
    teamName: team?.name ?? "",
    opponent: game.opponent,
    date: game.date,
    result: game.result,
    teamScore: game.teamScore,
    opponentScore: game.opponentScore,
    videoObjectPath: game.videoObjectPath,
    videoOffsetMs: game.videoOffsetMs ?? null,
    videoDurationMs: game.videoDurationMs ?? null,
    videoHalf2StartMs: game.videoHalf2StartMs ?? null,
    videoHalftimeGapMs: game.videoHalftimeGapMs ?? null,
    highlightObjectPath: game.highlightObjectPath ?? null,
    highlightStatus: game.highlightStatus ?? null,
    highlightError: game.highlightError ?? null,
    lowlightObjectPath: game.lowlightObjectPath ?? null,
    lowlightStatus: game.lowlightStatus ?? null,
    lowlightError: game.lowlightError ?? null,
    createdAt: game.createdAt,
    stats: statRows.map(({ stat, playerName }) => ({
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
    events: eventRows.map((event) => ({
      playerId: event.playerId,
      statField: event.statField,
      delta: event.delta,
      videoTimestampMs: event.videoTimestampMs,
      ...(event.dailyVideoTimestampMs == null
        ? {}
        : { dailyVideoTimestampMs: event.dailyVideoTimestampMs }),
    })),
  };
}

// ── Public game box score (no auth) ──────────────────────────────────────────
// IMPORTANT: registered before /:gameId so Express never matches "public" as an id.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

router.get("/games/public/:shareToken", publicGameRateLimit, async (req, res) => {
  const shareToken = String(req.params["shareToken"] ?? "");
  if (!UUID_RE.test(shareToken)) {
    return res.status(404).json({ error: "Not found" });
  }

  const game = await db.query.gamesTable.findFirst({
    where: eq(gamesTable.shareToken, shareToken),
  });
  if (!game) return res.status(404).json({ error: "Game not found" });

  // Reject the request if the owning account no longer exists (deleted/suspended).
  if (game.ownerId != null) {
    const owner = await db.query.usersTable.findFirst({
      where: eq(usersTable.id, game.ownerId),
    });
    if (!owner) return res.status(404).json({ error: "Not found" });
  }

  const team = await db.query.teamsTable.findFirst({
    where: eq(teamsTable.id, game.teamId),
  });

  const statRows = await db
    .select({ stat: playerGameStatsTable, playerName: playersTable.name })
    .from(playerGameStatsTable)
    .innerJoin(playersTable, eq(playerGameStatsTable.playerId, playersTable.id))
    .where(eq(playerGameStatsTable.gameId, game.id));

  return res.json({
    teamName: team?.name ?? "",
    opponent: game.opponent,
    date: game.date,
    result: game.result,
    teamScore: game.teamScore,
    opponentScore: game.opponentScore,
    // Sorted highest scorer first
    stats: statRows
      .map(({ stat, playerName }) => ({
        playerName,
        points: computePoints(stat),
        assists: stat.assists,
        rebounds: stat.rebounds,
        steals: stat.steals,
        blocks: stat.blocks,
        turnovers: stat.turnovers,
        ftMade: stat.ftMade,
        ftAttempted: stat.ftAttempted,
        twoMade: stat.twoMade,
        twoAttempted: stat.twoAttempted,
        threeMade: stat.threeMade,
        threeAttempted: stat.threeAttempted,
      }))
      .sort((a, b) => b.points - a.points),
  });
});

// ── Public highlight reel (no auth) ──────────────────────────────────────────
// Registered before /:gameId so Express never confuses "public" with a numeric id.
// Returns metadata + a time-limited signed video URL so the public page can
// play the reel without exposing the authenticated storage path.
router.get("/games/public/:shareToken/highlight", publicGameRateLimit, async (req, res) => {
  const shareToken = String(req.params["shareToken"] ?? "");
  if (!UUID_RE.test(shareToken)) {
    return res.status(404).json({ error: "Not found" });
  }

  const game = await db.query.gamesTable.findFirst({
    where: eq(gamesTable.shareToken, shareToken),
  });
  if (!game) return res.status(404).json({ error: "Game not found" });

  // Reject the request if the owning account no longer exists (deleted/suspended).
  if (game.ownerId != null) {
    const owner = await db.query.usersTable.findFirst({
      where: eq(usersTable.id, game.ownerId),
    });
    if (!owner) return res.status(404).json({ error: "Not found" });
  }

  if (!game.highlightObjectPath || game.highlightStatus !== "ready") {
    return res.status(404).json({ error: "Highlight reel not available" });
  }

  const team = await db.query.teamsTable.findFirst({
    where: eq(teamsTable.id, game.teamId),
  });

  // Generate a 1-hour signed URL so browsers can play the MP4 without auth.
  // Do NOT append extra params after signing (see GCS signed URL memory note).
  const videoUrl = await objectStorageService.getObjectEntitySignedURL(
    game.highlightObjectPath,
    3600,
  );

  return res.json({
    teamName: team?.name ?? "",
    opponent: game.opponent,
    date: game.date,
    result: game.result,
    teamScore: game.teamScore,
    opponentScore: game.opponentScore,
    videoUrl,
  });
});

router.get("/games/public/:shareToken/lowlight", publicGameRateLimit, async (req, res) => {
  const shareToken = String(req.params["shareToken"] ?? "");
  if (!UUID_RE.test(shareToken)) {
    return res.status(404).json({ error: "Not found" });
  }

  const game = await db.query.gamesTable.findFirst({
    where: eq(gamesTable.shareToken, shareToken),
  });
  if (!game) return res.status(404).json({ error: "Game not found" });

  if (game.ownerId != null) {
    const owner = await db.query.usersTable.findFirst({
      where: eq(usersTable.id, game.ownerId),
    });
    if (!owner) return res.status(404).json({ error: "Not found" });
  }

  if (!game.lowlightObjectPath || game.lowlightStatus !== "ready") {
    return res.status(404).json({ error: "Lowlight reel not available" });
  }

  const team = await db.query.teamsTable.findFirst({
    where: eq(teamsTable.id, game.teamId),
  });
  const videoUrl = await objectStorageService.getObjectEntitySignedURL(
    game.lowlightObjectPath,
    3600,
  );

  return res.json({
    teamName: team?.name ?? "",
    opponent: game.opponent,
    date: game.date,
    result: game.result,
    teamScore: game.teamScore,
    opponentScore: game.opponentScore,
    videoUrl,
  });
});

router.post("/games", requireAuth, normalizeGameEventTimestamps, async (req, res) => {
  // Extract optional clientId before Zod strips it (Zod drops unknown fields by default).
  // Used to deduplicate offline-queued game syncs — same clientId returns the existing game.
  const rawClientId = typeof req.body?.clientId === "string" && req.body.clientId.length > 0
    ? (req.body.clientId as string)
    : null;

  const body = CreateGameBody.parse(req.body);
  const ownerId = req.appUser!.id;

  // Durable idempotency handled atomically during insert via ON CONFLICT below.

  const team = await db.query.teamsTable.findFirst({
    where: and(eq(teamsTable.id, body.teamId), eq(teamsTable.ownerId, ownerId)),
  });
  if (!team) {
    res.status(404).json({ error: "Team not found" });
    return;
  }

  const referencedPlayerIds = [
    ...body.stats.map((s) => s.playerId),
    ...body.events.map((e) => e.playerId),
  ];
  if (!(await assertPlayersOwned(referencedPlayerIds, ownerId))) {
    res.status(404).json({ error: "Player not found" });
    return;
  }

  // Enforce the "made ≤ attempted" invariant for every stat line.
  // The Zod schema only enforces ≥ 0; this closes the gap where a client
  // could submit ftMade=5, ftAttempted=3 and inflate shooting percentages.
  const invalidStat = body.stats.find(
    (s) =>
      s.ftMade > s.ftAttempted ||
      s.twoMade > s.twoAttempted ||
      s.threeMade > s.threeAttempted,
  );
  if (invalidStat) {
    res.status(400).json({ error: "Made shots cannot exceed attempted shots" });
    return;
  }

  if (body.videoObjectPath) {
    const entitlements = await getEntitlementsForUser(req.appUser!);
    if (!isPro(entitlements)) {
      res.status(403).json({
        error: "Saved game video is a Pro feature. Upgrade to Pro to save video with your games.",
        code: "UPGRADE_REQUIRED",
      });
      return;
    }
  }

  const videoObjectPath = body.videoObjectPath
    ? objectStorageService.normalizeObjectEntityPath(body.videoObjectPath)
    : null;

  const liveSessionCode = typeof body.liveSessionCode === "string"
    ? body.liveSessionCode.toUpperCase()
    : null;
  let liveSession: typeof liveSessionsTable.$inferSelect | undefined;
  if (liveSessionCode) {
    liveSession = await db.query.liveSessionsTable.findFirst({
      where: and(
        eq(liveSessionsTable.code, liveSessionCode),
        eq(liveSessionsTable.ownerId, ownerId),
      ),
    });
    if (!liveSession?.dailyRoomName) {
      res.status(404).json({ error: "Live session not found" });
      return;
    }
  }

  if (videoObjectPath) {
    try {
      await claimVideoObjectPath(videoObjectPath, ownerId);
    } catch (err) {
      if (err instanceof ObjectOwnershipConflictError) {
        res.status(409).json({ error: "Video object is already owned by another user" });
        return;
      }
      req.log.error({ err }, "Failed to claim video object ACL policy");
      res.status(400).json({ error: "Invalid or inaccessible video object" });
      return;
    }
  }

  // Capture a conflicting existing game's ID when the insert is a no-op —
  // declared outside the transaction so we can return early after it commits.
  let idempotentGameId: number | null = null;

  const game = await db.transaction(async (tx) => {
    // Atomic insert with conflict handling: if a game with this clientGameId
    // already exists for this owner (e.g. offline sync replay after a dropped
    // ACK), skip the insert and re-select the existing row.  This prevents
    // duplicates without a race-prone preflight lookup, and is safe even under
    // concurrent retries because the unique index serialises them.
    const [createdGame] = await tx
      .insert(gamesTable)
      .values({
        teamId: body.teamId,
        ownerId,
        opponent: body.opponent,
        date: body.date.toISOString().slice(0, 10),
        result: body.result,
        teamScore: body.teamScore,
        opponentScore: body.opponentScore,
        videoObjectPath,
        expectedRecordingDurationMs: body.expectedRecordingDurationMs ?? null,
        ...(rawClientId ? { clientGameId: rawClientId } : {}),
      })
      .onConflictDoNothing()
      .returning();

    // Insert was a no-op — record the existing game ID and bail out of the tx.
    if (!createdGame && rawClientId) {
      const existing = await tx.query.gamesTable.findFirst({
        where: and(eq(gamesTable.ownerId, ownerId), eq(gamesTable.clientGameId, rawClientId)),
      });
      if (existing) {
        idempotentGameId = existing.id;
        if (liveSession) {
          await tx.insert(liveRecordingJobsTable).values({
            liveSessionId: liveSession.id,
            gameId: existing.id,
            ownerId,
            dailyRoomName: liveSession.dailyRoomName!,
            dailyRecordingId: liveSession.dailyRecordingId,
            status: "queued",
          }).onConflictDoNothing();
        }
        return null;
      }
    }

    if (!createdGame) {
      // Should not happen: insert returned nothing with no clientGameId conflict.
      throw new Error("Game insert returned no rows and no idempotency key was set");
    }

    if (body.stats.length > 0) {
      await tx.insert(playerGameStatsTable).values(
        body.stats.map((stat) => ({
          gameId: createdGame.id,
          ...stat,
        })),
      );
    }

    if (body.events.length > 0) {
      await tx.insert(gameEventsTable).values(
        body.events.map((event) => ({
          gameId: createdGame.id,
          ...event,
        })),
      );
    }

    if (videoObjectPath) {
      await retainGameMasterFilm(tx, ownerId, createdGame.id, videoObjectPath);
    }

      if (liveSession) {
        await tx.insert(liveRecordingJobsTable).values({
          liveSessionId: liveSession.id,
          gameId: createdGame.id,
          ownerId,
          dailyRoomName: liveSession.dailyRoomName!,
          dailyRecordingId: liveSession.dailyRecordingId,
          status: "queued",
        }).onConflictDoNothing();
      }

    return createdGame;
  });

  // Idempotent replay: return the already-existing game.
  if (idempotentGameId !== null) {
    const serialized = await serializeGame(idempotentGameId, ownerId);
    res.status(201).json(CreateGameResponse.parse(serialized));
    return;
  }

  // At this point idempotentGameId was null (handled above) so game must be non-null.
  const serialized = await serializeGame(game!.id, ownerId);
  res.status(201).json(CreateGameResponse.parse(serialized));
});

router.get("/games/:gameId", requireAuth, async (req, res) => {
  const { gameId } = GetGameParams.parse(req.params);
  const serialized = await serializeGame(gameId, req.appUser!.id);
  if (!serialized) {
    res.status(404).json({ error: "Game not found" });
    return;
  }
  res.json(GetGameResponse.parse(serialized));
});

router.patch("/games/:gameId", requireAuth, normalizeGameEventTimestamps, async (req, res) => {
  const { gameId } = UpdateGameParams.parse(req.params);
  const body = UpdateGameBody.parse(req.body);
  const ownerId = req.appUser!.id;

  // Enforce the "made ≤ attempted" invariant for every stat line.
  // The Zod schema only enforces ≥ 0; this closes the gap where a client
  // could submit ftMade=5, ftAttempted=3 and inflate shooting percentages.
  const invalidStat = body.stats.find(
    (s) =>
      s.ftMade > s.ftAttempted ||
      s.twoMade > s.twoAttempted ||
      s.threeMade > s.threeAttempted,
  );
  if (invalidStat) {
    res.status(400).json({ error: "Made shots cannot exceed attempted shots" });
    return;
  }

  const existing = await db.query.gamesTable.findFirst({
    where: and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId)),
  });
  if (!existing) {
    res.status(404).json({ error: "Game not found" });
    return;
  }

  const team = await db.query.teamsTable.findFirst({
    where: and(eq(teamsTable.id, body.teamId), eq(teamsTable.ownerId, ownerId)),
  });
  if (!team) {
    res.status(404).json({ error: "Team not found" });
    return;
  }

  const referencedPlayerIds = [
    ...body.stats.map((s) => s.playerId),
    ...body.events.map((e) => e.playerId),
  ];
  if (!(await assertPlayersOwned(referencedPlayerIds, ownerId))) {
    res.status(404).json({ error: "Player not found" });
    return;
  }

  if (body.videoObjectPath && body.videoObjectPath !== existing.videoObjectPath) {
    const entitlements = await getEntitlementsForUser(req.appUser!);
    if (!isPro(entitlements)) {
      res.status(403).json({
        error: "Saved game video is a Pro feature. Upgrade to Pro to save video with your games.",
        code: "UPGRADE_REQUIRED",
      });
      return;
    }
  }

  const videoObjectPath = body.videoObjectPath === undefined
    ? existing.videoObjectPath
    : body.videoObjectPath
    ? objectStorageService.normalizeObjectEntityPath(body.videoObjectPath)
    : null;

  if (videoObjectPath && videoObjectPath !== existing.videoObjectPath) {
    try {
      await claimVideoObjectPath(videoObjectPath, ownerId);
    } catch (err) {
      if (err instanceof ObjectOwnershipConflictError) {
        res.status(409).json({ error: "Video object is already owned by another user" });
        return;
      }
      req.log.error({ err }, "Failed to claim video object ACL policy");
      res.status(400).json({ error: "Invalid or inaccessible video object" });
      return;
    }
  }

  let capturedHighlight: Awaited<ReturnType<typeof captureAndInvalidateHighlight>> = null;
  await db.transaction(async (tx) => {
    // Serialize saves against reel publication and other saves. Compare under
    // the same lock used by publication/invalidation, not a stale GET snapshot.
    const [current] = await tx.select().from(gamesTable)
      .where(and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId)))
      .for("update");
    if (!current) throw new Error("Game disappeared during save");
    const currentStats = await tx.select().from(playerGameStatsTable)
      .where(eq(playerGameStatsTable.gameId, gameId));
    const currentEvents = await tx.select().from(gameEventsTable)
      .where(eq(gameEventsTable.gameId, gameId));
    const videoOffsetMs = body.videoOffsetMs === undefined
      ? current.videoOffsetMs : body.videoOffsetMs;
    const savedVideoObjectPath = body.videoObjectPath === undefined
      ? current.videoObjectPath : videoObjectPath;
    const invalidateReels = reelInputsChanged(
      { ...current, stats: currentStats, events: currentEvents },
      { videoObjectPath: savedVideoObjectPath, videoOffsetMs, stats: body.stats, events: body.events },
    );
    if (invalidateReels) {
      cancelHighlightGeneration(gameId);
      capturedHighlight = await captureAndInvalidateHighlight(tx, gameId, ownerId);
    }
    // Record masters before changing active linkage. This is deliberately
    // before the UPDATE so a transaction rollback cannot expose an untracked
    // outgoing master to generic cleanup.
    if (current.videoObjectPath && savedVideoObjectPath !== current.videoObjectPath) {
      await retainGameMasterFilm(
        tx,
        ownerId,
        gameId,
        objectStorageService.normalizeObjectEntityPath(current.videoObjectPath),
      );
    }
    if (savedVideoObjectPath && savedVideoObjectPath !== current.videoObjectPath) {
      await retainGameMasterFilm(tx, ownerId, gameId, savedVideoObjectPath);
    }

    await tx
      .update(gamesTable)
      .set({
        teamId: body.teamId,
        opponent: body.opponent,
        date: body.date.toISOString().slice(0, 10),
        result: body.result,
        teamScore: body.teamScore,
        opponentScore: body.opponentScore,
        videoObjectPath: savedVideoObjectPath,
        expectedRecordingDurationMs: body.expectedRecordingDurationMs === undefined
          ? current.expectedRecordingDurationMs : body.expectedRecordingDurationMs,
        videoOffsetMs,
        ...(invalidateReels ? {
          lowlightObjectPath: null,
          lowlightStatus: "idle",
          lowlightError: null,
          lowlightStartedAt: null,
          lowlightProgressStage: null,
          lowlightProgressCompleted: null,
          lowlightProgressTotal: null,
          lowlightGeneratorVersion: null,
          lowlightRunToken: null,
          lowlightLeaseExpiresAt: null,
        } : {}),
        ...(savedVideoObjectPath !== current.videoObjectPath ? { videoDurationMs: null } : {}),
      })
      .where(and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId)));

    await tx.delete(playerGameStatsTable).where(eq(playerGameStatsTable.gameId, gameId));
    await tx.delete(gameEventsTable).where(eq(gameEventsTable.gameId, gameId));

    if (body.stats.length > 0) {
      await tx.insert(playerGameStatsTable).values(
        body.stats.map((stat) => ({
          gameId,
          ...stat,
        })),
      );
    }

    if (body.events.length > 0) {
      await tx.insert(gameEventsTable).values(
        body.events.map((event) => ({
          gameId,
          ...event,
        })),
      );
    }
  });

  await cleanupCapturedHighlightDerivatives(capturedHighlight);
  if (videoObjectPath && videoObjectPath !== existing.videoObjectPath) {
    scheduleVideoDurationProbe(gameId, videoObjectPath);
  }

  const serialized = await serializeGame(gameId, ownerId);
  res.json(UpdateGameResponse.parse(serialized));
});

router.delete("/games/:gameId", requireAuth, async (req, res) => {
  const { gameId } = DeleteGameParams.parse(req.params);
  const ownerId = req.appUser!.id;

  // Fetch the game first so we can clean up replaceable derivatives after deletion.
  const game = await db.query.gamesTable.findFirst({
    where: and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId)),
    columns: {
      id: true,
      videoObjectPath: true,
      highlightObjectPath: true,
      highlightClipManifest: true,
      lowlightObjectPath: true,
      videoProxyObjectPath: true,
    },
  });

  if (!game) {
    // Row doesn't exist or belongs to another coach — return 204 (idempotent).
    res.status(204).send();
    return;
  }

  // Cancel any in-flight highlight/lowlight/proxy jobs so they stop writing
  // new GCS objects and don't try to update a row that no longer exists.
  cancelHighlightGeneration(gameId);
  cancelProxyBuild(gameId);

  let deletionSnapshot: {
    videoObjectPath: string | null;
    lowlightObjectPath: string | null;
    videoProxyObjectPath: string | null;
  } | null = null;
  let capturedHighlight: Awaited<ReturnType<typeof captureAndInvalidateHighlight>> = null;
  await db.transaction(async (tx) => {
    const [lockedGame] = await tx
      .select({
        videoObjectPath: gamesTable.videoObjectPath,
        lowlightObjectPath: gamesTable.lowlightObjectPath,
        videoProxyObjectPath: gamesTable.videoProxyObjectPath,
      })
      .from(gamesTable)
      .where(and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId)))
      .for("update");
    if (!lockedGame) return;
    deletionSnapshot = lockedGame;

    // The row lock makes capture/fencing and hard deletion one atomic flow.
    // A publisher that committed after the initial request read is captured;
    // one that arrives later blocks and fails after this row is removed.
    capturedHighlight = await captureAndInvalidateHighlight(tx, gameId, ownerId);

    // Cover legacy games created before the retention ledger existed. Keep
    // retention capture and hard deletion in this same locked transaction.
    if (lockedGame.videoObjectPath) {
      const masterPath = objectStorageService.normalizeObjectEntityPath(lockedGame.videoObjectPath);
      await tx.insert(retainedGameFilmsTable)
        .values({ ownerId, originalGameId: gameId, objectPath: masterPath })
        .onConflictDoNothing();
    }

    await tx
      .delete(gamesTable)
      .where(and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId)));
  });
  const committedSnapshot = deletionSnapshot as {
    videoObjectPath: string | null;
    lowlightObjectPath: string | null;
    videoProxyObjectPath: string | null;
  } | null;
  if (!committedSnapshot) {
    res.status(204).send();
    return;
  }

  await cleanupCapturedHighlightDerivatives(capturedHighlight);

  // Delete replaceable derivative blobs in parallel. The original video is a
  // retained master and is deliberately omitted; its durable retention-ledger
  // record continues protecting it after this row is hard-deleted. Account
  // deletion/privacy erasure is the documented exception.
  // Normalize paths first so legacy rows that
  // stored an absolute GCS URL (instead of /objects/...) are handled correctly.
  // Log errors but don't fail the response — the row is already gone and the
  // blob is orphaned at worst, not cross-accessible.
  const deletions: Promise<void>[] = [];

  const deleteIfPresent = (objectPath: string | null | undefined, label: string) => {
    if (!objectPath) return;
    const normalizedPath = objectStorageService.normalizeObjectEntityPath(objectPath);
    deletions.push(
      objectStorageService.deleteObjectEntity(normalizedPath).catch((err) =>
        req.log.error({ err, objectPath: normalizedPath }, `Failed to delete game ${label} object`)
      ),
    );
  };

  deleteIfPresent(committedSnapshot.lowlightObjectPath, "lowlight");
  if (committedSnapshot.lowlightObjectPath) {
    deletions.push(
      cleanupReelHlsDerivative(committedSnapshot.lowlightObjectPath).catch((err) =>
        req.log.error({ err, gameId }, "Failed to delete game lowlight HLS derivative")
      ),
    );
  }
  deleteIfPresent(committedSnapshot.videoProxyObjectPath, "proxy");

  // Sweep proxy chunks: /objects/uploads/${ownerId}/proxy_chunk_v${PROXY_VERSION}_${gameId}_${i}
  // These intermediate GCS objects are not stored in the DB row — enumerate
  // them until the first miss so any partial or completed proxy encode is
  // fully removed.
  const sweepProxyChunks = async () => {
    let i = 0;
    while (true) {
      const chunkPath = `/objects/uploads/${ownerId}/proxy_chunk_v${PROXY_VERSION}_${gameId}_${i}`;
      try {
        const file = await objectStorageService.getObjectEntityFile(chunkPath);
        const [md] = await file.getMetadata();
        if (!md || Number(md.size ?? 0) === 0) break; // no more chunks
        await objectStorageService.deleteObjectEntity(chunkPath);
        req.log.info({ gameId, chunk: i, chunkPath }, "Deleted proxy chunk for deleted game");
        i++;
      } catch {
        // Object doesn't exist — no more chunks at this index.
        break;
      }
    }
    if (i > 0) {
      req.log.info({ gameId, count: i }, "Proxy chunk sweep complete for deleted game");
    }
  };
  deletions.push(sweepProxyChunks().catch((err) =>
    req.log.error({ err, gameId }, "Failed to sweep proxy chunks for deleted game")
  ));

  const sweepPlaybackHls = async () => {
    let i = 0;
    while (true) {
      const chunkPath = makeHlsChunkGcsPath(ownerId, gameId, i);
      try {
        const file = await objectStorageService.getObjectEntityFile(chunkPath);
        const [md] = await file.getMetadata();
        if (!md || Number(md.size ?? 0) === 0) break;
        await Promise.all([
          objectStorageService.deleteObjectEntity(chunkPath),
          objectStorageService.deleteObjectEntity(
            makeHlsSegmentMetadataGcsPath(ownerId, gameId, i),
          ).catch(() => {}),
        ]);
        i++;
      } catch {
        break;
      }
    }
    await objectStorageService.deleteObjectEntity(
      makeHlsSentinelGcsPath(ownerId, gameId),
    ).catch(() => {});
  };
  if (committedSnapshot.videoObjectPath) {
    deletions.push(sweepPlaybackHls().catch((err) =>
      req.log.error({ err, gameId }, "Failed to sweep playback HLS objects for deleted game")
    ));
  }

  await Promise.all(deletions);

  res.status(204).send();
});
/**
 * Returns the best available duration estimate for a game's video in ms.
 * Falls back to max event timestamp + 30 s when videoDurationMs is NULL.
 */
function estimateDurationMs(game: { videoDurationMs: number | null }, events: { videoTimestampMs: number }[]): number {
  if (game.videoDurationMs != null && game.videoDurationMs > 0) return game.videoDurationMs;
  const maxTs = events.reduce((m, e) => Math.max(m, e.videoTimestampMs), 0);
  return maxTs > 0 ? maxTs + 30_000 : 0;
}

/**
 * POST /games/merge
 *
 * Combines 2–10 partial games (recorded after internet dropouts) into a single
 * game record on the same team.  Stats are summed per player; game events are
 * moved to the primary game with video timestamps shifted by the cumulative
 * duration of preceding games' recordings.  Secondary games are marked
 * mergedIntoGameId and hidden from team listings.
 *
 * If 2+ games have video, a background ffmpeg concat job produces a merged
 * video file and updates the primary game's videoObjectPath once done.
 */
router.post("/games/merge", requireAuth, async (req, res) => {
  const body = MergeGamesBody.parse(req.body);
  const ownerId = req.appUser!.id;
  const { primaryGameId, secondaryGameIds } = body;
  const log = req.log;

  if (secondaryGameIds.includes(primaryGameId)) {
    res.status(400).json({ error: "primaryGameId cannot appear in secondaryGameIds" });
    return;
  }

  const allGameIds = [primaryGameId, ...secondaryGameIds];

  const games = await db.query.gamesTable.findMany({
    where: and(inArray(gamesTable.id, allGameIds), eq(gamesTable.ownerId, ownerId)),
  });

  if (games.length !== allGameIds.length) {
    res.status(404).json({ error: "One or more games not found" });
    return;
  }
  if (games.some((g) => g.mergedIntoGameId != null)) {
    res.status(400).json({ error: "One or more games have already been merged into another game" });
    return;
  }
  const teamIds = new Set(games.map((g) => g.teamId));
  if (teamIds.size > 1) {
    res.status(400).json({ error: "All games must be on the same team to merge" });
    return;
  }

  // Sort all games chronologically — this defines the video concat order and
  // determines each game's timestamp offset within the merged recording.
  const ordered = [...games].sort((a, b) => {
    const d = a.date.localeCompare(b.date);
    return d !== 0 ? d : a.createdAt.getTime() - b.createdAt.getTime();
  });

  // Fetch stats and events for all games in one query each.
  const [allStats, allEvents] = await Promise.all([
    db.select().from(playerGameStatsTable).where(inArray(playerGameStatsTable.gameId, allGameIds)),
    db.query.gameEventsTable.findMany({
      where: inArray(gameEventsTable.gameId, allGameIds),
      orderBy: [asc(gameEventsTable.videoTimestampMs)],
    }),
  ]);

  const eventsByGame = new Map<number, typeof allEvents>();
  for (const e of allEvents) {
    const arr = eventsByGame.get(e.gameId) ?? [];
    arr.push(e);
    eventsByGame.set(e.gameId, arr);
  }

  // Build cumulative video-timeline offsets: each game's events are shifted
  // forward by the sum of all preceding games' durations.
  const offsetByGameId = new Map<number, number>();
  let cumulative = 0;
  for (const game of ordered) {
    offsetByGameId.set(game.id, cumulative);
    cumulative += estimateDurationMs(game, eventsByGame.get(game.id) ?? []);
  }

  // Sum stats per player across all games.
  type StatRow = typeof allStats[0];
  const byPlayer = new Map<number, StatRow>();
  for (const s of allStats) {
    const prev = byPlayer.get(s.playerId);
    if (!prev) {
      byPlayer.set(s.playerId, { ...s });
    } else {
      byPlayer.set(s.playerId, {
        ...prev,
        ftMade: prev.ftMade + s.ftMade,
        ftAttempted: prev.ftAttempted + s.ftAttempted,
        twoMade: prev.twoMade + s.twoMade,
        twoAttempted: prev.twoAttempted + s.twoAttempted,
        threeMade: prev.threeMade + s.threeMade,
        threeAttempted: prev.threeAttempted + s.threeAttempted,
        assists: prev.assists + s.assists,
        rebounds: prev.rebounds + s.rebounds,
        steals: prev.steals + s.steals,
        turnovers: prev.turnovers + s.turnovers,
        blocks: prev.blocks + s.blocks,
        goals: prev.goals + s.goals,
        shots: prev.shots + s.shots,
        shotsOffTarget: prev.shotsOffTarget + s.shotsOffTarget,
        saves: prev.saves + s.saves,
        yellowCards: prev.yellowCards + s.yellowCards,
        redCards: prev.redCards + s.redCards,
      });
    }
  }

  // Merged events: reassigned to primary game with adjusted timestamps.
  const mergedEvents = allEvents.map((e) => ({
    gameId: primaryGameId,
    playerId: e.playerId,
    statField: e.statField,
    delta: e.delta,
    videoTimestampMs: e.videoTimestampMs + (offsetByGameId.get(e.gameId) ?? 0),
  }));

  const mergedTeamScore = games.reduce((s, g) => s + g.teamScore, 0);
  const mergedOpponentScore = games.reduce((s, g) => s + g.opponentScore, 0);
  const mergedResult: "W" | "L" = mergedTeamScore >= mergedOpponentScore ? "W" : "L";
  const mergedVideoDurationMs = cumulative > 0 ? cumulative : null;

  // Stop local encoders first; the transaction below durably clears every run
  // token so workers on other instances are fenced from stale publication.
  for (const gameId of allGameIds) cancelHighlightGeneration(gameId);
  const capturedHighlights: NonNullable<
    Awaited<ReturnType<typeof captureAndInvalidateHighlight>>
  >[] = [];
  await db.transaction(async (tx) => {
    for (const game of [...games].sort((a, b) => a.id - b.id)) {
      const captured = await captureAndInvalidateHighlight(tx, game.id, ownerId);
      if (captured) capturedHighlights.push(captured);
    }
    // A merge can later replace the primary path (or hide donor rows). Record
    // every source master before either operation so no merge path can make
    // coach footage eligible for generic cleanup.
    for (const game of games) {
      if (game.videoObjectPath) {
        await retainGameMasterFilm(
          tx,
          ownerId,
          game.id,
          objectStorageService.normalizeObjectEntityPath(game.videoObjectPath),
        );
      }
    }

    // Update primary game — clear stale reels, update scores + duration.
    await tx
      .update(gamesTable)
      .set({
        teamScore: mergedTeamScore,
        opponentScore: mergedOpponentScore,
        result: mergedResult,
        videoDurationMs: mergedVideoDurationMs,
        lowlightObjectPath: null,
        lowlightStatus: "idle",
        lowlightError: null,
        lowlightStartedAt: null,
        lowlightProgressStage: null,
        lowlightProgressCompleted: null,
        lowlightProgressTotal: null,
        lowlightGeneratorVersion: null,
        lowlightRunToken: null,
        lowlightLeaseExpiresAt: null,
        videoProxyObjectPath: null,
        videoProxyVersion: null,
      })
      .where(and(eq(gamesTable.id, primaryGameId), eq(gamesTable.ownerId, ownerId)));

    // Swap in merged stats.
    await tx.delete(playerGameStatsTable).where(eq(playerGameStatsTable.gameId, primaryGameId));
    if (byPlayer.size > 0) {
      await tx.insert(playerGameStatsTable).values(
        [...byPlayer.values()].map((s) => ({
          gameId: primaryGameId,
          playerId: s.playerId,
          ftMade: s.ftMade,
          ftAttempted: s.ftAttempted,
          twoMade: s.twoMade,
          twoAttempted: s.twoAttempted,
          threeMade: s.threeMade,
          threeAttempted: s.threeAttempted,
          assists: s.assists,
          rebounds: s.rebounds,
          steals: s.steals,
          turnovers: s.turnovers,
          blocks: s.blocks,
          goals: s.goals,
          shots: s.shots,
          shotsOffTarget: s.shotsOffTarget,
          saves: s.saves,
          yellowCards: s.yellowCards,
          redCards: s.redCards,
        })),
      );
    }

    // Swap in merged + offset events.
    await tx.delete(gameEventsTable).where(eq(gameEventsTable.gameId, primaryGameId));
    if (mergedEvents.length > 0) {
      await tx.insert(gameEventsTable).values(mergedEvents);
    }

    // Delete secondary games' now-redundant stats and events (data is in primary).
    await tx.delete(playerGameStatsTable).where(inArray(playerGameStatsTable.gameId, secondaryGameIds));
    await tx.delete(gameEventsTable).where(inArray(gameEventsTable.gameId, secondaryGameIds));

    // Mark secondary games as merged (hidden from listings, not deleted).
    await tx
      .update(gamesTable)
      .set({
        mergedIntoGameId: primaryGameId,
        lowlightObjectPath: null,
        lowlightStatus: "idle",
        lowlightError: null,
        lowlightStartedAt: null,
        lowlightProgressStage: null,
        lowlightProgressCompleted: null,
        lowlightProgressTotal: null,
        lowlightGeneratorVersion: null,
        lowlightRunToken: null,
        lowlightLeaseExpiresAt: null,
      })
      .where(and(inArray(gamesTable.id, secondaryGameIds), eq(gamesTable.ownerId, ownerId)));
  });
  await Promise.all(capturedHighlights.map(cleanupCapturedHighlightDerivatives));

  // Background video concat when 2+ games have recordings.
  const gamesWithVideo = ordered.filter((g) => g.videoObjectPath);
  if (gamesWithVideo.length >= 2) {
    startBackgroundVideoConcat(primaryGameId, ownerId, gamesWithVideo, log).catch((err) => {
      log.error({ err: String(err?.message ?? err) }, "merge-video: background concat failed");
    });
  } else if (gamesWithVideo.length === 1 && gamesWithVideo[0].id !== primaryGameId) {
    // Only a secondary had video — adopt it onto the primary.
    const donor = gamesWithVideo[0];
    await db.transaction(async (tx) => {
      // The merge transaction above retains this too; repeat safely here so
      // this overwrite remains protected if merge implementation changes.
      if (donor.videoObjectPath) {
        await retainGameMasterFilm(tx, ownerId, donor.id, donor.videoObjectPath);
      }
      const primary = games.find((game) => game.id === primaryGameId);
      if (primary?.videoObjectPath) {
        await retainGameMasterFilm(tx, ownerId, primaryGameId, primary.videoObjectPath);
      }
      await tx
        .update(gamesTable)
        .set({ videoObjectPath: donor.videoObjectPath, videoDurationMs: donor.videoDurationMs })
        .where(and(eq(gamesTable.id, primaryGameId), eq(gamesTable.ownerId, ownerId)));
    });
    if (donor.videoObjectPath) scheduleVideoDurationProbe(primaryGameId, donor.videoObjectPath);
  }

  log.info({ primaryGameId, secondaryGameIds }, "merge-games: done");
  const serialized = await serializeGame(primaryGameId, ownerId);
  res.json(MergeGamesResponse.parse(serialized));
});

/**
 * Concatenate the video files from multiple games into a single file, upload
 * it, and update the primary game's videoObjectPath.  Runs in the background
 * after the merge API response has been sent.
 *
 * Re-encodes the final concat to one continuous CFR H.264/AAC timeline.
 * Stream-copying independently recorded sources can preserve a timestamp or
 * keyframe discontinuity that AVPlayer exposes at the first clip boundary.
 */
export async function startBackgroundVideoConcat(
  primaryGameId: number,
  ownerId: number,
  orderedGames: Array<{ id: number; videoObjectPath: string | null; videoDurationMs: number | null }>,
  log: any,
): Promise<void> {
  const tmpDir = path.join(
    os.tmpdir(),
    `merge-video-${primaryGameId}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  await fs.mkdir(tmpDir, { recursive: true });
  try {
    log.info({ primaryGameId, count: orderedGames.length }, "merge-video: downloading source files");

    // Download each game's video to a local file.
    const localPaths: string[] = [];
    for (let i = 0; i < orderedGames.length; i++) {
      const game = orderedGames[i];
      if (!game.videoObjectPath) continue;
      const objectFile = await objectStorageService.getObjectEntityFile(game.videoObjectPath);
      const [meta] = await objectFile.getMetadata();
      const ext = String(meta.contentType ?? "").includes("webm") ? "webm" : "mp4";
      const localPath = path.join(tmpDir, `seg${i}.${ext}`);
      log.info({ gameId: game.id, localPath }, "merge-video: downloading segment");
      await new Promise<void>((resolve, reject) => {
        const ws = createWriteStream(localPath);
        const rs = objectFile.createReadStream();
        rs.on("error", reject);
        ws.on("error", reject);
        ws.on("finish", resolve);
        rs.pipe(ws);
      });
      localPaths.push(localPath);
    }

    if (localPaths.length < 2) {
      log.info({ primaryGameId }, "merge-video: fewer than 2 segments downloaded, skipping concat");
      return;
    }

    const outPath = path.join(tmpDir, "merged.mp4");

    // Build ffmpeg concat list file.
    const concatListPath = path.join(tmpDir, "concat.txt");
    const sources = [];
    for (const localPath of localPaths) {
      sources.push({ path: localPath, durationSeconds: await recordedFileDurationSeconds(localPath) });
    }
    const concatContent = buildContinuousConcatList(sources);
    await fs.writeFile(concatListPath, concatContent, "utf8");

    log.info({ primaryGameId, outPath }, "merge-video: running ffmpeg concat");
    await new Promise<void>((resolve, reject) => {
      const proc = spawn("ffmpeg", buildContinuousConcatArgs(concatListPath, outPath));
      let stderrTail = "";
      const timeout = setTimeout(() => {
        proc.kill("SIGKILL");
        reject(new Error("ffmpeg normalized concat timed out after 4 hours"));
      }, 4 * 60 * 60 * 1000);
      proc.stderr.on("data", (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString()).slice(-8_000);
      });
      proc.on("error", (err) => {
        clearTimeout(timeout);
        reject(err);
      });
      proc.on("close", (code) => {
        clearTimeout(timeout);
        code === 0
          ? resolve()
          : reject(new Error(`ffmpeg normalized concat exited ${code}: ${stderrTail.slice(-1200)}`));
      });
    });

    const streamProbe = await new Promise<string>((resolve, reject) => {
      execFile("ffprobe", [
        "-v", "error", "-show_entries", "stream=codec_type,duration",
        "-of", "json", outPath,
      ], { timeout: 30_000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
        error ? reject(error) : resolve(stdout);
      });
    });
    assertContinuousVideoDurations(
      JSON.parse(streamProbe).streams ?? [],
      sources.reduce((sum, source) => sum + source.durationSeconds, 0),
    );

    log.info({ primaryGameId }, "merge-video: uploading merged file");
    const newObjectPath = await objectStorageService.uploadLocalFileAsObjectEntity(
      outPath,
      ownerId,
      "video/mp4",
    );

    // Guard: if the primary game was deleted while the concat job was running,
    // the newly uploaded blob would be orphaned forever.  Check existence now
    // (after the slow upload) and clean up if the game is gone.
    const stillExists = await db.query.gamesTable.findFirst({
      columns: { id: true },
      where: and(eq(gamesTable.id, primaryGameId), eq(gamesTable.ownerId, ownerId)),
    });
    if (!stillExists) {
      log.warn(
        { primaryGameId, newObjectPath },
        "merge-video: primary game deleted mid-job — deleting orphaned blob",
      );
      try {
        const orphanFile = await objectStorageService.getObjectEntityFile(newObjectPath);
        await orphanFile.delete();
      } catch (delErr) {
        log.error(
          { primaryGameId, newObjectPath, err: String(delErr) },
          "merge-video: failed to delete orphaned blob",
        );
      }
      return;
    }

    await db.transaction(async (tx) => {
      // Re-read inside the transaction: protect source masters and only
      // attach the new film while the primary still belongs to this owner.
      const primary = await tx.query.gamesTable.findFirst({
        where: and(eq(gamesTable.id, primaryGameId), eq(gamesTable.ownerId, ownerId)),
      });
      if (!primary) return;

      if (primary.videoObjectPath) {
        await retainGameMasterFilm(tx, ownerId, primaryGameId, primary.videoObjectPath);
      }
      for (const game of orderedGames) {
        if (game.videoObjectPath) {
          await retainGameMasterFilm(tx, ownerId, game.id, game.videoObjectPath);
        }
      }
      // Ledger insert precedes the overwrite in this same transaction.
      await retainGameMasterFilm(tx, ownerId, primaryGameId, newObjectPath);
      await tx
        .update(gamesTable)
        .set({
          videoObjectPath: newObjectPath,
          videoProxyObjectPath: null,
          videoProxyVersion: null,
          videoDurationMs: null, // will be probed
        })
        .where(and(eq(gamesTable.id, primaryGameId), eq(gamesTable.ownerId, ownerId)));
    });

    scheduleVideoDurationProbe(primaryGameId, newObjectPath);
    log.info({ primaryGameId, newObjectPath }, "merge-video: done");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * GET /games/:gameId/video-signed-url
 * Returns a short-lived signed URL for the game video so the browser can
 * play it directly from GCS — no server-side proxy needed.
 */
router.get("/games/:gameId/video-signed-url", requireAuth, async (req, res) => {
  const gameId = Number(req.params.gameId);
  if (isNaN(gameId)) return void res.status(400).json({ error: "Invalid gameId" });

  const ownerId = req.appUser!.id;
  const game = await db.query.gamesTable.findFirst({
    where: and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId)),
  });
  if (!game?.videoObjectPath) return void res.status(404).json({ error: "No video" });

  // Prefer the compressed H.264/AAC "proxy" MP4 for playback when one exists.
  // The raw recording can be a multi-GB cueless WebM (VP9/Opus) that iOS
  // Safari cannot play at all and desktop browsers cannot seek in. The proxy
  // is 720p, faststart, and universally playable.
  const hasValidProxy =
    !!game.videoProxyObjectPath && (game.videoProxyVersion === PROXY_VERSION || game.videoProxyVersion === 6);
  if (!hasValidProxy) {
    // Kick off a background build so this game gets an optimized playback
    // file. No-ops if a build is already running for this game.
    ensureGameProxyInBackground(gameId, ownerId);
  }
  const playbackPath = hasValidProxy ? game.videoProxyObjectPath! : game.videoObjectPath;

  // GCS V4 signed URLs reject any query parameter that wasn't part of the
  // signature, so we must NOT append response-content-type to the signed URL
  // (it returns 403 SignatureDoesNotMatch). Instead, if the object was stored
  // without a video content-type (can happen when blob.type is empty on some
  // devices), patch the object's metadata once so the bare signed URL serves
  // the right Content-Type.
  const objectFile = await objectStorageService.getObjectEntityFile(playbackPath);
  const [metadata] = await objectFile.getMetadata();
  const storedType = (metadata.contentType as string) || "";
  const desiredType = hasValidProxy
    ? "video/mp4"
    : storedType.startsWith("video/") ? storedType : "video/mp4";
  if (storedType !== desiredType) {
    await objectFile.setMetadata({ contentType: desiredType });
  }

  const url = await objectStorageService.getObjectEntitySignedURL(playbackPath, 3600);

  res.json({ url, expiresAt: Date.now() + 3600 * 1000 });
});

/**
 * GET /games/:gameId/video-probe — run ffprobe on the game video and return
 * codec/format info so we can diagnose playback issues without downloading.
 */
router.get("/games/:gameId/video-probe", requireAuth, async (req, res) => {
  const gameId = Number(req.params.gameId);
  if (isNaN(gameId)) return void res.status(400).json({ error: "Invalid gameId" });

  const ownerId = req.appUser!.id;
  const game = await db.query.gamesTable.findFirst({
    where: and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId)),
  });
  if (!game?.videoObjectPath) return void res.status(404).json({ error: "No video" });

  const srcUrl = await objectStorageService.getObjectEntitySignedURL(game.videoObjectPath, 3600);
  await new Promise<void>((resolve, reject) => {
    execFile(
      "ffprobe",
      ["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", srcUrl],
      { maxBuffer: 5 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) { reject(new Error(stderr.slice(-500))); return; }
        try {
          const data = JSON.parse(stdout);
          res.json({
            format: data.format?.format_name,
            duration: data.format?.duration,
            size: data.format?.size,
            streams: data.streams?.map((s: Record<string, unknown>) => ({
              type: s.codec_type, codec: s.codec_name,
              width: s.width, height: s.height,
            })),
          });
        } catch { res.json({ raw: stdout.slice(0, 2000) }); }
        resolve();
      },
    );
  });
});

/**
 * POST /games/:gameId/repair-video
 *
 * Re-mux a game's recorded video through ffmpeg with -movflags +faststart so
 * the moov atom lands at the front of the file.  This fixes videos that were
 * raw-concatenated from multiple segments (broken MP4 container) and videos
 * where the moov atom is at the end (causes Chrome to fail to play without
 * multiple round-trip range requests).  A new object is uploaded and the game
 * record is updated in-place; the old object is left untouched.
 */
/**
 * PATCH /games/:gameId/video
 *
 * Lightweight endpoint for attaching an already-uploaded video object to an
 * existing game. Used by the background-upload flow so the game record and
 * stats are saved immediately (without waiting for the upload to finish) and
 * the video is linked once the upload completes.
 *
 * Queues eligible highlights and lowlights server-side before acknowledging
 * attachment. Replaying the same attachment preserves ready/active reels.
 */
router.patch("/games/:gameId/video", requireAuth, async (req, res) => {
  const gameId = Number(req.params.gameId);
  if (isNaN(gameId)) return void res.status(400).json({ error: "Invalid gameId" });

  const rawPath = req.body?.videoObjectPath;
  const expectedDuration = req.body?.expectedRecordingDurationMs;
  if (expectedDuration != null && (!Number.isInteger(expectedDuration) || expectedDuration < 0 || expectedDuration > 2147483647)) {
    return void res.status(400).json({ error: "Invalid expectedRecordingDurationMs" });
  }
  if (typeof rawPath !== "string" || !rawPath.trim()) {
    return void res.status(400).json({ error: "videoObjectPath is required" });
  }

  const ownerId = req.appUser!.id;
  const game = await db.query.gamesTable.findFirst({
    where: and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId)),
  });
  if (!game) return void res.status(404).json({ error: "Game not found" });

  const entitlements = await getEntitlementsForUser(req.appUser!);
  if (!isPro(entitlements)) {
    return void res.status(403).json({
      error: "Saved game video is a Pro feature. Upgrade to Pro to save video with your games.",
      code: "UPGRADE_REQUIRED",
    });
  }

  const videoObjectPath = objectStorageService.normalizeObjectEntityPath(rawPath);

  if (videoObjectPath !== game.videoObjectPath) {
    try {
      await claimVideoObjectPath(videoObjectPath, ownerId);
    } catch (err) {
      if (err instanceof ObjectOwnershipConflictError) {
        return void res.status(409).json({ error: "Video object is already owned by another user" });
      }
      req.log.error({ err }, "Failed to claim video object ACL policy");
      return void res.status(400).json({ error: "Invalid or inaccessible video object" });
    }
  }

  // A replay of an already-completed background upload must not invalidate
  // derivatives or enqueue another duration probe.
  if (videoObjectPath !== game.videoObjectPath) {
    cancelHighlightGeneration(gameId);
    let capturedHighlight: Awaited<ReturnType<typeof captureAndInvalidateHighlight>> = null;
    await db.transaction(async (tx) => {
      capturedHighlight = await captureAndInvalidateHighlight(tx, gameId, ownerId);
      // Retain before changing active linkage; onConflict makes upload
      // retries safe.
      if (game.videoObjectPath) {
        await retainGameMasterFilm(
          tx,
          ownerId,
          gameId,
          objectStorageService.normalizeObjectEntityPath(game.videoObjectPath),
        );
      }
      await retainGameMasterFilm(tx, ownerId, gameId, videoObjectPath);
      await tx
        .update(gamesTable)
        .set({
          videoObjectPath,
          lowlightObjectPath: null,
          lowlightStatus: "idle",
          lowlightError: null,
          lowlightStartedAt: null,
          lowlightProgressStage: null,
          lowlightProgressCompleted: null,
          lowlightProgressTotal: null,
          lowlightGeneratorVersion: null,
          lowlightRunToken: null,
          lowlightLeaseExpiresAt: null,
          videoDurationMs: null,
        })
        .where(and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId)));
    });
    await cleanupCapturedHighlightDerivatives(capturedHighlight);
    scheduleVideoDurationProbe(gameId, videoObjectPath);
  }

  if (expectedDuration != null) {
    await db.update(gamesTable).set({ expectedRecordingDurationMs: expectedDuration })
      .where(and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId)));
  }
  // Replays also retry a failed/unfinished evidence scan. A completed upload is
  // not proof of recording completeness; the saved game exposes uncertainty.
  if (game.videoPacketEvidence?.objectPath !== videoObjectPath) scheduleVideoDurationProbe(gameId, videoObjectPath);
  // Persist the reel launches before acknowledging attachment. If queueing
  // fails, the client retains its recovery copy and can safely replay this PATCH.
  await queueUploadedGameReels(gameId);
  req.log.info({ gameId, videoObjectPath }, "game video attached and eligible reels queued");
  const saved = await serializeGame(gameId, ownerId);
  res.json({ ok: true, recordingStatus: saved?.recordingStatus, recordingMessage: saved?.recordingMessage });
});

router.post("/games/:gameId/repair-video", requireAuth, async (req, res) => {
  const gameId = Number(req.params.gameId);
  if (isNaN(gameId)) return void res.status(400).json({ error: "Invalid gameId" });

  const ownerId = req.appUser!.id;
  const game = await db.query.gamesTable.findFirst({
    where: and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId)),
  });
  if (!game) return void res.status(404).json({ error: "Game not found" });
  if (!game.videoObjectPath) return void res.status(400).json({ error: "Game has no video" });

  // Allow re-repair from the original source (e.g. the raw-concatenated file
  // before a previous single-segment repair extracted the wrong half).
  let sourceObjectPath = game.videoObjectPath;
  const bodySource = typeof req.body?.sourceObjectPath === "string" ? req.body.sourceObjectPath.trim() : null;
  if (bodySource) {
    if (!bodySource.startsWith("/objects/")) {
      return void res.status(400).json({ error: "Invalid sourceObjectPath" });
    }
    try {
      const srcFile = await objectStorageService.getObjectEntityFile(bodySource);
      const ok = await objectStorageService.canAccessObjectEntity({
        userId: String(ownerId),
        objectFile: srcFile,
        requestedPermission: ObjectPermission.READ,
      });
      if (!ok) return void res.status(403).json({ error: "No access to source file" });
      sourceObjectPath = bodySource;
    } catch {
      return void res.status(404).json({ error: "Source file not found" });
    }
  }

  // Quality preference — '720p' transcodes to 720p (smaller, faster highlights);
  // anything else keeps the original codec/resolution via -c copy.
  const repairQuality = req.body?.quality === '720p' ? '720p' : 'original';

  // Kick off the repair asynchronously so we can return 202 immediately.
  // For large files (2-3 GB) the download + ffmpeg + re-upload takes several
  // minutes, far exceeding any HTTP proxy timeout.  The client should poll
  // the game record until videoObjectPath changes (or just refresh the page).
  const log = req.log;
  res.status(202).json({ status: "started", message: "Repair running in the background — refresh this page in a few minutes." });

  (async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), `repair-${gameId}-`));
  log.info({ gameId, repairQuality, sourceObjectPath }, "repair-video: starting");
  try {
    // Get the GCS File object — used for authenticated SDK reads/downloads,
    // bypassing signed URLs (which have unreliable range-request support in
    // the Replit production sidecar environment).
    log.info({ gameId, sourceObjectPath }, "repair-video: opening source file");
    const srcFile = await objectStorageService.getObjectEntityFile(sourceObjectPath);

    // Diagnostic probe: log GCS metadata, hex dump of first 64 bytes, and
    // ffprobe output from the first 8 MB so we know the exact file format
    // without guessing from box-type bytes alone.
    let srcFileSize = 0;
    let srcContentType = "";
    try {
      const [meta] = await (srcFile as any).getMetadata();
      srcFileSize = Number(meta.size) || 0;
      srcContentType = String(meta.contentType || "");
      log.info(
        { size: meta.size, contentType: meta.contentType, contentEncoding: meta.contentEncoding ?? null },
        "repair-video: source metadata",
      );

      const firstBytes = await readGCSBytes(srcFile, 0, 64);
      if (firstBytes) {
        log.info({ hex: firstBytes.toString("hex") }, "repair-video: source hex dump");
      }

      const probePath = path.join(tmpDir, "probe.bin");
      await downloadGCSRange(srcFile, probePath, 0, 8 * 1024 * 1024 - 1);
      await new Promise<void>((resolve) => {
        execFile(
          "ffprobe",
          ["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", probePath],
          { maxBuffer: 2 * 1024 * 1024 },
          (_err, stdout, stderr) => {
            try {
              const parsed = JSON.parse(stdout || "{}");
              log.info(
                {
                  format: parsed.format?.format_name,
                  duration: parsed.format?.duration,
                  size: parsed.format?.size,
                  streams: (parsed.streams ?? []).map((s: any) => ({
                    codec: s.codec_name,
                    type: s.codec_type,
                    duration: s.duration,
                  })),
                  ffprobeErr: stderr?.slice(0, 300) || null,
                },
                "repair-video: ffprobe result",
              );
            } catch {
              log.info({ raw: stdout?.slice(0, 500), err: stderr?.slice(0, 300) }, "repair-video: ffprobe raw");
            }
            resolve();
          },
        );
      });
    } catch (diagErr: any) {
      log.warn({ msg: String(diagErr?.message ?? diagErr) }, "repair-video: diagnostic failed");
    }

    // Scan the top-level box structure to detect whether the file contains
    // two raw-concatenated segments.  Handles both layouts:
    //   A) [ftyp1][mdat1][moov1][ftyp2][mdat2][moov2]  – second ftyp present
    //   B) [ftyp][mdat1][moov1][mdat2][moov2]           – shared ftyp, no second ftyp
    log.info({ gameId }, "repair-video: scanning for segment boundary");
    const boundary = await detectSegmentBoundary(srcFile, log);
    log.info(
      { gameId, splitOffset: boundary?.splitOffset ?? null, needsFtypPrepend: boundary?.needsFtypPrepend ?? null },
      "repair-video: scan complete",
    );

    // Encode args for each segment remux.  720p transcodes to H.264/AAC at 720p;
    // 'original' keeps the existing codec stream via -c copy.
    // The final concat step always uses -c copy (streams are already at target res).
    const ffmpegEncodeArgs: string[] = repairQuality === '720p'
      ? buildContinuous720pEncodeArgs()
      : ["-c", "copy", "-movflags", "+faststart"];
    // Set by the WebM two-half path; stored to DB for highlight timestamp correction.
    let videoHalf2StartMs: number | null = null;
    let videoHalftimeGapMs: number | null = null;

    const tmpOut = path.join(tmpDir, "final.mp4");

    if (boundary) {
      // Two-segment path (MP4): download each half as a standalone MP4
      // (prepending the shared ftyp to seg2 when the layout has no second
      // ftyp box), faststart-remux each half, then concat-demux.
      const raw0 = path.join(tmpDir, "raw0.mp4");
      const raw1 = path.join(tmpDir, "raw1.mp4");

      log.info({ gameId, end: boundary.splitOffset - 1 }, "repair-video: downloading seg1");
      await downloadGCSRange(srcFile, raw0, 0, boundary.splitOffset - 1);

      log.info(
        { gameId, start: boundary.splitOffset, needsFtypPrepend: boundary.needsFtypPrepend },
        "repair-video: downloading seg2",
      );
      await downloadGCSRange(
        srcFile,
        raw1,
        boundary.splitOffset,
        undefined,
        boundary.needsFtypPrepend ? boundary.ftypData : undefined,
      );

      const procPaths: string[] = [];
      for (let i = 0; i < 2; i++) {
        const rawSeg = i === 0 ? raw0 : raw1;
        const procSeg = path.join(tmpDir, `proc${i}.mp4`);
        log.info({ gameId, i }, "repair-video: ffmpeg on segment");
        await new Promise<void>((resolve, reject) => {
          execFile(
            "ffmpeg",
            ["-y", "-i", rawSeg, ...ffmpegEncodeArgs, procSeg],
            { maxBuffer: 5 * 1024 * 1024 },
            (err, _stdout, stderr) =>
              err ? reject(new Error(`ffmpeg seg${i}: ${stderr?.slice(-500)}`)) : resolve(),
          );
        });
        await fs.unlink(rawSeg).catch(() => {});
        procPaths.push(procSeg);
      }

      // Concat: adjusts timestamps so seg2 follows seg1 seamlessly
      const fileList = path.join(tmpDir, "filelist.txt");
      await fs.writeFile(fileList, procPaths.map((p) => `file '${p}'`).join("\n"), "utf8");
      log.info({ gameId }, "repair-video: concatenating 2 segments");
      await new Promise<void>((resolve, reject) => {
        const proc = spawn("ffmpeg", [
          "-f", "concat", "-safe", "0",
          "-protocol_whitelist", "file,http,https,tcp,tls,crypto",
          "-i", fileList,
          "-c", "copy", "-movflags", "+faststart",
          "-y", tmpOut,
        ]);
        let stderr = "";
        proc.stderr.on("data", (d: Buffer) => { stderr += d.toString(); });
        proc.on("close", (code) =>
          code === 0 ? resolve() : reject(new Error(`ffmpeg concat: ${stderr.slice(-500)}`)));
        proc.on("error", reject);
      });
    } else {
      // Non-MP4 or single-segment path.
      const isWebM = srcContentType.includes("webm");

      if (isWebM) {
        // Scan GCS directly first — no 2+ GB download until we confirm a split.
        // GCS createReadStream is reliable for sequential chunk reads.
        log.info({ gameId, srcFileSize }, "repair-video: GCS-scanning WebM for two-half split");
        const splitOffset = await detectWebMSplitOffsetGCS(srcFile, srcFileSize, log);
        log.info({ gameId, splitOffset }, "repair-video: WebM split scan complete");

        if (splitOffset !== null) {
          // Two-half WebM: download the full file then split + remux.
        const rawFull = path.join(tmpDir, "raw.bin");
          log.info({ gameId }, "repair-video: downloading full WebM for two-half processing");
          await downloadGCSRange(srcFile, rawFull);

          // Split the local file into two raw WebM halves, remux each to MP4,
          // then ffmpeg-concat so the second half's timestamps follow the first.
          const raw0 = path.join(tmpDir, "raw0.webm");
          const raw1 = path.join(tmpDir, "raw1.webm");

          log.info({ gameId, splitOffset }, "repair-video: splitting WebM into two halves");

          // Use streaming reads so we never allocate GB-sized Buffers
          await pipeline(createReadStream(rawFull, { start: 0, end: splitOffset - 1 }), createWriteStream(raw0));
          await pipeline(createReadStream(rawFull, { start: splitOffset }), createWriteStream(raw1));
          await fs.unlink(rawFull).catch(() => {});

          const procPaths: string[] = [];
          for (let i = 0; i < 2; i++) {
            const rawSeg = i === 0 ? raw0 : raw1;
            const procSeg = path.join(tmpDir, `proc${i}.mp4`);
            log.info({ gameId, i }, "repair-video: ffmpeg on WebM segment");
            await new Promise<void>((resolve, reject) => {
              execFile(
                "ffmpeg",
                ["-y", "-i", rawSeg, ...ffmpegEncodeArgs, procSeg],
                { maxBuffer: 5 * 1024 * 1024 },
                (err, _stdout, stderr) =>
                  err ? reject(new Error(`ffmpeg webm-seg${i}: ${stderr?.slice(-500)}`)) : resolve(),
              );
            });
            await fs.unlink(rawSeg).catch(() => {});
            procPaths.push(procSeg);
          }

          // Probe proc0 duration and query the first second-half event so we
          // can store the halftime gap.  This lets the highlight generator
          // subtract the gap from second-half event timestamps, mapping them
          // to the correct position in the stitched two-half video.
          try {
            const proc0DurStr = await new Promise<string>((resolve, reject) => {
              execFile(
                "ffprobe",
                ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", procPaths[0]],
                { maxBuffer: 1024 * 1024 },
                (err, stdout) => err ? reject(err) : resolve(stdout.trim()),
              );
            });
            const proc0DurMs = Math.round(parseFloat(proc0DurStr) * 1000);
            if (proc0DurMs > 0) {
              const [firstHalf2Event] = await db
                .select({ ts: gameEventsTable.videoTimestampMs })
                .from(gameEventsTable)
                .where(and(
                  eq(gameEventsTable.gameId, gameId),
                  gt(gameEventsTable.videoTimestampMs, proc0DurMs + 5000),
                ))
                .orderBy(asc(gameEventsTable.videoTimestampMs))
                .limit(1);
              if (firstHalf2Event) {
                const gap = firstHalf2Event.ts - proc0DurMs;
                if (gap > 5000) {
                  videoHalf2StartMs = firstHalf2Event.ts;
                  videoHalftimeGapMs = gap;
                  log.info(
                    { proc0DurMs, videoHalf2StartMs, videoHalftimeGapMs },
                    "repair-video: halftime gap computed",
                  );
                }
              }
            }
          } catch (halfErr) {
            log.warn({ err: String(halfErr) }, "repair-video: halftime gap computation failed (non-fatal)");
          }

          const fileList = path.join(tmpDir, "filelist.txt");
          await fs.writeFile(fileList, procPaths.map((p) => `file '${p}'`).join("\n"), "utf8");
          log.info({ gameId }, "repair-video: concatenating WebM 2 segments");
          await new Promise<void>((resolve, reject) => {
            const proc = spawn("ffmpeg", [
              "-f", "concat", "-safe", "0",
              "-protocol_whitelist", "file,http,https,tcp,tls,crypto",
              "-i", fileList,
              "-c", "copy", "-movflags", "+faststart",
              "-y", tmpOut,
            ]);
            let stderr = "";
            proc.stderr.on("data", (d: Buffer) => { stderr += d.toString(); });
            proc.on("close", (code) =>
              code === 0 ? resolve() : reject(new Error(`ffmpeg webm-concat: ${stderr.slice(-500)}`)));
            proc.on("error", reject);
          });
        } else if (repairQuality === "720p") {
          // A concat-demuxed WebM can look like one valid container while still
          // carrying a timestamp/keyframe discontinuity between recordings.
          // A requested 720p repair must therefore rebuild the whole timeline.
          const rawFull = path.join(tmpDir, "raw.bin");
          log.info({ gameId }, "repair-video: downloading WebM for continuous timeline rebuild");
          await downloadGCSRange(srcFile, rawFull);
          log.info({ gameId }, "repair-video: normalizing single WebM timeline");
          await new Promise<void>((resolve, reject) => {
            execFile(
              "ffmpeg",
              ["-y", "-fflags", "+genpts", "-i", rawFull, ...ffmpegEncodeArgs, tmpOut],
              { maxBuffer: 8 * 1024 * 1024, timeout: 4 * 60 * 60 * 1000 },
              (err, _stdout, stderr) =>
                err ? reject(new Error(`ffmpeg WebM normalize: ${stderr?.slice(-1200)}`)) : resolve(),
            );
          });
          await fs.unlink(rawFull).catch(() => {});
        } else {
          // Original-quality mode remains metadata-only for an ordinary single
          // WebM. Coaches can explicitly choose 720p to force normalization.
          log.info({ gameId }, "repair-video: single WebM — skipping ffmpeg, resetting metadata only");
          // Do NOT clear highlight/lowlight reels here: the video file is
          // unchanged (same path, same content), so any existing reels are
          // still valid.  Only nullify half2 fields that the scan now
          // definitively proved don't apply. Clearing reels here caused
          // users to lose their generated reels after pressing Repair when
          // the video was already a single continuous recording.
          await db.transaction(async (tx) => {
            if (game.videoObjectPath) {
              await retainGameMasterFilm(tx, ownerId, gameId, game.videoObjectPath);
            }
            await retainGameMasterFilm(tx, ownerId, gameId, sourceObjectPath);
            await tx
              .update(gamesTable)
              .set({
                videoObjectPath:      sourceObjectPath,
                videoProxyObjectPath: null,
                videoProxyVersion:    null,
                videoHalf2StartMs:    null,
                videoHalftimeGapMs:   null,
              })
              .where(and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId)));
          });
          scheduleVideoDurationProbe(gameId, sourceObjectPath);
          log.info({ gameId }, "repair-video: done (single WebM metadata reset)");
          return; // skip the upload step below; tmpDir cleanup runs in finally
        }
      } else {
        // Non-WebM single segment: download + faststart remux
        const rawFull = path.join(tmpDir, "raw.bin");
        log.info({ gameId }, "repair-video: downloading full source file");
        await downloadGCSRange(srcFile, rawFull);
        log.info({ gameId }, "repair-video: applying faststart");
        await new Promise<void>((resolve, reject) => {
          execFile(
            "ffmpeg",
            ["-y", "-i", rawFull, ...ffmpegEncodeArgs, tmpOut],
            { maxBuffer: 5 * 1024 * 1024 },
            (err, _stdout, stderr) =>
              err ? reject(new Error(`ffmpeg: ${stderr?.slice(-600)}`)) : resolve(),
          );
        });
      }
    }

    log.info({ gameId }, "repair-video: uploading");
    const newObjectPath = await objectStorageService.uploadLocalFileAsObjectEntity(
      tmpOut,
      ownerId,
      "video/mp4",
    );

    cancelHighlightGeneration(gameId);
    let capturedHighlight: Awaited<ReturnType<typeof captureAndInvalidateHighlight>> = null;
    await db.transaction(async (tx) => {
      capturedHighlight = await captureAndInvalidateHighlight(tx, gameId, ownerId);
      if (game.videoObjectPath) {
        await retainGameMasterFilm(tx, ownerId, gameId, game.videoObjectPath);
      }
      // Keep repaired output as a master before it becomes the active path.
      await retainGameMasterFilm(tx, ownerId, gameId, newObjectPath);
      await tx
        .update(gamesTable)
        .set({
          videoObjectPath: newObjectPath,
          videoProxyObjectPath: null,       // force proxy rebuild from repaired video
          videoProxyVersion: null,
          lowlightStatus: "idle",
          lowlightObjectPath: null,
          lowlightError: null,
          lowlightStartedAt: null,
          lowlightProgressStage: null,
          lowlightProgressCompleted: null,
          lowlightProgressTotal: null,
          lowlightGeneratorVersion: null,
          lowlightRunToken: null,
          lowlightLeaseExpiresAt: null,
          videoHalf2StartMs,
          videoHalftimeGapMs,
          videoDurationMs: null,
        })
        .where(and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId)));
    });
    await cleanupCapturedHighlightDerivatives(capturedHighlight);

    scheduleVideoDurationProbe(gameId, newObjectPath);

    log.info({ gameId, newObjectPath }, "repair-video: done");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
  })().catch((err) => {
    log.error({ gameId, err: String(err?.message ?? err) }, "repair-video: background job failed");
  });
});

// ── Seekable video streaming (token-authenticated Range endpoint) ─────────────
//
// GCS signed URL Range requests return garbage bytes in production because
// Replit's proxy intercepts and truncates them.  These endpoints work around
// the issue by using the GCS SDK's authenticated createReadStream — which
// performs Range reads server-side and pipes clean bytes to the client.
//
// Flow:
//   1. Mobile calls GET /games/:gameId/stream-token/:type  (Bearer auth)
//      → server checks ownership, mints a short-lived UUID token, returns it
//   2. Mobile calls GET /games/:gameId/stream/:type?t=<token>
//      (no auth header — expo-video cannot set custom headers)
//      → server validates token, serves Range requests via createReadStream

/**
 * Token entry for the in-memory stream-token map.
 *
 * Subscription-lapse window: because expo-video issues a fresh HTTP Range
 * request for every seek operation the streaming URL must stay valid for the
 * entire playback session (up to the 4-hour token TTL).  A coach whose
 * subscription lapses mid-session therefore retains a working stream URL until
 * either the token expires or the next entitlement re-check fires.
 *
 * To bound that window without hitting the DB on every Range request we store:
 *   • ownerId            — the user whose entitlements must still hold
 *   • entitlementOkUntil — epoch-ms after which the stream endpoint must
 *                          re-validate entitlements before serving bytes
 *
 * The re-check window (STREAM_ENTITLEMENT_RECHECK_MS) is set to 5 minutes so
 * a subscription lapse is detected within 5 minutes at most.
 */
interface StreamTokenEntry {
  objectPath: string;
  expiresAt: number;
  ownerId: number;
  /** Epoch-ms after which the stream endpoint must re-validate entitlements. */
  entitlementOkUntil: number;
  /**
   * The gameId and streamType the token was minted for.  The stream endpoint
   * rejects requests where the route params don't match, preventing a valid
   * token from being replayed against a different game or media type.
   */
  gameId: number;
  streamType: string;
  /**
   * True for HLS playlist/segment tokens — objectPath is unused.  The HLS
   * routes serve proxy chunks directly from GCS rather than a single object.
   */
  isHls?: boolean;
  /** Stored duration lets a growing HLS playlist bound chunk probes. */
  hlsDurationMs?: number;
  /**
   * Reel HLS is a completed VOD made from the exact published combined MP4.
   * These claims are signed with the object path, so neither a query parameter
   * nor a regenerated reel can select another type/run's segments.
   */
  hlsSegmentDurationSec?: number;
  hlsSegmentCount?: number;
  /**
   * Pre-generated GCS signed URL returned alongside the token so the mobile
   * client can pass it directly to expo-video/AVPlayer without going through
   * the /stream/:type redirect.
   *
   * Rationale: relying on AVPlayer to retain the 302 redirect target for all
   * subsequent Range seeks is unspecified behaviour.  Giving the client the
   * GCS URL explicitly means every seek goes to GCS directly — the server-side
   * stream token is never consulted again after the initial fetch.
   *
   * TTL: STREAM_SIGNED_URL_TTL_S (5 h) — intentionally > STREAM_TOKEN_TTL_MS
   * (4 h) so the URL stays valid for 1 hour after the token has expired.
   */
  streamUrl?: string;
}

const streamTokens = new Map<string, StreamTokenEntry>();

/**
 * Stream tokens must be valid across every autoscaled API instance. Keep a
 * per-instance map only as an entitlement re-check cache; the HMAC-signed token
 * is the source of truth when AVPlayer lands on a different instance.
 */
function signStreamToken(entry: StreamTokenEntry): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is required to issue stream tokens");
  const payload = Buffer.from(JSON.stringify({
    objectPath: entry.objectPath,
    expiresAt: entry.expiresAt,
    ownerId: entry.ownerId,
    entitlementOkUntil: entry.entitlementOkUntil,
    gameId: entry.gameId,
    streamType: entry.streamType,
    isHls: entry.isHls,
    hlsDurationMs: entry.hlsDurationMs,
    hlsSegmentDurationSec: entry.hlsSegmentDurationSec,
    hlsSegmentCount: entry.hlsSegmentCount,
  })).toString("base64url");
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function verifyStreamToken(token: string): StreamTokenEntry | null {
  const secret = process.env.SESSION_SECRET;
  if (!secret) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;

  const expected = Buffer.from(createHmac("sha256", secret).update(parts[0]).digest("base64url"));
  const supplied = Buffer.from(parts[1]);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;

  try {
    const value = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as Partial<StreamTokenEntry>;
    if (
      typeof value.objectPath !== "string"
      || !Number.isSafeInteger(value.expiresAt)
      || !Number.isSafeInteger(value.ownerId)
      || !Number.isSafeInteger(value.entitlementOkUntil)
      || !Number.isSafeInteger(value.gameId)
      || typeof value.streamType !== "string"
    ) return null;
    return value as StreamTokenEntry;
  } catch {
    return null;
  }
}

function resolveStreamToken(token: string): StreamTokenEntry | null {
  const cached = streamTokens.get(token);
  if (cached) return cached;
  const verified = verifyStreamToken(token);
  if (verified) streamTokens.set(token, verified);
  return verified;
}

// Token TTL: 4 hours.
//
// The /stream/:type endpoint redirects ALL requests (full-file and Range seeks)
// to a GCS signed URL.  HLS segment endpoints (long-game iOS playback) also
// validate this same token for every segment fetch, so the token must remain
// valid for the entire viewing session — up to 4 hours for a full game review.
const STREAM_TOKEN_TTL_MS = 4 * 60 * 60_000; // 4 h

// Entitlement re-check interval: after this window elapses the stream endpoint
// calls getEntitlements() once and refreshes entitlementOkUntil (or rejects
// the request if the subscription has lapsed).  5 minutes is short enough to
// detect a lapse quickly while avoiding a DB round-trip on every Range request.
// Must be shorter than STREAM_TOKEN_TTL_MS so the re-check fires at least once
// within the token's lifetime.
const STREAM_ENTITLEMENT_RECHECK_MS = 5 * 60_000; // 5 min

// GCS signed URL TTL for the stream redirect.
//
// Design guarantee — seek-after-token-expiry:
//   STREAM_SIGNED_URL_TTL_S (5 h) > STREAM_TOKEN_TTL_MS (4 h).
//   After the stream token expires at t = 4 h, the GCS signed URL issued at
//   t = 0 is still valid for another 1 hour.  Any Range seek the player sends
//   directly to the GCS URL within that window succeeds without contacting the
//   server — the expired token is irrelevant for direct GCS requests.
//
// Note: the server CANNOT revoke an already-issued GCS signed URL.  The stream
// token gate only applies to NEW requests to /stream/:type; it has no effect
// on URLs already in the player's hands.
const STREAM_SIGNED_URL_TTL_S = 5 * 60 * 60; // 5 h = 18 000 s
registerFilmRoutes(router, publicGameRateLimit, (game) => {
  const token = signStreamToken({
    objectPath: game.videoObjectPath, ownerId: game.ownerId, gameId: game.id,
    streamType: "video", isHls: false,
    expiresAt: Date.now() + STREAM_TOKEN_TTL_MS,
    entitlementOkUntil: Date.now() + STREAM_ENTITLEMENT_RECHECK_MS,
  });
  return `/api/games/${game.id}/stream/video?t=${token}&proxy=1`;
});

// Prune expired tokens every 30 minutes so the map doesn't grow unbounded.
setInterval(() => {
  const now = Date.now();
  for (const [tok, entry] of streamTokens) {
    if (now > entry.expiresAt) streamTokens.delete(tok);
  }
}, 30 * 60_000).unref();

/**
 * GET /games/:gameId/stream-token/:type
 * Requires Bearer auth.  Validates ownership, resolves the object path
 * (preferring the proxy MP4 for "video"), mints a streaming token, and
 * pre-generates a 5 h GCS signed URL returned as `streamUrl`.
 *
 * The mobile client passes `streamUrl` directly to expo-video/AVPlayer so all
 * seeks (including Range requests) go to GCS without touching the server —
 * the stream token is not consulted again after this response.  This avoids
 * relying on AVPlayer retaining the 302 redirect target for Range seeks, which
 * is unspecified behaviour across iOS versions and expo-video releases.
 *
 * The companion /stream/:type endpoint accepts the token as ?t=<token> and
 * serves a 302 redirect to the same GCS URL for any client that cannot use
 * the `streamUrl` field directly (e.g. older app versions).
 */
router.get("/games/:gameId/stream-token/:type", requireAuth, async (req, res) => {
  const gameId = Number(req.params.gameId);
  if (isNaN(gameId)) return void res.status(400).json({ error: "Invalid gameId" });

  const type = req.params.type as string;
  if (!["video", "highlight", "lowlight"].includes(type)) {
    return void res.status(400).json({ error: "type must be video, highlight, or lowlight" });
  }

  const ownerId = req.appUser!.id;
  const game = await db.query.gamesTable.findFirst({
    where: and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId)),
  });
  if (!game) return void res.status(404).json({ error: "Game not found" });

  // Validate Pro entitlement BEFORE generating any signed URL or minting any
  // token.  The signed URL (5 h GCS) is issued directly to the client and
  // cannot be revoked once sent, so the auth gate must be at issuance time.
  // A subscription lapse during an active session is handled by the subsequent
  // entitlement re-check in /stream/:type and revalidateHlsEntitlement.
  const entitlements = await getEntitlementsForUser(req.appUser!);
  if (!isPro(entitlements)) {
    return void res.status(403).json({ error: "Pro subscription required to stream game media" });
  }

  let objectPath: string | null = null;
  if (type === "video") {
    if (!game.videoObjectPath) return void res.status(404).json({ error: "No video available" });
    if (game.videoDurationMs == null) {
      // Polling Film Room must also retry duration discovery. Native fMP4 files
      // can have a zero mvhd duration, so the initial upload-time probe may need
      // the bounded ffprobe fallback before proxy generation can begin.
      scheduleVideoDurationProbe(game.id, game.videoObjectPath);
    }
    const hasValidProxy = !!game.videoProxyObjectPath && (game.videoProxyVersion === PROXY_VERSION || game.videoProxyVersion === 6);
    const durSec = game.videoDurationMs != null ? game.videoDurationMs / 1000 : null;
    const MAX_PROXY_BUILD_DURATION_SEC = 900;
    const isLongGame = !hasValidProxy && durSec != null && durSec > MAX_PROXY_BUILD_DURATION_SEC;

    if (isLongGame && game.videoDurationMs) {
      // Long game: the full-proxy concat path would OOM on RAM-backed /tmp.
      // Serve via HLS using per-chunk proxy files in GCS instead.
      const completeChunkCount = await getReadyProxyChunkCount(gameId, ownerId, game.videoDurationMs);
      const playableChunkCount = completeChunkCount > 0
        ? completeChunkCount
        : await getPlayableProxyChunkCount(gameId, ownerId, game.videoDurationMs);
      if (playableChunkCount > 0) {
        // Start or resume the remaining encode, but let AVPlayer begin with
        // every consecutive chunk already uploaded instead of waiting for the
        // entire game and final sentinel.
        if (completeChunkCount < 0) {
          ensureAllProxyChunksInBackground(gameId, ownerId, game.videoObjectPath, game.videoDurationMs);
        }
        // TTL matches STREAM_SIGNED_URL_TTL_S (5 h) so the HLS token outlasts
        // the non-HLS stream token (4 h).  This gives HLS the same
        // post-token-expiry seek window: segment requests remain valid for 1 h
        // after the stream-token TTL (STREAM_TOKEN_TTL_MS) would have expired.
        const hlsEntry: StreamTokenEntry = {
          // Keep the source path in the portable token so playlist refreshes on
          // a replacement server instance can resume an interrupted HLS build.
          objectPath: game.videoObjectPath,
          expiresAt: Date.now() + STREAM_SIGNED_URL_TTL_S * 1000,
          ownerId,
          entitlementOkUntil: Date.now() + STREAM_ENTITLEMENT_RECHECK_MS,
          gameId,
          streamType: "hls",
          isHls: true,
          hlsDurationMs: game.videoDurationMs,
        };
        const hlsToken = signStreamToken(hlsEntry);
        streamTokens.set(hlsToken, hlsEntry);
        return void res.json({
          token: hlsToken,
          proxyReady: true,
          proxyType: "hls",
          availableDurationSec: Math.min(
            game.videoDurationMs / 1000,
            playableChunkCount * HLS_SEGMENT_DURATION_SEC,
          ),
          isComplete: completeChunkCount > 0,
        });
      }
      // Chunks not ready yet — kick off background encode and tell client to keep polling.
      ensureAllProxyChunksInBackground(gameId, ownerId, game.videoObjectPath, game.videoDurationMs);
      return void res.json({ token: randomUUID(), proxyReady: false, proxySkipped: false });
    }

    if (!hasValidProxy) {
      // iOS cannot play the raw WebM/fMP4 recording reliably. Previously we
      // started the proxy build but immediately returned the raw source as
      // proxyReady=true, producing the black Film Room seen on shorter games.
      ensureGameProxyInBackground(gameId, ownerId);
      return void res.json({ token: randomUUID(), proxyReady: false, proxySkipped: false });
    }
    objectPath = game.videoProxyObjectPath!;
  } else if (type === "highlight") {
    if (game.highlightStatus !== "ready" || !game.highlightObjectPath) {
      return void res.status(404).json({ error: "No highlight available" });
    }
    objectPath = game.highlightObjectPath;
  } else if (type === "lowlight") {
    if (game.lowlightStatus !== "ready" || !game.lowlightObjectPath) {
      return void res.status(404).json({ error: "No lowlight available" });
    }
    objectPath = game.lowlightObjectPath;
  }

  if (!objectPath) return void res.status(404).json({ error: "No video available" });

  if (type === "highlight" || type === "lowlight") {
    // Native AVPlayer is markedly more reliable with a small completed HLS VOD
    // than progressive playback of a generated reel. Keep the MP4 route below
    // for Save/share/offline downloads, but bind playback segments to this
    // exact derivative object and reel type in the signed token.
    // This initial token deliberately contains no duration. Do not download or
    // inspect the manifest during authenticated token issuance: native playback
    // starts immediately and AVPlayer fetches the stored manifest only when it
    // requests the playlist.
    const hlsEntry: StreamTokenEntry = {
      objectPath,
      expiresAt: Date.now() + STREAM_TOKEN_TTL_MS,
      ownerId,
      entitlementOkUntil: Date.now() + STREAM_ENTITLEMENT_RECHECK_MS,
      gameId,
      streamType: type,
      isHls: true,
    };
    hlsEntry.streamUrl = await objectStorageService.getObjectEntitySignedURL(
      objectPath,
      STREAM_SIGNED_URL_TTL_S,
    );
    const hlsToken = signStreamToken(hlsEntry);
    streamTokens.set(hlsToken, hlsEntry);
    return void res.json({
      token: hlsToken,
      proxyType: "hls",
      proxyReady: true,
      streamUrl: hlsEntry.streamUrl,
      // Keep this path relative. req.protocol reflects the internal HTTP hop
      // behind Replit's TLS proxy unless Express explicitly trusts that proxy;
      // returning it as an absolute URL makes iOS ATS reject the download
      // before any request reaches this server.
      downloadUrl: `/api/games/${gameId}/stream/${type}?t=${hlsToken}&proxy=1`,
    });
  }

  // Pre-generate the GCS signed URL and return it as `streamUrl` so the mobile
  // client can give it directly to expo-video/AVPlayer.  This means all seeks
  // (including Range requests) go to GCS without the player ever contacting the
  // server again — no 302 redirect-caching ambiguity in AVPlayer.
  //
  // TTL: STREAM_SIGNED_URL_TTL_S (5 h) > STREAM_TOKEN_TTL_MS (4 h) so the
  // URL stays valid for 1 hour after the token expires, preserving the seek
  // window the task requires.
  //
  // Failure is intentionally NOT silent: if the GCS signing fails the token
  // request fails with 500 so the client gets a clear error instead of a
  // token without `streamUrl` (which would silently fall back to redirect-
  // dependent behaviour and break post-expiry seeking).
  const streamUrl = await objectStorageService.getObjectEntitySignedURL(
    objectPath,
    STREAM_SIGNED_URL_TTL_S,
  );

  const streamEntry: StreamTokenEntry = {
    objectPath,
    expiresAt: Date.now() + STREAM_TOKEN_TTL_MS,
    ownerId,
    // Pre-validated at mint time; the stream endpoint will re-check after
    // STREAM_ENTITLEMENT_RECHECK_MS so a subscription lapse is caught quickly.
    entitlementOkUntil: Date.now() + STREAM_ENTITLEMENT_RECHECK_MS,
    // Bind the token to the exact game and media type it was minted for so
    // a leaked token cannot be replayed against a different game or type.
    gameId,
    streamType: type,
    // Cache the signed URL so /stream/:type can reuse it without a second
    // GCS signing call.
    streamUrl,
  };
  const token = signStreamToken(streamEntry);
  streamTokens.set(token, streamEntry);

  // proxyReady: true  → URL is an H.264 proxy MP4 (safe on all platforms)
  // proxyReady: false → URL is the raw recording (VP9/WebM); iOS cannot play it
  // proxySkipped: true → the proxy will never be built for this game because
  //   the video is too long to safely transcode on RAM-backed /tmp (the build
  //   gate in ensureGameProxyInBackground uses the same 900 s threshold).
  //   The client should stop polling and tell the user instead of spinning.
  const proxyReady = type !== "video" || (!!game.videoProxyObjectPath && (game.videoProxyVersion === PROXY_VERSION || game.videoProxyVersion === 6));
  const MAX_PROXY_BUILD_DURATION_SEC = 900; // must match highlightGenerator.ts
  const durSec = (game.videoDurationMs ?? null) !== null ? (game.videoDurationMs! / 1000) : null;
  const proxySkipped = type === "video" && !proxyReady && durSec !== null && durSec > MAX_PROXY_BUILD_DURATION_SEC;
  res.json({ token, streamUrl, proxyReady, proxySkipped });
});

/**
 * GET /games/:gameId/stream/:type?t=<token>
 * No Bearer auth — expo-video cannot send custom headers.  Auth is delegated
 * to the short-lived token issued by /stream-token/:type above.
 * Serves Range requests via GCS SDK authenticated reads (createReadStream)
 * so seeking works reliably in production.
 */
router.get("/games/:gameId/stream/:type", async (req, res) => {
  const token = String(req.query.t ?? "");
  const entry = resolveStreamToken(token);
  if (!entry || Date.now() > entry.expiresAt) {
    return void res.status(401).json({ error: "Invalid or expired stream token" });
  }

  // Verify the token was minted for this exact game and media type so a leaked
  // token cannot be replayed against a different game or stream type.
  const routeGameId = Number(req.params.gameId);
  const routeType = req.params.type as string;
  if (entry.gameId !== routeGameId || entry.streamType !== routeType) {
    return void res.status(401).json({ error: "Invalid or expired stream token" });
  }

  // Re-validate entitlements once per STREAM_ENTITLEMENT_RECHECK_MS window so
  // a coach whose subscription lapses mid-session is denied within 5 minutes.
  // We update the cached window on success so subsequent Range requests (seeks)
  // don't hit the DB again until the next window boundary.
  // On any lookup failure we refuse to serve bytes rather than silently granting
  // access — the client will retry, and the next request may succeed.
  if (Date.now() > entry.entitlementOkUntil) {
    try {
      const owner = await db.query.usersTable.findFirst({
        where: eq(usersTable.id, entry.ownerId),
        columns: { stripeCustomerId: true, email: true, revenueCatEntitlement: true },
      });
      const ents = await getEntitlements(
        owner?.stripeCustomerId ?? null,
        owner?.email,
        owner?.revenueCatEntitlement,
        entry.ownerId,
      );
      if (!isPro(ents)) {
        streamTokens.delete(token);
        return void res.status(403).json({ error: "Subscription required" });
      }
      entry.entitlementOkUntil = Date.now() + STREAM_ENTITLEMENT_RECHECK_MS;
    } catch (err) {
      // Entitlement lookup failed (DB or Stripe outage).  Fail closed: refuse
      // to serve media rather than granting access on an unknown entitlement.
      console.error("stream: entitlement re-check failed, denying request", err);
      return void res.status(503).json({ error: "Unable to verify subscription — please retry" });
    }
  }

  try {
    if (req.query.proxy === "1" && ["video", "highlight", "lowlight"].includes(routeType)) {
      const objectFile = await objectStorageService.getObjectEntityFile(entry.objectPath);
      const [metadata] = await objectFile.getMetadata();
      const totalSize = Number(metadata.size);
      if (!Number.isSafeInteger(totalSize) || totalSize <= 0) {
        throw new Error("Invalid media object size");
      }

      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Content-Type", String(metadata.contentType || "video/mp4"));
      res.setHeader("Cache-Control", "private, max-age=3600");
      if (typeof req.query.download === "string") {
        const name = req.query.download.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 150);
        res.setHeader("Content-Disposition", `attachment; filename="${name || "game-video.mp4"}"`);
      }
      if (metadata.md5Hash) {
        res.setHeader("X-Content-MD5", Buffer.from(String(metadata.md5Hash), "base64").toString("hex"));
      }

      const rangeHeader = req.headers.range;
      let start = 0;
      let end = totalSize - 1;

      if (rangeHeader) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
        if (!match || (!match[1] && !match[2])) {
          res.setHeader("Content-Range", `bytes */${totalSize}`);
          return void res.status(416).end();
        }

        if (!match[1]) {
          const suffixLength = Number(match[2]);
          if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
            res.setHeader("Content-Range", `bytes */${totalSize}`);
            return void res.status(416).end();
          }
          start = Math.max(0, totalSize - suffixLength);
        } else {
          start = Number(match[1]);
        }
        if (match[2] && match[1]) {
          end = Math.min(Number(match[2]), totalSize - 1);
        }

        if (
          !Number.isSafeInteger(start)
          || !Number.isSafeInteger(end)
          || start < 0
          || start >= totalSize
          || end < start
        ) {
          res.setHeader("Content-Range", `bytes */${totalSize}`);
          return void res.status(416).end();
        }

        res.status(206);
        res.setHeader("Content-Range", `bytes ${start}-${end}/${totalSize}`);
        res.setHeader("Content-Length", String(end - start + 1));
      } else {
        res.status(200);
        res.setHeader("Content-Length", String(totalSize));
      }

      if (req.method === "HEAD") {
        return void res.end();
      }

      const mediaStream = objectFile.createReadStream({ start, end });
      mediaStream.on("error", (error) => {
        req.log.error({ err: error, gameId: routeGameId, routeType }, "stream: GCS read failed");
        if (!res.headersSent) {
          res.status(500).json({ error: "Failed to stream video" });
        } else {
          res.destroy(error);
        }
      });
      res.on("close", () => {
        if (!mediaStream.destroyed) mediaStream.destroy();
      });
      mediaStream.pipe(res);
      return;
    }

    // Redirect ALL requests — both initial full-file loads and Range seeks —
    // to a 3600 s GCS signed URL so the client streams directly from GCS,
    // bypassing the Replit reverse proxy entirely.
    //
    // Background: piping Range requests through the Replit proxy (even via the
    // GCS SDK's createReadStream) kills the connection after ~1-2 s, causing
    // AVPlayer to freeze mid-seek or stop playback shortly after starting.
    // GCS signed URLs natively support Range requests, so the player can seek
    // freely without any server involvement once it has the URL.
    //
    // Reuse the signed URL that was pre-generated at token-mint time so every
    // call to this endpoint returns the exact same GCS URL.  This keeps the
    // URL the mobile client received in the /stream-token response consistent
    // with any fallback redirect issued here.
    // Falls back to generating a fresh URL only if the token was minted before
    // this field was introduced (e.g. during a rolling deploy).
    const signedUrl = entry.streamUrl
      ?? await objectStorageService.getObjectEntitySignedURL(entry.objectPath, STREAM_SIGNED_URL_TTL_S);
    res.redirect(302, signedUrl);
  } catch (error) {
    if (error instanceof ObjectNotFoundError) {
      return void res.status(404).json({ error: "Object not found" });
    }
    req.log.error({ err: error }, "stream: error serving video");
    res.status(500).json({ error: "Failed to stream video" });
  }
});

// ── HLS playlist + segment endpoints for long-game iOS playback ──────────────
//
// Long game recordings (>15 min) cannot be concatenated into a single proxy
// MP4 on RAM-backed /tmp without OOM-killing the server.  Instead, we serve
// them as an HLS stream backed by the per-chunk H.264 proxy files that are
// already built by the highlight/lowlight pipeline.  Each chunk is remuxed
// on-the-fly from MP4 to MPEG-TS by ffmpeg (copy — no re-encode, ~instant).
//
// Auth uses the same short-lived stream-token mechanism as /stream/:type but
// the token entry is tagged isHls=true.  The playlist URL is returned by the
// stream-token endpoint when proxyType==='hls'.

/** Shared entitlement re-check used by both HLS routes. */
async function revalidateHlsEntitlement(entry: StreamTokenEntry, token: string): Promise<boolean> {
  if (Date.now() <= entry.entitlementOkUntil) return true;
  try {
    const owner = await db.query.usersTable.findFirst({
      where: eq(usersTable.id, entry.ownerId),
      columns: { stripeCustomerId: true, email: true, revenueCatEntitlement: true },
    });
    const ents = await getEntitlements(
      owner?.stripeCustomerId ?? null,
      owner?.email,
      owner?.revenueCatEntitlement,
      entry.ownerId,
    );
    if (!isPro(ents)) { streamTokens.delete(token); return false; }
    entry.entitlementOkUntil = Date.now() + STREAM_ENTITLEMENT_RECHECK_MS;
    return true;
  } catch {
    return false; // fail closed on DB/Stripe outage
  }
}

/**
 * GET /games/:gameId/hls/playlist.m3u8?t=<token>
 * Returns an HLS Version-3 playlist listing each proxy chunk as a MPEG-TS
 * segment URL.  The token must have been issued by the stream-token endpoint
 * with proxyType==="hls".
 */
router.get("/games/:gameId/hls/playlist.m3u8", async (req, res) => {
  const token = String(req.query.t ?? "");
  const entry = resolveStreamToken(token);
  if (!entry || !entry.isHls || Date.now() > entry.expiresAt) {
    return void res.status(401).end();
  }
  const gameId = Number(req.params.gameId);
  if (isNaN(gameId) || entry.gameId !== gameId) return void res.status(401).end();

  if (!await revalidateHlsEntitlement(entry, token)) {
    return void res.status(403).json({ error: "Subscription required" });
  }

  if (entry.streamType === "highlight" || entry.streamType === "lowlight") {
    // The initial reel token is intentionally cheap. The playlist request reads
    // the already-published manifest and signs a second portable token with the
    // exact finite VOD shape. No source download or encoding happens here.
    const manifest = await readReelHlsManifest(entry.objectPath);
    if (!manifest) {
      return void res.status(503).json({ error: "Reel playlist is being prepared — try again shortly" });
    }
    const segmentEntry: StreamTokenEntry = {
      ...entry,
      hlsDurationMs: manifest.durationMs,
      hlsSegmentDurationSec: manifest.segmentDurationSec,
      hlsSegmentCount: manifest.segments.length,
    };
    const segmentToken = signStreamToken(segmentEntry);
    streamTokens.set(segmentToken, segmentEntry);
    const maxAdvertisedSegmentDuration = Math.max(
      ...manifest.segments.map((segment) => segment.durationSec),
      1,
    );
    // FFmpeg rounds EXTINF values to milliseconds. A segment advertised as
    // exactly 4.000s can still have a 4.023s MPEG-TS timeline after muxing.
    // AVPlayer rejects that playlist before requesting segment zero when the
    // target is also 4. Give exact integer boundaries one second of headroom.
    const targetDuration = Number.isInteger(maxAdvertisedSegmentDuration)
      ? maxAdvertisedSegmentDuration + 1
      : Math.ceil(maxAdvertisedSegmentDuration);
    const lines = [
      "#EXTM3U",
      "#EXT-X-VERSION:3",
      `#EXT-X-TARGETDURATION:${targetDuration}`,
      "#EXT-X-PLAYLIST-TYPE:VOD",
      "#EXT-X-MEDIA-SEQUENCE:0",
      "#EXT-X-INDEPENDENT-SEGMENTS",
    ];
    for (let i = 0; i < segmentEntry.hlsSegmentCount!; i++) {
      const duration = manifest.segments[i]!.durationSec;
      lines.push(`#EXTINF:${duration.toFixed(3)},`);
      // Use an absolute-path URI so native players do not need to resolve a
      // tokenized playlist URL against a relative segment path.
      lines.push(`/api/games/${gameId}/hls/segment/${i}?t=${segmentToken}`);
    }
    lines.push("#EXT-X-ENDLIST");
    res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
    res.setHeader("Cache-Control", "private, max-age=60");
    return void res.end(`${lines.join("\n")}\n`);
  }

  // Read the sentinel for exact per-segment durations (ffprobe-measured at
  // encode time) rather than using PROXY_CHUNK_DURATION_SEC estimates.
  // The sentinel is written by ensureAllProxyChunksInBackground only after
  // every chunk is safely in GCS, so its presence alone confirms readiness.
  const sentinel = await readHlsSentinel(entry.ownerId, gameId);
  if (!sentinel && entry.objectPath && entry.hlsDurationMs) {
    // The original fire-and-forget worker can disappear on deploy/autoscale.
    // AVPlayer refreshes an EVENT playlist while watching, so every refresh is
    // also a durable opportunity to resume from the first missing GCS segment.
    ensureAllProxyChunksInBackground(
      gameId,
      entry.ownerId,
      entry.objectPath,
      entry.hlsDurationMs,
    );
  }
  const chunkCount = sentinel?.chunkCount
    ?? await getPlayableProxyChunkCount(
      gameId,
      entry.ownerId,
      entry.hlsDurationMs ?? HLS_SEGMENT_DURATION_SEC * 1000,
    );
  if (chunkCount < 1) {
    return void res.status(503).json({ error: "First video segment not ready — try again shortly" });
  }
  const segmentDurationsSec = sentinel?.segmentDurationsSec
    ?? await readPlayableHlsSegmentDurations(
      gameId,
      entry.ownerId,
      entry.hlsDurationMs ?? HLS_SEGMENT_DURATION_SEC * 1000,
    );
  if (segmentDurationsSec.length < chunkCount) {
    return void res.status(503).json({ error: "Video timing is still being finalized — try again shortly" });
  }

  // #EXT-X-TARGETDURATION must be >= ceil of the longest actual segment
  // (RFC 8216 §4.3.3.1).  Derive from measured durations, not the nominal
  // PROXY_CHUNK_DURATION_SEC, since GOP alignment can shift boundaries ≤2 s.
  const maxDur = Math.max(...segmentDurationsSec, 1);
  const lines: string[] = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    `#EXT-X-TARGETDURATION:${Math.ceil(maxDur)}`,
    "#EXT-X-MEDIA-SEQUENCE:0",
  ];
  if (!sentinel) lines.push("#EXT-X-PLAYLIST-TYPE:EVENT");
  for (let i = 0; i < chunkCount; i++) {
    // Use the ffprobe-measured duration stored in the sentinel.  Falls back to
    // PROXY_CHUNK_DURATION_SEC when the entry is missing or zero (shouldn't
    // happen in practice but guards against corrupt sentinel data).
    const dur = (segmentDurationsSec[i] ?? 0) > 0
      ? segmentDurationsSec[i]!
      : HLS_SEGMENT_DURATION_SEC;
    lines.push(`#EXTINF:${dur.toFixed(3)},`);
    // Relative URL so AVPlayer resolves it against the playlist base path.
    lines.push(`segment/${i}?t=${token}`);
  }
  // Omit ENDLIST while the encode is still growing. AVPlayer will refresh the
  // playlist and discover each newly uploaded segment without restarting.
  if (sentinel) lines.push("#EXT-X-ENDLIST");

  res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
  res.setHeader("Cache-Control", sentinel ? "private, max-age=60" : "private, no-cache");
  res.end(lines.join("\n"));
});

/**
 * GET /games/:gameId/hls/segment/:chunkIndex?t=<token>
 * Downloads a full-game proxy chunk or cached reel MP4 and streams a TS HLS
 * segment. Full-game chunks are remuxed; short reel windows are re-encoded so
 * every segment begins with an independently decodable keyframe.
 *
 * The GCS chunk is cached in shared /tmp for the duration of the stream
 * (ref-counted via acquireProxyChunkLocally) so concurrent segment requests
 * for the same chunk share a single download.
 */
router.get("/games/:gameId/hls/segment/:chunkIndex", async (req, res) => {
  const token = String(req.query.t ?? "");
  const entry = resolveStreamToken(token);
  if (!entry || !entry.isHls || Date.now() > entry.expiresAt) {
    return void res.status(401).end();
  }
  const gameId = Number(req.params.gameId);
  const chunkIndex = Number(req.params.chunkIndex);
  if (
    isNaN(gameId)
    || !Number.isSafeInteger(chunkIndex)
    || chunkIndex < 0
    || entry.gameId !== gameId
  ) {
    return void res.status(401).end();
  }

  if (!await revalidateHlsEntitlement(entry, token)) {
    return void res.status(403).json({ error: "Subscription required" });
  }

  const isReel = entry.streamType === "highlight" || entry.streamType === "lowlight";
  if (isReel && (
    !Number.isSafeInteger(entry.hlsSegmentCount)
    || !Number.isFinite(entry.hlsSegmentDurationSec)
    || chunkIndex >= entry.hlsSegmentCount!
  )) return void res.status(404).end();
  const reelManifest = isReel ? await readReelHlsManifest(entry.objectPath) : null;
  if (isReel && (!reelManifest || reelManifest.segments.length !== entry.hlsSegmentCount)) {
    return void res.status(404).end();
  }
  const chunkGcsPath = isReel
    ? reelManifest!.segments[chunkIndex]!.objectPath
    : makeHlsChunkGcsPath(entry.ownerId, gameId, chunkIndex);
  let chunk: { localPath: string; release: () => void | Promise<void> };
  try {
    chunk = await acquireProxyChunkLocally(chunkGcsPath);
  } catch (err) {
    console.error("HLS segment: failed to acquire proxy chunk", { gameId, chunkIndex, err });
    return void res.status(503).json({ error: "Segment not available — try again shortly" });
  }

  res.setHeader("Content-Type", "video/mp2t");
  res.setHeader("Cache-Control", "private, max-age=3600");

  if (isReel) {
    createReadStream(chunk.localPath).pipe(res);
    res.on("close", () => { Promise.resolve(chunk.release()).catch(() => {}); });
    return;
  }
  const ffmpegArgs = [
    "-n", "10", "ffmpeg",
    "-y",
    "-i", chunk.localPath,
    // Output-side seek decodes to the requested timestamp. Re-encoding the
    // bounded reel window guarantees an opening IDR frame, unlike stream-copy
    // which may start on an undecodable non-keyframe.
    "-c", "copy",
    "-f", "mpegts",
    "pipe:1",
  ];
  const ffmpegProc = spawn("nice", ffmpegArgs);
  ffmpegProc.stderr.resume(); // discard stderr to avoid pipe backpressure

  ffmpegProc.stdout.pipe(res);

  let released = false;
  const releaseOnce = () => {
    if (released) return;
    released = true;
    Promise.resolve(chunk.release()).catch(() => {});
  };

  ffmpegProc.on("close", () => {
    releaseOnce();
    if (!res.writableEnded) res.end();
  });
  ffmpegProc.on("error", () => {
    releaseOnce();
    if (!res.writableEnded) res.end();
  });
  // If the client disconnects early, kill ffmpeg and release the chunk.
  res.on("close", () => {
    ffmpegProc.kill("SIGTERM");
    releaseOnce();
  });
});

// ── Generate / return game share token (auth required) ───────────────────────
router.post("/games/:gameId/share-token", requireAuth, async (req, res) => {
  const gameId = Number(req.params["gameId"]);
  if (!Number.isFinite(gameId)) return res.status(400).json({ error: "Invalid game ID" });

  const ownerId = req.appUser!.id;
  const game = await db.query.gamesTable.findFirst({
    where: and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId)),
  });
  if (!game) return res.status(404).json({ error: "Game not found" });

  // Return existing token idempotently
  if (game.shareToken) return res.json({ shareToken: game.shareToken });

  const shareToken = randomUUID();
  const [updated] = await db
    .update(gamesTable)
    .set({ shareToken })
    .where(and(eq(gamesTable.id, gameId), eq(gamesTable.ownerId, ownerId)))
    .returning({ shareToken: gamesTable.shareToken });

  return res.json({ shareToken: updated.shareToken });
});

export default router;
