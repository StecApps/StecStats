# Mobile-only video reliability validation

## Scope

All changed source/configuration/test files are under artifacts/hoops-mobile.
No API-server, hoops-stats, shared database schema, database data, store product,
publish, native store build/submission, or OTA update was changed or started.
Only the mobile development preview workflow was started.

## Results

- Mobile TypeScript check: passed.
- iOS production JavaScript/Hermes export: passed.
- Android production JavaScript/Hermes export: passed.
- Native update XML/plist parse and runtime/channel consistency checks: passed.
- Relevant upload, stall warning, queue, durable storage, reel-start and
  configuration suites: 76 tests passed.
- Full suite: 527 passed, 26 failed; 55 suites passed, 10 failed.
  Three of the failing suites could not load native modules in Jest.

The pre-edit baseline was 511 passed, 26 failed, with the same three suite-load
errors. Comparing failed case names found no new failing cases:

| Existing failing area | Failed cases |
| --- | ---: |
| Scorekeeper player refetch | 4 |
| OTP autofill sign-in | 1 |
| Draft recovery | 10 |
| Photo upload | 8 |
| iPad runtime guard (stale expected runtime) | 1 |
| Local game playback handoff | 1 |
| Reel HLS playback | 1 |

Existing load errors: freshInstallSignIn, coldOpenIntegration, coldOpenDataLoad.
Jest has an existing open-handle issue after reporting results; the final run
used --forceExit after collecting all results. It is not a fully passing suite.

## Commands

From the workspace root:

    pnpm --filter @workspace/hoops-mobile run typecheck
    pnpm --filter @workspace/hoops-mobile exec jest --config jest.config.js --runInBand --forceExit --json --outputFile=/tmp/mobile-final.json
    pnpm --filter @workspace/hoops-mobile exec expo export --platform ios --output-dir /tmp/stec-mobile-ios-export --max-workers 2
    pnpm --filter @workspace/hoops-mobile exec expo export --platform android --output-dir /tmp/stec-mobile-android-export --max-workers 2

These are JavaScript exports, not native compilation, store builds or releases.
Temporary outputs are outside the deployable source.

## Remaining verification limits

The browser preview bundled, but displayed a blank screen while external sign-in
resources failed DNS resolution. It did not verify the signed-in recording UI.
The API development workflow was deliberately not started, avoiding boot-time
side effects outside the authorized mobile-only scope.

No real camera, 60–90 minute recording, signed device build, locked-phone upload,
disk-pressure/backup test, real notification delivery, or end-to-end server media
generation was verified. See mobile-video-reliability.md for that acceptance list,
remaining server limits and next-build instructions.
