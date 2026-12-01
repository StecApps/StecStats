import { Router, type IRouter, type Request, type Response } from "express";
import { Readable } from "stream";
import { spawn } from "child_process";
import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { and, eq, or } from "drizzle-orm";
import { db, gamesTable, playersTable } from "@workspace/db";
import {
  RequestUploadUrlBody,
  RequestUploadUrlResponse,
} from "@workspace/api-zod";
import { ObjectStorageService, ObjectNotFoundError } from "../lib/objectStorage";
import { ObjectPermission } from "../lib/objectAcl";
import { requireAuth } from "../middlewares/requireAuth";

const router: IRouter = Router();
const objectStorageService = new ObjectStorageService();
const activeConcatOwners = new Set<number>();
let activeConcatJobs = 0;
const MAX_CONCAT_SEGMENTS = 120;
const MAX_CONCAT_BYTES = 4 * 1024 * 1024 * 1024;
const MAX_CONCURRENT_CONCAT_JOBS = 1;
const CONCAT_FFMPEG_TIMEOUT_MS = 5 * 60_000;
const MAX_CONCAT_DIAGNOSTIC_SIZE_LOOKUPS = MAX_CONCAT_SEGMENTS;

type UploadCorrelation = {
  gameId?: number;
  liveSessionCode?: string;
  clientId?: string;
};

function readUploadCorrelation(value: unknown): UploadCorrelation {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const body = value as Record<string, unknown>;
  return {
    ...(Number.isSafeInteger(body.gameId) && Number(body.gameId) > 0
      ? { gameId: Number(body.gameId) }
      : {}),
    ...(typeof body.liveSessionCode === "string"
      ? { liveSessionCode: body.liveSessionCode.slice(0, 128) }
      : {}),
    ...(typeof body.clientId === "string"
      ? { clientId: body.clientId.slice(0, 128) }
      : {}),
  };
}

