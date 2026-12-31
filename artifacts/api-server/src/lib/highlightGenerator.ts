import {
  assessRecordingEvents,
  eventsForFilmTimeline,
  hasContinuousPacketEvidence,
  HIGHLIGHT_FIELDS,
  LOWLIGHT_FIELDS,
  isTrueLowlight,
  type RecordingGame,
} from "./recordingIntegrity";
export { HIGHLIGHT_FIELDS, LOWLIGHT_FIELDS } from "./recordingIntegrity";
import { spawn } from "child_process";
import { promises as fs, createWriteStream } from "fs";
import { pipeline } from "stream/promises";
import type { Writable } from "stream";
import { randomUUID } from "crypto";
import { createServer } from "http";
import type { AddressInfo } from "net";
import os from "os";
import path from "path";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import {
  db,
  gamesTable,
  gameEventsTable,
  liveRecordingJobsTable,
  playersTable,
  teamsTable,
  usersTable,
} from "@workspace/db";
import {
  markReelEncodingStarted,
  startReelLeaseHeartbeat,
  updateReelProgressIfOwner,
  updateReelIfOwner,
} from "./reelLease";
import { sendExpoPush } from "./expoPush";
import { ObjectStorageService } from "./objectStorage";
import {
  cleanupReelHlsDerivative,
  reelHlsManifestPath,
  reelHlsSegmentPath,
  reelLightPath,
  type ReelHlsManifest,
} from "./highlightDerivatives";
import { hasMp4Index } from "./filmIndex";
import { logger } from "./logger";
import { MediaJobQueue, type MediaJobLane } from "./mediaJobQueue";
import { planProxyChunkBuild } from "./reelChunkPlan";
import {
  GAME_REEL_QUALITY,
  lightReelArgs,
  reelPictureHeight,
  sharpClipAudioArgs,
  sharpClipVideoArgs,
  sharpConcatList,
  sharpJoinArgs,
  sharpNativeClipArgs,
  sharpReelSize,
  sharpScaleFilter,
  STANDARD_REEL,
  wholeFrames,
  type ReelQuality,
} from "./reelQuality";
import { nativeHighlightClipArgs, NATIVE_HIGHLIGHT_PROBE_ENTRIES, validateNativeHighlightClip } from "./nativeHighlightClip";

const objectStorageService = new ObjectStorageService();

async function usesDailyFilmTimeline(
  gameId: number,
  ownerId: number | null,
  videoObjectPath: string | null,
): Promise<boolean> {
  if (!videoObjectPath || ownerId == null) return false;
  const job = await db.query.liveRecordingJobsTable.findFirst({
    where: and(
      eq(liveRecordingJobsTable.gameId, gameId),
      eq(liveRecordingJobsTable.ownerId, ownerId),
      eq(liveRecordingJobsTable.objectPath, videoObjectPath),
    ),
    columns: { id: true },
  });
  return !!job;
}

const DIRECT_MASTER_MAX_DURATION_MS = 5 * 60 * 1000;
const DIRECT_MASTER_MAX_SIZE_BYTES = 120 * 1024 * 1024;
// Long recordings can take hours to transcode into proxy chunks before a reel
// can even start. Stream-copy only the event windows from the master instead.
const LONG_GAME_DIRECT_EXTRACTION_MIN_MS = 30 * 60 * 1000;

/**
 * Short MP4 masters are already seekable and can be rendered without the
 * additional CRF proxy encode. Keep this deliberately narrow: metadata must
 * prove both that the object is an MP4 and that downloading it fits safely
 * within the API worker's bounded temporary-storage budget.
 */
export function isEligibleForDirectMaster(input: {
  durationMs: number | null;
  contentType: string | null | undefined;
  sizeBytes: number | null | undefined;
}): boolean {
  if (
    input.durationMs == null
    || input.durationMs <= 0
    || input.durationMs > DIRECT_MASTER_MAX_DURATION_MS
  ) return false;
  const contentType = String(input.contentType ?? "").split(";", 1)[0].trim().toLowerCase();
  return contentType === "video/mp4"
    && input.sizeBytes != null
    && Number.isFinite(input.sizeBytes)
    && input.sizeBytes > 0
    && input.sizeBytes <= DIRECT_MASTER_MAX_SIZE_BYTES;
}

async function canRenderDirectlyFromMaster(game: {
  videoObjectPath: string | null;
  videoDurationMs: number | null;
}): Promise<boolean> {
  if (
    !game.videoObjectPath
    || game.videoDurationMs == null
    || game.videoDurationMs <= 0
    || game.videoDurationMs > DIRECT_MASTER_MAX_DURATION_MS
  ) return false;
  try {
    const file = await objectStorageService.getObjectEntityFile(game.videoObjectPath);
    const [metadata] = await file.getMetadata();
    const sizeBytes = Number(metadata.size ?? 0);
    return isEligibleForDirectMaster({
      durationMs: game.videoDurationMs,
      contentType: metadata.contentType,
      sizeBytes,
    });
  } catch (error) {
    logger.warn({ err: error }, "Direct master quality check unavailable; using proxy");
    return false;
  }
}

/**
 * Expose one private GCS object to ffmpeg through a loopback-only HTTP server.
 * ffmpeg needs a seekable input for MP4/WebM probing, while production GCS
 * signed-URL Range reads have been unreliable. Each Range is fulfilled through
 * the authenticated GCS SDK without buffering the full recording in /tmp.
 */
