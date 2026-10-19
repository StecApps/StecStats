import { countEligibleMoments, countLowlightMoments, generateHighlight, generateLowlight } from "./highlightGenerator";
import { launchReelJob } from "./reelLease";

/**
 * Called only after an authorized video's attachment has committed. The idle-only
 * database claim makes upload retries safe even across server instances.
 * A launch persists a queued lease before returning; generation runs server-side.
 */
export async function queueUploadedGameReels(gameId: number): Promise<void> {
  if (await countEligibleMoments(gameId) > 0) {
    await launchReelJob(gameId, "highlight", {
      highlightError: null,
      highlightNotificationSent: false,
    }, undefined, { generate: generateHighlight, cancelRun: () => {} }, true);
  }
  if (await countLowlightMoments(gameId) > 0) {
    await launchReelJob(gameId, "lowlight", {
      lowlightError: null,
    }, undefined, { generate: generateLowlight, cancelRun: () => {} }, true);
  }
}