function safePathHint(value: unknown, index: number): string {
  if (typeof value !== "string") return `<invalid-path-${index}>`;
  // Never put signed URL query strings or fragments in server logs.
  const withoutQuery = value.split(/[?#]/, 1)[0];
  return withoutQuery.length > 240 ? `…${withoutQuery.slice(-240)}` : withoutQuery;
}

async function collectConcatSegmentSizes(segmentPaths: unknown): Promise<{
  segmentSizes: Array<{
    index: number;
    path: string;
    storedSizeBytes: number | null;
    lookup: string;
  }>;
  uninspectedPathCount: number;
}> {
  if (!Array.isArray(segmentPaths)) return { segmentSizes: [], uninspectedPathCount: 0 };
  const inspected = segmentPaths.slice(0, MAX_CONCAT_DIAGNOSTIC_SIZE_LOOKUPS);
  const segmentSizes = await Promise.all(inspected.map(async (value, index) => {
    if (typeof value !== "string") {
      return { index, path: safePathHint(value, index), storedSizeBytes: null, lookup: "invalid-path" };
    }
    try {
      const objectFile = await objectStorageService.getObjectEntityFile(value);
      const [metadata] = await objectFile.getMetadata();
      const storedSizeBytes = Number(metadata.size);
      return {
        index,
        path: safePathHint(value, index),
        storedSizeBytes: Number.isFinite(storedSizeBytes) && storedSizeBytes >= 0
          ? storedSizeBytes
          : null,
        lookup: Number.isFinite(storedSizeBytes) ? "ok" : "missing-size",
      };
    } catch {
      return { index, path: safePathHint(value, index), storedSizeBytes: null, lookup: "not-found-or-unavailable" };
    }
  }));
  return {
    segmentSizes,
    uninspectedPathCount: Math.max(0, segmentPaths.length - inspected.length),
  };
}

async function sendConcatFailure(
  req: Request,
  res: Response,
  status: number,
  reason: string,
  segmentPaths: unknown,
  extra: Record<string, unknown> = {},
): Promise<void> {
  const { segmentSizes, uninspectedPathCount } = await collectConcatSegmentSizes(segmentPaths);
  const fields = {
    status,
    reason,
    userId: req.appUser?.id ?? null,
    ...readUploadCorrelation(req.body),
    pathCount: Array.isArray(segmentPaths) ? segmentPaths.length : 0,
    segmentSizes,
    ...(uninspectedPathCount ? { uninspectedPathCount } : {}),
    ...extra,
  };
  if (status >= 500) req.log.error(fields, "Concat segments request failed");
  else req.log.warn(fields, "Concat segments request rejected");
  res.status(status).json({ error: reason });
}

/**
 * Returns true when the objectPath follows the server-assigned upload
 * convention: /objects/uploads/{ownerId}/{uuid}
 *
 * Upload paths are namespaced by ownerId at URL-generation time so that
 * ownership can be verified from the path alone — even during the window
 * after a signed PUT clears the object's ACL metadata and before the game
 * row that links the path to an owner is saved.
 */
function isOwnedByPath(objectPath: string, ownerId: number): boolean {
  const match = objectPath.match(/^\/objects\/uploads\/(\d+)\//);
  return match !== null && parseInt(match[1], 10) === ownerId;
}

/**
 * POST /storage/uploads/request-url
 *
 * Request a presigned URL for file upload.
 * The client sends JSON metadata (name, size, contentType) — NOT the file.
 * Then uploads the file directly to the returned presigned URL.
 */
router.post("/storage/uploads/request-url", requireAuth, async (req: Request, res: Response) => {
  const parsed = RequestUploadUrlBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Missing or invalid required fields" });
    return;
  }

  try {
    const { name, size, contentType, gameId, liveSessionCode, clientId } = parsed.data;

    const uploadURL = await objectStorageService.getObjectEntityUploadURL(req.appUser!.id);
    const objectPath = objectStorageService.normalizeObjectEntityPath(uploadURL);
    req.log.info({
      userId: req.appUser!.id,
      ...readUploadCorrelation({ gameId, liveSessionCode, clientId }),
      objectPath,
      sizeBytes: size,
      contentType,
    }, "Video upload URL issued");

    res.json(
      RequestUploadUrlResponse.parse({
        uploadURL,
        objectPath,
        metadata: { name, size, contentType },
      }),
    );
  } catch (error) {
    req.log.error({
      err: error,
      userId: req.appUser?.id ?? null,
      ...readUploadCorrelation(req.body),
    }, "Error generating upload URL");
    res.status(500).json({ error: "Failed to generate upload URL" });
  }
});

/**
 * GET /storage/public-objects/*
 *
 * Serve public assets from PUBLIC_OBJECT_SEARCH_PATHS.
 * These are unconditionally public — no authentication or ACL checks.
 * IMPORTANT: Always provide this endpoint when object storage is set up.
 */
router.get("/storage/public-objects/*filePath", async (req: Request, res: Response) => {
  try {
    const raw = req.params.filePath;
    const filePath = Array.isArray(raw) ? raw.join("/") : raw;
    const file = await objectStorageService.searchPublicObject(filePath);
    if (!file) {
      res.status(404).json({ error: "File not found" });
      return;
    }

    const response = await objectStorageService.downloadObject(file);

    res.status(response.status);
    response.headers.forEach((value, key) => res.setHeader(key, value));

    if (response.body) {
      const nodeStream = Readable.fromWeb(response.body as ReadableStream<Uint8Array>);
      nodeStream.pipe(res);
    } else {
      res.end();
    }
  } catch (error) {
    req.log.error({ err: error }, "Error serving public object");
    res.status(500).json({ error: "Failed to serve public object" });
  }
});

/**
 * GET /storage/objects/*
 *
 * Serve object entities from PRIVATE_OBJECT_DIR.
 * These are served from a separate path from /public-objects and can optionally
 * be protected with authentication or ACL checks based on the use case.
 */
router.get("/storage/objects/*path", requireAuth, async (req: Request, res: Response) => {
  try {
    const raw = req.params.path;
    const wildcardPath = Array.isArray(raw) ? raw.join("/") : raw;
    const objectPath = `/objects/${wildcardPath}`;
    const objectFile = await objectStorageService.getObjectEntityFile(objectPath);

    const ownerId = req.appUser!.id;

    // Prefer the authoritative DB ownership link (covers legacy objects that
    // predate ACL metadata being written), falling back to ACL metadata.
    const ownedGame = await db.query.gamesTable.findFirst({
      where: and(
        eq(gamesTable.ownerId, ownerId),
        or(
          eq(gamesTable.videoObjectPath, objectPath),
          eq(gamesTable.highlightObjectPath, objectPath),
          eq(gamesTable.lowlightObjectPath, objectPath),
        ),
      ),
    });

    // Player tracking photos are also stored as private objects.
    const ownedPlayerPhoto = !ownedGame
      ? await db.query.playersTable.findFirst({
          where: and(
            eq(playersTable.ownerId, ownerId),
            eq(playersTable.photoObjectPath, objectPath),
          ),
        })
      : null;

    // Path-based ownership check: upload paths are namespaced as
    // /objects/uploads/{ownerId}/{uuid} by the server at URL-generation time.
    // A signed PUT from GCS overwrites the object's custom metadata, so the
    // ACL set during URL issuance can be cleared.  Verifying the ownerId
    // encoded in the path covers that window (between client PUT and game-row
    // save) without requiring live metadata.
    const ownedByPathConvention = isOwnedByPath(objectPath, ownerId);

    const canAccess =
      ownedByPathConvention ||
      !!ownedGame ||
      !!ownedPlayerPhoto ||
      (await objectStorageService.canAccessObjectEntity({
        userId: String(ownerId),
        objectFile,
        requestedPermission: ObjectPermission.READ,
      }));
    if (!canAccess) {
      res.status(404).json({ error: "Object not found" });
      return;
    }

    const [metadata] = await objectFile.getMetadata();
    const contentType: string = (metadata.contentType as string) || "application/octet-stream";
    const fileSize = Number(metadata.size ?? 0);
    const downloadName = typeof req.query.download === "string" ? req.query.download : null;

    // For video files, redirect to a short-lived signed GCS URL so the client
    // downloads directly from GCS. This avoids Replit's proxy timeout which
    // silently drops large streaming responses after ~1-2 seconds.
    // The auth + ownership check above already ran, so the redirect is safe.
    if (contentType.startsWith("video/")) {
      // GCS V4 signed URLs reject query parameters that weren't part of the
      // signature, so we must NOT append response-content-disposition/-type
      // to the redirect URL (it returns 403 SignatureDoesNotMatch). For named
      // downloads, persist an attachment disposition on the object metadata
      // instead — browsers ignore Content-Disposition for <video> elements
      // and fetch(), so inline playback of the same object is unaffected.
      if (downloadName) {
        const disposition = `attachment; filename="${downloadName.replace(/"/g, "")}"`;
        if ((metadata.contentDisposition as string | undefined) !== disposition) {
          await objectFile.setMetadata({ contentDisposition: disposition });
        }
      }
      // TTL is 3600 s — matches the /games/:id/video-signed-url endpoint and
      // is required for the browser's video element to make Range (seek)
      // requests throughout playback. The browser caches the redirect URL
      // and re-uses it for all subsequent Range reads directly to GCS; a
      // 60 s TTL caused 403s on seeks and resumes after the first minute.
      // Auth + ownership checks above already ran, so the redirect is safe.
      const signedUrl = await objectStorageService.getObjectEntitySignedURL(objectPath, 3600);
      req.log.info({ fileSize, url: req.url }, "storage: redirecting video to signed URL");
      res.redirect(302, signedUrl);
      return;
    }

    if (downloadName) {
      res.setHeader("Content-Disposition", `attachment; filename="${downloadName.replace(/"/g, "")}"`);
    }

    // Always advertise range support so browsers know they can seek video.
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Type", contentType);
    res.setHeader("Cache-Control", "private, max-age=3600");

    const rangeHeader = req.headers["range"];
    req.log.info({ rangeHeader, fileSize, url: req.url }, "storage: serving object");
    if (rangeHeader && fileSize > 0) {
      // Parse "bytes=start-end" — end is optional (means "to EOF").
      const match = rangeHeader.match(/bytes=(\d+)-(\d*)/);
      if (!match) {
        res.status(416).setHeader("Content-Range", `bytes */${fileSize}`).end();
        return;
      }
      const start = parseInt(match[1], 10);
      const end = match[2] ? parseInt(match[2], 10) : fileSize - 1;
      if (start > end || end >= fileSize) {
        res.status(416).setHeader("Content-Range", `bytes */${fileSize}`).end();
        return;
      }
      const chunkSize = end - start + 1;
      res.status(206);
      res.setHeader("Content-Range", `bytes ${start}-${end}/${fileSize}`);
      res.setHeader("Content-Length", chunkSize);
      objectFile.createReadStream({ start, end }).pipe(res);
    } else {
      // Full file — send Content-Length so the browser can show progress.
      if (fileSize > 0) res.setHeader("Content-Length", fileSize);
      res.status(200);
      objectFile.createReadStream().pipe(res);
    }
  } catch (error) {
    if (error instanceof ObjectNotFoundError) {
      req.log.warn({ err: error }, "Object not found");
      res.status(404).json({ error: "Object not found" });
      return;
    }
    req.log.error({ err: error }, "Error serving object");
    res.status(500).json({ error: "Failed to serve object" });
  }
});

/**
 * GET /storage/objects-signed-url/*
 *
 * Returns a short-lived GCS signed URL for a private object as JSON.
 * Runs the same auth + ownership check as GET /storage/objects/* so callers
 * (e.g. mobile video players that cannot send Authorization headers) can fetch
 * the signed URL via an authenticated API call and then stream directly.
 */
router.get("/storage/objects-signed-url/*path", requireAuth, async (req: Request, res: Response) => {
  try {
    const raw = req.params.path;
    const wildcardPath = Array.isArray(raw) ? raw.join("/") : raw;
    const objectPath = `/objects/${wildcardPath}`;
    const objectFile = await objectStorageService.getObjectEntityFile(objectPath);

    const ownerId = req.appUser!.id;

    const ownedGame = await db.query.gamesTable.findFirst({
      where: and(
        eq(gamesTable.ownerId, ownerId),
        or(
          eq(gamesTable.videoObjectPath, objectPath),
          eq(gamesTable.highlightObjectPath, objectPath),
          eq(gamesTable.lowlightObjectPath, objectPath),
        ),
      ),
    });

    const ownedPlayerPhoto = !ownedGame
      ? await db.query.playersTable.findFirst({
          where: and(
            eq(playersTable.ownerId, ownerId),
            eq(playersTable.photoObjectPath, objectPath),
          ),
        })
      : null;

    const canAccess =
      isOwnedByPath(objectPath, ownerId) ||
      !!ownedGame ||
      !!ownedPlayerPhoto ||
      (await objectStorageService.canAccessObjectEntity({
        userId: String(ownerId),
        objectFile,
        requestedPermission: ObjectPermission.READ,
      }));

    if (!canAccess) {
      res.status(404).json({ error: "Object not found" });
      return;
    }

    // 1-hour signed URL — long enough for full game video playback on mobile.
    const url = await objectStorageService.getObjectEntitySignedURL(objectPath, 3600);
    res.json({ url });
  } catch (error) {
    if (error instanceof ObjectNotFoundError) {
      res.status(404).json({ error: "Object not found" });
      return;
    }
    req.log.error({ err: error }, "Error generating signed URL");
    res.status(500).json({ error: "Failed to generate signed URL" });
  }
});

/**
 * POST /storage/concat-segments
 *
 * Accepts an ordered array of object-storage paths for video segments
 * (e.g. two halves recorded via "Start 2nd Half"), concatenates them into
 * a single valid MP4 using ffmpeg's concat demuxer (copy mode — no
 * re-encoding, fast), and stores the result as a new object.
 *
 * Raw Blob concatenation on the client produces invalid MP4 when two
 * separate iOS MediaRecorder sessions are merged; ffmpeg's concat demuxer
 * correctly adjusts the second segment's timestamps so they follow the
 * first, making all events seekable in one continuous video.
 */
router.post("/storage/concat-segments", requireAuth, async (req: Request, res: Response) => {
  const body = req.body && typeof req.body === "object" && !Array.isArray(req.body)
    ? req.body as Record<string, unknown>
    : {};
  const { segmentPaths } = body;

  if (!Array.isArray(segmentPaths) || segmentPaths.length < 2) {
    await sendConcatFailure(
      req, res, 400, "segmentPaths must be an array with at least 2 paths", segmentPaths,
    );
    return;
  }
  if (segmentPaths.length > MAX_CONCAT_SEGMENTS) {
    await sendConcatFailure(
      req, res, 400, `Too many segments (max ${MAX_CONCAT_SEGMENTS})`, segmentPaths,
    );
    return;
  }
  if (
    segmentPaths.some((value: unknown) => typeof value !== "string") ||
    new Set(segmentPaths).size !== segmentPaths.length
  ) {
    await sendConcatFailure(
      req, res, 400, "segmentPaths must contain unique path strings", segmentPaths,
    );
    return;
  }

  const ownerId = req.appUser!.id;
  if (activeConcatOwners.has(ownerId)) {
    await sendConcatFailure(
      req, res, 409, "A video merge is already running for this account", segmentPaths,
    );
    return;
  }
  if (activeConcatJobs >= MAX_CONCURRENT_CONCAT_JOBS) {
    await sendConcatFailure(
      req, res, 503, "Video merging is busy; try again shortly", segmentPaths,
    );
    return;
  }
  activeConcatOwners.add(ownerId);
  activeConcatJobs += 1;
  let tmpDir: string | null = null;

  try {
    // --- Ownership check ---------------------------------------------------
    // Verify every segment path is owned by the requesting user before
    // issuing any signed URLs.  Uses the same DB-first / ACL-fallback pattern
    // as GET /storage/objects/* and GET /storage/objects-signed-url/*.
    let aggregateBytes = 0;
    for (const segPath of segmentPaths as string[]) {
      const ownedByPathConvention = isOwnedByPath(segPath, ownerId);
      const ownedGame = ownedByPathConvention
        ? undefined
        : await db.query.gamesTable.findFirst({
            where: and(
              eq(gamesTable.ownerId, ownerId),
              or(
                eq(gamesTable.videoObjectPath, segPath),
                eq(gamesTable.highlightObjectPath, segPath),
              ),
            ),
          });

      let objectFile;
      try {
        objectFile = await objectStorageService.getObjectEntityFile(segPath);
      } catch {
        await sendConcatFailure(
          req, res, 403, "Forbidden: segment not owned by requesting user", segmentPaths,
        );
        return;
      }

      if (!ownedByPathConvention && !ownedGame) {
        // Fall back to ACL metadata (covers segments not yet linked to a game row).
        const canAccess = await objectStorageService.canAccessObjectEntity({
          userId: String(ownerId),
          objectFile,
          requestedPermission: ObjectPermission.READ,
        });
        if (!canAccess) {
          await sendConcatFailure(
            req, res, 403, "Forbidden: segment not owned by requesting user", segmentPaths,
          );
          return;
        }
      }

      const [metadata] = await objectFile.getMetadata();
      const objectBytes = Number(metadata.size ?? 0);
      if (!Number.isFinite(objectBytes) || objectBytes <= 0) {
        await sendConcatFailure(
          req, res, 400, "A video segment is empty or has invalid metadata", segmentPaths,
        );
        return;
      }
      aggregateBytes += objectBytes;
      if (aggregateBytes > MAX_CONCAT_BYTES) {
        await sendConcatFailure(
          req, res, 413, "Combined video segments are too large to merge", segmentPaths,
        );
        return;
      }
    }
    // ----------------------------------------------------------------------

    // Get 2-hour signed read URLs so ffmpeg can stream directly from GCS
    const signedUrls: string[] = await Promise.all(
      (segmentPaths as string[]).map((p) =>
        objectStorageService.getObjectEntitySignedURL(p, 7200),
      ),
    );

    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "concat-"));
    const fileListPath = path.join(tmpDir, "filelist.txt");
    // Single-quote each URL — GCS signed URLs never contain single quotes
    const fileListContent = signedUrls.map((u) => `file '${u}'`).join("\n");
    await fs.writeFile(fileListPath, fileListContent, "utf8");

    const outPath = path.join(tmpDir, "output.mp4");

    // Concat demuxer with -c copy: fast (no re-encoding), adjusts second
    // segment's timestamps to start at the end of the first segment.
    await new Promise<void>((resolve, reject) => {
      const proc = spawn("ffmpeg", [
        "-f", "concat",
        "-safe", "0",
        "-protocol_whitelist", "file,http,https,tcp,tls,crypto",
        "-i", fileListPath,
        "-c", "copy",
        "-movflags", "+faststart",
        "-y",
        outPath,
      ]);
      let stderr = "";
      let settled = false;
      const timeout = setTimeout(() => {
        if (settled) return;
        proc.kill("SIGKILL");
      }, CONCAT_FFMPEG_TIMEOUT_MS);
      proc.stderr.on("data", (d: Buffer) => {
        stderr = (stderr + d.toString()).slice(-16_384);
      });
      proc.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg exited ${code}: ${stderr.slice(-800)}`));
      });
      proc.on("error", (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(error);
      });
    });

    const objectPath = await objectStorageService.uploadLocalFileAsObjectEntity(
      outPath,
      ownerId,
      "video/mp4",
    );

    await objectStorageService
      .trySetObjectEntityAclPolicy(objectPath, {
        owner: String(ownerId),
        visibility: "private",
      })
      .catch((err) => req.log.error({ err }, "Failed to set concat video ACL"));

    res.json({ videoObjectPath: objectPath });
  } catch (err) {
    await sendConcatFailure(
      req,
      res,
      500,
      "Failed to concatenate video segments",
      segmentPaths,
      { internalError: err instanceof Error ? err.message : String(err) },
    );
  } finally {
    activeConcatOwners.delete(ownerId);
    activeConcatJobs = Math.max(0, activeConcatJobs - 1);
    if (tmpDir) {
      fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
});

export default router;
