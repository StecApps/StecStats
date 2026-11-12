---
name: Game highlight reel pipeline
description: How the good-plays MP4 is generated, and the robustness rules around its status field
---

# Game highlight reel

## Free throws remain separate from normal-play windows

Keep free throws at three seconds before the tap and one second after for both highlights and lowlights. Never let an overlapping and-one free throw absorb, shorten, or replace the made basket's normal-play clip; preserve a separate free-throw clip.

**Why:** The user explicitly requested short free-throw clips to avoid overlong reels and later reported that an and-one basket was missed. The distinct shot and free throw need their own windows.

**How to apply:** Keep FT timing independent when changing normal-play windows; overlapping clips may repeat some footage, but must not omit either play.

Turns a recorded game into one shareable MP4 of only good plays (made shots, rebounds, assists, steals, blocks; excludes misses/turnovers), with a burned-in caption per clip ("PlayerName — StatLabel"). Server builds it with ffmpeg (per-event windows, overlapping windows merged into segments, drawtext via textfile, TS segments concat to faststart MP4), uploads to object storage, tracks status in DB.

## Cut clips from the per-game proxy, never the raw source (2026-07)
Reel jobs must extract clips from the compressed seekable proxy MP4 (the film-room file, already at reel output resolution, chunk-resumable build persisted in GCS), falling back to the raw source only if proxy acquisition fails. The proxy build itself must download the source locally first (signed-URL streaming EOFs in prod — see gcs-signed-url-range-requests.md).
**Why:** re-encoding clips from a multi-GB raw source under CPU contention (proxy encode + deploy-overlap instance) blew the per-process ffmpeg timeout and failed every reel in prod. Proxy has no rotate tag, timeline == source timeline, so offsets/transpose logic stay correct.

## Watchdog catches must not overwrite specific errors
The fire-and-forget `Promise.race([job, timeout])` catch must check `err.message === "timeout"` before stamping "Generation timed out"; the generators already write a specific failed status before rethrowing. Stamping unconditionally masks every real error as a timeout.

## Highlight status is a fire-and-forget state machine — two rules keep it honest
**Rule 1 — a `processing` status must be recoverable.** The in-process in-flight guard is ephemeral; if the server restarts mid-job the DB stays `processing` forever and the user can never regenerate. Fix: persist a start timestamp and treat `processing` older than a timeout as abandoned/retryable — and the stale window must EXCEED the job watchdog (140 min stale > 130 min watchdog), or a deploy-overlap instance stamps "failed" over a legitimately running first-run proxy build.
**Why:** without this, one crash permanently bricks a game's reel with no user-facing recovery.

**Rule 2 — editing a game must invalidate its reel.** The game PATCH handler clears highlightObjectPath/status/error/startedAt, because the stored MP4 reflects the old events/video. Otherwise a stale `ready` reel keeps serving after stats/video change.
**How to apply:** any new field that changes what the reel would contain must also reset the highlight fields in the same update.

## "Share" silently did nothing on iPhone/iPad (2026-07-10)
The client's Share button called `await fetch(...)` + `await res.blob()` to build a `File` *before* calling `navigator.share({ files: [...] })`. On iOS Safari, the "user activation" granted by the tap that triggered the click handler expires once you await a network request in between — `share()` then throws (or is simply refused) with no visible error if the catch path swallows it. **Fix:** prefetch the highlight MP4 into an in-memory blob cache as soon as its status flips to `ready` (a `useEffect`, not on click), so by the time the user taps Share the blob is already available and `navigator.share()` can be called with a minimal gap after the tap.
**Also:** the plain `<a download>` fallback (and the Download button) is unreliable on iOS Safari regardless — WebKit largely ignores the HTML `download` attribute for video and just opens/plays the file. Server-side fix: the object-serving route accepts `?download=<filename>` and only then sets `Content-Disposition: attachment` (kept conditional so the same route can still serve inline `<video src>` playback without forcing a download).

## Native iOS playback uses an atomic standalone-clip manifest
Keep the combined Highlight MP4 for sharing, YouTube, downloads, web, and legacy fallback, but publish independently encoded H.264/AAC MP4 clips for native iOS playback. Publish the ordered manifest only in the same run-token-fenced update that marks the combined reel ready.

**Why:** A complete, packet-valid continuous MP4 repeatedly stopped near 30 seconds in iOS AVPlayer. Independent clips plus explicit app-controlled advancement remove stitched-file duration and transition handling from the App Review path.

**How to apply:** Validate every clip independently before upload, store clips in an owner/game/run namespace, and expose them only by an owner-authorized manifest index. Any mutation or deletion must lock the game row, capture current derivative paths, and fence the run in one transaction before post-commit cleanup.