export async function withObjectRangeServer<T>(
  objectPath: string,
  signal: AbortSignal,
  work: (url: string) => Promise<T>,
): Promise<T> {
  if (signal.aborted) throw new HighlightError("Cancelled");
  const file = await objectStorageService.getObjectEntityFile(objectPath);
  const [metadata] = await file.getMetadata();
  const size = Number(metadata.size ?? 0);
  if (!Number.isFinite(size) || size <= 0) throw new Error("Source video has no readable size");
  if (signal.aborted) throw new HighlightError("Cancelled");

  const sourceToken = randomUUID();
  const sourcePath = `/source/${sourceToken}`;
  const activeStreams = new Set<ReturnType<typeof file.createReadStream>>();
  const server = createServer((req, res) => {
    if (req.url !== sourcePath) {
      res.writeHead(404).end();
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405).end();
      return;
    }
    const rangeHeader = req.headers.range;
    const match = rangeHeader == null
      ? null
      : /^bytes=(\d+)-(\d*)$/i.exec(String(rangeHeader));
    if (rangeHeader != null && !match) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
      return;
    }
    const start = match ? Number(match[1]) : 0;
    const requestedEnd = match?.[2] ? Number(match[2]) : size - 1;
    if (
      !Number.isSafeInteger(start)
      || !Number.isSafeInteger(requestedEnd)
      || start < 0
      || start >= size
      || requestedEnd < start
    ) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
      return;
    }
    const end = Math.min(requestedEnd, size - 1);
    const partial = Boolean(match);
    res.writeHead(partial ? 206 : 200, {
      "Accept-Ranges": "bytes",
      "Content-Type": String(metadata.contentType ?? "application/octet-stream"),
      "Content-Length": String(end - start + 1),
      ...(partial ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}),
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    const readStream = file.createReadStream({ start, end });
    activeStreams.add(readStream);
    readStream.once("close", () => activeStreams.delete(readStream));
    pipeline(readStream, res).catch((err) => res.destroy(err));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const abort = () => {
    for (const stream of activeStreams) {
      stream.destroy(new HighlightError("Cancelled"));
    }
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    if (signal.aborted) throw new HighlightError("Cancelled");
    const address = server.address() as AddressInfo;
    return await work(`http://127.0.0.1:${address.port}${sourcePath}`);
  } finally {
    signal.removeEventListener("abort", abort);
    for (const stream of activeStreams) {
      stream.destroy();
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

// Separate per-game abort controllers for highlight vs lowlight jobs.
// Using a shared map caused the second job to overwrite the first's
// controller, so Cancel aborted the wrong signal and the proxy download
// (which uses the first job's signal) kept running, causing OOM loops.
const highlightAbortControllers = new Map<string, AbortController>();
const lowlightAbortControllers = new Map<string, AbortController>();
const proxyBuildAbortControllers = new Map<number, AbortController>();
const hlsBuildAbortControllers = new Map<number, AbortController>();
const activeReelGames = new Set<number>();
const teamHighlightOwners = new Map<number, number>();
const ownersWithDeletionInProgress = new Set<number>();

/**
 * Prevent background media workers from writing new objects while an account is
 * being removed. Existing jobs are cancelled by the caller using the returned
 * game ids; this guard also closes the race between cancellation and upload.
 */
export function beginOwnerMediaDeletion(ownerId: number): void {
  ownersWithDeletionInProgress.add(ownerId);
}

export function cancelOwnerMediaDeletion(ownerId: number, gameIds: number[]): void {
  beginOwnerMediaDeletion(ownerId);
  for (const gameId of gameIds) {
    cancelHighlightGeneration(gameId);
    cancelProxyBuild(gameId);
  }
}

export function resumeOwnerMediaWrites(ownerId: number): void {
  ownersWithDeletionInProgress.delete(ownerId);
}

async function assertOwnerMediaWritesAllowed(ownerId: number): Promise<void> {
  if (ownersWithDeletionInProgress.has(ownerId)) {
    throw new Error("Account deletion is in progress; media upload cancelled");
  }
  const owner = await db.query.usersTable.findFirst({
    where: eq(usersTable.id, ownerId),
    columns: { deletionStatus: true },
  });
  if (!owner || owner.deletionStatus !== "active") {
    throw new Error("Account deletion is in progress; media upload cancelled");
  }
}

export function cancelHighlightJob(gameId: number): void {
  for (const [key, controller] of highlightAbortControllers) {
    if (key.startsWith(`${gameId}:`)) controller.abort();
  }
}
export function cancelLowlightJob(gameId: number): void {
  for (const [key, controller] of lowlightAbortControllers) {
    if (key.startsWith(`${gameId}:`)) controller.abort();
  }
}
export function cancelHighlightRun(gameId: number, runToken: string): void {
  highlightAbortControllers.get(`${gameId}:${runToken}`)?.abort();
}
export function cancelLowlightRun(gameId: number, runToken: string): void {
  lowlightAbortControllers.get(`${gameId}:${runToken}`)?.abort();
}
export function cancelProxyBuild(gameId: number): void {
  proxyBuildAbortControllers.get(gameId)?.abort();
  hlsBuildAbortControllers.get(gameId)?.abort();
}
export function cancelHlsBuild(gameId: number): void {
  hlsBuildAbortControllers.get(gameId)?.abort();
}
/** @deprecated use cancelHighlightJob / cancelLowlightJob */
export function cancelHighlightGeneration(gameId: number): void {
  cancelHighlightJob(gameId);
  cancelLowlightJob(gameId);
}

/**
 * Request cancellation and wait for active game highlight/proxy work to exit.
 * Account deletion uses this before its final storage sweep so a cancelled
 * encoder cannot finish uploading an object after that sweep.
 */
export async function cancelAndWaitForGameProcessing(
  gameIds: number[],
  ownerId?: number,
  timeoutMs = 15_000,
): Promise<void> {
  for (const gameId of gameIds) {
    cancelHighlightGeneration(gameId);
    cancelProxyBuild(gameId);
  }

  const deadline = Date.now() + timeoutMs;
  while (
    gameIds.some((gameId) =>
      Array.from(highlightAbortControllers.keys()).some((key) => key.startsWith(`${gameId}:`)) ||
      Array.from(lowlightAbortControllers.keys()).some((key) => key.startsWith(`${gameId}:`)) ||
      proxyBuildAbortControllers.has(gameId) ||
      hlsBuildAbortControllers.has(gameId),
    )
    || (ownerId != null && Array.from(teamHighlightOwners.values()).includes(ownerId))
  ) {
    if (Date.now() >= deadline) {
      throw new Error("Timed out waiting for game processing to stop");
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
interface _SharedChunkEntry {
  promise: Promise<string>;
  refs: number;
  localPath: string;
}
const _sharedChunkCache = new Map<string, _SharedChunkEntry>();

async function _acquireSharedChunk(objectPath: string): Promise<string> {
  let entry = _sharedChunkCache.get(objectPath);
  if (!entry) {
    const safe = objectPath.replace(/[^a-zA-Z0-9_.-]/g, "_");
    const localPath = path.join(os.tmpdir(), `shpchunk_${safe}.mp4`);
    // Download without a job-specific AbortSignal so that cancelling one job
    // (e.g. highlight) does not abort a download the sibling job (lowlight)
    // also needs.  Each job checks its own signal before calling this.
    const promise = downloadSourceVideo(objectPath, localPath).then(() => localPath);
    entry = { promise, refs: 0, localPath };
    _sharedChunkCache.set(objectPath, entry);
  }
  entry.refs++;
  return entry.promise;
}

async function _releaseSharedChunk(objectPath: string): Promise<void> {
  const entry = _sharedChunkCache.get(objectPath);
  if (!entry) return;
  entry.refs--;
  if (entry.refs <= 0) {
    _sharedChunkCache.delete(objectPath);
    await fs.unlink(entry.localPath).catch(() => {});
  }
}

const FONT_FILE = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";
// Watermark PNG: wordmark with boosted orange + ".com" appended.
const LOGO_FILE = path.resolve(__dirname, "..", "assets", "watermark.png");

// Shared by highlight and lowlight windows, relative to the stored video tag.
// Timestamp offsets/halftime mapping are applied separately in buildSegments.
const PRE_SECONDS = 9;
// Free throws are tapped well after the ball drops: on real games a three-second
// lead-in began once the first shot was already over. Eight seconds keeps the
// release in frame and still leaves paired attempts (13s+ apart) as two clips.
const FREE_THROW_PRE_SECONDS = 8;
// Lead-in always kept, even when another play was tapped just before.
const FREE_THROW_MIN_PRE_SECONDS = 3;
const FREE_THROW_POST_SECONDS = 1;
export const FREE_THROW_CLIP_SECONDS = FREE_THROW_PRE_SECONDS + FREE_THROW_POST_SECONDS;
const POST_SECONDS = 2;

// Hard cap on a single (merged) segment's length. buildSegments merges
// overlapping moments, and a dense scoring stretch can otherwise chain into
// one enormous segment. The cap MUST stay below PROXY_CHUNK_DURATION_SEC
// (360 s) so any segment spans at most 2 proxy chunks — chunk-based
// extraction keeps at most 2 chunks (~550 MB) in the RAM-backed /tmp at a
// time, which is what prevents OOM kills in the production container.
const MAX_SEGMENT_SEC = 300;

// Version stamp written to the DB alongside every generated reel. Keep this
// unchanged for lead-in-window updates: the legacy team reader
// invalidates older versions, and existing reels must stay available until
// explicitly regenerated.
// v2 = POST_SECONDS 2→15 fix (clips used to end before the play happened).
// v3 = fix chunk-boundary lead-in clipping: seg.start in prev chunk now uses
//      concat-demuxer path instead of clamping seek to 0 (missing first ~10s).
// v4 = streaming GCS upload (no more "other side closed" on large lowlights) +
//      per-segment diagnostic logging; version bump forces reel regeneration.
// v5 = PRE_SECONDS 12→18 to absorb cumulative chunkStart drift from skipped
// v6 = POST_SECONDS 15→0 (clips end at button press, no trailing footage).
// v7 = (reverted) brief REACTION_TIME_CORRECTION_MS experiment.
// v8 = PRE_SECONDS 18→10, POST_SECONDS 0→2 (reverted — 10 s was too short).
// v9 = PRE_SECONDS back to 18, POST_SECONDS 2: 18 s lead-in absorbs reaction
//      lag; 2 s tail captures the play completing after the button press.
// v10 = orientation-aware reel clips: portrait proxy chunks now produce portrait
//       output instead of being forced into a landscape 1280×720 box.
// v11 = final reel concat rebuilds one continuous CFR H.264/AAC timeline instead
//       of stream-copying TS timestamp discontinuities that stall iOS AVPlayer.
// v12 = publish each merged highlight segment as a validated Apple-safe MP4.
// v15 = publish a complete four-second VOD HLS derivative before marking each
//       Highlight or Lowlight ready, eliminating per-playback segment encodes.
// v16 = retain moments within the native finalization tolerance at video end.
export const GENERATOR_VERSION = 17;
export const HIGHLIGHT_PLAYBACK_VERSION = 1;
export const REEL_HLS_SEGMENT_DURATION_SEC = 4;

export interface HighlightClipManifestEntry {
  index: number;
  objectPath: string;
  durationMs: number;
}

// Version stamp for the compressed proxy video (videoProxyObjectPath).
// Bump when the proxy encoding changes in a way that requires a rebuild.
// v2 = audio transcoded to AAC (Opus-in-MP4 from WebM sources doesn't play
// on iOS Safari) — also used in the GCS chunk cache key so stale chunks
// encoded under the old settings are never mixed into a new proxy.
// v3 = added -force_key_frames "expr:gte(t,n_forced*2)" — REVERTED: the
// per-frame expression evaluation reduced encoding speed from ~5× to ~0.3×
// real-time on this server (33 min to encode a 6-min chunk), making the
// proxy build take ~3.5 h and blow past the 90-min highlight timeout.
// v4 = use frame-count flags (-g 60 -keyint_min 60 -sc_threshold 0) instead.
// Same ≤ 2 s drift guarantee at 30 fps (≤ 1 s at 60 fps) with no per-frame
// overhead — encoding speed stays at the ultrafast-preset baseline (~5× rt).
// v5 = orientation-aware scale: portrait sources use 720×1280 instead of being
//      squashed into 1280×720 with embedded black bars that make the clip tiny.
// v7 = less aggressive compression on the reel source (CRF 30 instead of 33).
//      v6 playback files remain valid; only newly generated reels/chunks use v7.
export const PROXY_VERSION = 7;

export const MAX_PROXY_BUILD_DURATION_SEC = 900; // 15 minutes
const CAPTION_HALF_SECONDS = 2.5;

// Target output dimensions for the reel. Lower resolution = much faster
// encoding on CPU-limited containers (was processing at 0.1x real-time at
// full source resolution; 720p + veryfast brings this to ~1.5x).
const OUTPUT_HEIGHT = 720;
const OUTPUT_WIDTH = 1280;

// Stat fields that count as "highlights" — made shots and positive plays only.
// Native movie finalization and the asynchronous duration probe can disagree
// by a few hundred milliseconds. Preserve a play tagged at the stop boundary,
// but keep genuinely later stats classified as off-film.
const END_EVENT_TOLERANCE_MS = 2_000;
const END_EVENT_INSET_MS = 100;

// Stat fields that count as "lowlights" — missed shots and turnovers only.
const STAT_LABELS: Record<string, string> = {
  // Highlights
  ftMade: "FT Made",
  twoMade: "2PT Made",
  threeMade: "3PT Made",
  assists: "Assist",
  rebounds: "Rebound",
  steals: "Steal",
  blocks: "Block",
  // Lowlights
  ftAttempted: "FT Miss",
  twoAttempted: "2PT Miss",
  threeAttempted: "3PT Miss",
  turnovers: "Turnover",
};

export class HighlightError extends Error {}

// Maximum time allowed for a single ffmpeg/ffprobe process before SIGKILL.
// 30 minutes per process. Clip encodes from the 720p proxy finish in seconds
// under normal conditions, but production GCS chunk downloads can be very slow
// (~80 KB/s observed), making a single 278 MB chunk take ~60 min end-to-end.
// The 30-min ceiling keeps the process from hanging forever while giving slow
// prod networks enough room to complete a chunk download + clip encode without
// tripping the timeout and triggering the raw-source fallback (see below).
// 90 min covers the worst-case GCS download throttle observed in prod:
// chunk 4 (242 MB) came in at ~150 KB/s = ~27 min just for that chunk.
// HARD_STALE_MS in the route files must be kept ≥ this value.
const PROCESS_TIMEOUT_MS = 90 * 60 * 1000;
// Stall detection: if no bytes arrive within this window, abort the download.
const DOWNLOAD_STALL_MS = 60 * 1000; // 60 seconds of no data = stalled
// Maximum source video size we'll attempt to process.
// The real rendering limit is container disk/memory, not file size per se.
// The default is generous — the actual crash was caused by oversized ffprobe
// buffer flags (probesize=2GB), not the video itself. Those are now fixed.
const MAX_SOURCE_VIDEO_MB = Number(process.env["MAX_SOURCE_VIDEO_MB"] ?? 6000);

// Parallel range download settings.
// GCS throttles each stream independently after an initial burst (~4 MB/s
// start → drops to ~0.24 MB/s).  Using N parallel range streams resets the
// burst window for each range, achieving N× the sustained throughput.
// Each range is 64 MB so a 1.4 GB file uses ~22 ranges processed 4 at a time.
const PARALLEL_DOWNLOAD_CONCURRENCY = 4;
const PARALLEL_RANGE_BYTES = 64 * 1024 * 1024; // 64 MB per range
// Use parallel download for files above this size (small files stay single-stream).
const PARALLEL_DOWNLOAD_THRESHOLD_BYTES = 200 * 1024 * 1024; // 200 MB

/**
 * Download a single byte range from a GCS file object to the correct offset
 * in a pre-allocated local file.  Uses a per-range stall timer so a hung
 * connection is detected quickly even when the overall job has a long timeout.
 */
const DOWNLOAD_RANGE_MAX_RETRIES = 4; // resume up to 4 times per range before giving up

async function downloadRange(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  objectFile: any,
  destPath: string,
  start: number,
  end: number,
  signal?: AbortSignal,
): Promise<number> {
  const rangeSize = end - start + 1;
  let totalBytesReceived = 0; // bytes written so far across all attempts

  for (let attempt = 0; attempt <= DOWNLOAD_RANGE_MAX_RETRIES; attempt++) {
    if (signal?.aborted) throw new HighlightError("Download cancelled");

    // Resume from wherever the previous attempt left off.
    const resumeStart = start + totalBytesReceived;

    // Backoff before retry (not before the first attempt).
    if (attempt > 0) {
      const backoffMs = Math.min(5_000 * attempt, 20_000);
      logger.warn(
        { attempt, resumeStart, totalBytesReceived, rangeSize, backoffMs },
        "Range download stalled — retrying after backoff",
      );
      await new Promise((r) => setTimeout(r, backoffMs));
      if (signal?.aborted) throw new HighlightError("Download cancelled");
    }

    const ac = new AbortController();
    signal?.addEventListener("abort", () => ac.abort(), { once: true });

    let stallTimer = setTimeout(() => ac.abort(), DOWNLOAD_STALL_MS);
    const resetStall = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => ac.abort(), DOWNLOAD_STALL_MS);
    };

    let bytesThisAttempt = 0;
    const readStream = objectFile.createReadStream({ start: resumeStart, end });
    readStream.on("data", (chunk: Buffer) => {
      bytesThisAttempt += chunk.length;
      resetStall();
    });

    try {
      // Write directly into the pre-allocated file at the correct offset.
      await pipeline(
        readStream,
        createWriteStream(destPath, { start: resumeStart, flags: "r+" }),
        { signal: ac.signal },
      );
      totalBytesReceived += bytesThisAttempt;
      return totalBytesReceived;
    } catch (err: unknown) {
      totalBytesReceived += bytesThisAttempt;
      clearTimeout(stallTimer);

      const isStall = err instanceof Error && err.name === "AbortError" && !signal?.aborted;
      if (!isStall) {
        // Not a stall (cancelled, or a real stream error) — propagate immediately.
        throw err;
      }

      if (attempt === DOWNLOAD_RANGE_MAX_RETRIES) {
        throw new HighlightError(
          `Video range download stalled at byte ${start.toLocaleString()} ` +
          `(received ${totalBytesReceived.toLocaleString()} of ${rangeSize.toLocaleString()} bytes after ${attempt + 1} attempts). ` +
          `The stored video may be corrupted or truncated.`
        );
      }
      // Loop around for retry.
      continue;
    } finally {
      clearTimeout(stallTimer);
    }
  }

  // Should be unreachable, but TypeScript needs it.
  throw new HighlightError("downloadRange: exhausted retries unexpectedly");
}

/**
 * Download a source video from object storage to a local temp file.
 *
 * For files ≥ PARALLEL_DOWNLOAD_THRESHOLD_BYTES: uses parallel byte-range
 * downloads (PARALLEL_DOWNLOAD_CONCURRENCY concurrent streams).  GCS throttles
 * each TCP stream independently after an initial burst — parallel ranges get
 * independent burst windows and combined throughput is N× the single-stream
 * sustained rate.
 *
 * For smaller files: falls back to the simpler single-stream path.
 *
 * Uses the GCS SDK streaming API (file.createReadStream) to avoid signed URLs,
 * which fail on range requests in production (IO error: End of file).
 */
async function downloadSourceVideo(objectPath: string, destPath: string, signal?: AbortSignal): Promise<void> {
  const objectFile = await objectStorageService.getObjectEntityFile(objectPath);

  // Log file size for diagnostics and guard against oversized videos.
  const [meta] = await objectFile.getMetadata();
  const fileSizeBytes = Number(meta.size ?? 0);
  const fileSizeMB = fileSizeBytes / 1024 / 1024;
  logger.info({ objectPath, fileSizeMB: fileSizeMB.toFixed(1) }, "Source video metadata before download");

  if (fileSizeMB > MAX_SOURCE_VIDEO_MB) {
    throw new HighlightError(
      `Video file is too large to process (${fileSizeMB.toFixed(0)} MB). ` +
      `The limit is ${MAX_SOURCE_VIDEO_MB} MB. ` +
      `Please trim the recording to under ${MAX_SOURCE_VIDEO_MB} MB and try again.`
    );
  }

  const startTime = Date.now();

  if (fileSizeBytes >= PARALLEL_DOWNLOAD_THRESHOLD_BYTES) {
    // --- Parallel range download path ---
    const totalRanges = Math.ceil(fileSizeBytes / PARALLEL_RANGE_BYTES);
    logger.info(
      { fileSizeBytes, totalRanges, concurrency: PARALLEL_DOWNLOAD_CONCURRENCY },
      "Source video: starting parallel range download",
    );

    // Pre-allocate the file at full size so offset writes don't leave gaps.
    await fs.writeFile(destPath, Buffer.alloc(0));
    await fs.truncate(destPath, fileSizeBytes);

    let completedRanges = 0;
    const progressInterval = setInterval(() => {
      const pct = ((completedRanges / totalRanges) * 100).toFixed(0);
      logger.info(
        { completedRanges, totalRanges, pct, elapsedSec: Math.round((Date.now() - startTime) / 1000) },
        "Parallel source download progress",
      );
    }, 30_000);

    try {
      for (let base = 0; base < totalRanges; base += PARALLEL_DOWNLOAD_CONCURRENCY) {
        if (signal?.aborted) throw new HighlightError("Download cancelled");

        const batchSize = Math.min(PARALLEL_DOWNLOAD_CONCURRENCY, totalRanges - base);
        await Promise.all(
          Array.from({ length: batchSize }, async (_, offset) => {
            const rangeIdx = base + offset;
            const rangeStart = rangeIdx * PARALLEL_RANGE_BYTES;
            const rangeEnd = Math.min(rangeStart + PARALLEL_RANGE_BYTES - 1, fileSizeBytes - 1);
            await downloadRange(objectFile, destPath, rangeStart, rangeEnd, signal);
            completedRanges++;
          }),
        );
      }
      const elapsedSec = (Date.now() - startTime) / 1000;
      const mbps = (fileSizeMB / elapsedSec).toFixed(1);
      logger.info({ fileSizeBytes, elapsedSec: Math.round(elapsedSec), mbps }, "Source video parallel download complete");
    } finally {
      clearInterval(progressInterval);
    }
    return;
  }

  // --- Single-stream path (small files) ---
  let bytesReceived = 0;
  let lastByteTime = Date.now();

  const ac = new AbortController();
  // Hook external cancel signal — fires immediately if the job was cancelled.
  signal?.addEventListener("abort", () => ac.abort(), { once: true });

  // Rolling stall timer: reset every time a data chunk arrives.
  // If 60s pass with no data, abort.
  let stallTimer = setTimeout(() => ac.abort(), DOWNLOAD_STALL_MS);
  const resetStall = () => {
    clearTimeout(stallTimer);
    lastByteTime = Date.now();
    stallTimer = setTimeout(() => ac.abort(), DOWNLOAD_STALL_MS);
  };

  // Progress log every 30s so we can see bytes flowing in deployment logs.
  const progressInterval = setInterval(() => {
    const pct = fileSizeBytes > 0 ? ((bytesReceived / fileSizeBytes) * 100).toFixed(1) : "?";
    const stallSec = ((Date.now() - lastByteTime) / 1000).toFixed(0);
    logger.info({ bytesReceived, fileSizeBytes, pct, stallSec }, "Source video download progress");
  }, 30_000);

  const sourceStream = objectFile.createReadStream();
  sourceStream.on("data", (chunk: Buffer) => {
    bytesReceived += chunk.length;
    resetStall();
  });

  try {
    await pipeline(sourceStream, createWriteStream(destPath), { signal: ac.signal });
    logger.info({ bytesReceived, fileSizeBytes }, "Source video download complete");
  } catch (err: unknown) {
    if (err instanceof Error && err.name === "AbortError") {
      const pct = fileSizeBytes > 0 ? ((bytesReceived / fileSizeBytes) * 100).toFixed(1) : "?";
      throw new HighlightError(
        `Video download stalled — ${bytesReceived.toLocaleString()} of ${fileSizeBytes.toLocaleString()} bytes received (${pct}%). ` +
        `The stored video may be corrupted or truncated. Try repairing the video then generate the reel again.`
      );
    }
    throw err;
  } finally {
    clearTimeout(stallTimer);
    clearInterval(progressInterval);
  }
}

// ---------------------------------------------------------------------------
// Shared source-video download cache.
//
// Highlight and lowlight jobs for the same game need the same source file.
// Downloading a 2+ GB video twice simultaneously causes OOM kills and fills
// the container's temp disk. This cache ensures only ONE download runs per
// objectPath; subsequent callers wait on the same Promise and share the file.
// Callers must call release() when done so the temp dir can be cleaned up.
// ---------------------------------------------------------------------------
interface SourceVideoEntry {
  promise: Promise<string>; // resolves to local srcPath
  tmpDir: string;
  refs: number;
}
const sourceVideoCache = new Map<string, SourceVideoEntry>();

export async function acquireSourceVideo(
  objectPath: string,
  signal?: AbortSignal,
): Promise<{ srcPath: string; release: () => void }> {
  // Check synchronously before any await to be race-condition-safe in Node.js.
  if (!sourceVideoCache.has(objectPath)) {
    const tmpDir = path.join(
      os.tmpdir(),
      `video-src-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    const destPath = path.join(tmpDir, "source_video");
    const entry: SourceVideoEntry = {
      promise: fs.mkdir(tmpDir, { recursive: true })
        .then(() => downloadSourceVideo(objectPath, destPath, signal))
        .then(() => destPath)
        .catch((err) => {
          sourceVideoCache.delete(objectPath);
          fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
          throw err;
        }),
      tmpDir,
      refs: 0,
    };
    sourceVideoCache.set(objectPath, entry);
  }

  const entry = sourceVideoCache.get(objectPath)!;
  entry.refs++;

  let srcPath: string;
  try {
    srcPath = await entry.promise;
  } catch (err) {
    entry.refs--;
    throw err;
  }

  const capturedEntry = entry;
  return {
    srcPath,
    release: () => {
      capturedEntry.refs--;
      if (capturedEntry.refs <= 0) {
        sourceVideoCache.delete(objectPath);
        fs.rm(capturedEntry.tmpDir, { recursive: true, force: true }).catch(() => {});
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Proxy video cache — a compressed, seekable re-encode of the source stored
// in GCS. Encoding segments from a ~700 MB proxy instead of the raw 2.8 GB
// fMP4 dramatically reduces RAM pressure and seek latency.
//
// On first use: transcodes source → proxy in CHUNKS (each chunk uploaded to
// GCS immediately). If the server restarts mid-transcode, already-uploaded
// chunks are reused and only missing chunks are re-encoded — at most one
// chunk's worth of work is lost per restart.
// On restart / subsequent attempts: downloads the existing ~700 MB proxy from
// GCS instead of re-downloading the 2.8 GB source.
//
// Both highlight and lowlight for the same game share one proxy (ref-counted,
// just like sourceVideoCache). Cache key is the game id.
// ---------------------------------------------------------------------------

// Duration of each proxy chunk in seconds. Each chunk takes roughly this many
// minutes to transcode at real-time speed, then is uploaded to GCS immediately.
// A server restart loses at most PROXY_CHUNK_DURATION_SEC of progress.
export const PROXY_CHUNK_DURATION_SEC = 360; // 6 minutes
// Full inline proxy builds are still capped because they can monopolize the
// encoder for longer than a reel lease. Targeted reel builds are exempt: they
// stream through the authenticated loopback Range server, upload each completed
// chunk immediately, and resume from GCS after a restart without storing the
// full master recording in tmpfs.
const MAX_INLINE_FULL_PROXY_DURATION_SEC = 1200;
// Film Room uses its own short-segment namespace so AVPlayer can start after
// roughly one minute of source has encoded. Reel extraction keeps the larger
// six-minute proxy chunks to minimize GCS operations and cross-chunk joins.
export const HLS_SEGMENT_DURATION_SEC = 60;
// Yield the global ffmpeg queue after two playback segments so one long game
// cannot block every other game's first playable segment for tens of minutes.
const HLS_FFMPEG_BATCH_DURATION_SEC = HLS_SEGMENT_DURATION_SEC * 2;

/**
 * Quick duration probe for a source video. Used to determine how many chunks
 * to split the proxy transcode into. Accuracy to ±10% is sufficient.
 */
async function probeVideoDurationForChunking(
  srcPath: string,
  fileSizeBytes: number = 0,
  durationHintMs: number | null = null,
): Promise<number> {
  // Prefer the duration already probed from the container bytes (WebM last
  // cluster timecode / MP4 mvhd) and stored on the game row. Live-recorded
  // WebM is cueless, so ffprobe often finds no duration and falls through to
  // a bitrate guess that can be wildly wrong (e.g. 4x the real length).
  if (durationHintMs != null && durationHintMs > 0) return durationHintMs / 1000;

  const fast = await ffprobe([
    "-v", "error",
    "-analyzeduration", "10000000",
    "-probesize", "10000000",
    "-show_entries", "format=duration",
    "-of", "default=nw=1:nk=1",
    srcPath,
  ]).catch(() => "");
  let dur = parseFloat(fast);
  if (Number.isFinite(dur) && dur > 0) return dur;

  const deep = await ffprobe([
    "-v", "error",
    "-analyzeduration", "150000000",
    "-probesize", "150000000",
    "-show_entries", "format=duration",
    "-of", "default=nw=1:nk=1",
    srcPath,
  ]).catch(() => "");
  dur = parseFloat(deep);
  if (Number.isFinite(dur) && dur > 0) return dur;

  // Fallback: file size ÷ 3 Mbps (conservative estimate for ultrafast CRF28).
  // For URL inputs, use the passed-in fileSizeBytes instead of fs.stat.
  if (fileSizeBytes > 0) return fileSizeBytes / (3_000_000 / 8);
  if (!srcPath.startsWith("http")) {
    const stat = await fs.stat(srcPath);
    return stat.size / (3_000_000 / 8);
  }
  return 7200; // 2-hr default for URL sources when size is unknown
}

/**
 * Encode missing proxy chunks from srcPath and upload each one to GCS as
 * soon as ffmpeg closes it (restart-resilient: a platform restart loses at
 * most the chunk in flight). Returns the ACTUAL number of chunks that now
 * exist in GCS (pre-existing prefix + newly produced) — the duration-based
 * estimate can be wrong in either direction.
 *
 * When deleteAfterUpload is set, each local chunk file is removed right
 * after its GCS upload so peak tmpfs usage stays at ~source + one chunk.
 * (/tmp is RAM-backed in the production container — every temp byte counts
 * against the ~2 GB memory budget.)
 */
/**
 * Probe the actual duration of a locally-written segment file using ffprobe.
 * Returns the duration in seconds, or 0 on any error (caller should fall back
 * to PROXY_CHUNK_DURATION_SEC).  Uses a small probesize so it only reads the
 * moov atom — fast even for large MP4 segments.
 */
async function probeSegmentDurationSec(filePath: string): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn("ffprobe", [
      "-v", "error",
      "-analyzeduration", "500000000",
      "-probesize",       "500000000",
      "-show_entries",    "format=duration",
      "-of",              "default=nw=1:nk=1",
      filePath,
    ]);
    let out = "";
    child.stdout.on("data", (d: Buffer) => { out += d.toString(); });
    child.on("close", () => {
      const dur = parseFloat(out.trim());
      resolve(Number.isFinite(dur) && dur > 0 ? dur : 0);
    });
    child.on("error", () => resolve(0));
  });
}

async function encodeChunksToGcs(
  gameId: number,
  ownerId: number,
  srcPath: string,
  workDir: string,
  existFlags: boolean[],
  firstMissing: number,
  deleteAfterUpload: boolean,
  signal?: AbortSignal,
  /** Stop encoding after this many seconds from the start of the file.
   * Only the chunks needed for the reel are built; the rest remain absent in
   * GCS and will be built lazily (by a background proxy build or next request).
   * Omit (or pass undefined) to encode the full video as before. */
  maxDurationSec?: number,
  chunkDurationSec: number = PROXY_CHUNK_DURATION_SEC,
  chunkPathFactory?: (chunkIndex: number) => string,
  /** Direct ffmpeg duration cap for a fairness batch. Unlike maxDurationSec,
   * this is relative to this invocation and adds no extra chunk headroom. */
  encodeDurationSec?: number,
  onChunkComplete?: (chunkIndex: number) => Promise<void>,
): Promise<{ actualNumChunks: number; segmentDurationsSec: number[] }> {
  const numChunks = existFlags.length;
  const gcsChunkPath = chunkPathFactory ?? ((i: number) =>
    `/objects/uploads/${ownerId}/proxy_chunk_v${PROXY_VERSION}_${gameId}_${i}`);
  const startSec = firstMissing * chunkDurationSec;

  // When maxDurationSec is set (targeted reel generation), cap the encode at
  // that point in the file.  Add one extra chunk of headroom so that the last
  // needed segment (which may span a chunk boundary) is always fully covered.
  // For full-game proxy builds (maxDurationSec undefined) there is no cap.
  const encodeLimitSec =
    maxDurationSec != null && maxDurationSec > startSec
      ? maxDurationSec - startSec + chunkDurationSec
      : null;

  logger.info(
    { gameId, numChunks, firstMissing, startSec, encodeLimitSec },
    "Proxy: single-pass segment encode with incremental GCS upload",
  );

  const segmentPattern = path.join(workDir, "proxy_chunk_%05d.mp4");
  const segmentListPath = path.join(workDir, "segments.txt");
  await fs.unlink(segmentListPath).catch(() => {}); // clear stale list from prior run

  // For HTTP/HTTPS sources (GCS signed URLs), range requests are unreliable
  // in production.  Place -ss AFTER -i so ffmpeg decodes-and-discards rather
  // than issuing a mid-file Range: bytes= request.  For local file inputs,
  // keep the fast pre-input seek (lseek is O(1) on disk).
  const isUrlSource = srcPath.startsWith("http");
  const isSeekableLoopbackSource = /^http:\/\/127\.0\.0\.1(?::\d+)?\//.test(srcPath);
  const useFastInputSeek = firstMissing > 0 && (!isUrlSource || isSeekableLoopbackSource);
  const outputDurationSec = encodeDurationSec ?? encodeLimitSec;
  const ffmpegArgs = [
    "-y",
    "-progress", "pipe:1",
    "-nostats",
    ...(useFastInputSeek ? ["-ss", String(startSec)] : []),
    "-i", srcPath,
    // Slow (decode-and-discard) seek for URL sources — avoids range requests.
    ...((isUrlSource && !isSeekableLoopbackSource && firstMissing > 0) ? ["-ss", String(startSec)] : []),
    // Stop encoding early when only a subset of chunks is needed (reel-targeted
    // build).  Full-game builds (encodeLimitSec === null) have no -t flag.
    ...(outputDurationSec != null ? ["-t", String(Math.ceil(outputDurationSec))] : []),
    "-c:v", "libx264",
    "-preset", "ultrafast",
    "-crf", "30",
    // Fix keyframe interval at 60 frames so the segment muxer's chunk
    // boundaries land within ≤ 60 frames (≤ 2 s at 30 fps, ≤ 1 s at 60 fps)
    // of the nominal PROXY_CHUNK_DURATION_SEC.  Without this, libx264 ultrafast
    // uses the default 250-frame GOP (≈ 8 s at 30 fps), so each chunk can lag
    // the nominal by up to 8 s — 3 skipped chunks × 8 s = 24 s of cumulative
    // chunkStart error, stripping the entire PRE_SECONDS lead-in window.
    //
    // Using frame-count flags (-g/-keyint_min) rather than the timestamp
    // expression (-force_key_frames "expr:...") is critical for speed: the
    // expression is evaluated per frame and reduced encoding from ~5× to
    // ~0.3× real-time on this server (33 min to encode a 6-min chunk).
    "-g", "60",
    "-keyint_min", "60",
    "-sc_threshold", "0",
    // Orientation-aware scale: portrait sources (iw < ih, after ffmpeg's default
    // autorotate applies the iOS rotation tag) target 720×1280 so the content
    // fills the frame; landscape sources keep the original 1280×720 target.
    // force_original_aspect_ratio=decrease fits the source within the target box
    // and pad fills any remaining space with black so the output is always the
    // exact target dimensions (required for consistent segment muxing).
    "-vf",
      `scale='if(gte(iw,ih),${OUTPUT_WIDTH},${OUTPUT_HEIGHT})':'if(gte(iw,ih),${OUTPUT_HEIGHT},${OUTPUT_WIDTH})':force_original_aspect_ratio=decrease,` +
      `pad='if(gte(iw,ih),${OUTPUT_WIDTH},${OUTPUT_HEIGHT})':'if(gte(iw,ih),${OUTPUT_HEIGHT},${OUTPUT_WIDTH})':(ow-iw)/2:(oh-ih)/2`,
    // Always transcode audio to AAC. Live-recorded WebM sources carry Opus,
    // and Opus-in-MP4 does not play on iOS Safari — the proxy doubles as
    // the film-room playback file, so it must be universally playable.
    "-c:a", "aac",
    "-b:a", "128k",
    "-f", "segment",
    "-segment_time", String(chunkDurationSec),
    // Start segment numbering at firstMissing so filenames match GCS keys.
    "-segment_start_number", String(firstMissing),
    "-reset_timestamps", "1",
    "-segment_list", segmentListPath,
    "-segment_list_type", "flat",
    segmentPattern,
  ];

  // ffmpegDone is set in .finally() so the upload loop knows the last
  // segment (whose entry appears in the list when ffmpeg opens it but is
  // only fully flushed when ffmpeg exits) is safe to upload.
  let ffmpegDone = false;
  let progressBuffer = "";
  let lastMediaTimeUs = -1;
  let lastLoggedMediaMinute = -1;
  const ffmpegPromise = runFfmpegQueued(
    ffmpegArgs,
    90 * 60 * 1000,
    signal,
    {
      // Playback HLS is opportunistic background work. Reel proxy generation
      // is foreground work requested by the coach and must not be starved.
      niceLevel: chunkPathFactory ? 10 : 0,
      lane: chunkPathFactory ? "background" : "requested",
      // A live lease only proves Node is alive. Kill FFmpeg when its own media
      // clock stops so a wedged GCS read cannot occupy the worker indefinitely.
      stallTimeoutMs: 5 * 60 * 1000,
      onStdout: (chunk) => {
        progressBuffer += chunk;
        const lines = progressBuffer.split(/\r?\n/);
        progressBuffer = lines.pop() ?? "";
        let advanced = false;
        for (const line of lines) {
          const match = /^out_time_(?:us|ms)=(\d+)$/.exec(line.trim());
          if (!match) continue;
          const mediaTimeUs = Number(match[1]);
          if (!Number.isFinite(mediaTimeUs) || mediaTimeUs <= lastMediaTimeUs) continue;
          lastMediaTimeUs = mediaTimeUs;
          advanced = true;
          const mediaMinute = Math.floor(mediaTimeUs / 60_000_000);
          if (mediaMinute > lastLoggedMediaMinute) {
            lastLoggedMediaMinute = mediaMinute;
            logger.info(
              { gameId, mediaTimeSec: Math.round(mediaTimeUs / 1_000_000), firstMissing },
              "Proxy: ffmpeg media clock advancing",
            );
          }
        }
        return advanced;
      },
    },
  ).finally(
    () => { ffmpegDone = true; },
  );

  // Incremental upload loop, driven by the segments ffmpeg ACTUALLY writes
  // (the duration probe is only an estimate — the source can turn out
  // shorter or longer, so the estimate must never gate loop exit).
  // ffmpeg appends chunk N's filename to segments.txt when it OPENS chunk N.
  // Chunk N is fully written (safe to upload) only after chunk N+1 is opened
  // (i.e., lines[N+1] exists) or ffmpeg has exited.
  let producedSegments = 0;
  let discardedTrailingStubs = 0;
  // Per-segment durations probed from the local file before deletion.
  // Indexed by nextLocalIdx (0 = firstMissing chunk), so the full sequence
  // requires prepending PROXY_CHUNK_DURATION_SEC × firstMissing approximations
  // for chunks that were already in GCS before this encode run.
  const segmentDurationsSec: number[] = [];
  const uploadLoop = async (): Promise<void> => {
    let nextLocalIdx = 0; // 0 = firstMissing, 1 = firstMissing+1, …

    while (true) {
      await new Promise<void>((r) => setTimeout(r, 2000));

      // Capture the done flag BEFORE reading the list so the list is always
      // at least as fresh as the flag (no missed final segment).
      const doneAtRead = ffmpegDone;
      const content = await fs.readFile(segmentListPath, "utf-8").catch(() => "");
      const lines = content.trim().split("\n").filter(Boolean);
      producedSegments = lines.length;

      while (nextLocalIdx < lines.length) {
        const safe = (nextLocalIdx + 1 < lines.length) || doneAtRead;
        if (!safe) break; // wait for ffmpeg to move past this chunk

        const chunkIdx = firstMissing + nextLocalIdx;
        const localPath = path.join(workDir, lines[nextLocalIdx]);

        // ffmpeg's segment muxer can emit a final stub segment (moov atom
        // only, ~260 bytes) when the source ends exactly on a segment
        // boundary. Never upload it — an unplayable chunk in GCS poisons
        // every future existence probe for this game.
        const isFinalSegment = doneAtRead && nextLocalIdx === lines.length - 1;
        if (isFinalSegment && chunkIdx > 0) {
          const size = await fs.stat(localPath).then((s) => s.size).catch(() => 0);
          if (size < MIN_VALID_CHUNK_BYTES) {
            logger.warn(
              { gameId, chunk: chunkIdx, size },
              "Proxy chunk: discarding empty trailing stub segment",
            );
            await fs.unlink(localPath).catch(() => {});
            discardedTrailingStubs = 1;
            nextLocalIdx++;
            continue;
          }
        }
        // Probe before upload/deletion. Playback-HLS metadata is uploaded last,
        // making it the atomic marker that a chunk and its exact timing are ready.
        const segDur = await probeSegmentDurationSec(localPath);
        const actualDurationSec = segDur > 0 ? segDur : chunkDurationSec;
        if (!existFlags[chunkIdx]) {
          if (signal?.aborted) throw new HighlightError("Cancelled");
          await assertOwnerMediaWritesAllowed(ownerId);
          logger.info({ gameId, chunk: chunkIdx, numChunks }, "Proxy chunk: uploading to GCS");
          await objectStorageService.uploadLocalFileToObjectPath(
            localPath, gcsChunkPath(chunkIdx), "video/mp4",
          );
          if (chunkPathFactory) {
            await writeHlsSegmentMetadata(ownerId, gameId, chunkIdx, actualDurationSec);
          }
          logger.info({ gameId, chunk: chunkIdx, numChunks }, "Proxy chunk: saved to GCS");
        } else {
          logger.info({ gameId, chunk: chunkIdx }, "Proxy chunk: already in GCS, skipping");
        }
        segmentDurationsSec.push(actualDurationSec);
        await onChunkComplete?.(chunkIdx);
        if (deleteAfterUpload) {
          await fs.unlink(localPath).catch(() => {});
        }
        nextLocalIdx++;
      }

      if (doneAtRead && nextLocalIdx >= lines.length) break;
    }
  };

  await Promise.all([ffmpegPromise, uploadLoop()]);

  // The REAL chunk count comes from what ffmpeg produced, not the estimate.
  // producedSegments === 0 with firstMissing > 0 means the resume seek was
  // past the true end of footage (duration was overestimated on a prior
  // run) — the chunks already in GCS are the complete set.
  const actualNumChunks = firstMissing + producedSegments - discardedTrailingStubs;
  if (actualNumChunks === 0) {
    throw new HighlightError("Proxy encode produced no output — source video appears empty or unreadable");
  }
  if (actualNumChunks !== numChunks) {
    logger.warn(
      { gameId, estimatedChunks: numChunks, actualChunks: actualNumChunks },
      "Proxy: duration estimate was off — using actual chunk count",
    );
  }
  return { actualNumChunks, segmentDurationsSec };
}

/**
 * Transcode srcPath → destPath in restart-resilient chunks.
 *
 * Chunks are uploaded to GCS incrementally as ffmpeg finishes each one,
 * so a platform restart (Replit cycles instances every ~8 min) only loses
 * the last 1-2 chunks that hadn't been uploaded yet.  On the next boot,
 * firstMissing is computed from the GCS existence check and ffmpeg resumes
 * from that point (one seek, not 22).
 */
async function createChunkedProxy(
  gameId: number,
  ownerId: number,
  srcPath: string,
  destPath: string,
  fileSizeBytes: number = 0,
  durationHintMs: number | null = null,
  signal?: AbortSignal,
): Promise<void> {
  const proxyTmpDir = path.dirname(destPath);
  const duration = await probeVideoDurationForChunking(srcPath, fileSizeBytes, durationHintMs);
  // numChunks is an ESTIMATE — the source may be shorter or longer than the
  // probe says. The encode below is driven by the segments ffmpeg actually
  // produces, so a wrong estimate only affects resume bookkeeping.
  const numChunks = Math.max(1, Math.ceil(duration / PROXY_CHUNK_DURATION_SEC));

  logger.info(
    { gameId, durationSec: duration.toFixed(0), numChunks },
    "Proxy: creating in restart-resilient chunks",
  );

  // Chunk cache key includes PROXY_VERSION so chunks encoded under older
  // settings (e.g. Opus audio passthrough) are never mixed into a new proxy.
  const gcsChunkPath = (i: number) =>
    `/objects/uploads/${ownerId}/proxy_chunk_v${PROXY_VERSION}_${gameId}_${i}`;
  const gcsChunkPaths = Array.from({ length: numChunks }, (_, i) => gcsChunkPath(i));
  const existFlags = await Promise.all(
    gcsChunkPaths.map((p) => proxyChunkExistsInGcs(p)),
  );
  const allInGcs = existFlags.every(Boolean);

  // Local filename for chunk i — consistent across all paths.
  const chunkLocalPath = (i: number) =>
    path.join(proxyTmpDir, `proxy_chunk_${String(i).padStart(5, "0")}.mp4`);

  const chunkLocalPaths: string[] = [];

  if (allInGcs) {
    // Fast path: download all already-encoded chunks from GCS.
    logger.info({ gameId, numChunks }, "Proxy: all chunks in GCS — downloading");
    for (let i = 0; i < numChunks; i++) {
      await downloadSourceVideo(gcsChunkPaths[i], chunkLocalPath(i), signal);
      chunkLocalPaths.push(chunkLocalPath(i));
    }
  } else {
    // Partial or no chunks in GCS — encode the missing ones (single-pass
    // segment encode with incremental GCS upload; see encodeChunksToGcs).
    // Local chunk files are KEPT here because the concat below needs them.
    const firstMissing = existFlags.findIndex((e) => !e);
    const { actualNumChunks } = await encodeChunksToGcs(
      gameId, ownerId, srcPath, proxyTmpDir, existFlags, firstMissing, false, signal,
    );

    // Chunks 0..firstMissing-1 were already in GCS — download them for concat.
    for (let i = 0; i < firstMissing; i++) {
      logger.info({ gameId, chunk: i }, "Proxy chunk: downloading GCS chunk for concat");
      await downloadSourceVideo(gcsChunkPaths[i], chunkLocalPath(i));
    }
    // Chunks firstMissing..actualNumChunks-1 were just encoded and are already on disk.
    for (let i = 0; i < actualNumChunks; i++) {
      chunkLocalPaths.push(chunkLocalPath(i));
    }
  }

  if (chunkLocalPaths.length === 1) {
    await fs.rename(chunkLocalPaths[0], destPath);
  } else {
    const concatListPath = path.join(proxyTmpDir, "proxy_concat.txt");
    await fs.writeFile(
      concatListPath,
      chunkLocalPaths.map((p) => `file '${p}'`).join("\n"),
    );
    logger.info({ gameId, numChunks: chunkLocalPaths.length }, "Proxy: concatenating chunks");
    await runFfmpegQueued(
      [
        "-y",
        "-f", "concat",
        "-safe", "0",
        "-i", concatListPath,
        "-c", "copy",
        // No +faststart — the local proxy is only used by ffmpeg (which
        // handles end-of-file moov fine on a local disk).  +faststart
        // writes a full second copy of the output file before rearranging
        // the moov atom, adding ~1.4 GB of peak disk usage that has been
        // causing OOM crashes in production.  The GCS-uploaded proxy for
        // film-room playback uses a separate faststart pass.
        destPath,
      ],
      10 * 60 * 1000,
    );
    for (const p of chunkLocalPaths) {
      await fs.unlink(p).catch(() => {});
    }
  }
}

// Chunks smaller than this are unplayable stubs — ffmpeg's segment muxer can
// emit a final MP4 containing only a moov atom (~260 bytes) when the source
// ends exactly at a segment boundary, and older encoder versions uploaded
// them. Treat such objects as missing so they are re-encoded or ignored
// rather than fed to ffmpeg as inputs.
const MIN_VALID_CHUNK_BYTES = 10_000;

/** Existence probe for proxy chunks that also rejects tiny stub objects. */
async function proxyChunkExistsInGcs(objectPath: string): Promise<boolean> {
  try {
    const file = await objectStorageService.getObjectEntityFile(objectPath);
    const [md] = await file.getMetadata();
    return Number(md.size ?? 0) >= MIN_VALID_CHUNK_BYTES;
  } catch {
    return false;
  }
}

/**
 * Canonical GCS path for a proxy chunk for a given game and chunk index.
 * Uses the same naming convention as the rest of the proxy chunk machinery.
 */
export function makeProxyChunkGcsPath(ownerId: number, gameId: number, chunkIndex: number): string {
  return `/objects/uploads/${ownerId}/proxy_chunk_v${PROXY_VERSION}_${gameId}_${chunkIndex}`;
}

/** Playback-only HLS chunks. Never reuse these for reel timestamp extraction. */
export function makeHlsChunkGcsPath(ownerId: number, gameId: number, chunkIndex: number): string {
  return `/objects/uploads/${ownerId}/playback_hls_v${PROXY_VERSION}_s${HLS_SEGMENT_DURATION_SEC}_${gameId}_${chunkIndex}`;
}

/** Written only after its matching playback chunk is complete in GCS. */
export function makeHlsSegmentMetadataGcsPath(ownerId: number, gameId: number, chunkIndex: number): string {
  return `/objects/uploads/${ownerId}/playback_hls_meta_v${PROXY_VERSION}_s${HLS_SEGMENT_DURATION_SEC}_${gameId}_${chunkIndex}.json`;
}

async function hlsSegmentReadyInGcs(
  ownerId: number,
  gameId: number,
  chunkIndex: number,
): Promise<boolean> {
  const mediaReady = await proxyChunkExistsInGcs(
    makeHlsChunkGcsPath(ownerId, gameId, chunkIndex),
  );
  if (!mediaReady) return false;
  try {
    const metadata = await objectStorageService.getObjectEntityFile(
      makeHlsSegmentMetadataGcsPath(ownerId, gameId, chunkIndex),
    );
    const [md] = await metadata.getMetadata();
    return Number(md.size ?? 0) > 0;
  } catch {
    return false;
  }
}

async function writeHlsSegmentMetadata(
  ownerId: number,
  gameId: number,
  chunkIndex: number,
  durationSec: number,
): Promise<void> {
  const tmpFile = path.join(os.tmpdir(), `hls_segment_${gameId}_${chunkIndex}_${Date.now()}.json`);
  await fs.writeFile(tmpFile, JSON.stringify({ durationSec }));
  try {
    await assertOwnerMediaWritesAllowed(ownerId);
    await objectStorageService.uploadLocalFileToObjectPath(
      tmpFile,
      makeHlsSegmentMetadataGcsPath(ownerId, gameId, chunkIndex),
      "application/json",
    );
  } finally {
    await fs.unlink(tmpFile).catch(() => {});
  }
}
interface ChunkEnsureSubscriber {
  signal?: AbortSignal;
  onProgress?: (completed: number, total: number) => Promise<void>;
  onAbort?: () => void;
}

interface ChunkEnsureEntry {
  controller: AbortController;
  subscribers: Set<ChunkEnsureSubscriber>;
  promise: Promise<string[]>;
}

const chunkEnsureInFlight = new Map<string, ChunkEnsureEntry>();

/**
 * Ensure every proxy chunk for a game exists in GCS and return their object
 * paths in playback order. NEVER builds the concatenated full proxy — reel
 * extraction works directly from individual ~250 MB chunks, so peak tmpfs
 * usage (RAM-backed in production) stays bounded regardless of game length.
 * The old download-all-then-concat path needed ~2x the full proxy size in
 * /tmp and was OOM-killed every time on long games.
 */
function ensureProxyChunksInGcs(
  gameId: number,
  ownerId: number,
  game: { videoObjectPath: string | null; videoDurationMs: number | null },
  signal?: AbortSignal,
  /** Only build proxy chunks up to this index (inclusive). Callers that know
   * the last chunk they need pass this so the encoder stops early rather than
   * transcoding the entire game. Omit for full-game builds. */
  maxChunkNeeded?: number,
  onProgress?: (completed: number, total: number) => Promise<void>,
): Promise<string[]> {
  const key = `${gameId}:${maxChunkNeeded ?? "all"}`;
  let entry = chunkEnsureInFlight.get(key);
  if (!entry) {
    const controller = new AbortController();
    entry = {
      controller,
      subscribers: new Set(),
      promise: Promise.resolve([]),
    };
    chunkEnsureInFlight.set(key, entry);
    const capturedEntry = entry;
    const fanOutProgress = async (completed: number, total: number): Promise<void> => {
      await Promise.all([...capturedEntry.subscribers].map(async (subscriber) => {
        if (!subscriber.signal?.aborted) {
          await subscriber.onProgress?.(completed, total);
        }
      }));
    };
    entry.promise = doEnsureProxyChunksInGcs(
      gameId, ownerId, game, controller.signal, maxChunkNeeded, fanOutProgress,
    ).finally(() => {
      for (const subscriber of capturedEntry.subscribers) {
        if (subscriber.onAbort) {
          subscriber.signal?.removeEventListener("abort", subscriber.onAbort);
        }
      }
      capturedEntry.subscribers.clear();
      if (chunkEnsureInFlight.get(key) === capturedEntry) {
        chunkEnsureInFlight.delete(key);
      }
    });
  }

  const subscriber: ChunkEnsureSubscriber = { signal, onProgress };
  entry.subscribers.add(subscriber);
  if (signal) {
    subscriber.onAbort = () => {
      entry!.subscribers.delete(subscriber);
      if (entry!.subscribers.size === 0) entry!.controller.abort();
    };
    if (signal.aborted) subscriber.onAbort();
    else signal.addEventListener("abort", subscriber.onAbort, { once: true });
  }

  if (signal?.aborted) {
    return Promise.reject(new HighlightError("Cancelled"));
  }
  if (!signal) return entry.promise;
  let rejectWaiter: (() => void) | undefined;
  const aborted = new Promise<string[]>((_, reject) => {
    rejectWaiter = () => reject(new HighlightError("Cancelled"));
    signal.addEventListener("abort", rejectWaiter, { once: true });
  });
  return Promise.race([
    entry.promise,
    aborted,
  ]).finally(() => {
    entry!.subscribers.delete(subscriber);
    if (subscriber.onAbort) signal.removeEventListener("abort", subscriber.onAbort);
    if (rejectWaiter) signal.removeEventListener("abort", rejectWaiter);
    if (entry!.subscribers.size === 0) entry!.controller.abort();
  });
}

async function doEnsureProxyChunksInGcs(
  gameId: number,
  ownerId: number,
  game: { videoObjectPath: string | null; videoDurationMs: number | null },
  signal?: AbortSignal,
  maxChunkNeeded?: number,
  onProgress?: (completed: number, total: number) => Promise<void>,
): Promise<string[]> {
  const durationMs = game.videoDurationMs ?? 0;
  if (durationMs <= 0) {
    throw new HighlightError("Video duration unknown — cannot use chunk-based extraction");
  }
  const gcsChunkPath = (i: number) =>
    `/objects/uploads/${ownerId}/proxy_chunk_v${PROXY_VERSION}_${gameId}_${i}`;
  const numChunksGuess = Math.max(1, Math.ceil(durationMs / 1000 / PROXY_CHUNK_DURATION_SEC));

  // Always probe the full estimated range in parallel.  A targeted build
  // (maxChunkNeeded set) only ENCODES a subset, but the returned path array
  // must always cover the complete proxy so renderGameSegments can correctly
  // identify the real last chunk and handle spansNextChunk detection.  Probing
  // all numChunksGuess indices in Promise.all costs ~200 ms regardless of
  // count — not a bottleneck.
  const existFlags = await Promise.all(
    Array.from({ length: numChunksGuess }, (_, i) =>
      proxyChunkExistsInGcs(gcsChunkPath(i)),
    ),
  );
  const chunkPlan = planProxyChunkBuild(existFlags, maxChunkNeeded);
  const progressTotal = chunkPlan.requiredChunkCount;
  const completedChunks = new Set(
    existFlags.slice(0, progressTotal).flatMap((exists, index) => exists ? [index] : []),
  );
  await onProgress?.(completedChunks.size, progressTotal);

  if (maxChunkNeeded != null && chunkPlan.firstMissing === -1) {
    logger.info(
      { gameId, count: chunkPlan.requiredChunkCount, maxChunkNeeded },
      "Proxy chunks: targeted range already present in GCS",
    );
    return Array.from(
      { length: chunkPlan.requiredChunkCount },
      (_, i) => gcsChunkPath(i),
    );
  }

  if (existFlags.every(Boolean)) {
    // Probe past the estimate to discover the TRUE chunk count (the duration-
    // based guess can undercount when the actual encode produced more segments
    // than estimated).
    let count = numChunksGuess;
    while (
      count < numChunksGuess + 50 &&
      (await proxyChunkExistsInGcs(gcsChunkPath(count)))
    ) {
      count++;
    }
    logger.info({ gameId, count, maxChunkNeeded }, "Proxy chunks: all present in GCS");
    return Array.from({ length: count }, (_, i) => gcsChunkPath(i));
  }

  if (!game.videoObjectPath) {
    throw new HighlightError("Game has no recorded video");
  }

  // Full-game proxy builds remain capped so one request cannot monopolize the
  // encoder for longer than the job watchdog. Targeted reel builds deliberately
  // bypass this gate: their completed chunks are durable in GCS, so a restart
  // resumes at firstMissing instead of repeating the whole game.
  const durSec = durationMs / 1000;
  if (maxChunkNeeded == null && durSec > MAX_INLINE_FULL_PROXY_DURATION_SEC) {
    throw new HighlightError(
      `Video is ${Math.round(durSec / 60)} min — too long for inline proxy build ` +
      `(limit ${MAX_INLINE_FULL_PROXY_DURATION_SEC / 60} min).`,
    );
  }

  const firstMissing = chunkPlan.firstMissing;
  if (firstMissing < 0) {
    throw new HighlightError("Could not identify a missing proxy chunk");
  }
  // When the caller only needs a subset of chunks, tell the encoder to stop
  // after the last needed chunk. This prevents encoding the entire game when
  // all highlight moments are in the first few minutes.
  const maxDurationSec =
    maxChunkNeeded != null
      ? (maxChunkNeeded + 1) * PROXY_CHUNK_DURATION_SEC
      : undefined;
  logger.info(
    { gameId, numChunksGuess, firstMissing, maxDurationSec },
    "Proxy chunks: encoding missing chunks from source",
  );
  // Prefix starts with "video-proxy-" so startup orphan cleanup covers it.
  const workDir = path.join(
    os.tmpdir(),
    `video-proxy-enc-${gameId}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  await fs.mkdir(workDir, { recursive: true });
  try {
    let actualNumChunks: number;
    if (maxChunkNeeded != null) {
      // Long targeted reel builds must never download the complete master into
      // RAM-backed /tmp. The loopback server translates ffmpeg Range requests
      // into authenticated GCS SDK reads while encodeChunksToGcs durably
      // uploads and deletes each completed proxy chunk.
      const localController = signal == null ? new AbortController() : null;
      const rangeSignal = signal ?? localController!.signal;
      ({ actualNumChunks } = await withObjectRangeServer(
        game.videoObjectPath,
        rangeSignal,
        (sourceUrl) => encodeChunksToGcs(
          gameId,
          ownerId,
          sourceUrl,
          workDir,
          existFlags,
          firstMissing,
          true,
          rangeSignal,
          maxDurationSec,
          PROXY_CHUNK_DURATION_SEC,
          undefined,
          undefined,
          async (chunkIndex) => {
            if (chunkIndex < progressTotal) completedChunks.add(chunkIndex);
            await onProgress?.(completedChunks.size, progressTotal);
          },
        ),
      ));
      localController?.abort();
    } else {
      const { srcPath, release } = await acquireSourceVideo(game.videoObjectPath, signal);
      try {
        ({ actualNumChunks } = await encodeChunksToGcs(
          gameId, ownerId, srcPath, workDir, existFlags, firstMissing, true, signal,
          maxDurationSec, PROXY_CHUNK_DURATION_SEC, undefined, undefined,
          async (chunkIndex) => {
            if (chunkIndex < progressTotal) completedChunks.add(chunkIndex);
            await onProgress?.(completedChunks.size, progressTotal);
          },
        ));
      } finally {
        release();
      }
    }
    return Array.from({ length: actualNumChunks }, (_, i) => gcsChunkPath(i));
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

function rawSourceFallbackIsUnsafe(game: { videoDurationMs: number | null }): boolean {
  return (game.videoDurationMs ?? 0) / 1000 > MAX_INLINE_FULL_PROXY_DURATION_SEC;
}

const proxyLocalCache = new Map<number, SourceVideoEntry>();

async function acquireGameProxy(
  gameId: number,
  ownerId: number,
  signal?: AbortSignal,
): Promise<{ proxyPath: string; release: () => void }> {
  if (!proxyLocalCache.has(gameId)) {
    const tmpDir = path.join(
      os.tmpdir(),
      `video-proxy-${gameId}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    const destPath = path.join(tmpDir, "proxy.mp4");
    const entry: SourceVideoEntry = {
      promise: fs.mkdir(tmpDir, { recursive: true })
        .then(async () => {
          // Check DB for a proxy created by a prior run or concurrent job.
          const game = await db.query.gamesTable.findFirst({
            where: eq(gamesTable.id, gameId),
          });
          if (game?.videoProxyObjectPath && (game.videoProxyVersion === PROXY_VERSION || game.videoProxyVersion === 6)) {
            logger.info(
              { gameId, objectPath: game.videoProxyObjectPath },
              "Downloading existing proxy video",
            );
            await downloadSourceVideo(game.videoProxyObjectPath, destPath, signal);
            logger.info({ gameId }, "Proxy download complete");
            return destPath;
          }
          if (!game?.videoObjectPath) throw new HighlightError("Game has no recorded video");
          // Optimization: if all proxy chunks already exist in GCS we can skip
          // downloading the 1-2 GB source entirely and jump straight to the
          // chunk-download + concat path inside createChunkedProxy.  This
          // prevents the OOM crash loop that occurred when the server kept
          // restarting after downloading the source + all chunks concurrently.
          const durationMs = game.videoDurationMs ?? 0;
          const numChunksGuess = durationMs > 0
            ? Math.max(1, Math.ceil(durationMs / 1000 / PROXY_CHUNK_DURATION_SEC))
            : 0;
          const gcsChunkPath = (i: number) =>
            `/objects/uploads/${ownerId}/proxy_chunk_v${PROXY_VERSION}_${gameId}_${i}`;
          const allChunksPreExist = numChunksGuess > 0 && (
            await Promise.all(
              Array.from({ length: numChunksGuess }, (_, i) =>
                objectStorageService.checkObjectEntityExists(gcsChunkPath(i)),
              ),
            )
          ).every(Boolean);

          if (allChunksPreExist) {
            logger.info(
              { gameId, numChunksGuess },
              "Proxy: all GCS chunks pre-verified — skipping source download",
            );
            await createChunkedProxy(gameId, ownerId, "", destPath, 0, durationMs, signal);
          } else {
            // Download the source locally before encoding. Streaming the source
            // from a GCS signed URL is unreliable in production — mid-file reads
            // terminate with "End of file", killing the encode at open or on a
            // resume seek. The download is ref-counted and shared with any
            // concurrent reel job via sourceVideoCache, and local disk reads
            // also encode noticeably faster than network streaming.
            logger.info({ gameId }, "Creating proxy video (chunked) — downloading source locally");
            const { srcPath, release } = await acquireSourceVideo(game.videoObjectPath, signal);
            try {
              await createChunkedProxy(gameId, ownerId, srcPath, destPath, 0, game.videoDurationMs, signal);
            } finally {
              release();
            }
          }
          // Guard: check the game still exists before writing the proxy object
          // to GCS. If the game was deleted while we were building the proxy,
          // discard the output rather than creating an orphaned GCS object.
          {
            const stillExists = await db.query.gamesTable.findFirst({
              where: eq(gamesTable.id, gameId),
              columns: { id: true },
            });
            if (!stillExists) {
              logger.warn({ gameId }, "Proxy: game was deleted mid-build — discarding, not uploading to GCS");
              return destPath;
            }
          }
          logger.info({ gameId }, "Proxy created — uploading final proxy to storage");
          const proxyObjectPath = await uploadHighlight(destPath, ownerId);
          await db
            .update(gamesTable)
            .set({ videoProxyObjectPath: proxyObjectPath, videoProxyVersion: PROXY_VERSION })
            .where(eq(gamesTable.id, gameId));
          logger.info({ gameId, proxyObjectPath }, "Proxy persisted in GCS and DB");
          return destPath;
        })
        .catch((err) => {
          proxyLocalCache.delete(gameId);
          fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
          throw err;
        }),
      tmpDir,
      refs: 0,
    };
    proxyLocalCache.set(gameId, entry);
  }

  const entry = proxyLocalCache.get(gameId)!;
  entry.refs++;
  let proxyPath: string;
  try {
    proxyPath = await entry.promise;
  } catch (err) {
    entry.refs--;
    throw err;
  }
  const capturedEntry = entry;
  return {
    proxyPath,
    release: () => {
      capturedEntry.refs--;
      if (capturedEntry.refs <= 0) {
        proxyLocalCache.delete(gameId);
        fs.rm(capturedEntry.tmpDir, { recursive: true, force: true }).catch(() => {});
      }
    },
  };
}

// Fire-and-forget background proxy builds triggered from the film-room
// playback route. Guarded so each game only ever has one build in flight.
const backgroundProxyBuilds = new Set<number>();

/**
 * Build (or verify) the proxy for a game and return a Promise that resolves
 * when the build is done (or skipped). Unlike ensureGameProxyInBackground this
 * is awaitable, so callers can rate-limit a batch of builds.
 *
 * No-ops and resolves immediately if:
 *  - a build for this game is already in progress
 *  - a valid current-version proxy already exists in the DB
 *  - the video is too long for safe local concat (>15 min / 900 s)
 */
export async function buildGameProxyNow(
  gameId: number,
  ownerId: number,
): Promise<void> {
  if (backgroundProxyBuilds.has(gameId)) return;
  backgroundProxyBuilds.add(gameId);
  const proxyAc = new AbortController();
  proxyBuildAbortControllers.set(gameId, proxyAc);
  try {
    const game = await db.query.gamesTable.findFirst({
      where: eq(gamesTable.id, gameId),
    });
    if (!game?.videoObjectPath) return;
    if (game.videoProxyObjectPath && (game.videoProxyVersion === PROXY_VERSION || game.videoProxyVersion === 6)) return;
    const MAX_PROXY_BUILD_DURATION_SEC = 900;
    const durSec = (game.videoDurationMs ?? 0) / 1000;
    if (durSec <= 0 || durSec > MAX_PROXY_BUILD_DURATION_SEC) {
      logger.info(
        { gameId, durSec: Math.round(durSec) },
        "Proxy sweep: skipped — video too long (or duration unknown) for full local concat on tmpfs",
      );
      return;
    }
    if (proxyAc.signal.aborted) return;
    logger.info({ gameId }, "Proxy sweep: build starting");
    const { release } = await acquireGameProxy(gameId, ownerId, proxyAc.signal);
    release();
    logger.info({ gameId }, "Proxy sweep: build complete");
  } catch (err) {
    logger.error({ err, gameId }, "Proxy sweep: build failed");
  } finally {
    backgroundProxyBuilds.delete(gameId);
    proxyBuildAbortControllers.delete(gameId);
  }
}

/**
 * Ensure a current-version proxy MP4 exists for a game, building it in the
 * background if needed. Safe to call on every playback request: no-ops when
 * a valid proxy already exists in the DB or a build is already running.
 */
export function ensureGameProxyInBackground(gameId: number, ownerId: number): void {
  if (backgroundProxyBuilds.has(gameId)) return;
  backgroundProxyBuilds.add(gameId);
  const proxyAc = new AbortController();
  proxyBuildAbortControllers.set(gameId, proxyAc);
  (async () => {
    const game = await db.query.gamesTable.findFirst({
      where: eq(gamesTable.id, gameId),
    });
    if (!game?.videoObjectPath) return;
    if (game.videoProxyObjectPath && (game.videoProxyVersion === PROXY_VERSION || game.videoProxyVersion === 6)) return;
    // SIZE GATE: building the playback proxy ends with downloading every
    // chunk and concatenating them locally — on RAM-backed /tmp that peaks
    // at ~2x the full proxy size and OOM-kills the server for long games.
    // Short games (≤15 min ≈ ≤3 chunks) stay well within budget; longer
    // games skip the playback proxy and the film room streams the raw
    // source instead. (Reel generation never builds the full proxy at all —
    // it works chunk-by-chunk.)
    const durSec = (game.videoDurationMs ?? 0) / 1000;
    if (durSec <= 0 || durSec > MAX_PROXY_BUILD_DURATION_SEC) {
      logger.info(
        { gameId, durSec: Math.round(durSec) },
        "Background proxy build skipped — video too long (or duration unknown) for full local concat on tmpfs",
      );
      return;
    }
    if (proxyAc.signal.aborted) return;
    logger.info({ gameId }, "Background proxy build starting (film-room playback)");
    const { release } = await acquireGameProxy(gameId, ownerId, proxyAc.signal);
    // The build already uploaded the proxy to GCS and persisted the DB row;
    // we don't need the local file, so release it immediately.
    release();
    logger.info({ gameId }, "Background proxy build complete");
  })()
    .catch((err) => {
      logger.error({ err, gameId }, "Background proxy build failed");
    })
    .finally(() => {
      backgroundProxyBuilds.delete(gameId);
      proxyBuildAbortControllers.delete(gameId);
    });
}

type Moment = { timeSec: number; caption: string };
type Segment = { start: number; end: number; moments: Moment[] };

function run(
  cmd: string,
  args: string[],
  timeoutMs: number = PROCESS_TIMEOUT_MS,
  signal?: AbortSignal,
  options?: {
    stallTimeoutMs?: number;
    onStdout?: (chunk: string) => boolean;
    stdoutDestination?: Writable;
    onStderr?: (chunk: string) => boolean;
  },
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new HighlightError("Cancelled"));
      return;
    }
    const child = spawn(cmd, args);
    let stderr = "";
    let stdout = "";
    let lastProgressAt = Date.now();
    const abort = () => {
      child.kill("SIGKILL");
      reject(new HighlightError("Cancelled"));
    };
    signal?.addEventListener("abort", abort, { once: true });
    const cleanup = () => {
      clearTimeout(timer);
      if (stallTimer) clearInterval(stallTimer);
      signal?.removeEventListener("abort", abort);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${cmd} process timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);
    const stallTimer = options?.stallTimeoutMs
      ? setInterval(() => {
          if (Date.now() - lastProgressAt >= options.stallTimeoutMs!) {
            child.kill("SIGKILL");
            reject(new Error(
              `${cmd} media progress stalled for ${Math.round(options.stallTimeoutMs! / 60_000)} minutes`,
            ));
          }
        }, 30_000)
      : null;
    const transfer = options?.stdoutDestination
      ? pipeline(child.stdout, options.stdoutDestination).catch((err) => {
          child.kill("SIGKILL"); throw err;
        })
      : Promise.resolve();
    // Attach a rejection handler immediately; process completion awaits it below.
    void transfer.catch(() => {});
    if (!options?.stdoutDestination) child.stdout.on("data", (d) => {
      const chunk = d.toString();
      stdout += chunk;
      if (options?.onStdout?.(chunk)) lastProgressAt = Date.now();
    });
    child.stderr.on("data", (d) => {
      const chunk = d.toString();
      stderr = (stderr + chunk).slice(-8192);
      if (options?.onStderr?.(chunk)) lastProgressAt = Date.now();
    });
    child.on("error", (err) => { cleanup(); reject(err); });
    child.on("close", (code) => {
      cleanup();
      if (code === 0) transfer.then(() => resolve(stdout), reject);
      else {
        options?.stdoutDestination?.destroy(new Error("Video encoder stopped"));
        reject(new Error(`${cmd} exited ${code}: ${stderr.slice(-2000)}`));
      }
    });
  });
}

// Module-level ffmpeg serializer.
// Running two concurrent ffmpeg encode/remux processes on a large source file
// (2+ GB) causes OOM SIGKILL — the decode ring-buffers alone can be several
// hundred MB per process, and two highlight+lowlight jobs typically start at
// the same millisecond. This queue ensures only ONE ffmpeg process is spawned
// at a time, globally, regardless of how many reel jobs are in flight.
// Reels and joins that someone asked for go ahead of background website copies;
// a copy that has waited five minutes still gets one turn (see MediaJobQueue).
const ffmpegQueue = new MediaJobQueue(5 * 60 * 1000);

export function runFfmpegQueued(
  args: string[],
  timeoutMs?: number,
  signal?: AbortSignal,
  options?: {
    niceLevel?: number;
    lane?: MediaJobLane;
    stallTimeoutMs?: number;
    onStdout?: (chunk: string) => boolean;
    stdoutDestination?: Writable;
    onStderr?: (chunk: string) => boolean;
    onStarted?: () => Promise<void>;
  },
): Promise<string> {
  // Background playback work stays at reduced priority, while user-requested
  // reel work can opt into normal priority. Even nice -n 10 can starve on a
  // single-vCPU production worker under frequent mobile polling.
  const niceLevel = options?.niceLevel ?? 10;
  return ffmpegQueue.acquire(options?.lane).then(async (release) => {
    try {
      if (signal?.aborted) throw new HighlightError("Cancelled");
      await options?.onStarted?.();
      return await run(
        "nice",
        ["-n", String(niceLevel), "ffmpeg", ...args],
        timeoutMs,
        signal,
        options,
      );
    } finally {
      release();
    }
  });
}

// Module-level reel-generation serializer.
// Prevents two concurrent reel jobs (e.g. highlight + lowlight kicked off at
// the same time) from downloading different proxy chunks simultaneously.
// Each chunk is ~250 MB in RAM-backed /tmp — two jobs can peak at 4 chunks
// (~1 GB) at once, which OOM-kills the production container and triggers
// healthcheck restarts that kill the jobs mid-encode.  Serialising the heavy
// phase (chunk download + extract + encode + upload) keeps peak usage ≤
// 2 chunks (~550 MB) at all times.
// The ffmpeg queue above serialises the CPU-bound encode step; this queue
// additionally serialises the I/O-bound download step.
let _reelGenerationTail: Promise<void> = Promise.resolve();

function _acquireReelSlot(): [Promise<void>, () => void] {
  let release!: () => void;
  const mySlot = new Promise<void>((r) => { release = r; });
  const prev = _reelGenerationTail;
  _reelGenerationTail = mySlot;
  return [prev, release];
}

// Boot-time cleanup: remove stale reel temp dirs and chunk files left behind
// by previous server processes that were OOM-killed (SIGKILL) before their
// finally blocks could run.  /tmp is RAM-backed (tmpfs) and persists across
// Node.js process restarts within the same container — without this, stale
// files from each failed run accumulate in /tmp, consuming RAM and eventually
// causing the next run to also OOM, creating a death spiral.
//
// Patterns cleaned:
//   hl-*   — highlight tmpDirs (mkdtemp prefix)
//   ll-*   — lowlight tmpDirs
//   shpchunk_*  — shared proxy chunk cache files
//   xchunk_*    — cross-chunk concat list fragments (rare leaks)
(async () => {
  try {
    const tmpdir = os.tmpdir();
    const entries = await fs.readdir(tmpdir).catch(() => [] as string[]);
    let cleaned = 0;
    for (const entry of entries) {
      if (/^(hl|ll)-/.test(entry) || /^(shpchunk|xchunk)_/.test(entry)) {
        await fs.rm(path.join(tmpdir, entry), { recursive: true, force: true }).catch(() => {});
        cleaned++;
      }
    }
    if (cleaned > 0) {
      logger.info({ cleaned }, "Boot: removed stale reel tmpfs files from previous run");
    }
  } catch {
    // Non-fatal
  }
})();

async function ffprobe(args: string[]): Promise<string> {
  return (await run("ffprobe", args)).trim();
}

async function setGameStatus(
  gameId: number,
  runToken: string,
  status: "processing" | "ready" | "failed",
  extra: {
    highlightObjectPath?: string | null;
    highlightError?: string | null;
    highlightClipManifest?: HighlightClipManifestEntry[] | null;
    highlightPlaybackVersion?: number | null;
  } = {},
): Promise<boolean> {
  return updateReelIfOwner(gameId, "highlight", runToken, {
      highlightStatus: status,
      // Stamp the generator version on completion so stale reels (built by
      // older clip-timing code) can be detected and invalidated on read.
      ...(status === "ready" ? { highlightGeneratorVersion: GENERATOR_VERSION } : {}),
      ...(status !== "ready"
        ? { highlightClipManifest: null, highlightPlaybackVersion: null }
        : {}),
      highlightProgressStage: status === "ready" ? "ready" : null,
      highlightProgressCompleted: status === "ready" ? 1 : null,
      highlightProgressTotal: status === "ready" ? 1 : null,
      ...extra,
      highlightRunToken: null,
      highlightLeaseExpiresAt: null,
    });
}

async function setGameLowlightStatus(
  gameId: number,
  runToken: string,
  status: "processing" | "ready" | "failed",
  extra: { lowlightObjectPath?: string | null; lowlightError?: string | null } = {},
): Promise<boolean> {
  return updateReelIfOwner(gameId, "lowlight", runToken, {
      lowlightStatus: status,
      ...(status === "ready" ? { lowlightGeneratorVersion: GENERATOR_VERSION } : {}),
      lowlightProgressStage: status === "ready" ? "ready" : null,
      lowlightProgressCompleted: status === "ready" ? 1 : null,
      lowlightProgressTotal: status === "ready" ? 1 : null,
      ...extra,
      lowlightRunToken: null,
      lowlightLeaseExpiresAt: null,
    });
}

async function setTeamStatus(
  teamId: number,
  status: "processing" | "ready" | "failed",
  extra: { highlightObjectPath?: string | null; highlightError?: string | null } = {},
): Promise<void> {
  await db
    .update(teamsTable)
    .set({
      highlightStatus: status,
      ...(status === "ready" ? { highlightGeneratorVersion: GENERATOR_VERSION } : {}),
      ...extra,
    })
    .where(eq(teamsTable.id, teamId));
}

/**
 * Count lowlight moments (missed shots + turnovers) for a game.
 */
export async function countLowlightMoments(gameId: number): Promise<number> {
  const events = await db.query.gameEventsTable.findMany({
    where: eq(gameEventsTable.gameId, gameId),
  });
  return events.filter((e) => isTrueLowlight(e, events)).length;
}

/**
 * Count qualifying moments for a game without generating anything.
 */
export async function countEligibleMoments(gameId: number): Promise<number> {
  const events = await db.query.gameEventsTable.findMany({
    where: eq(gameEventsTable.gameId, gameId),
  });
  return events.filter((e) => e.delta > 0 && HIGHLIGHT_FIELDS.has(e.statField)).length;
}

/**
 * True when the event's timestamp maps to a position inside the recorded
 * footage. Mirrors the mapping used by buildSegments (offset + halftime gap).
 */
function isTimestampOnFilm(
  ts: number,
  game: {
    videoDurationMs: number | null;
    videoOffsetMs: number | null;
    videoHalf2StartMs: number | null;
    videoHalftimeGapMs: number | null;
  },
): boolean {
  const gapAdj =
    game.videoHalf2StartMs != null &&
    game.videoHalftimeGapMs != null &&
    ts >= game.videoHalf2StartMs
      ? game.videoHalftimeGapMs
      : 0;
  const adjustedMs = ts - (game.videoOffsetMs ?? 0) - gapAdj;
  const durationMs = game.videoDurationMs ?? 0;
  return adjustedMs >= 0 && adjustedMs < durationMs + END_EVENT_TOLERANCE_MS;
}

/**
 * Eligible-vs-on-film coverage for a game's highlight moments.
 * onFilmMoments is null when the video's true duration is unknown.
 */
export async function getHighlightCoverage(game: {
  id: number;
  ownerId: number | null;
  videoDurationMs: number | null;
  videoOffsetMs: number | null;
  videoHalf2StartMs: number | null;
  videoHalftimeGapMs: number | null;
} & RecordingGame) {
  const events = await db.query.gameEventsTable.findMany({
    where: eq(gameEventsTable.gameId, game.id),
  });
  const dailyTimeline = await usesDailyFilmTimeline(game.id, game.ownerId, game.videoObjectPath);
  const timelineEvents = eventsForFilmTimeline(events, dailyTimeline);
  const eligible = timelineEvents.filter((e) => e.delta > 0 && HIGHLIGHT_FIELDS.has(e.statField));
  const onFilmMoments =
    hasContinuousPacketEvidence(game) && game.videoDurationMs != null && game.videoDurationMs > 0
      ? eligible.filter((e) => isTimestampOnFilm(e.videoTimestampMs ?? 0, game)).length
      : null;
  return { eligibleMoments: eligible.length, onFilmMoments, ...assessRecordingEvents(game, timelineEvents) };
}

/**
 * Eligible-vs-on-film coverage for a game's lowlight moments.
 */
export async function getLowlightCoverage(game: {
  id: number;
  ownerId: number | null;
  videoDurationMs: number | null;
  videoOffsetMs: number | null;
  videoHalf2StartMs: number | null;
  videoHalftimeGapMs: number | null;
} & RecordingGame) {
  const events = await db.query.gameEventsTable.findMany({
    where: eq(gameEventsTable.gameId, game.id),
  });
  const dailyTimeline = await usesDailyFilmTimeline(game.id, game.ownerId, game.videoObjectPath);
  const timelineEvents = eventsForFilmTimeline(events, dailyTimeline);
  const eligibleRaw = events.filter((e) => isTrueLowlight(e, events));
  const eligibleIds = new Set(eligibleRaw.map(e => e.id));
  const eligible = timelineEvents.filter(e => eligibleIds.has(e.id));
  const onFilmMoments =
    hasContinuousPacketEvidence(game) && game.videoDurationMs != null && game.videoDurationMs > 0
      ? eligible.filter((e) => isTimestampOnFilm(e.videoTimestampMs ?? 0, game)).length
      : null;
  return { eligibleMoments: eligible.length, onFilmMoments, ...assessRecordingEvents(game, timelineEvents) };
}

/**
 * Count qualifying moments across every video-having game on a team.
 */
export async function countEligibleMomentsForTeam(teamId: number): Promise<number> {
  const games = await db.query.gamesTable.findMany({
    where: eq(gamesTable.teamId, teamId),
  });
  const videoGameIds = games.filter((g) => g.videoObjectPath).map((g) => g.id);
  if (videoGameIds.length === 0) return 0;
  const events = await db.query.gameEventsTable.findMany({
    where: inArray(gameEventsTable.gameId, videoGameIds),
  });
  return events.filter((e) => e.delta > 0 && HIGHLIGHT_FIELDS.has(e.statField)).length;
}

export function buildSegments(
  eligible: { videoTimestampMs: number; playerId: number; statField: string }[],
  duration: number,
  nameById: Map<number, string>,
  offsetMs: number = 0,
  half2StartMs?: number,
  halftimeGapMs?: number,
): Segment[] {
  const segments: Segment[] = [];
  // Callers usually load events by video timestamp, but keep this pure helper
  // deterministic for callers that provide events in a different order.
  const orderedEvents = [...eligible].sort((a, b) => a.videoTimestampMs - b.videoTimestampMs);
  for (const e of orderedEvents) {
    const ts = e.videoTimestampMs;
    // For two-half recordings, the stitched video has the halftime gap removed
    // by the repair step.  Event timestamps for the second half still contain
    // the original game-clock values (including the gap), so we subtract the
    // gap here to convert them to video-file positions.
    const gapAdj =
      half2StartMs != null && halftimeGapMs != null && ts >= half2StartMs
        ? halftimeGapMs
        : 0;
    const adjustedMs = ts - offsetMs - gapAdj;
    // Skip events that predate the video (before the recording started).
    if (adjustedMs < 0) continue;
    const rawTimeSec = adjustedMs / 1000;
    // Skip events beyond the video's duration — the recording ended before
    // this play happened. Keep only the narrow native-finalization boundary:
    // a tag within two seconds of the probed end belongs to the last playable
    // frame, but a genuinely later stat must not become a false highlight.
    if (rawTimeSec <= 0) continue;
    if (rawTimeSec >= duration + END_EVENT_TOLERANCE_MS / 1000) continue;
    const t = rawTimeSec >= duration
      ? Math.max(0.001, duration - END_EVENT_INSET_MS / 1000)
      : rawTimeSec;
    const freeThrow = e.statField === "ftMade" || e.statField === "ftAttempted";
    const end = Math.min(duration, t + (freeThrow ? FREE_THROW_POST_SECONDS : POST_SECONDS));
    const last = segments[segments.length - 1];
    const lastIsFreeThrow = last?.moments.every(m => /FT Made|FT Miss|Free Throw/i.test(m.caption));
    let start = Math.max(0, t - (freeThrow ? FREE_THROW_PRE_SECONDS : PRE_SECONDS));
    if (freeThrow && last && !lastIsFreeThrow) {
      // Don't replay the basket or rebound that was tapped just before.
      const previousTap = last.moments[last.moments.length - 1].timeSec;
      start = Math.max(0, Math.min(t - FREE_THROW_MIN_PRE_SECONDS, Math.max(start, previousTap)));
    }
    if (end - start < 0.5) continue;
    const label = STAT_LABELS[e.statField] ?? e.statField;
    const name = nameById.get(e.playerId) ?? "Player";
    const moment: Moment = { timeSec: t, caption: `${name} \u2014 ${label}` };
    // Keep FT windows separate from normal plays. A free throw can overlap
    // the made basket's normal window in an and-one; preserve its own short
    // clip rather than absorbing it into (or clipping it against) the basket.
    // Only consecutive FT clips trim overlap so repeated lead-in is removed.
    if (freeThrow || lastIsFreeThrow) {
      const previousIsFreeThrow = Boolean(lastIsFreeThrow);
      const nextStart = freeThrow && previousIsFreeThrow && last && start < last.end
        ? last.end
        : start;
      if (end - nextStart >= 0.5) segments.push({ start: nextStart, end, moments: [moment] });
      else if (previousIsFreeThrow && last) last.moments.push(moment);
      continue;
    }
    if (last && start <= last.end) {
      const mergedLen = Math.max(last.end, end) - last.start;
      if (mergedLen <= MAX_SEGMENT_SEC) {
        last.end = Math.max(last.end, end);
        last.moments.push(moment);
      } else if (end - last.end >= 0.5) {
        // Merging would exceed the cap — start a new segment contiguously at
        // the previous segment's end so no footage is duplicated or lost.
        segments.push({ start: last.end, end, moments: [moment] });
      } else {
        // Degenerate: the new moment barely extends past the capped segment
        // (e.g. clamped at video end) — attach the caption without extending.
        last.moments.push(moment);
      }
    } else {
      segments.push({ start, end, moments: [moment] });
    }
  }
  return segments;
}

/**
 * Renders one game's qualifying segments (source video already downloaded to
 * `srcPath`) into a list of captioned MPEG-TS chunks under `tmpDir`, prefixed
 * with `prefix` so multiple games can render into the same tmp dir without
 * filename collisions. Returns the list of chunk paths in playback order.
 */
async function canJumpInRemoteFilm(url: string, signal?: AbortSignal): Promise<boolean> {
  try {
    const res = await fetch(url, { headers: { Range: "bytes=0-65535" }, signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]) });
    return res.ok && hasMp4Index(Buffer.from(await res.arrayBuffer()));
  } catch (err) {
    if (signal?.aborted) throw new HighlightError("Cancelled");
    logger.warn({ err }, "Could not check the film for an index; reading it from the start");
    return false;
  }
}

export async function renderGameSegments(
  srcPath: string | null,
  tmpDir: string,
  prefix: string,
  eligible: { videoTimestampMs: number; playerId: number; statField: string }[],
  nameById: Map<number, string>,
  offsetMs: number = 0,
  half2StartMs?: number,
  halftimeGapMs?: number,
  knownDurationMs?: number,
  // Chunk-based extraction: instead of one full local proxy/source file,
  // segments are rendered directly from individual GCS proxy chunks that are
  // downloaded on demand and deleted as soon as the walk moves past them.
  // Peak tmpfs usage stays at ~2 chunks (~550 MB) no matter how long the
  // game is — the full-proxy concat needed ~2.8 GB and was OOM-killed.
  chunkedSrc?: { chunkObjectPaths: string[]; signal?: AbortSignal },
  onClipComplete?: (completed: number, total: number) => Promise<void>,
  signal?: AbortSignal,
  logoFile: string = LOGO_FILE,
  quality: ReelQuality = STANDARD_REEL,
): Promise<{ segPaths: string[]; hasAudio: boolean }> {
  const chunked = chunkedSrc != null && chunkedSrc.chunkObjectPaths.length > 0;
  if (!chunked && srcPath == null) {
    throw new HighlightError("No video source available for rendering");
  }
  if (chunked && (knownDurationMs == null || knownDurationMs <= 0)) {
    throw new HighlightError("Chunk-based extraction requires a known video duration");
  }

  // --- Chunk manager (chunked mode only) -----------------------------------
  // Chunks are acquired from the module-level shared cache so concurrent
  // highlight and lowlight jobs download each proxy chunk only once.
  const chunkObjectPaths = chunkedSrc?.chunkObjectPaths ?? [];
  const chunkDurs = new Map<number, number>();
  const numProxyChunks = chunkObjectPaths.length;
  // Track which indices THIS job has acquired refs for (for cleanup in finally).
  const acquiredChunks = new Set<number>();
  const ensureChunk = async (i: number): Promise<string> => {
    if (chunkedSrc!.signal?.aborted) throw new HighlightError("Generation cancelled");
    const localPath = await _acquireSharedChunk(chunkObjectPaths[i]);
    acquiredChunks.add(i);
    return localPath;
  };
  const chunkDuration = async (i: number): Promise<number> => {
    let d = chunkDurs.get(i);
    if (d == null) {
      const local = await ensureChunk(i);
      const s = await ffprobe([
        "-v", "error",
        "-show_entries", "format=duration",
        "-of", "default=nw=1:nk=1",
        local,
      ]);
      d = parseFloat(s);
      if (!Number.isFinite(d) || d <= 0) {
        throw new HighlightError(`Could not read proxy chunk ${i} duration`);
      }
      chunkDurs.set(i, d);
    }
    return d;
  };
  const dropChunk = async (i: number): Promise<void> => {
    if (acquiredChunks.has(i)) {
      acquiredChunks.delete(i);
      await _releaseSharedChunk(chunkObjectPaths[i]);
    }
  };
  // --------------------------------------------------------------------------

  // Duration detection strategy — designed to be safe for large files (3+ GB).
  //
  // IMPORTANT: never set -probesize or -analyzeduration to 2147483647 (2 GB).
  // That value is not a "read everything" flag — it is a literal buffer-size
  // allocation.  On a container that already holds a 3 GB source file, asking
  // ffprobe to allocate another 2 GB causes an immediate OOM kill.
  //
  // Strategy (each step is tried only if the previous one fails):
  //   1. Fast header probe (10 MB) — works for MP4/fMP4 with moov at front.
  //   2. Deeper stream probe (150 MB) — works for most TS / WebM with index.
  //   3. Bitrate estimate — compute duration = size / (bit_rate / 8).
  //      Accurate to ±5% for CBR content; good enough for timestamp mapping.
  //   4. If all else fails, fall back to the old MKV remux ONLY for small
  //      files (< 600 MB) where a second copy won't blow out disk quota.
  //
  // The old MKV remux for large files is deliberately removed — it would write
  // a second copy equal in size to the source, filling the container disk.
  let activeSrcPath = srcPath ?? "";
  // Chunked mode: proxy chunks are always 720p landscape H264+AAC — per-file
  // probes are skipped with hardcoded settings below.  activeSrcPath is only
  // used by the non-chunked code paths and the gated probe calls further down.
  const isUrl =
    !chunked &&
    srcPath != null &&
    (srcPath.startsWith("http://") || srcPath.startsWith("https://"));

  let duration = NaN;
  if (knownDurationMs != null && knownDurationMs > 0) {
    // Authoritative duration probed from the stored file (WebM tail cluster
    // scan / MP4 header) at upload time. More reliable than any ffprobe
    // cascade — live-recorded WebM has no duration header at all.
    duration = knownDurationMs / 1000;
    logger.info({ prefix, duration, source: "stored-probe" },
      "Using stored video duration");
  } else if (isUrl) {
    // Remote sources (GCS signed URLs) are typically live-recorded WebM or
    // fMP4 with NO duration header and NO seek index — every duration probe
    // returns N/A, and bitrate estimates are wildly wrong for VBR content.
    // Duration is only used to clamp segment windows, so derive a
    // pseudo-duration from the last tagged moment instead. Segments that
    // extend past the true end-of-file simply come out shorter (or empty)
    // in the stream-copy extraction pass below and are dropped there.
    const maxEventSec = eligible.length > 0
      ? Math.max(...eligible.map((e) => (e.videoTimestampMs - offsetMs) / 1000))
      : 0;
    duration = Math.max(1, maxEventSec + POST_SECONDS + 60);
    logger.info({ prefix, duration, source: "event-derived" },
      "Using event-derived pseudo-duration for remote source");
  } else {
    const durationStr = await ffprobe([
      "-v", "error",
      "-analyzeduration", "10000000",
      "-probesize", "10000000",
      "-show_entries", "format=duration",
      "-of", "default=nw=1:nk=1",
      activeSrcPath,
    ]);
    duration = parseFloat(durationStr);
  }

  if (!Number.isFinite(duration) || duration <= 0) {
    const streamDurStr = await ffprobe([
      "-v", "error",
      "-analyzeduration", "150000000",
      "-probesize", "150000000",
      "-select_streams", "v:0",
      "-show_entries", "stream=duration",
      "-of", "default=nw=1:nk=1",
      activeSrcPath,
    ]);
    duration = parseFloat(streamDurStr);
  }

  if (!Number.isFinite(duration) || duration <= 0) {
    // Probe 3: larger probesize — reads up to 500 MB from the file.
    // Safe even for 3 GB sources (500 MB << typical container RAM headroom).
    const deepDurStr = await ffprobe([
      "-v", "error",
      "-analyzeduration", "500000000",
      "-probesize", "500000000",
      "-show_entries", "format=duration",
      "-of", "default=nw=1:nk=1",
      activeSrcPath,
    ]).catch(() => "");
    duration = parseFloat(deepDurStr);
  }

  if (!Number.isFinite(duration) || duration <= 0) {
    // Probe 4: attempt same 500 MB scan on the video stream directly.
    const deepStreamDurStr = await ffprobe([
      "-v", "error",
      "-analyzeduration", "500000000",
      "-probesize", "500000000",
      "-select_streams", "v:0",
      "-show_entries", "stream=duration",
      "-of", "default=nw=1:nk=1",
      activeSrcPath,
    ]).catch(() => "");
    duration = parseFloat(deepStreamDurStr);
  }

  if (!Number.isFinite(duration) || duration <= 0) {
    // Probe 5: empirical bitrate estimate.
    // Read the first 90 seconds worth of video packets, measure
    // (totalBytes / elapsed) to get bytes/sec, then scale to file size.
    // This works for VBR streams where the container header has no bit_rate.
    const packetRaw = await ffprobe([
      "-v", "error",
      "-select_streams", "v:0",
      "-show_entries", "packet=pts_time,size",
      "-of", "csv=p=0",
      "-read_intervals", "%+90",
      activeSrcPath,
    ]).catch(() => "");
    const packets = packetRaw.trim().split("\n")
      .map((l) => { const [t, s] = l.split(","); return { t: parseFloat(t), s: Number(s) }; })
      .filter((p) => Number.isFinite(p.t) && p.t >= 0 && p.s > 0);
    if (packets.length > 5) {
      const lastPts = packets[packets.length - 1].t;
      const totalBytes = packets.reduce((acc, p) => acc + p.s, 0);
      if (lastPts > 0 && totalBytes > 0) {
        const empiricalBps = totalBytes / lastPts; // bytes per second
        const srcStatSize = await fs.stat(activeSrcPath).then((s) => s.size).catch(() => 0);
        if (srcStatSize > 0) {
          duration = srcStatSize / empiricalBps;
          logger.info({ prefix, duration, source: "empirical-bitrate", packets: packets.length },
            "Duration estimated from empirical packet bitrate");
        }
      }
    }
  }

  if (!Number.isFinite(duration) || duration <= 0) {
    // Last resort: MKV remux (builds a seek index + duration header).
    // Only safe for small files — remuxing a large file writes a second copy
    // equal in size to the source and will fill the container disk quota.
    // Not applicable for remote URLs — bail out early with a clear error.
    if (isUrl) {
      throw new HighlightError(
        "Could not determine the video duration from the source stream. " +
        "The recording may be in an unsupported format.",
      );
    }
    const srcStatSize = await fs.stat(activeSrcPath).then((s) => s.size).catch(() => 0);
    const srcMB = srcStatSize / 1024 / 1024;
    if (srcMB > 600) {
      throw new HighlightError(
        "Could not read the video duration. The file may be in an unsupported format. " +
        "Try re-recording the game, or contact support."
      );
    }
    const remuxPath = path.join(tmpDir, `${prefix}_remux.mkv`);
    await run("ffmpeg", [
      "-y",
      "-analyzeduration", "150000000",
      "-probesize", "150000000",
      "-i", activeSrcPath,
      "-c", "copy",
      remuxPath,
    ]);
    const remuxDurStr = await ffprobe([
      "-v", "error",
      "-show_entries", "format=duration",
      "-of", "default=nw=1:nk=1",
      remuxPath,
    ]);
    duration = parseFloat(remuxDurStr);
    activeSrcPath = remuxPath;
  }

  if (!Number.isFinite(duration) || duration <= 0) {
    throw new HighlightError("Could not read the video duration");
  }

  // Proxy chunks are always 720p landscape H264+AAC (the proxy encode pass
  // normalises dimensions and strips rotation tags), so all three probes are
  // skipped for chunked mode and the known settings are hardcoded.
  let rawWidth  = 1280;
  let rawHeight = 720;
  if (!chunked) {
    const dims = await ffprobe([
      "-v", "error",
      "-select_streams", "v:0",
      "-show_entries", "stream=width,height",
      "-of", "csv=s=x:p=0",
      activeSrcPath,
    ]);
    rawWidth  = parseInt(dims.split("x")[0] ?? "1280", 10) || 1280;
    rawHeight = parseInt(dims.split("x")[1] ?? "720",  10) || 720;
  }

  // Some iOS versions incorrectly stamp a `rotate` tag onto canvas-recorded
  // streams.  ffmpeg re-encodes with the raw pixels and ignores the tag by
  // default, so we detect it here and apply a transpose filter to physically
  // rotate the pixels before encoding — giving the highlight reel the correct
  // orientation instead of sideways/stretched output.
  // Proxy chunks: no rotation tag (proxy pass already normalised orientation).
  let displayWidth  = rawWidth;
  let displayHeight = rawHeight;
  let transposeFilter: string | null = null;
  if (!chunked) {
    const rotateMeta = await ffprobe([
      "-v", "error",
      "-select_streams", "v:0",
      "-show_entries", "stream_tags=rotate",
      "-of", "default=nw=1:nk=1",
      activeSrcPath,
    ]).catch(() => "0");
    const rotationDeg = parseInt(rotateMeta.trim() || "0", 10) || 0;
    if (rotationDeg === 90) {
      transposeFilter = "transpose=1";           // 90° CW
      [displayWidth, displayHeight] = [rawHeight, rawWidth];
    } else if (rotationDeg === 270 || rotationDeg === -90) {
      transposeFilter = "transpose=2";           // 90° CCW
      [displayWidth, displayHeight] = [rawHeight, rawWidth];
    } else if (rotationDeg === 180) {
      transposeFilter = "transpose=1,transpose=1"; // 180°
    }
  }

  const height = displayHeight;

  // Proxy chunks always include an AAC audio stream (the proxy pass adds one
  // even for silent sources).  Non-chunked sources probe the actual file.
  let hasAudio: boolean;
  if (chunked) {
    hasAudio = true;
  } else {
    const audioStreams = await ffprobe([
      "-v", "error",
      "-select_streams", "a",
      "-show_entries", "stream=index",
      "-of", "csv=p=0",
      activeSrcPath,
    ]);
    hasAudio = audioStreams.length > 0;
  }

  let segments = buildSegments(eligible, duration, nameById, offsetMs, half2StartMs, halftimeGapMs);
  await onClipComplete?.(0, segments.length);
  if (segments.length === 0) return { segPaths: [], hasAudio };

  // Chunked mode: pre-compute which chunk indices contain ≥1 segment using
  // nominal PROXY_CHUNK_DURATION_SEC boundaries.  Chunks outside this set are
  // skipped (never downloaded) during the walk below.  Actual chunk edges may
  // differ from nominal by ≤ the keyframe interval (~1–2 s for the veryfast
  // preset), introducing a small localSeek drift per skipped chunk —
  // negligible for the current PRE_SECONDS window.
  const neededChunks = new Set<number>();
  if (chunked) {
    for (const seg of segments) {
      // Include the chunk that holds the lead-in (seg.start may be in the
      // previous chunk when the PRE_SECONDS window crosses a chunk boundary).
      const ciStart = Math.max(0, Math.floor(seg.start / PROXY_CHUNK_DURATION_SEC));
      // +1 margin so a segment whose end lands near a boundary also covers
      // the next chunk (boundary-spanning case handled by concat-demuxer).
      const ciEnd = Math.min(
        numProxyChunks - 1,
        Math.floor((seg.end + 1) / PROXY_CHUNK_DURATION_SEC),
      );
      for (let ci = ciStart; ci <= ciEnd; ci++) neededChunks.add(ci);
    }
    logger.info(
      { prefix, neededChunks: [...neededChunks].sort((a, b) => a - b), total: numProxyChunks },
      "Chunk walk: skipping empty chunks",
    );
  }

  // ---------------------------------------------------------------------------
  // Parallel chunk pre-download (chunked mode only).
  //
  // Downloading proxy chunks one-at-a-time in the linear render walk is the
  // dominant bottleneck for existing proxies: each 250 MB chunk takes 30-60 s
  // from GCS, so 3 needed chunks = 90-180 s sequentially vs. ~30-60 s when
  // all three download concurrently.  We pre-download all needed chunks in
  // parallel here, before the render walk starts, so every ensureChunk() call
  // inside the walk returns immediately from the shared-chunk cache.
  //
  // Memory bound: limit parallel preload to 4 chunks (≈ 1 GB peak tmpfs on
  // the RAM-backed /tmp).  Games with > 4 needed chunks fall back to the
  // sequential walk which keeps ≤ 2 chunks resident at a time.
  //
  // Ref-counting: each _acquireSharedChunk call increments the shared ref.
  // We track these preload refs separately (preloadedRefs) so the finally
  // block can release them alongside the per-render refs already in
  // acquiredChunks.  A chunk acquired for both preload and render has refs=2
  // and is deleted only after both are released — no early eviction.
  // ---------------------------------------------------------------------------
  const MAX_PARALLEL_PRELOAD = 6;
  const preloadedRefs: number[] = []; // chunk indices with an extra preload ref
  if (chunked && neededChunks.size > 0 && neededChunks.size <= MAX_PARALLEL_PRELOAD) {
    const sorted = [...neededChunks].sort((a, b) => a - b);
    logger.info(
      { prefix, chunks: sorted },
      "Chunk walk: pre-downloading needed chunks in parallel",
    );
    try {
      await Promise.all(
        sorted.map(async (ci) => {
          if (chunkedSrc!.signal?.aborted) throw new HighlightError("Generation cancelled");
          await _acquireSharedChunk(chunkObjectPaths[ci]);
          preloadedRefs.push(ci);
        }),
      );
      logger.info({ prefix }, "Chunk walk: parallel pre-download complete");
    } catch (preloadErr) {
      // One or more downloads failed or was cancelled.  Release every ref that
      // WAS successfully acquired before the failure so no tmpfs files leak.
      // preloadedRefs is populated atomically (push after await), so it contains
      // exactly the chunks that completed before the first rejection.
      // The chunked-walk finally block sees an empty preloadedRefs and skips
      // the double-release pass — clearing the array prevents that.
      for (const ci of preloadedRefs) {
        await _releaseSharedChunk(chunkObjectPaths[ci]);
      }
      preloadedRefs.length = 0;
      throw preloadErr;
    }
  }

  // An MP4 with an index can jump straight to a clip over HTTP, so each clip is
  // encoded from the few seconds it needs instead of reading gigabytes first.
  const jumps = isUrl && await canJumpInRemoteFilm(activeSrcPath, signal);
  if (jumps) logger.info({ prefix, windows: segments.length }, "Clips are cut straight from the indexed film");

  // Phase A (other remote sources): single-pass stream-copy extraction.
  // A cueless live-recorded WebM cannot be seeked over HTTP — every -ss
  // triggers a linear scan from byte 0, so per-clip remote seeking would be
  // O(clips × filesize). Instead, ONE ffmpeg invocation reads the source
  // linearly at network speed (no decode) and stream-copies every clip
  // window into a small local file. MediaRecorder keyframes are ~2s apart,
  // so a fixed pre-pad guarantees a keyframe lands before the clip start;
  // the precise cut happens in the local re-encode below (renderOne).
  let segInputs: { path: string; seek: number; concatInput?: boolean }[] | null = null;
  if (isUrl && !jumps) {
    const COPY_PAD_SECONDS = 6;
    const copyArgs: string[] = [
      "-y", "-v", "error",
      "-rw_timeout", "30000000",
      "-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "10",
      "-i", activeSrcPath,
    ];
    const wins = segments.map((seg, i) => {
      const winStart = Math.max(0, seg.start - COPY_PAD_SECONDS);
      const winPath = path.join(tmpDir, `win_${prefix}_${i}.mkv`);
      copyArgs.push(
        "-map", "0",
        "-c", "copy",
        "-ss", winStart.toFixed(3),
        "-to", (seg.end + 0.5).toFixed(3),
        "-avoid_negative_ts", "make_zero",
        winPath,
      );
      return { path: winPath, seek: seg.start - winStart };
    });
    logger.info({ prefix, windows: wins.length },
      "Starting single-pass stream-copy extraction from remote source");
    const copyStart = Date.now();
    await runFfmpegQueued(copyArgs, 30 * 60 * 1000, signal, { niceLevel: 0 });
    logger.info({ prefix, ms: Date.now() - copyStart },
      "Stream-copy extraction complete");

    // Drop segments whose window landed past the true end of the recording —
    // the pseudo-duration is event-derived and may exceed the actual video.
    const keptSegments: Segment[] = [];
    const keptInputs: { path: string; seek: number; concatInput?: boolean }[] = [];
    for (let i = 0; i < segments.length; i++) {
      const size = await fs.stat(wins[i].path).then((s) => s.size).catch(() => 0);
      if (size > 20_000) {
        keptSegments.push(segments[i]);
        keptInputs.push(wins[i]);
      } else {
        logger.warn({ prefix, i, size },
          "Dropping segment window past end of source video");
      }
    }
    segments = keptSegments;
    segInputs = keptInputs;
    if (segments.length === 0) return { segPaths: [], hasAudio };
  }

  // Base caption sizing on OUTPUT dimensions, not source (source may be 4K+).
  const pictureHeight = reelPictureHeight(quality, displayWidth, displayHeight);
  const fontSize = Math.max(12, Math.round(pictureHeight / 20));
  const boxBorder = Math.round(fontSize / 2);
  const margin = Math.round(fontSize * 1.2);
  // Logo watermark size: ~5% of output height, with a small margin.
  const wmLogoHeight = Math.max(24, Math.round(pictureHeight * 0.05));
  const wmLogoMargin = Math.max(8, Math.round(pictureHeight * 0.018));

  // Run one clip encode at a time. Running parallel ffmpeg processes in
  // production causes OOM kills because the container has limited memory and
  // two jobs (highlight + lowlight) are often running simultaneously.
  const RENDER_CONCURRENCY = 1;

  const renderOne = async (
    seg: Segment,
    i: number,
    // Chunked mode passes the local chunk file (or a concat list spanning two
    // chunks) with a seek RELATIVE to that input's own timeline.
    inputOverride?: { path: string; seek: number; concatInput?: boolean },
  ): Promise<string> => {
    const segDur = quality.encodeOnce ? wholeFrames(seg.end - seg.start) : seg.end - seg.start;

    const drawFilters = seg.moments.map((m, j) => {
      const local = m.timeSec - seg.start;
      const showStart = Math.max(0, local - CAPTION_HALF_SECONDS).toFixed(2);
      const showEnd = Math.min(segDur, local + CAPTION_HALF_SECONDS).toFixed(2);
      const capFile = path.join(tmpDir, `cap_${prefix}_${i}_${j}.txt`);
      return { capFile, text: m.caption, showStart, showEnd };
    });

    await Promise.all(
      drawFilters.map((d) => fs.writeFile(d.capFile, d.text, "utf8")),
    );

    const filterParts: string[] = [];
    if (transposeFilter) filterParts.push(transposeFilter);
    // Same orientation-aware logic as the proxy encoder: portrait proxy chunks
    // (iw < ih) target 720×1280, landscape chunks target 1280×720.
    filterParts.push(quality.encodeOnce ? sharpScaleFilter(sharpReelSize(quality, displayWidth, displayHeight)) :
      `scale='if(gte(iw,ih),${OUTPUT_WIDTH},${OUTPUT_HEIGHT})':'if(gte(iw,ih),${OUTPUT_HEIGHT},${OUTPUT_WIDTH})':force_original_aspect_ratio=decrease:flags=fast_bilinear,` +
        `scale=trunc(iw/2)*2:trunc(ih/2)*2`,
    );
    for (const d of drawFilters) {
      filterParts.push(
        [
          `drawtext=fontfile=${FONT_FILE}`,
          `textfile=${d.capFile}`,
          `fontcolor=white`,
          `fontsize=${fontSize}`,
          `box=1`,
          `boxcolor=black@0.55`,
          `boxborderw=${boxBorder}`,
          `x=(w-text_w)/2`,
          `y=h-text_h-${margin}`,
          `enable='between(t,${d.showStart},${d.showEnd})'`,
        ].join(":"),
      );
    }
    const mainFilters = filterParts.join(",");
    // Build filter_complex.
    // Music is intentionally NOT mixed into individual segments.  Doing so
    // causes the music track to reset to the beginning for every clip after
    // concatenation, producing an audible pop/restart at every clip boundary.
    // Instead, segments carry only the source audio (or are audio-free when
    // the source has no audio), and music is mixed in a single combined
    // concat+music pass inside concatSegments() after all segments are ready.
    const fcParts = [
      `[0:v]${mainFilters}[main]`,
      `[1:v]scale=-1:${wmLogoHeight},format=rgba,colorchannelmixer=aa=0.65[logo]`,
      `[main][logo]overlay=W-w-${wmLogoMargin}:${wmLogoMargin}:shortest=1[out]`,
    ];
    const filterComplex = fcParts.join(";");

    const segPath = path.join(tmpDir, `seg_${prefix}_${i}.${quality.encodeOnce ? "mov" : "ts"}`);
    // When Phase A ran, encode from the small local intermediate (seek is
    // relative to the window start); otherwise seek directly in the source.
    const input =
      inputOverride ?? (segInputs ? segInputs[i] : { path: activeSrcPath, seek: seg.start });
    const args = [
      "-y",
      // Concat demuxer must be declared before -i; -ss then seeks across the
      // virtual concatenated timeline (chunks have reset timestamps).
      ...(input.concatInput ? ["-f", "concat", "-safe", "0"] : []),
      ...(jumps ? ["-rw_timeout", "30000000", "-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "10"] : []),
      "-ss", input.seek.toFixed(3),
      "-i", input.path,
      "-loop", "1", "-i", logoFile,
      "-t", segDur.toFixed(3),
      "-filter_complex", filterComplex,
      "-map", "[out]",
      ...(quality.encodeOnce ? sharpClipVideoArgs(quality) : [
        "-r", "30",
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-profile:v", "main",
        "-pix_fmt", "yuv420p",
        "-vsync", "cfr",
        "-b:v", "4500k",
        "-maxrate", "6000k",
        "-bufsize", "12000k",
      ]),
    ];
    if (quality.encodeOnce) {
      args.push(...sharpClipAudioArgs(hasAudio));
    } else if (hasAudio) {
      args.push("-map", "0:a?", "-c:a", "aac", "-ar", "44100", "-b:a", "128k", "-ac", "2");
    } else {
      args.push("-an");
    }
    if (quality.encodeOnce) {
      args.push("-f", "mov", segPath);
    } else {
      args.push("-reset_timestamps", "1");
      args.push("-f", "mpegts", segPath);
    }

    // A busy stretch can be one clip of up to MAX_SEGMENT_SEC, so allow for a slow server.
    await (jumps ? runFfmpegQueued(args, 30 * 60 * 1000, signal) : runFfmpegQueued(args));
    // Sharper clips are bigger and /tmp is memory, so let each cut-out go once it is used.
    if (quality.encodeOnce && !inputOverride && segInputs) await fs.unlink(segInputs[i].path).catch(() => {});
    return segPath;
  };

  const segPaths: string[] = [];

  if (chunked) {
    // Single-pass walk over the proxy chunks. Segments come out of
    // buildSegments sorted by start time, so one linear pass suffices: each
    // chunk is downloaded on demand and deleted as soon as the walk moves
    // past it — at most 2 chunks (~550 MB) are ever resident in tmpfs.
    //
    // A segment is capped at MAX_SEGMENT_SEC (300 s) < chunk duration
    // (360 s), so it spans AT MOST two adjacent chunks; boundary-spanning
    // segments are rendered from a 2-entry concat-demuxer list.
    try {
      // Walk proxy chunks sequentially.  Chunks absent from neededChunks are
      // skipped without downloading — chunkStart advances by the nominal
      // PROXY_CHUNK_DURATION_SEC so we avoid a costly ffprobe just to measure
      // an empty chunk.  For the last NEEDED chunk, duration is derived from
      // the stored knownDurationMs to skip that ffprobe too.
      let chunkStart = 0; // absolute start time of chunk ci in the proxy timeline
      let segIdx = 0;
      for (let ci = 0; ci < numProxyChunks && segIdx < segments.length; ci++) {
        const isLastChunk = ci === numProxyChunks - 1;

        if (!neededChunks.has(ci)) {
          // No moments in this chunk — skip the download and advance using the
          // nominal chunk duration.  Drift vs. actual edges: ≤ keyframe interval
          // (~1–2 s) per skipped chunk, which is acceptable for PRE=12 s clips.
          chunkStart += PROXY_CHUNK_DURATION_SEC;
          continue;
        }

        // Use nominal chunk duration for all non-last chunks — this avoids
        // a `chunkDuration(ci)` call which would download the chunk AND run
        // an ffprobe just to get the duration.  Proxy chunks are encoded at
        // PROXY_CHUNK_DURATION_SEC intervals; actual edges may differ by
        // ≤ keyframe interval (~1–2 s), introducing a small localSeek drift
        // that is negligible for the current PRE_SECONDS window.
        // For the last chunk, derive from stored total (exact — no probe).
        const chunkDur = isLastChunk
          ? Math.max(0, knownDurationMs! / 1000 - chunkStart)
          : PROXY_CHUNK_DURATION_SEC;
        const chunkEnd = chunkStart + chunkDur;

        while (segIdx < segments.length && segments[segIdx].start < chunkEnd) {
          const seg = segments[segIdx];
          // seg.start may fall in the previous chunk when the PRE_SECONDS
          // lead-in window crosses a chunk boundary (e.g. the moment is near
          // the start of this chunk).  In that case localSeek would clamp to 0
          // and the clip would be missing its lead-in footage.  Detect this and
          // use the concat-demuxer path with the previous chunk prepended so the
          // full lead-in is present.
          const leadInInPrevChunk = seg.start < chunkStart && ci > 0;
          const localSeek = leadInInPrevChunk
            ? seg.start - (chunkStart - PROXY_CHUNK_DURATION_SEC) // seek into prev chunk
            : Math.max(0, seg.start - chunkStart);

          const spansNextChunk = seg.end > chunkEnd + 0.001 && !isLastChunk;

          // Diagnostic: log exact timing so we can verify lead-in footage is
          // correctly included for every segment (visible in prod logs).
          logger.info(
            {
              prefix, segIdx, ci,
              chunkStart: chunkStart.toFixed(1),
              segStart: seg.start.toFixed(3),
              segEnd: seg.end.toFixed(3),
              localSeek: localSeek.toFixed(3),
              leadInInPrevChunk,
              spansNextChunk,
              momentsSec: seg.moments.map((m) => m.timeSec.toFixed(3)),
            },
            "Chunk walk: rendering segment",
          );

          if (leadInInPrevChunk && !spansNextChunk) {
            // Lead-in is in chunk ci-1, body/end is fully in chunk ci.
            const prevLocal = await ensureChunk(ci - 1);
            const thisLocal = await ensureChunk(ci);
            const listPath = path.join(tmpDir, `xchunk_${prefix}_${segIdx}.txt`);
            await fs.writeFile(
              listPath, `file '${prevLocal}'\nfile '${thisLocal}'\n`, "utf8",
            );
            try {
              segPaths.push(
                await renderOne(seg, segIdx, { path: listPath, seek: localSeek, concatInput: true }),
              );
            } finally {
              await fs.unlink(listPath).catch(() => {});
            }
          } else if (leadInInPrevChunk && spansNextChunk) {
            // Rare: lead-in in ci-1, end in ci+1 — three-chunk span.
            // Use prev+this for seek; ffmpeg will stop reading at seg.end which
            // may be slightly past the concat boundary but the next chunk is not
            // needed for the seek anchor, so treat it as clamped at chunkEnd.
            const prevLocal = await ensureChunk(ci - 1);
            const thisLocal = await ensureChunk(ci);
            const listPath = path.join(tmpDir, `xchunk_${prefix}_${segIdx}.txt`);
            await fs.writeFile(
              listPath, `file '${prevLocal}'\nfile '${thisLocal}'\n`, "utf8",
            );
            try {
              segPaths.push(
                await renderOne(seg, segIdx, { path: listPath, seek: localSeek, concatInput: true }),
              );
            } finally {
              await fs.unlink(listPath).catch(() => {});
            }
          } else if (spansNextChunk) {
            // No lead-in issue, but end spans into chunk ci+1.
            const thisLocal = await ensureChunk(ci);
            const nextLocal = await ensureChunk(ci + 1);
            const listPath = path.join(tmpDir, `xchunk_${prefix}_${segIdx}.txt`);
            await fs.writeFile(
              listPath, `file '${thisLocal}'\nfile '${nextLocal}'\n`, "utf8",
            );
            try {
              segPaths.push(
                await renderOne(seg, segIdx, { path: listPath, seek: localSeek, concatInput: true }),
              );
            } finally {
              await fs.unlink(listPath).catch(() => {});
            }
          } else {
            // Fully inside this chunk (or clamped by end of footage — ffmpeg
            // simply stops at EOF and the clip comes out shorter).
            segPaths.push(
              await renderOne(seg, segIdx, { path: await ensureChunk(ci), seek: localSeek }),
            );
          }
          await onClipComplete?.(segPaths.length, segments.length);
          segIdx++;
        }

        // Drop chunk ci-1 now that the walk has moved past ci — it can no
        // longer be needed as a lead-in chunk (lead-in for segments in ci+1
        // might still need ci, so we drop ci-1 rather than ci here).
        // Chunk ci itself will be dropped on the next iteration when ci+1
        // becomes the current chunk, or in the finally block at the end.
        if (ci > 0) await dropChunk(ci - 1);
        chunkStart = chunkEnd;
      }

      // Any segments left over start past the end of the last chunk — the
      // stored duration overshot the real footage. Warn and drop, same as
      // the remote-source path does for windows past EOF.
      if (segIdx < segments.length) {
        logger.warn(
          { prefix, dropped: segments.length - segIdx },
          "Dropping segments past end of proxy chunks (stored duration overshot footage)",
        );
      }
    } finally {
      // Release preload refs first (extra refs from parallel pre-download above).
      // A chunk that was both preloaded and rendered has refs = 2; releasing both
      // sets refs = 0 so the tmpfs file is actually deleted.
      for (const ci of preloadedRefs) {
        await _releaseSharedChunk(chunkObjectPaths[ci]);
      }
      for (const ci of [...acquiredChunks]) {
        await dropChunk(ci);
      }
    }
    return { segPaths, hasAudio };
  }

  // Process in ordered batches — results within each batch are parallel but
  // the overall array order matches segment order for the concat step.
  let completedRenders = 0;
  let progressPublication = Promise.resolve();
  for (let b = 0; b < segments.length; b += RENDER_CONCURRENCY) {
    const batch = segments.slice(b, b + RENDER_CONCURRENCY);
    const results = await Promise.all(batch.map(async (seg, j) => {
      const result = await renderOne(seg, b + j);
      const completed = ++completedRenders;
      progressPublication = progressPublication.then(() =>
        onClipComplete?.(completed, segments.length),
      );
      await progressPublication;
      return result;
    }));
    segPaths.push(...results);
  }

  return { segPaths, hasAudio };
}

async function countFrames(clipPath: string): Promise<number> {
  const frames = Number(await ffprobe([
    "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=nb_frames", "-of", "default=nw=1:nk=1", clipPath,
  ]));
  if (!Number.isSafeInteger(frames) || frames < 1) throw new HighlightError("Could not read a clip's length");
  return frames;
}

export async function concatSegments(
  segPaths: string[],
  tmpDir: string,
  outPath: string,
  hasAudio: boolean,
  musicTrackPath?: string,
  signal?: AbortSignal,
  quality: ReelQuality = STANDARD_REEL,
): Promise<void> {
  const listPath = path.join(tmpDir, `list_${path.basename(outPath)}.txt`);
  if (quality.encodeOnce) {
    const clips = await Promise.all(segPaths.map(async (p) => ({ path: p, frames: await countFrames(p) })));
    await fs.writeFile(listPath, sharpConcatList(clips), "utf8");
    await runFfmpegQueued(sharpJoinArgs(listPath, clips, hasAudio, musicTrackPath, outPath), undefined, signal);
    return;
  }
  await fs.writeFile(
    listPath,
    segPaths.map((p) => `file '${p}'`).join("\n"),
    "utf8",
  );

  if (musicTrackPath) {
    // Single-pass: concat segments and mix music in one ffmpeg invocation.
    // This eliminates the intermediate highlight_concat.mp4 file and saves
    // one trip through the global ffmpeg queue serialiser compared to the
    // old two-pass approach (concatSegments → mixMusicIntoReel).
    //
    // Input 0: MPEG-TS segments via concat demuxer.
    // Input 1: music track looped for the full reel duration.
    // Re-encode the final timeline rather than stream-copying independently
    // timestamp-reset TS clips. AVPlayer can seek across copied discontinuities
    // but stalls/turns black when normal playback reaches the first one.
    const concatArgs = [
      "-y",
      "-f", "concat", "-safe", "0", "-i", listPath,
      "-stream_loop", "-1", "-i", musicTrackPath,
    ];

    if (hasAudio) {
      // Blend original game audio (weight 1) with background music (weight 0.2).
      // duration=first trims the music to the video length.
      concatArgs.push(
        "-filter_complex", "[0:v]setpts=N/(30*TB)[vout];[0:a]asetpts=N/SR/TB[game];[1:a]asetpts=N/SR/TB[music];[game][music]amix=inputs=2:duration=first:weights=1 0.2[aout]",
        "-map", "[vout]",
        "-map", "[aout]",
      );
    } else {
      // No source audio — music only, trimmed to video length.
      concatArgs.push(
        "-filter_complex", "[0:v]setpts=N/(30*TB)[vout];[1:a]asetpts=N/SR/TB,volume=0.3[aout]",
        "-map", "[vout]",
        "-map", "[aout]",
      );
    }

    concatArgs.push(
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
      "-profile:v", "main", "-pix_fmt", "yuv420p", "-r", "30",
      "-c:a", "aac", "-ar", "44100", "-b:a", "128k", "-ac", "2",
      "-shortest",
      "-avoid_negative_ts", "make_zero",
      "-movflags", "+faststart",
      outPath,
    );

    await runFfmpegQueued(concatArgs, undefined, signal);
    return;
  }

  // No music: rebuild one continuous CFR timeline. Stream-copying separately
  // encoded TS clips leaves discontinuities that iOS exposes as a 10–15 second
  // playback stall even though manual seeking still works.
  const concatArgs = [
    "-y",
    "-f", "concat",
    "-safe", "0",
    "-i", listPath,
    "-filter:v", "setpts=N/(30*TB)",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
    "-profile:v", "main", "-pix_fmt", "yuv420p", "-r", "30",
  ];
  if (hasAudio) {
    concatArgs.push(
      "-filter:a", "asetpts=N/SR/TB",
      "-c:a", "aac", "-ar", "44100", "-b:a", "128k", "-ac", "2",
    );
  } else {
    concatArgs.push("-an");
  }
  concatArgs.push(
    "-avoid_negative_ts", "make_zero",
    "-movflags", "+faststart",
    outPath,
  );
  await runFfmpegQueued(concatArgs, undefined, signal);
}

/**
 * Mix a music track into a fully-concatenated reel MP4, producing a new file
 * at outPath.  This is the correct place to apply music so that the track
 * plays continuously from beginning to end — mixing per-segment would restart
 * the track at every clip boundary and produce an audible pop.
 *
 * - When the source reel has audio: blend at 20% music / 100% original audio.
 * - When the source reel has no audio: music only at 30% volume.
 * Music is always truncated to the video duration (-shortest).
 */
export async function mixMusicIntoReel(
  concatPath: string,
  outPath: string,
  musicTrackPath: string,
  reelHasAudio: boolean,
): Promise<void> {
  // Guard: verify the music track file exists before handing it to ffmpeg.
  // A missing track causes an opaque ffmpeg error; catch it early with a clear message.
  try {
    await fs.access(musicTrackPath);
  } catch {
    throw new HighlightError(
      `Music track file could not be opened: "${musicTrackPath}". ` +
      `Check that the track asset exists at the expected path.`,
    );
  }

  const args = [
    "-y",
    "-i", concatPath,
    "-stream_loop", "-1", "-i", musicTrackPath,
  ];

  if (reelHasAudio) {
    // Blend original game audio (weight 1) with background music (weight 0.2).
    // duration=first trims the music to the video length; -shortest below is
    // an additional safety net so ffmpeg doesn't wait on the looped music input.
    args.push(
      "-filter_complex", "[0:a][1:a]amix=inputs=2:duration=first:weights=1 0.2[aout]",
      "-map", "0:v",
      "-map", "[aout]",
    );
  } else {
    // No source audio — music only, trimmed to video length.
    args.push(
      "-filter_complex", "[1:a]volume=0.3[aout]",
      "-map", "0:v",
      "-map", "[aout]",
    );
  }

  args.push(
    "-c:v", "copy",
    "-c:a", "aac", "-ar", "44100", "-b:a", "128k", "-ac", "2",
    "-shortest",
    "-movflags", "+faststart",
    outPath,
  );

  await runFfmpegQueued(args);
}

async function uploadHighlight(
  outPath: string,
  ownerId: number,
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) throw new HighlightError("Cancelled");
  await assertOwnerMediaWritesAllowed(ownerId);
  // Use GCS SDK streaming upload (pipeline → createWriteStream) instead of
  // reading the whole file into a Buffer and POSTing to a signed URL.
  // The signed-URL path dropped the connection ("other side closed") on large
  // lowlight files because undici buffered the entire body before sending and
  // GCS closed the idle socket.  The SDK path streams the file directly.
  const objectId = randomUUID();
  const objectPath = `/objects/uploads/${ownerId}/${objectId}`;
  const MAX_ATTEMPTS = 3;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      if (signal?.aborted) throw new HighlightError("Cancelled");
      await assertOwnerMediaWritesAllowed(ownerId);
      await objectStorageService.uploadLocalFileToObjectPath(
        outPath,
        objectPath,
        "video/mp4",
        signal,
      );
      if (signal?.aborted) {
        await objectStorageService.deleteObjectEntity(objectPath).catch(() => {});
        throw new HighlightError("Cancelled");
      }
      await objectStorageService
        .trySetObjectEntityAclPolicy(objectPath, {
          owner: String(ownerId),
          visibility: "private",
        })
        .catch((err) => logger.error({ err, ownerId }, "Failed to set highlight ACL policy"));
      return objectPath;
    } catch (err) {
      lastErr = err;
      if (err instanceof HighlightError || signal?.aborted) {
        throw new HighlightError("Cancelled");
      }
      if (attempt < MAX_ATTEMPTS) {
        const delayMs = attempt * 5000;
        logger.warn({ err, attempt, delayMs, outPath }, "Upload attempt failed, retrying");
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }
  throw lastErr;
}

/** ffmpeg arguments for the streaming copy of a finished reel. */
export function reelHlsArgs(outPath: string, hlsDir: string, quality: ReelQuality = STANDARD_REEL): string[] {
  return [
    "-y", "-i", outPath,
    "-map", "0:v:0", "-map", "0:a:0?",
    ...(quality.encodeOnce ? ["-c", "copy"] : [
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
      "-c:a", "aac", "-ar", "44100", "-b:a", "128k", "-ac", "2",
      "-force_key_frames", `expr:gte(t,n_forced*${REEL_HLS_SEGMENT_DURATION_SEC})`,
    ]),
    "-f", "hls",
    "-hls_time", String(REEL_HLS_SEGMENT_DURATION_SEC),
    "-hls_playlist_type", "vod",
    "-hls_segment_filename", path.join(hlsDir, "segment-%d.ts"),
    path.join(hlsDir, "index.m3u8"),
  ];
}

async function buildAndUploadReelHls(
  outPath: string,
  combinedPath: string,
  ownerId: number,
  tmpDir: string,
  signal: AbortSignal,
  quality: ReelQuality = STANDARD_REEL,
): Promise<void> {
  const hlsDir = path.join(tmpDir, `reel-hls-${randomUUID()}`);
  await fs.mkdir(hlsDir, { recursive: true });
  const playlistPath = path.join(hlsDir, "index.m3u8");
  try {
    await runFfmpegQueued(reelHlsArgs(outPath, hlsDir, quality), undefined, signal, { niceLevel: 0 });
    const playlist = await fs.readFile(playlistPath, "utf8");
    const durations = [...playlist.matchAll(/^#EXTINF:([\d.]+),/gm)]
      .map((match) => Number.parseFloat(match[1]!));
    if (durations.length < 1 || durations.some((duration) => !Number.isFinite(duration) || duration <= 0)) {
      throw new HighlightError("Generated reel HLS playlist has invalid segment timing");
    }
    const uploaded: string[] = [];
    try {
      for (let index = 0; index < durations.length; index++) {
        if (signal.aborted) throw new HighlightError("Cancelled");
        const objectPath = reelHlsSegmentPath(combinedPath, index);
        await objectStorageService.uploadLocalFileToObjectPath(
          path.join(hlsDir, `segment-${index}.ts`),
          objectPath,
          "video/mp2t",
          signal,
        );
        uploaded.push(objectPath);
      }
      const manifest: ReelHlsManifest = {
        version: 1,
        segmentDurationSec: REEL_HLS_SEGMENT_DURATION_SEC,
        durationMs: Math.round(durations.reduce((sum, duration) => sum + duration, 0) * 1000),
        segments: durations.map((durationSec, index) => ({
          objectPath: reelHlsSegmentPath(combinedPath, index),
          durationSec,
        })),
      };
      const manifestLocalPath = path.join(hlsDir, "manifest.json");
      await fs.writeFile(manifestLocalPath, JSON.stringify(manifest));
      await objectStorageService.uploadLocalFileToObjectPath(
        manifestLocalPath,
        reelHlsManifestPath(combinedPath),
        "application/json",
        signal,
      );
    } catch (err) {
      await Promise.all(uploaded.map((objectPath) =>
        objectStorageService.deleteObjectEntity(objectPath).catch(() => {}),
      ));
      throw err;
    }
  } finally {
    await fs.rm(hlsDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** The reel is complete without its lighter copy, so a failure here is logged and nothing more. */
async function buildAndUploadLightReel(
  outPath: string,
  combinedPath: string,
  tmpDir: string,
  signal: AbortSignal,
): Promise<void> {
  const lightPath = path.join(tmpDir, `reel-light-${randomUUID()}.mp4`);
  try {
    await runFfmpegQueued(lightReelArgs(outPath, lightPath), undefined, signal, { niceLevel: 0 });
    await objectStorageService.uploadLocalFileToObjectPath(lightPath, reelLightPath(combinedPath), "video/mp4", signal);
  } catch (err) {
    if (signal.aborted) throw new HighlightError("Cancelled");
    logger.warn({ err, combinedPath }, "Lighter reel copy failed; the reel is published without it");
  } finally {
    await fs.unlink(lightPath).catch(() => {});
  }
}

export async function encodeAndValidateNativeClip(
  segmentPath: string,
  clipPath: string,
  hasAudio: boolean,
  signal: AbortSignal,
  quality: ReelQuality = STANDARD_REEL,
): Promise<number> {
  const args = quality.encodeOnce
    ? sharpNativeClipArgs({ path: segmentPath, frames: await countFrames(segmentPath) }, clipPath, hasAudio)
    : nativeHighlightClipArgs(segmentPath, clipPath, hasAudio);
  await runFfmpegQueued(args, undefined, signal);

  const raw = await ffprobe([
    "-v", "error",
    "-show_entries", NATIVE_HIGHLIGHT_PROBE_ENTRIES,
    "-of", "json",
    clipPath,
  ]);
  try {
    return validateNativeHighlightClip(JSON.parse(raw));
  } catch (error) {
    throw new HighlightError(error instanceof Error ? error.message : "Invalid standalone highlight probe");
  }
}

async function uploadNativeClip(
  clipPath: string,
  ownerId: number,
  gameId: number,
  runToken: string,
  index: number,
  signal: AbortSignal,
): Promise<string> {
  if (signal.aborted) throw new HighlightError("Cancelled");
  await assertOwnerMediaWritesAllowed(ownerId);
  const objectPath =
    `/objects/uploads/${ownerId}/highlight_clips/${gameId}/${runToken}/clip_${index}.mp4`;
  try {
    await objectStorageService.uploadLocalFileToObjectPath(
      clipPath,
      objectPath,
      "video/mp4",
      signal,
    );
    if (signal.aborted) {
      throw new HighlightError("Cancelled");
    }
    await objectStorageService.trySetObjectEntityAclPolicy(objectPath, {
      owner: String(ownerId),
      visibility: "private",
    });
    return objectPath;
  } catch (err) {
    await objectStorageService.deleteObjectEntity(objectPath).catch(() => {});
    throw err;
  }
}

/**
 * Generate an MP4 highlight reel for a game and persist the result.
 * Runs fully async (fire-and-forget); progress is tracked via the game's
 * highlightStatus column.
 */
export async function generateHighlight(gameId: number, musicTrackPath: string | undefined, runToken: string): Promise<void> {
  const ac = new AbortController();
  const abortKey = `${gameId}:${runToken}`;
  const stopHeartbeat = startReelLeaseHeartbeat(
    gameId,
    "highlight",
    runToken,
    () => ac.abort(),
  );
  highlightAbortControllers.set(abortKey, ac);
  let tmpDir: string | null = null;
  let releaseReelSlot: (() => void) | null = null;
  let reelMarkedActive = false;
  const uploadedClipPaths: string[] = [];
  let uploadedCombinedPath: string | null = null;
  try {
    const game = await db.query.gamesTable.findFirst({
      where: eq(gamesTable.id, gameId),
    });
    if (!game) throw new HighlightError("Game not found");
    if (!game.videoObjectPath) throw new HighlightError("This game has no recorded video");
    if (game.ownerId == null) throw new HighlightError("This game has no owner account");

    const events = await db.query.gameEventsTable.findMany({
      where: eq(gameEventsTable.gameId, gameId),
      orderBy: (e, { asc }) => [asc(e.videoTimestampMs)],
    });
    const dailyTimeline = await usesDailyFilmTimeline(game.id, game.ownerId, game.videoObjectPath);
    const eligible = eventsForFilmTimeline(events.filter(
      (e) => e.delta > 0 && HIGHLIGHT_FIELDS.has(e.statField),
    ), dailyTimeline);
    if (eligible.length === 0) {
      throw new HighlightError("No qualifying highlight moments in this game");
    }

    const playerIds = Array.from(new Set(eligible.map((e) => e.playerId)));
    const players =
      playerIds.length && game.ownerId != null
        ? await db.query.playersTable.findMany({
            where: and(
              inArray(playersTable.id, playerIds),
              eq(playersTable.ownerId, game.ownerId),
            ),
          })
        : [];
    const nameById = new Map(players.map((p) => [p.id, p.name]));

    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "hl-"));

    // Acquire the global reel slot so that highlight + lowlight jobs never
    // download chunks concurrently.  Peak /tmp stays ≤2 chunks (~550 MB).
    {
      const [slotReady, slotRelease] = _acquireReelSlot();
      releaseReelSlot = slotRelease;
      logger.info({ gameId }, "Highlight: waiting for reel slot");
      await slotReady;
    }
    activeReelGames.add(gameId);
    reelMarkedActive = true;
    cancelHlsBuild(gameId);
    if (ac.signal.aborted) throw new HighlightError("Cancelled");
    if (!await markReelEncodingStarted(gameId, "highlight", runToken)) {
      throw new HighlightError("Cancelled");
    }

    // Cut clips directly from individual proxy chunks in GCS — downloaded on
    // demand and deleted as the render walk moves past them, so peak tmpfs
    // usage stays ~2 chunks (~550 MB). The full concatenated proxy is NEVER
    // built locally: /tmp is RAM-backed in production, and the old
    // download-all-chunks-and-concat path (~2.8 GB peak on a 34-min game)
    // was OOM-killed every time. Falls back to the raw source only if the
    // chunk path fails (e.g. video duration unknown).
    logger.info({ gameId }, "Highlight: preparing reel source");
    let rendered: { segPaths: string[]; hasAudio: boolean };

    const renderFromMaster = await canRenderDirectlyFromMaster(game);
    if (renderFromMaster) {
      logger.info({ gameId }, "Highlight: rendering directly from short MP4 master");
      const { srcPath, release } = await acquireSourceVideo(game.videoObjectPath, ac.signal);
      try {
        rendered = await renderGameSegments(
          srcPath, tmpDir, "g", eligible, nameById,
          game.videoOffsetMs ?? 0,
          game.videoHalf2StartMs ?? undefined,
          game.videoHalftimeGapMs ?? undefined,
          game.videoDurationMs ?? undefined,
          undefined,
          (completed, total) =>
            updateReelProgressIfOwner(gameId, "highlight", runToken, "clips", completed, total)
              .then((owned) => {
                if (!owned) ac.abort();
              }),
          undefined, undefined, GAME_REEL_QUALITY,
        );
      } finally {
        release();
      }
    } else if (GAME_REEL_QUALITY.encodeOnce || (game.videoDurationMs ?? 0) >= LONG_GAME_DIRECT_EXTRACTION_MIN_MS) {
      // The range server reads GCS through the SDK without downloading the
      // entire master into tmpfs. renderGameSegments uses one linear stream-copy
      // pass for URL inputs, then encodes only the small extracted windows.
      logger.info({ gameId }, "Highlight: extracting windows directly from long master");
      rendered = await withObjectRangeServer(game.videoObjectPath, ac.signal, (url) =>
        renderGameSegments(
          url, tmpDir!, "g", eligible, nameById,
          game.videoOffsetMs ?? 0,
          game.videoHalf2StartMs ?? undefined,
          game.videoHalftimeGapMs ?? undefined,
          game.videoDurationMs ?? undefined,
          undefined,
          (completed, total) =>
            updateReelProgressIfOwner(gameId, "highlight", runToken, "clips", completed, total)
              .then((owned) => {
                if (!owned) ac.abort();
              }),
          ac.signal,
          undefined, GAME_REEL_QUALITY,
        ),
      );
    } else {
      logger.info({ gameId }, "Highlight: preparing proxy chunks");
      // Compute the last proxy chunk that actually contains a highlight moment.
      // Passing this to ensureProxyChunksInGcs lets the encoder stop after that
      // chunk instead of transcoding the entire game — a major win when all
      // moments cluster in the first half (saves encoding the tail chunks).
      const highlightMaxChunkNeeded = (() => {
      const durSec = (game.videoDurationMs ?? 0) / 1000;
      const totalChunks = Math.max(1, Math.ceil(durSec / PROXY_CHUNK_DURATION_SEC));
      const adjustedEndTimes = eligible.map((e) => {
        const ts = e.videoTimestampMs ?? 0;
        const gapAdj =
          game.videoHalf2StartMs != null &&
          game.videoHalftimeGapMs != null &&
          ts >= game.videoHalf2StartMs
            ? game.videoHalftimeGapMs
            : 0;
        return (ts - (game.videoOffsetMs ?? 0) - gapAdj) / 1000;
      }).filter((t) => t >= 0);
      if (adjustedEndTimes.length === 0) return undefined;
      const maxTimeSec = Math.max(...adjustedEndTimes) + POST_SECONDS;
      return Math.min(Math.floor(maxTimeSec / PROXY_CHUNK_DURATION_SEC), totalChunks - 1);
      })();
      logger.info({ gameId, highlightMaxChunkNeeded }, "Highlight: computed max needed chunk index");

    // Track whether ensureProxyChunksInGcs confirmed chunks are in GCS.
    // If true, the raw-source fallback MUST NOT fire — downloading a 1+ GB raw
    // source while another job does the same would exceed the 2 GB RAM-backed
    // /tmp limit and OOM-kill the server. Fail cleanly instead so the user can
    // retry; on retry the chunks are already in GCS and only the extraction
    // (not the source download) needs to succeed.
      let highlightChunksConfirmed = false;
      try {
      const chunkObjectPaths = await ensureProxyChunksInGcs(
        gameId, game.ownerId, game, ac.signal, highlightMaxChunkNeeded,
        (completed, total) =>
          updateReelProgressIfOwner(gameId, "highlight", runToken, "proxy", completed, total)
            .then((owned) => {
              if (!owned) ac.abort();
            }),
      );
      highlightChunksConfirmed = true;
      rendered = await renderGameSegments(
        null, tmpDir, "g", eligible, nameById,
        game.videoOffsetMs ?? 0,
        game.videoHalf2StartMs ?? undefined,
        game.videoHalftimeGapMs ?? undefined,
        game.videoDurationMs ?? undefined,
        { chunkObjectPaths, signal: ac.signal },
        (completed, total) =>
          updateReelProgressIfOwner(gameId, "highlight", runToken, "clips", completed, total)
            .then((owned) => {
              if (!owned) ac.abort();
            }),
        undefined, undefined, GAME_REEL_QUALITY,
      );
      } catch (chunkErr) {
      if (ac.signal.aborted) throw chunkErr;
      if (highlightChunksConfirmed || rawSourceFallbackIsUnsafe(game)) {
        // Chunks are confirmed, or this is a long game whose full master must
        // never be downloaded into tmpfs. Surface a retryable error; any proxy
        // chunks already uploaded remain durable for the next attempt.
        logger.error({ err: chunkErr, gameId },
          "Highlight: chunk pipeline failed — refusing unsafe raw-source fallback");
        throw new HighlightError(
          "Highlight generation timed out. Please try again.",
        );
      }
      logger.warn({ err: chunkErr, gameId },
        "Highlight: chunk-based extraction unavailable — falling back to raw source video");
      const { srcPath, release } = await acquireSourceVideo(game.videoObjectPath!, ac.signal);
      try {
        rendered = await renderGameSegments(
          srcPath, tmpDir, "g", eligible, nameById,
          game.videoOffsetMs ?? 0,
          game.videoHalf2StartMs ?? undefined,
          game.videoHalftimeGapMs ?? undefined,
          game.videoDurationMs ?? undefined,
          undefined,
          (completed, total) =>
            updateReelProgressIfOwner(gameId, "highlight", runToken, "clips", completed, total)
              .then((owned) => {
                if (!owned) ac.abort();
              }),
          undefined, undefined, GAME_REEL_QUALITY,
        );
      } finally {
        release();
      }
      }
    }
    const { segPaths, hasAudio } = rendered;
    if (segPaths.length === 0) {
      throw new HighlightError("No qualifying highlight moments in this game");
    }

    // Music is combined with the concat in a single ffmpeg pass (see
    // concatSegments) so the track plays continuously across all clips without
    // resetting at each boundary, and no intermediate file is written to disk.
    const outPath = path.join(tmpDir, "highlight.mp4");
    await updateReelProgressIfOwner(gameId, "highlight", runToken, "finalizing", 0, 1);
    await concatSegments(segPaths, tmpDir, outPath, hasAudio, musicTrackPath, ac.signal, GAME_REEL_QUALITY);
    if (ac.signal.aborted) throw new HighlightError("Cancelled");

    const clipManifest: HighlightClipManifestEntry[] = [];
    for (let index = 0; index < segPaths.length; index++) {
      const clipPath = path.join(tmpDir, `native_clip_${index}.mp4`);
      const durationMs = await encodeAndValidateNativeClip(
        segPaths[index]!,
        clipPath,
        hasAudio,
        ac.signal,
        GAME_REEL_QUALITY,
      );
      const objectPath = await uploadNativeClip(
        clipPath,
        game.ownerId,
        gameId,
        runToken,
        index,
        ac.signal,
      );
      uploadedClipPaths.push(objectPath);
      clipManifest.push({ index, durationMs, objectPath });
      await fs.unlink(clipPath).catch(() => {});
    }

    // The joined reel holds the same picture, so free the clips' memory before the streaming copy.
    if (GAME_REEL_QUALITY.encodeOnce) await Promise.all(segPaths.map((p) => fs.unlink(p).catch(() => {})));

    // Guard: check the game still exists before writing any new GCS object.
    // If the game was deleted while we were generating, discard the output
    // rather than uploading an orphaned reel that can never be cleaned up.
    {
      const stillExists = await db.query.gamesTable.findFirst({
        where: eq(gamesTable.id, gameId),
        columns: { id: true },
      });
      if (!stillExists) {
        logger.warn({ gameId }, "Highlight: game was deleted mid-generation — discarding output");
        await Promise.all(uploadedClipPaths.map((clip) =>
          objectStorageService.deleteObjectEntity(clip).catch(() => {}),
        ));
        uploadedClipPaths.length = 0;
        return;
      }
    }

    const objectPath = await uploadHighlight(outPath, game.ownerId, ac.signal);
    uploadedCombinedPath = objectPath;
    await buildAndUploadReelHls(outPath, objectPath, game.ownerId, tmpDir, ac.signal, GAME_REEL_QUALITY);
    await buildAndUploadLightReel(outPath, objectPath, tmpDir, ac.signal);

    const published = await setGameStatus(gameId, runToken, "ready", {
      highlightObjectPath: objectPath,
      highlightClipManifest: clipManifest,
      highlightPlaybackVersion: HIGHLIGHT_PLAYBACK_VERSION,
      highlightError: null,
    });
    if (!published) {
      await cleanupReelHlsDerivative(objectPath).catch(() => {});
      await objectStorageService.deleteObjectEntity(objectPath).catch(() => {});
      uploadedCombinedPath = null;
      await Promise.all(uploadedClipPaths.map((clip) =>
        objectStorageService.deleteObjectEntity(clip).catch(() => {}),
      ));
      uploadedClipPaths.length = 0;
      logger.warn({ gameId }, "Highlight lease changed before publish — discarding stale result");
      return;
    }
    uploadedCombinedPath = null;
    uploadedClipPaths.length = 0;
    logger.info({ gameId, segments: segPaths.length }, "Highlight reel generated");

    // Send a push notification to the game owner (best-effort, never throws).
    await maybeSendGameHighlightNotification(game);
  } catch (err) {
    await Promise.all(uploadedClipPaths.map((clip) =>
      objectStorageService.deleteObjectEntity(clip).catch(() => {}),
    ));
    if (uploadedCombinedPath) {
      await cleanupReelHlsDerivative(uploadedCombinedPath).catch(() => {});
      await objectStorageService.deleteObjectEntity(uploadedCombinedPath).catch(() => {});
    }
    const message =
      err instanceof HighlightError
        ? err.message
        : "Highlight generation failed. Please try again.";
    logger.error({ err, gameId }, "Highlight generation failed");
    await setGameStatus(gameId, runToken, "failed", { highlightError: message }).catch(() => {});
    throw err;
  } finally {
    if (reelMarkedActive) activeReelGames.delete(gameId);
    highlightAbortControllers.delete(abortKey);
    stopHeartbeat();
    releaseReelSlot?.();
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

/**
 * Generate an MP4 lowlight reel for a game (missed shots + turnovers).
 * Runs fully async (fire-and-forget); progress is tracked via the game's
 * lowlightStatus column.
 */
export async function generateLowlight(gameId: number, musicTrackPath: string | undefined, runToken: string): Promise<void> {
  const ac = new AbortController();
  const abortKey = `${gameId}:${runToken}`;
  const stopHeartbeat = startReelLeaseHeartbeat(
    gameId,
    "lowlight",
    runToken,
    () => ac.abort(),
  );
  lowlightAbortControllers.set(abortKey, ac);
  let tmpDir: string | null = null;
  let uploadedCombinedPath: string | null = null;
  let releaseReelSlot: (() => void) | null = null;
  let reelMarkedActive = false;
  try {
    const game = await db.query.gamesTable.findFirst({
      where: eq(gamesTable.id, gameId),
    });
    if (!game) throw new HighlightError("Game not found");
    if (!game.videoObjectPath) throw new HighlightError("This game has no recorded video");
    if (game.ownerId == null) throw new HighlightError("This game has no owner account");

    const events = await db.query.gameEventsTable.findMany({
      where: eq(gameEventsTable.gameId, gameId),
      orderBy: (e, { asc }) => [asc(e.videoTimestampMs)],
    });
    const dailyTimeline = await usesDailyFilmTimeline(game.id, game.ownerId, game.videoObjectPath);
    const eligibleRaw = events.filter((e) => isTrueLowlight(e, events));
    const eligibleIds = new Set(eligibleRaw.map(e => e.id));
    const eligible = eventsForFilmTimeline(
      events.filter(e => eligibleIds.has(e.id)),
      dailyTimeline,
    );
    if (eligible.length === 0) {
      throw new HighlightError("No lowlight moments tagged in this game");
    }

    const playerIds = Array.from(new Set(eligible.map((e) => e.playerId)));
    const players =
      playerIds.length && game.ownerId != null
        ? await db.query.playersTable.findMany({
            where: and(
              inArray(playersTable.id, playerIds),
              eq(playersTable.ownerId, game.ownerId),
            ),
          })
        : [];
    const nameById = new Map(players.map((p) => [p.id, p.name]));

    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ll-"));

    // Acquire the global reel slot — same OOM-prevention as generateHighlight.
    {
      const [slotReady, slotRelease] = _acquireReelSlot();
      releaseReelSlot = slotRelease;
      logger.info({ gameId }, "Lowlight: waiting for reel slot");
      await slotReady;
    }
    activeReelGames.add(gameId);
    reelMarkedActive = true;
    cancelHlsBuild(gameId);
    if (ac.signal.aborted) throw new HighlightError("Cancelled");
    if (!await markReelEncodingStarted(gameId, "lowlight", runToken)) {
      throw new HighlightError("Cancelled");
    }

    // Cut clips directly from individual proxy chunks in GCS — same bounded
    // tmpfs reasoning as generateHighlight. Concurrent highlight + lowlight
    // jobs share one chunk-ensure pass via the single-flight guard.
    logger.info({ gameId }, "Lowlight: preparing reel source");
    let rendered: { segPaths: string[]; hasAudio: boolean };

    const renderFromMaster = await canRenderDirectlyFromMaster(game);
    if (renderFromMaster) {
      logger.info({ gameId }, "Lowlight: rendering directly from short MP4 master");
      const { srcPath, release } = await acquireSourceVideo(game.videoObjectPath, ac.signal);
      try {
        rendered = await renderGameSegments(
          srcPath, tmpDir, "ll", eligible, nameById,
          game.videoOffsetMs ?? 0,
          game.videoHalf2StartMs ?? undefined,
          game.videoHalftimeGapMs ?? undefined,
          game.videoDurationMs ?? undefined,
          undefined,
          (completed, total) =>
            updateReelProgressIfOwner(gameId, "lowlight", runToken, "clips", completed, total)
              .then((owned) => {
                if (!owned) ac.abort();
              }),
          undefined, undefined, GAME_REEL_QUALITY,
        );
      } finally {
        release();
      }
    } else if (GAME_REEL_QUALITY.encodeOnce || (game.videoDurationMs ?? 0) >= LONG_GAME_DIRECT_EXTRACTION_MIN_MS) {
      logger.info({ gameId }, "Lowlight: extracting windows directly from long master");
      rendered = await withObjectRangeServer(game.videoObjectPath, ac.signal, (url) =>
        renderGameSegments(
          url, tmpDir!, "ll", eligible, nameById,
          game.videoOffsetMs ?? 0,
          game.videoHalf2StartMs ?? undefined,
          game.videoHalftimeGapMs ?? undefined,
          game.videoDurationMs ?? undefined,
          undefined,
          (completed, total) =>
            updateReelProgressIfOwner(gameId, "lowlight", runToken, "clips", completed, total)
              .then((owned) => {
                if (!owned) ac.abort();
              }),
          ac.signal,
          undefined, GAME_REEL_QUALITY,
        ),
      );
    } else {
      logger.info({ gameId }, "Lowlight: preparing proxy chunks");
      // Same early-termination optimization as generateHighlight: compute the
      // last proxy chunk that contains a lowlight moment and stop encoding there.
      const lowlightMaxChunkNeeded = (() => {
      const durSec = (game.videoDurationMs ?? 0) / 1000;
      const totalChunks = Math.max(1, Math.ceil(durSec / PROXY_CHUNK_DURATION_SEC));
      const adjustedEndTimes = eligible.map((e) => {
        const ts = e.videoTimestampMs ?? 0;
        const gapAdj =
          game.videoHalf2StartMs != null &&
          game.videoHalftimeGapMs != null &&
          ts >= game.videoHalf2StartMs
            ? game.videoHalftimeGapMs
            : 0;
        return (ts - (game.videoOffsetMs ?? 0) - gapAdj) / 1000;
      }).filter((t) => t >= 0);
      if (adjustedEndTimes.length === 0) return undefined;
      const maxTimeSec = Math.max(...adjustedEndTimes) + POST_SECONDS;
      return Math.min(Math.floor(maxTimeSec / PROXY_CHUNK_DURATION_SEC), totalChunks - 1);
      })();
      logger.info({ gameId, lowlightMaxChunkNeeded }, "Lowlight: computed max needed chunk index");

      let lowlightChunksConfirmed = false;
      try {
      const chunkObjectPaths = await ensureProxyChunksInGcs(
        gameId, game.ownerId, game, ac.signal, lowlightMaxChunkNeeded,
        (completed, total) =>
          updateReelProgressIfOwner(gameId, "lowlight", runToken, "proxy", completed, total)
            .then((owned) => {
              if (!owned) ac.abort();
            }),
      );
      lowlightChunksConfirmed = true;
      rendered = await renderGameSegments(
        null, tmpDir, "ll", eligible, nameById,
        game.videoOffsetMs ?? 0,
        game.videoHalf2StartMs ?? undefined,
        game.videoHalftimeGapMs ?? undefined,
        game.videoDurationMs ?? undefined,
        { chunkObjectPaths, signal: ac.signal },
        (completed, total) =>
          updateReelProgressIfOwner(gameId, "lowlight", runToken, "clips", completed, total)
            .then((owned) => {
              if (!owned) ac.abort();
            }),
        undefined, undefined, GAME_REEL_QUALITY,
      );
      } catch (chunkErr) {
      if (ac.signal.aborted) throw chunkErr;
      if (lowlightChunksConfirmed || rawSourceFallbackIsUnsafe(game)) {
        // Same bounded-memory rule as generateHighlight: long games and
        // confirmed chunks must never fall back to a full local master.
        logger.error({ err: chunkErr, gameId },
          "Lowlight: chunk pipeline failed — refusing unsafe raw-source fallback");
        throw new HighlightError(
          "Lowlight generation timed out. Please try again.",
        );
      }
      logger.warn({ err: chunkErr, gameId },
        "Lowlight: chunk-based extraction unavailable — falling back to raw source video");
      const { srcPath, release } = await acquireSourceVideo(game.videoObjectPath!, ac.signal);
      try {
        rendered = await renderGameSegments(
          srcPath, tmpDir, "ll", eligible, nameById,
          game.videoOffsetMs ?? 0,
          game.videoHalf2StartMs ?? undefined,
          game.videoHalftimeGapMs ?? undefined,
          game.videoDurationMs ?? undefined,
          undefined,
          (completed, total) =>
            updateReelProgressIfOwner(gameId, "lowlight", runToken, "clips", completed, total)
              .then((owned) => {
                if (!owned) ac.abort();
              }),
          undefined, undefined, GAME_REEL_QUALITY,
        );
      } finally {
        release();
      }
      }
    }
    const { segPaths, hasAudio } = rendered;
    if (segPaths.length === 0) {
      throw new HighlightError("No lowlight moments could be rendered");
    }

    // Music is combined with the concat in a single ffmpeg pass (see
    // concatSegments) so the track plays continuously across all clips without
    // resetting at each boundary, and no intermediate file is written to disk.
    const outPath = path.join(tmpDir, "lowlight.mp4");
    await updateReelProgressIfOwner(gameId, "lowlight", runToken, "finalizing", 0, 1);
    await concatSegments(segPaths, tmpDir, outPath, hasAudio, musicTrackPath, ac.signal, GAME_REEL_QUALITY);
    if (ac.signal.aborted) throw new HighlightError("Cancelled");

    // The joined reel holds the same picture, so free the clips' memory before the streaming copy.
    if (GAME_REEL_QUALITY.encodeOnce) await Promise.all(segPaths.map((p) => fs.unlink(p).catch(() => {})));

    // Guard: check the game still exists before writing any new GCS object.
    // If the game was deleted while we were generating, discard the output
    // rather than uploading an orphaned reel that can never be cleaned up.
    {
      const stillExists = await db.query.gamesTable.findFirst({
        where: eq(gamesTable.id, gameId),
        columns: { id: true },
      });
      if (!stillExists) {
        logger.warn({ gameId }, "Lowlight: game was deleted mid-generation — discarding output");
        return;
      }
    }

    const objectPath = await uploadHighlight(outPath, game.ownerId, ac.signal);
    uploadedCombinedPath = objectPath;
    await buildAndUploadReelHls(outPath, objectPath, game.ownerId, tmpDir, ac.signal, GAME_REEL_QUALITY);
    await buildAndUploadLightReel(outPath, objectPath, tmpDir, ac.signal);

    const published = await setGameLowlightStatus(gameId, runToken, "ready", {
      lowlightObjectPath: objectPath,
      lowlightError: null,
    });
    if (!published) {
      await cleanupReelHlsDerivative(objectPath).catch(() => {});
      await objectStorageService.deleteObjectEntity(objectPath).catch(() => {});
      uploadedCombinedPath = null;
      logger.warn({ gameId }, "Lowlight lease changed before publish — discarding stale result");
      return;
    }
    uploadedCombinedPath = null;
    logger.info({ gameId, segments: segPaths.length }, "Lowlight reel generated");

    // Send a push notification to the game owner (best-effort, never throws).
    await maybeSendGameLowlightNotification(game);
  } catch (err) {
    if (uploadedCombinedPath) {
      await cleanupReelHlsDerivative(uploadedCombinedPath).catch(() => {});
      await objectStorageService.deleteObjectEntity(uploadedCombinedPath).catch(() => {});
    }
    const message =
      err instanceof HighlightError
        ? err.message
        : "Lowlight generation failed. Please try again.";
    logger.error({ err, gameId }, "Lowlight generation failed");
    await setGameLowlightStatus(gameId, runToken, "failed", { lowlightError: message }).catch(() => {});
    throw err;
  } finally {
    if (reelMarkedActive) activeReelGames.delete(gameId);
    lowlightAbortControllers.delete(abortKey);
    stopHeartbeat();
    releaseReelSlot?.();
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

/**
 * Send a "game highlights ready" push notification to the game owner — but
 * only if the notification has not already been sent for the current reel
 * (`highlightNotificationSent` is false/null). Marks the flag true after
 * sending so repeated calls are idempotent.
 *
 * Exported for unit testing. Called by generateHighlight after the reel has
 * been successfully written to storage.
 */
export async function maybeSendGameHighlightNotification(
  game: Pick<
    typeof gamesTable.$inferSelect,
    "id" | "opponent" | "ownerId" | "highlightNotificationSent"
  >,
): Promise<void> {
  if (game.highlightNotificationSent || game.ownerId == null) return;
  try {
    const userRow = await db.query.usersTable.findFirst({
      where: eq(usersTable.id, game.ownerId),
    });
    if (userRow?.pushToken) {
      await sendExpoPush(userRow.pushToken, {
        title: "Game highlights ready 🏀",
        body: `Your highlights vs ${game.opponent} are ready to watch`,
        data: { gameId: game.id },
        channelId: "highlights",
      });
    }
    await db
      .update(gamesTable)
      .set({ highlightNotificationSent: true })
      .where(eq(gamesTable.id, game.id));
  } catch (notifyErr) {
    logger.warn({ err: notifyErr, gameId: game.id }, "Failed to send game highlight push notification");
  }
}

/**
 * Send a "lowlights ready" push notification to the game owner — but only if
 * the notification has not already been sent for the current reel
 * (`lowlightNotificationSent` is false/null). Marks the flag true after
 * sending so repeated calls are idempotent.
 *
 * Exported for unit testing. Called by generateLowlight after the reel has
 * been successfully written to storage.
 */
export async function maybeSendGameLowlightNotification(
  game: Pick<
    typeof gamesTable.$inferSelect,
    "id" | "opponent" | "ownerId" | "lowlightNotificationSent"
  >,
): Promise<void> {
  if (game.lowlightNotificationSent || game.ownerId == null) return;
  try {
    const userRow = await db.query.usersTable.findFirst({
      where: eq(usersTable.id, game.ownerId),
    });
    if (userRow?.pushToken) {
      await sendExpoPush(userRow.pushToken, {
        title: "Lowlights ready 🎬",
        body: `Your lowlights vs ${game.opponent} are ready to watch`,
        data: { gameId: game.id },
        channelId: "highlights",
      });
    }
    await db
      .update(gamesTable)
      .set({ lowlightNotificationSent: true })
      .where(eq(gamesTable.id, game.id));
  } catch (notifyErr) {
    logger.warn({ err: notifyErr, gameId: game.id }, "Failed to send game lowlight push notification");
  }
}

/**
 * Send a "highlights ready" push notification to the team owner — but only if
 * the notification has not already been sent for the current reel.
 *
 * Uses an atomic DB claim (UPDATE … WHERE highlightNotificationSent = false
 * RETURNING id) so concurrent callers (e.g. parallel GET /highlight polls after
 * a server restart) never both send the notification: exactly one claimant sees
 * a non-empty RETURNING set and proceeds; all others exit immediately.
 *
 * Delivery policy: at-most-once. If sendExpoPush throws after a successful
 * claim the flag stays true and the coach does not receive a second attempt.
 * This is intentional — a duplicate notification is worse than a missed one
 * for this use-case.
 *
 * Exported for unit testing. Called by generateTeamHighlight after the reel
 * has been successfully written to storage, and by GET /teams/:teamId/highlight
 * as post-restart recovery when the reel is ready but the flag was never set.
 */
export async function maybeSendTeamHighlightNotification(
  team: Pick<
    typeof teamsTable.$inferSelect,
    "id" | "name" | "ownerId" | "highlightNotificationSent"
  >,
): Promise<void> {
  // Fast path: avoid a DB round-trip when the in-memory snapshot already
  // shows the flag is set (covers the common steady-state case).
  if (team.highlightNotificationSent || team.ownerId == null) return;
  try {
    // Atomic claim: flip the flag only when it is still false/null in the DB.
    // The column is nullable (legacy rows may have NULL rather than false), so
    // the predicate covers both: `flag = false OR flag IS NULL`.
    // Concurrent callers both read highlightNotificationSent=false/null but
    // only the one whose UPDATE matches the row proceeds; the rest get 0 rows.
    const claimed = await db
      .update(teamsTable)
      .set({ highlightNotificationSent: true })
      .where(
        and(
          eq(teamsTable.id, team.id),
          or(eq(teamsTable.highlightNotificationSent, false), isNull(teamsTable.highlightNotificationSent)),
        ),
      )
      .returning({ id: teamsTable.id });
    if (claimed.length === 0) return; // another caller already claimed it

    const userRow = await db.query.usersTable.findFirst({
      where: eq(usersTable.id, team.ownerId),
    });
    if (userRow?.pushToken) {
      await sendExpoPush(userRow.pushToken, {
        title: "Your highlights are ready 🏀",
        body: `Your ${team.name} season reel is ready to watch`,
        data: { teamId: team.id },
        channelId: "highlights",
      });
    }
  } catch (notifyErr) {
    logger.warn({ err: notifyErr, teamId: team.id }, "Failed to send highlight push notification");
  }
}

/**
 * Generate one combined MP4 highlight reel across every video-having game on
 * a team, in date order. Runs fully async (fire-and-forget); progress is
 * tracked via the team's highlightStatus column.
 */
export async function generateTeamHighlight(teamId: number): Promise<void> {
  let tmpDir: string | null = null;
  let ownerId: number | null = null;
  try {
    const team = await db.query.teamsTable.findFirst({
      where: eq(teamsTable.id, teamId),
    });
    if (!team) throw new HighlightError("Team not found");
    if (team.ownerId == null) throw new HighlightError("This team has no owner account");
    ownerId = team.ownerId;
    teamHighlightOwners.set(teamId, ownerId);

    const games = await db.query.gamesTable.findMany({
      where: eq(gamesTable.teamId, teamId),
      orderBy: (g, { asc }) => [asc(g.date), asc(g.id)],
    });
    const videoGames = games.filter((g) => g.videoObjectPath);
    if (videoGames.length === 0) {
      throw new HighlightError("None of this team's games have a recorded video yet");
    }

    const gameIds = videoGames.map((g) => g.id);
    const allEvents = await db.query.gameEventsTable.findMany({
      where: inArray(gameEventsTable.gameId, gameIds),
      orderBy: (e, { asc }) => [asc(e.videoTimestampMs)],
    });
    const dailyJobs = await db.query.liveRecordingJobsTable.findMany({
      where: and(
        inArray(liveRecordingJobsTable.gameId, gameIds),
        eq(liveRecordingJobsTable.ownerId, team.ownerId),
      ),
      columns: { gameId: true, objectPath: true },
    });
    const gameById = new Map(videoGames.map(game => [game.id, game]));
    const dailyTimelineGameIds = new Set(dailyJobs
      .filter(job => job.objectPath != null
        && gameById.get(job.gameId)?.videoObjectPath === job.objectPath)
      .map(job => job.gameId));
    const eventsByGame = new Map<number, typeof allEvents>();
    for (const e of allEvents) {
      if (e.delta <= 0 || !HIGHLIGHT_FIELDS.has(e.statField)) continue;
      const list = eventsByGame.get(e.gameId) ?? [];
      list.push(eventsForFilmTimeline([e], dailyTimelineGameIds.has(e.gameId))[0]!);
      eventsByGame.set(e.gameId, list);
    }

    const eligibleGameIds = gameIds.filter((id) => (eventsByGame.get(id)?.length ?? 0) > 0);
    if (eligibleGameIds.length === 0) {
      throw new HighlightError("No qualifying highlight moments across this team's games");
    }

    const playerIds = Array.from(
      new Set(Array.from(eventsByGame.values()).flat().map((e) => e.playerId)),
    );
    const players = playerIds.length
      ? await db.query.playersTable.findMany({
          where: and(inArray(playersTable.id, playerIds), eq(playersTable.ownerId, team.ownerId)),
        })
      : [];
    const nameById = new Map(players.map((p) => [p.id, p.name]));

    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "hl-team-"));

    // Process games SEQUENTIALLY, not in parallel. All ffmpeg work is
    // globally serialized through runFfmpegQueued anyway, so parallelism
    // bought no wall-clock time — it only multiplied peak tmpfs usage
    // (N games × resident chunks/sources at once = OOM on RAM-backed /tmp).
    const gameResults: { segPaths: string[]; hasAudio: boolean }[] = [];
    for (const game of videoGames) {
      const eligible = eventsByGame.get(game.id);
      if (!eligible || eligible.length === 0) {
        gameResults.push({ segPaths: [], hasAudio: false });
        continue;
      }

      // Chunk-based extraction first (bounded tmpfs); fall back to
      // downloading the raw source only if the chunk path fails AND chunks
      // were NOT confirmed in GCS (confirmed chunks + raw fallback = OOM).
      let result: { segPaths: string[]; hasAudio: boolean };
      let teamChunksConfirmed = false;
      try {
        const chunkObjectPaths = await ensureProxyChunksInGcs(game.id, team.ownerId!, game);
        teamChunksConfirmed = true;
        result = await renderGameSegments(
          null, tmpDir!, `t${game.id}`, eligible, nameById,
          game.videoOffsetMs ?? 0,
          game.videoHalf2StartMs ?? undefined,
          game.videoHalftimeGapMs ?? undefined,
          game.videoDurationMs ?? undefined,
          { chunkObjectPaths },
        );
      } catch (chunkErr) {
        if (teamChunksConfirmed) {
          // Chunks exist — refuse raw-source fallback, skip this game cleanly.
          logger.warn({ err: chunkErr, gameId: game.id },
            "Team highlight: chunk extraction timed out with chunks confirmed — skipping game (refusing OOM fallback)");
          gameResults.push({ segPaths: [], hasAudio: false });
          continue;
        }
        logger.warn({ err: chunkErr, gameId: game.id },
          "Team highlight: chunk-based extraction unavailable — downloading raw source video");
        const srcPath = path.join(tmpDir!, `src_${game.id}`);
        await downloadSourceVideo(game.videoObjectPath!, srcPath);
        try {
          result = await renderGameSegments(
            srcPath, tmpDir!, `t${game.id}`, eligible, nameById,
            game.videoOffsetMs ?? 0,
            game.videoHalf2StartMs ?? undefined,
            game.videoHalftimeGapMs ?? undefined,
            game.videoDurationMs ?? undefined,
          );
        } finally {
          // Free the raw source before moving to the next game — keeping N
          // full sources resident is exactly the OOM pattern being removed.
          await fs.unlink(srcPath).catch(() => {});
        }
      }
      gameResults.push(result);
    }

    // Flatten in game date order (videoGames is already ordered by date + id)
    const allSegPaths = gameResults.flatMap((r) => r.segPaths);
    const anyAudio = gameResults.some((r) => r.hasAudio);

    if (allSegPaths.length === 0) {
      throw new HighlightError("No qualifying highlight moments across this team's games");
    }

    const outPath = path.join(tmpDir, "season-highlight.mp4");
    await concatSegments(allSegPaths, tmpDir, outPath, anyAudio);

    // A team may have been deleted while its reel was rendering. Do not
    // upload a new orphaned object after account deletion swept the namespace.
    const stillExists = await db.query.teamsTable.findFirst({
      where: eq(teamsTable.id, teamId),
      columns: { id: true },
    });
    if (!stillExists) {
      logger.warn({ teamId }, "Team highlight: team was deleted mid-generation — discarding output");
      return;
    }

    const objectPath = await uploadHighlight(outPath, team.ownerId);

    await setTeamStatus(teamId, "ready", {
      highlightObjectPath: objectPath,
      highlightError: null,
    });
    logger.info(
      { teamId, games: videoGames.length, segments: allSegPaths.length },
      "Season highlight reel generated",
    );

    // Send a push notification to the coach — best-effort, never throws.
    await maybeSendTeamHighlightNotification(team);
  } catch (err) {
    const message =
      err instanceof HighlightError
        ? err.message
        : "Highlight generation failed. Please try again.";
    logger.error({ err, teamId }, "Season highlight generation failed");
    await setTeamStatus(teamId, "failed", { highlightError: message }).catch(() => {});
    throw err;
  } finally {
    teamHighlightOwners.delete(teamId);
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

/**
 * Trigger a background encode of ALL proxy chunks for a long game and upload
 * them to GCS one at a time (deleteAfterUpload=true keeps peak /tmp usage at
 * source + ≤1 chunk). Unlike ensureGameProxyInBackground this never tries to
 * download and concat all chunks locally, so it is safe for games of any
 * length on RAM-backed /tmp.
 *
 * No-ops if a build (proxy or HLS) is already in progress for this game, or
 * if all estimated chunks are already in GCS.
 */
export function ensureAllProxyChunksInBackground(
  gameId: number,
  ownerId: number,
  videoObjectPath: string,
  durationMs: number,
): void {
  if (
    activeReelGames.has(gameId)
    || backgroundProxyBuilds.has(gameId)
    || backgroundHlsBuilds.has(gameId)
  ) return;
  backgroundHlsBuilds.add(gameId);
  const abortController = new AbortController();
  hlsBuildAbortControllers.set(gameId, abortController);
  (async () => {
    // Fast-path: sentinel already present means a prior run completed the build.
    // getReadyProxyChunkCount reads the sentinel, not a duration estimate.
    const existingCount = await getReadyProxyChunkCount(gameId, ownerId, durationMs);
    if (existingCount > 0) {
      logger.info({ gameId, existingCount }, "HLS chunk build: sentinel present — skipping");
      return;
    }

    const durationSec = durationMs / 1000;
    const numChunksGuess = Math.max(1, Math.ceil(durationSec / HLS_SEGMENT_DURATION_SEC));
    const existFlags = await Promise.all(
      Array.from({ length: numChunksGuess }, (_, i) =>
        hlsSegmentReadyInGcs(ownerId, gameId, i),
      ),
    );

    if (existFlags.every(Boolean)) {
      // All estimated chunks are already in GCS (built by a prior run or the
      // highlight/lowlight pipeline).  Probe past the estimate for the true
      // count, then write the sentinel so future polls resolve immediately.
      let trueCount = numChunksGuess;
      while (
        trueCount < numChunksGuess + 50 &&
        await hlsSegmentReadyInGcs(ownerId, gameId, trueCount)
      ) {
        trueCount++;
      }
      logger.info({ gameId, trueCount }, "HLS chunk build: all estimated chunks in GCS — writing sentinel");
      const recoveredDurations = await readPlayableHlsSegmentDurations(
        gameId, ownerId, durationMs,
      );
      if (recoveredDurations.length < trueCount) {
        throw new Error("Recovered HLS chunks are missing exact duration metadata");
      }
      await writeHlsSentinel(ownerId, gameId, trueCount, recoveredDurations.slice(0, trueCount));
      return;
    }

    const firstMissing = existFlags.findIndex((e) => !e);
    const workDir = path.join(
      os.tmpdir(),
      `video-proxy-enc-${gameId}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    await fs.mkdir(workDir, { recursive: true });
    logger.info({ gameId, firstMissing, numChunksGuess }, "HLS chunk build: starting background encode");
    try {
      // Encode in small batches. Each invocation releases the global ffmpeg
      // queue so another requested game can produce its first playable segment
      // instead of waiting behind this game's entire transcode.
      const actualNumChunks = await withObjectRangeServer(
        videoObjectPath,
        abortController.signal,
        async (srcUrl) => {
          let nextMissing = firstMissing;
          while (true) {
            if (abortController.signal.aborted) throw new HighlightError("Cancelled");
            logger.info(
              { gameId, firstMissing: nextMissing },
              "HLS chunk build: waiting for bounded ffmpeg batch",
            );
            const batch = await encodeChunksToGcs(
              gameId, ownerId, srcUrl, workDir,
              existFlags, nextMissing,
              /* deleteAfterUpload */ true,
              /* signal */ abortController.signal,
              /* maxDurationSec */ undefined,
              HLS_SEGMENT_DURATION_SEC,
              (chunkIndex) => makeHlsChunkGcsPath(ownerId, gameId, chunkIndex),
              HLS_FFMPEG_BATCH_DURATION_SEC,
            );
            if (batch.actualNumChunks === nextMissing) return nextMissing;
            nextMissing = batch.actualNumChunks;
          }
        },
      );
      if (abortController.signal.aborted) throw new HighlightError("Cancelled");
      const allDurations = await readPlayableHlsSegmentDurations(gameId, ownerId, durationMs);
      if (allDurations.length < actualNumChunks) {
        throw new Error("Completed HLS chunks are missing exact duration metadata");
      }
      await assertOwnerMediaWritesAllowed(ownerId);
      await writeHlsSentinel(ownerId, gameId, actualNumChunks, allDurations.slice(0, actualNumChunks));
      logger.info({ gameId, actualNumChunks }, "HLS chunk build: complete — sentinel written");
    } finally {
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  })()
    .catch((err) => logger.error({ err, gameId }, "HLS chunk build: failed"))
    .finally(() => {
      backgroundHlsBuilds.delete(gameId);
      hlsBuildAbortControllers.delete(gameId);
    });
}

// ---------------------------------------------------------------------------
// HLS build-completion sentinel
//
// The sentinel is a small JSON object uploaded to GCS by
// ensureAllProxyChunksInBackground after encodeChunksToGcs returns.  It
// records the EXACT chunk count produced by the encoder — not a duration
// estimate — so getReadyProxyChunkCount never returns the wrong count.
//
// Why a sentinel instead of probing GCS chunk existence?
//   • Duration-estimated chunk counts can be wrong in either direction.
//   • Underestimate: the source is longer than videoDurationMs says, so extra
//     chunks are produced that the estimate doesn't cover — probing stops
//     too early and returns a truncated count.
//   • Overestimate: the source is shorter, so estimated tail chunks never
//     exist — probing sees a gap and returns -1 forever, restarting the job
//     on every poll and never enabling playback.
//   • The sentinel path embeds PROXY_VERSION so a codec change automatically
//     invalidates old sentinels.
// ---------------------------------------------------------------------------

/** GCS path for the HLS build-completion sentinel for a game. */
export function makeHlsSentinelGcsPath(ownerId: number, gameId: number): string {
  return `/objects/uploads/${ownerId}/proxy_hls_done_v${PROXY_VERSION}_s${HLS_SEGMENT_DURATION_SEC}_${gameId}.json`;
}

/**
 * Shape of the HLS build-completion sentinel stored in GCS.
 * `segmentDurationsSec[i]` is the actual duration of chunk i as probed by
 * ffprobe immediately after the encoder wrote each local file.  This value
 * is used verbatim in `#EXTINF` so AVPlayer's seek table is accurate.
 */
export interface HlsSentinel {
  chunkCount: number;
  /** Actual ffprobe-measured duration (seconds) for each chunk, in order. */
  segmentDurationsSec: number[];
}

/**
 * Upload the build-completion sentinel to GCS.  Must be called AFTER all
 * proxy chunks are safely in GCS so the sentinel is always consistent.
 *
 * `segmentDurationsSec` must have exactly `chunkCount` entries.  For chunks
 * that were already in GCS before this encode run (indices 0..firstMissing-1),
 * pass PROXY_CHUNK_DURATION_SEC as the approximation — only newly encoded
 * chunks have exact ffprobe measurements.
 */
export async function writeHlsSentinel(
  ownerId: number,
  gameId: number,
  chunkCount: number,
  segmentDurationsSec: number[],
): Promise<void> {
  await assertOwnerMediaWritesAllowed(ownerId);
  const sentinel: HlsSentinel = { chunkCount, segmentDurationsSec };
  const tmpFile = path.join(os.tmpdir(), `hls_sentinel_${gameId}_${Date.now()}.json`);
  await fs.writeFile(tmpFile, JSON.stringify(sentinel));
  try {
    await assertOwnerMediaWritesAllowed(ownerId);
    await objectStorageService.uploadLocalFileToObjectPath(
      tmpFile,
      makeHlsSentinelGcsPath(ownerId, gameId),
      "application/json",
    );
  } finally {
    await fs.unlink(tmpFile).catch(() => {});
  }
}

/**
 * Read the HLS build-completion sentinel from GCS and return its parsed data,
 * or null if the sentinel does not exist or is corrupt.
 *
 * The playlist route uses this to emit exact `#EXTINF` values and
 * `#EXT-X-TARGETDURATION` — no duration estimates, no GCS chunk probing.
 */
export async function readHlsSentinel(
  ownerId: number,
  gameId: number,
): Promise<HlsSentinel | null> {
  try {
    const file = await objectStorageService.getObjectEntityFile(
      makeHlsSentinelGcsPath(ownerId, gameId),
    );
    const [buf] = await file.download();
    const parsed = JSON.parse(buf.toString()) as Partial<HlsSentinel>;
    if (
      typeof parsed.chunkCount === "number" &&
      parsed.chunkCount > 0 &&
      Array.isArray(parsed.segmentDurationsSec) &&
      parsed.segmentDurationsSec.length === parsed.chunkCount &&
      parsed.segmentDurationsSec.every((d) => typeof d === "number")
    ) {
      return { chunkCount: parsed.chunkCount, segmentDurationsSec: parsed.segmentDurationsSec };
    }
  } catch {
    // Sentinel absent or corrupt — build not yet complete (or not started).
  }
  return null;
}

/**
 * Returns the chunk count from the GCS sentinel, or -1 if not ready.
 * Delegates entirely to readHlsSentinel — no duration estimation.
 * `durationMs` is kept for call-site compatibility but is not used.
 */
export async function getReadyProxyChunkCount(
  gameId: number,
  ownerId: number,
  _durationMs: number,
): Promise<number> {
  const sentinel = await readHlsSentinel(ownerId, gameId);
  return sentinel?.chunkCount ?? -1;
}

/**
 * Returns the number of consecutive HLS-ready chunks starting at chunk zero.
 * Unlike getReadyProxyChunkCount, this intentionally allows a still-running
 * encode to become playable before the final completion sentinel is written.
 */
export async function getPlayableProxyChunkCount(
  gameId: number,
  ownerId: number,
  durationMs: number,
): Promise<number> {
  const sentinel = await readHlsSentinel(ownerId, gameId);
  if (sentinel) return sentinel.chunkCount;
  return (await readPlayableHlsSegmentDurations(gameId, ownerId, durationMs)).length;
}

/**
 * Exact durations for every consecutive playback segment whose media and
 * metadata sidecar have both completed uploading.
 */
export async function readPlayableHlsSegmentDurations(
  gameId: number,
  ownerId: number,
  durationMs: number,
): Promise<number[]> {
  const estimatedCount = Math.max(
    1,
    Math.ceil(durationMs / 1000 / HLS_SEGMENT_DURATION_SEC),
  );
  const durations: number[] = [];
  for (let i = 0; i < estimatedCount + 50; i++) {
    try {
      const file = await objectStorageService.getObjectEntityFile(
        makeHlsSegmentMetadataGcsPath(ownerId, gameId, i),
      );
      const [buf] = await file.download();
      const parsed = JSON.parse(buf.toString()) as { durationSec?: unknown };
      if (typeof parsed.durationSec !== "number" || parsed.durationSec <= 0) break;
      durations.push(parsed.durationSec);
    } catch {
      break;
    }
  }
  return durations;
}

const backgroundHlsBuilds = new Set<number>();

/**
 * Download the GCS proxy chunk at `chunkGcsPath` to a local temp file
 * (ref-counted; shared with concurrent callers) and return its local path
 * plus a release function that must be called when done.
 */
export async function acquireProxyChunkLocally(
  chunkGcsPath: string,
): Promise<{ localPath: string; release: () => Promise<void> }> {
  const localPath = await _acquireSharedChunk(chunkGcsPath);
  return { localPath, release: () => _releaseSharedChunk(chunkGcsPath) };
}
