/**
 * Where each separately recorded part sits on a combined game's timeline.
 *
 *   0 ............... offsetMs ........................................ end
 *   | plays with no film | part A's film | part B's film | ...
 *
 * `offsetMs` is saved as the game's videoOffsetMs, so every reader that already
 * understands "this play happened before the recording started" skips the plays
 * that have no footage. A part's plays can therefore never be cut from another
 * part's film, which is what happened when one half had no video.
 */
export const OFF_FILM_GAP_MS = 30_000;
/** Same allowance reels use for a tag just after the last recorded frame. */
const END_TOLERANCE_MS = 2_000;

export type LayoutPart = {
  gameId: number;
  /** Start of this part's film on the combined timeline; null while it has none. */
  filmStartMs: number | null;
  filmDurationMs: number | null;
  /** combined time = part time + offShiftMs, for plays without footage. */
  offStartMs: number | null;
  offEndMs: number | null;
  offShiftMs: number | null;
};
export type CombineLayout = { version: 1; offsetMs: number; parts: LayoutPart[] };

export type PartTiming = {
  gameId: number;
  /** Length of the film being used for this part; null when it has no film in use. */
  filmDurationMs: number | null;
};
/** A play timed on its own part's recording. */
export type PartEvent<T> = { gameId: number; partTimeMs: number; event: T };

function onFilm(partTimeMs: number, durationMs: number | null): boolean {
  return durationMs != null && partTimeMs >= 0 && partTimeMs < durationMs + END_TOLERANCE_MS;
}

export function buildCombineLayout<T>(
  parts: PartTiming[],
  events: PartEvent<T>[],
): { layout: CombineLayout; events: Array<{ event: T; videoTimestampMs: number }> } {
  let cursor = 0;
  const laid: LayoutPart[] = parts.map((part) => {
    const off = events
      .filter((e) => e.gameId === part.gameId && !onFilm(e.partTimeMs, part.filmDurationMs))
      .map((e) => e.partTimeMs);
    if (off.length === 0) {
      return { gameId: part.gameId, filmStartMs: null, filmDurationMs: part.filmDurationMs, offStartMs: null, offEndMs: null, offShiftMs: null };
    }
    const first = off.reduce((a, b) => Math.min(a, b));
    const last = off.reduce((a, b) => Math.max(a, b));
    // Keep the part's own clock when nothing comes before it, so stats-only
    // games read the same times as before.
    const shift = cursor + (first < 0 ? -first : 0);
    const start = cursor;
    cursor = shift + last + OFF_FILM_GAP_MS;
    return { gameId: part.gameId, filmStartMs: null, filmDurationMs: part.filmDurationMs, offStartMs: start, offEndMs: cursor, offShiftMs: shift };
  });
  // Without any film there is nothing to offset against.
  const offsetMs = parts.some((p) => p.filmDurationMs != null) ? cursor : 0;
  let filmCursor = cursor;
  for (const part of laid) {
    if (part.filmDurationMs == null) continue;
    part.filmStartMs = filmCursor;
    filmCursor += part.filmDurationMs;
  }
  const byGame = new Map(laid.map((part) => [part.gameId, part]));
  const placed = events.map(({ gameId, partTimeMs, event }) => {
    const part = byGame.get(gameId)!;
    const videoTimestampMs = onFilm(partTimeMs, part.filmDurationMs)
      // A tag in the last-frame allowance must stay inside its own film.
      ? part.filmStartMs! + Math.min(partTimeMs, Math.max(0, part.filmDurationMs! - 1))
      : part.offShiftMs! + partTimeMs;
    return { event, videoTimestampMs: Math.round(videoTimestampMs) };
  });
  return { layout: { version: 1, offsetMs, parts: laid }, events: placed };
}

/** Which part a play on the combined timeline came from, and when in that part. */
export function toPartTime(layout: CombineLayout, combinedMs: number): { gameId: number; partTimeMs: number } {
  const film = layout.parts.filter((p) => p.filmStartMs != null)
    .sort((a, b) => a.filmStartMs! - b.filmStartMs!);
  if (film.length > 0 && combinedMs >= layout.offsetMs) {
    // Anything past the end belongs to the last film (tagged after it stopped).
    const part = [...film].reverse().find((p) => combinedMs >= p.filmStartMs!) ?? film[0];
    return { gameId: part.gameId, partTimeMs: combinedMs - part.filmStartMs! };
  }
  const off = layout.parts.filter((p) => p.offStartMs != null)
    .sort((a, b) => a.offStartMs! - b.offStartMs!);
  const part = [...off].reverse().find((p) => combinedMs >= p.offStartMs!) ?? off[0];
  if (part) return { gameId: part.gameId, partTimeMs: combinedMs - part.offShiftMs! };
  return { gameId: layout.parts[0].gameId, partTimeMs: combinedMs - layout.offsetMs };
}

/** Re-time saved plays after a part's film arrived or was measured. Keeps later edits. */
export function relayoutCombinedEvents<T extends { videoTimestampMs: number }>(
  previous: CombineLayout,
  parts: PartTiming[],
  events: T[],
): { layout: CombineLayout; events: Array<{ event: T; videoTimestampMs: number }> } {
  return buildCombineLayout(parts, events.map((event) => ({ ...toPartTime(previous, event.videoTimestampMs), event })));
}
