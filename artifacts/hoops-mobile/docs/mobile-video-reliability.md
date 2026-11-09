# Mobile video saving and recovery

This change is confined to hoops-mobile. No API, web, database, catalog, release,
store submission, or OTA update is part of it.

## Next native store build (not started here)

1. Use the existing release/CI process with the **production** build profile.
   Increase the store build number/version code as required by the stores,
   with isolated runtime `1.0.0-daily-20260961` and the production update channel.
2. Regenerate/synchronize native projects from app.json so the local HoopsCamera
   module, expo-file-system, expo-updates and withRecordingSafety plugin are
   included. Do not reuse a previous archive: native storage APIs and disabled
   updates cannot be fixed by JS in an old installed binary.
3. Inspect the release archive/APK: updates enabled, update URL matches app.json,
   runtime matches above, request header expo-channel-name=production. Confirm
   Android recording_backup_rules and recording_extraction_rules are included.
4. Install a signed release on physical iOS and Android devices before release.
   Confirm update checks run using a compatible test update through the approved
   release process. No test or production OTA has been sent by this work.

The config plugin preserves native values on future prebuilds. Generated native
projects remain ignored; the local Swift module source is retained in Git.
Compatible JS updates can work after the new binary is installed; future native
module changes still require a native build and runtime compatibility review.

## Upload limits that still exist

Uploads stream a local file through the filesystem's native binary uploader.
iOS requests an OS background URLSession; Android uses native file streaming,
but this is not an Android foreground upload service. The OS can stop transfers,
especially after force-quit. Recovery on launch/foreground/connectivity return
restarts the incomplete file from zero. Completed recording segments are skipped.
The signed upload URL is short-lived: obtain a fresh one for every restart.
Progress is bytes sent, not durable storage acknowledgement; 100% is reported
only after the storage server returns success.

Android writes a pre-capture game intent as well as a per-finished-clip journal.
On launch, it can find a completed Expo Camera cache file whose JS callback
never ran and move it into durable storage. A file killed before MP4 finalization
may still be unplayable; this is not a guarantee of recovery of an unfinished
camera file.

The existing server merge endpoint caps combined inputs at 4 GiB. A single large
file can use the existing PUT without that merge, but a multi-segment game above
the merge limit still needs separately approved server work. Local footage must
remain on device when a merge fails.

## Separately scoped true-resume server support (not implemented)

Add an authenticated endpoint that reserves an owner-scoped storage object and
initiates a GCS resumable-upload session. Return its session capability and object
path; persist the capability securely on the phone. Query the accepted offset
after reconnect/relaunch and send bounded file ranges from that offset. Preserve
existing PUT routes and game-attachment routes.

This can be additive, but **cannot ignore the current account-deletion boundary**:
the existing direct-upload reservation expires after 30 seconds; a resumable
session can remain writable far longer. Design cancellation/revocation and
deletion coordination before enabling it. A database schema change is not
intrinsically required by GCS resumable uploads, but safe session lifecycle and
cross-instance cancellation may warrant a durable session table. That choice
needs a separate server design/approval, not a promise of “no database changes.”

## Physical-device acceptance still required

- 60–90 minute capture: verify playable duration, audio, event alignment, disk
  consumption, upload completion, both reels and local-copy cleanup.
- Screen lock, incoming call, camera interruption and resumed segments: every
  finalized clip must retain a game recovery record. A force-kill before a camera
  file finalizes cannot be guaranteed to produce a playable video.
- Kill/reopen between clip finalization and End Game; preserve several games.
- Real low storage, iCloud/Android backup exclusion and full local disk errors.
- iOS background transfer with the screen locked; Android foreground/background
  behavior under battery restrictions; offline/reconnect restart and cancellation.
- Actual notification delivery with permission granted and a cold-start tap
  opening the correct signed-in game.
- Native iOS/Android compilation and release update behavior. JS export and unit
  tests do not compile Swift/Kotlin or establish these hardware guarantees.
