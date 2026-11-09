/** Must be called directly in a tap handler. Do not fetch files/tokens first:
 * iOS discards transient user activation across those awaits. */
export async function shareReelLink(url: string, title: string) {
  if (typeof navigator.share === "function") {
    try { await navigator.share({ title, url }); return "shared" as const; }
    catch (err) { if (err instanceof Error && err.name === "AbortError") return "cancelled" as const; }
  }
  await navigator.clipboard.writeText(url);
  return "copied" as const;
}
