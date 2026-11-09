# Next TestFlight build readiness

## Release identity

- iOS build number: `20260961` (latest finished Expo iOS store build checked:
  `20260960`).
- Android version code: `20260961`.
- Updates runtime: `1.0.0-daily-20260961`.
- Updates enabled, check at launch, production channel.
- Explicit local build numbering remains enabled; automatic increment remains
  disabled. Use a new unused number before a later build.

## Native cloud inputs

The app-level `.easignore` excludes only the generated root `ios/` and
`android/` projects, not the nested HoopsCamera native sources. Cloud native
generation must therefore start from `app.json`, including
`withRecordingSafety` and `expo-screen-orientation`.

The `eas-build-pre-install` hook checks the release identity, plugin settings,
module sources and autolinking configuration. In a cloud build it fails
explicitly if a stale generated native project was uploaded. It never deletes
projects or starts a build. If a publishing uploader disregards `.easignore`,
the build must stop rather than silently use stale native settings.

An isolated temporary-copy `expo prebuild --no-install` succeeded for iOS and
Android. The generated projects contained the correct build/version code,
runtime, update settings and Android recording backup exclusions. Expo's Apple
autolinking resolver found HoopsCamera, ExpoKeepAwake and ExpoScreenOrientation.
The local ignored native files were aligned as well, but they are not release
source inputs.

This verifies configuration generation and module discovery, not Xcode/Gradle
compilation, cloud signing, upload, or physical-device behavior.

## Compatibility with the existing server

The mobile YouTube UI uses:

- GET `/api/games/:gameId/youtube-uploads`
- POST `/api/games/:gameId/:mediaKind/upload-youtube` for highlight, lowlight
  and full-game film.

On older servers the highlight POST may exist as a synchronous upload while
the status endpoint is absent. Both mobile submit paths now probe the status
endpoint before POSTing. A missing feature (404/405/501) displays a clear
unavailable message, preserves the video, and does not start the old long
request. Status polling/retries stop on missing-feature responses. Real auth,
quota and transient errors are not classified as missing features.

Lowlight links use the existing authenticated share-token request and the new
public GET `/api/games/public/:shareToken/lowlight`. The app now checks that
the public endpoint supplies a video before opening the share sheet. It does
not send broken lowlight links; users can still save and share the video file.
Highlight link sharing remains unchanged.

Four-second free-throw clips are a server generation change, not a new mobile
endpoint. This binary cannot enable that behavior on the old server or shorten
already-generated reels.

## Validation

- Typecheck passed.
- iOS and Android JavaScript/Hermes exports both passed. These were local
  bundle exports, not native store builds or submissions.
- Focused release/compatibility tests: 48 passed.
- Full suite before changes: 594 passed, 26 failed; 59 suites passed, 10 failed.
- Full suite after changes: 614 passed, 25 failed; 62 suites passed, 9 failed.
- All 19 added tests passed. No new failing test names.
- Updated the existing stale iPad build/runtime assertion; this accounts for
  the one resolved baseline failure.
- Remaining failures existed beforehand: OTP autofill (1), player refetch (4),
  draft recovery (10), photo uploads (8), local-film handoff (1), HLS playback
  (1), plus three cold-open/fresh-install suite-loading errors.
- Browser preview remained blank with DNS resource errors; it did not verify
  the signed-in game screen. Typecheck/tests and native bundle exports are
  separate from browser-preview availability.

No store build, website/server publish, or OTA update was started. Only mobile
files changed. A real native build and a full-length recording on a phone and
iPad are still needed to validate camera orientation, interruption handling,
keep-awake, disk retention, background transfer, and server reel completion.
