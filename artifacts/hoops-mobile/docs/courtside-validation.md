# Courtside recording and scoring changes

## Scope

Mobile only. No API server, web app, database, release, store build, submission,
or OTA update. The root pnpm lockfile changes only to register the mobile app's
Expo-compatible screen-orientation and keep-awake dependencies.

The existing durable recording storage, per-clip recovery journal, streaming
whole-file upload, per-game recovery queue and checked reel-start transitions
remain in place.

## Behavior

- Lock one exact screen/capture orientation before the first recording. Keep
  that movie orientation across local interruption and lens-switch segments.
  Suggest landscape before phone portrait capture; keeping portrait is allowed.
  iPad remains landscape. Live's existing frame rotation is not changed.
- Keep the scorekeeper awake while focused, including when the game clock is
  paused. Finalize an active local movie before unlocking on exit. Release
  keep-awake and orientation ownership after leaving the scorekeeper.
- A fixed recording orientation does not physically stabilize a camera: turning
  the device still changes framing. Keep the device in the chosen position
  during play. Do not promise horizon correction.
- Use a single 600-point short-edge tablet rule. Interactive targets have a
  minimum of 44 points; primary phone controls are at least 60 points high and
  tablet primary controls 72. Counting cards wrap to preserve button widths.
  Stats scroll; controls and scoreboard are outside the camera preview.
- Recording elapsed time uses the video timeline, not the game clock. Pausing
  the clock leaves recording active; Save Game ends recording.
- Undo removes the latest matching positive event for that player/stat, as well
  as adjusting the total. Player selection adds light haptic feedback.

## Automated checks

Commands run from the workspace using the mobile package filter:

    pnpm --filter @workspace/hoops-mobile run typecheck
    pnpm --filter @workspace/hoops-mobile exec jest --config jest.config.js --runInBand --forceExit
    pnpm --filter @workspace/hoops-mobile exec expo export --platform ios --output-dir /tmp/stec-courtside-ios --max-workers 2
    pnpm --filter @workspace/hoops-mobile exec expo export --platform android --output-dir /tmp/stec-courtside-android --max-workers 2

- Typecheck passed.
- iOS and Android JavaScript/Hermes exports passed. These are not native builds.
- Pre-edit baseline: 527 tests passed, 26 failed; 55 suites passed, 10 failed.
- Final full run: 594 tests passed, 26 failed; 59 suites passed, 10 failed.
- All 67 new tests passed. Exact failing test names matched the baseline.
- Three of the failing suites fail during loading and contain no executed test
  cases; this also existed in the baseline.
- Existing UI tests were updated for the moved toolbar, orientation policy and
  larger wrapping controls, using accessibility labels rather than child indices.
- Jest used forceExit because the existing suite retains native/mock handles.
- Browser preview remained on a loading screen; it did not validate a signed-in
  scorekeeper or camera. No claim of visual/native device validation.

Baseline failing areas: OTP autofill, player refetch, draft recovery, photo
uploads, local-film handoff assertions, HLS playback, a stale iPad runtime/build
assertion, and the existing cold-open/fresh-install suite-loading failures.

## Next native build and device acceptance

A new native binary is required for the screen-orientation dependency and the
new HoopsCamera methods. Regenerate native projects from app.json so the
screen-orientation plugin and existing recording-safety plugin are applied.
Retain the production update channel, runtime and backup-exclusion configuration
as already configured. No version/channel/runtime changes were made here.
Do not deliver this JavaScript to an older native binary as an OTA.

Still requires real iPhone, Android phone and iPad testing:

1. Start landscape-left/right and phone portrait; play the original saved file
   and confirm orientation, audio and full duration.
2. Rotate mid-recording, pause the clock, trigger a call/background interruption,
   resume, save and inspect all resulting segments/reels. Confirm the screen
   stays locked and metadata stays consistent until Save/Exit.
3. Leave the device untouched to confirm auto-lock is prevented while scoring;
   confirm normal auto-lock and screen rotation return after leaving.
4. Test a small iPhone, landscape and large accessibility text for actual
   wrapping, scrolling, touch accuracy and visible camera framing.
5. Verify haptics on supported phones and all Save/Exit confirmations.
6. Record and upload a full-length game, then verify recovery/cleanup and
   highlight/lowlight generation. Native compilation, camera codecs, background
   transfer and hardware interruptions cannot be established by JS exports.
