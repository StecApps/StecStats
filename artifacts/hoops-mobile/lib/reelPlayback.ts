/**
 * True while someone is part-way through a reel. A reel starts from the
 * internet while a copy downloads. Swapping to that copy as it lands sends the
 * video back to 0:00, so a reel in use keeps the source it started with. The
 * saved copy is used the next time it opens, or if the stream breaks.
 */
export function isWatchingReel(
  attachedSource: string | null,
  player: { playing: boolean; currentTime: number },
): boolean {
  if (!attachedSource) return false;
  return player.playing || player.currentTime > 0.25;
}

/** Where to pick up from the saved copy when the stream breaks mid-watch, or null. */
export function streamBreakPosition(
  attachedSource: string | null,
  lastPosition: number,
  downloadStatus: string | undefined,
): number | null {
  if (!attachedSource || attachedSource.startsWith('file:') || !(lastPosition > 0.25)) return null;
  return downloadStatus === 'queued' || downloadStatus === 'downloading' || downloadStatus === 'downloaded'
    ? lastPosition
    : null;
}
