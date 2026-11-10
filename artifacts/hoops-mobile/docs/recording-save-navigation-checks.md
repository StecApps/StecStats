# Recording save and navigation checks

## Scope

Mobile only. No API, web, database, version/build number, runtime, or release
configuration changes. No store build, submission, publication, or OTA update.

## Changes

- Uploading has a dedicated Exit action outside the stats scroll area. It writes
  stats to the durable queue before returning to Games; it does not cancel the
  native transfer. The transfer keeps its per-game lease, and completion does
  not navigate an already-exited screen back to the game.
- The finalized-recording flag still prevents capture restarts but no longer
  blocks Save Game retries. Upload failures restore an actionable Save Game
  button; saving stats does not remove the pending recording.
- Landscape gives the preview 60% and controls 40%. Player chips do not shrink
  vertically, and the stats scroll has an explicit zero minimum height.
  During saving, scoring controls and the camera toolbar are hidden so the
  upload/exit controls have the available height.
- Recovery and upload recognize app-owned recording paths from an old iOS app
  container and check the current durable recording directory. Arbitrary
  library/cache media are not redirected.
- All game-event send paths round finite timestamps to whole milliseconds,
  including legacy pending-upload and offline-game records.

## Incident evidence and limits

A read-only runtime investigation found three POST /api/games failures on
2026-11-10 at 02:47 UTC. Their failed game_events inserts contained fractional
video timestamps, while the schema stores integer milliseconds. The underlying
PostgreSQL diagnostic was not logged; the value/schema mismatch establishes the
mobile payload defect. The 10-second retry cadence is consistent with the mobile
offline queue, but logs do not identify its local queue/client ID.

A separate game-video processing download stalled at 02:17 UTC. Evidence does
not establish that this was the reported phone recording or the source of the
exact “unable to load video” message. No server-side fix is included.

Remote server logs cannot inspect an iPhone's sandbox, confirm an intact local
movie, or prove that tonight's recording remains there. Do not uninstall the
app or clear its storage while trying to recover footage.

## Validation

Typecheck, focused save/upload/recovery/layout tests, and iOS JavaScript/Hermes
export were run. A browser preview reached sign-in without a startup crash; it
does not validate the signed-in native scorekeeper or iOS background transfers.

Real-device acceptance still requires:

1. End a landscape iPhone recording, Exit while uploading, switch tabs, and
   verify it completes and attaches to the same game without pulling navigation
   back. Also test a network failure after Exit and reopening for recovery.
2. Force an upload failure, save stats, verify the pending movie remains,
   then retry successfully with no duplicate game or tagged plays.
3. Check iPhone SE dimensions, safe areas, large text, player-row scrolling,
   and 60-point primary targets; repeat on iPad.
4. Verify background/locked-device transfer and a real retained TestFlight
   recording. Unit tests cannot establish filesystem contents on a user's phone.
