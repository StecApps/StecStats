import { and, eq } from "drizzle-orm";
import { db, gamesTable, usersTable } from "@workspace/db";
import { ObjectStorageService } from "./objectStorage";
import { ObjectPermission } from "./objectAcl";
import { retainGameMasterFilm } from "./gameFilmRetention";
import { captureAndInvalidateHighlight, captureAndInvalidateLowlight } from "./highlightDerivatives";
import {
  cancelHighlightGeneration, cancelHighlightRun, cancelLowlightRun,
  generateHighlight, generateLowlight,
} from "./highlightGenerator";
import { launchReelJob } from "./reelLease";
import { logger } from "./logger";
import { parseApprovedFilmReplacement } from "./approvedFilmReplacementPlan";

/**
 * Operator-approved replacement of one already-rebuilt film. No public route,
 * no user impersonation, and no heavy encoding on the live worker.
 * Compare-and-swap makes the approval harmless on subsequent deployments.
 */
export async function applyApprovedFilmReplacement(): Promise<void> {
  const raw = process.env.APPROVED_FILM_REPLACEMENT;
  if (process.env.NODE_ENV !== "production" || !raw) return;
  const plan = parseApprovedFilmReplacement(raw);
  const existing = await db.query.gamesTable.findFirst({
    where: and(eq(gamesTable.id, plan.gameId), eq(gamesTable.ownerId, plan.ownerId)),
  });
  if (!existing || existing.videoObjectPath !== plan.expectedObjectPath) {
    logger.info({ gameId: plan.gameId }, "Approved film replacement already applied or source changed; skipping");
    return;
  }
  const storage = new ObjectStorageService();
  const replacement = await storage.getObjectEntityFile(plan.replacementObjectPath);
  const [metadata] = await replacement.getMetadata();
  if (
    metadata.contentType !== "video/mp4"
    || Number(metadata.size) <= 0
    || metadata.metadata?.recoveryDurationMs !== String(plan.durationMs)
    || metadata.metadata?.recoveryGameId !== String(plan.gameId)
    || metadata.metadata?.recoveryOriginalPath !== plan.expectedObjectPath
    || !await storage.canAccessObjectEntity({
      userId: String(plan.ownerId), objectFile: replacement, requestedPermission: ObjectPermission.READ,
    })
  ) throw new Error("Approved replacement object failed ownership or verified-recovery checks");

  const changed = await db.transaction(async tx => {
    const [owner] = await tx.select({ status: usersTable.deletionStatus }).from(usersTable)
      .where(eq(usersTable.id, plan.ownerId)).for("update");
    if (!owner || owner.status !== "active") throw new Error("Replacement owner is not active");
    const [game] = await tx.select().from(gamesTable)
      .where(and(eq(gamesTable.id, plan.gameId), eq(gamesTable.ownerId, plan.ownerId))).for("update");
    if (!game || game.videoObjectPath !== plan.expectedObjectPath) return false;
    // Old downloads can continue. Retain both films; change no stats/events.
    await retainGameMasterFilm(tx, plan.ownerId, plan.gameId, plan.expectedObjectPath);
    await retainGameMasterFilm(tx, plan.ownerId, plan.gameId, plan.replacementObjectPath);
    await captureAndInvalidateHighlight(tx, plan.gameId, plan.ownerId, () => true, { highlightStatus: "queued" });
    await captureAndInvalidateLowlight(tx, plan.gameId, plan.ownerId, () => true, { lowlightStatus: "queued" });
    await tx.update(gamesTable).set({
      videoObjectPath: plan.replacementObjectPath,
      videoDurationMs: plan.durationMs,
      videoProxyObjectPath: null,
      videoProxyVersion: null,
    }).where(and(eq(gamesTable.id, plan.gameId), eq(gamesTable.ownerId, plan.ownerId)));
    return true;
  });
  if (!changed) return;
  cancelHighlightGeneration(plan.gameId);
  await launchReelJob(plan.gameId, "highlight", {}, undefined, {
    generate: generateHighlight, cancelRun: cancelHighlightRun,
  });
  await launchReelJob(plan.gameId, "lowlight", {}, undefined, {
    generate: generateLowlight, cancelRun: cancelLowlightRun,
  });
  logger.info({ gameId: plan.gameId }, "Approved film replacement attached; both reels queued");
}