# Browser recording reliability check

## What this proves (and does not prove)

This is an **isolated Chromium synthetic-media integration check**, not an
iPhone camera test, Safari certification, or a substitute for a full game on a
phone. It mounts the real `src/pages/record.tsx`, its canvas/MP4 branch,
MediaRecorder, IndexedDB chunk store, Save Game handler, background upload, and
the real `signed-in-app.tsx` pending-upload recovery component. Clerk hooks and HTTP
responses are test fixtures; no real account, game row, or storage object is
created. Upload PUT bodies are saved locally and merged by the same FFmpeg
concat-demuxer/stream-copy operation used by the storage route. This does not
test cloud storage, signed URLs, ownership checks, or API job scheduling.
Once recording starts, the fixture dispatches DOM click events to the real
handlers, bypassing overlay hit testing (including the covered active Save
button). It does not validate touch targets, screen layout, or active Save
button reachability.

The companion API integration check calls the **production** segment planner,
reel renderer, and final concat to build highlight and lowlight MP4s from those
saved bytes. It does not merely test a reimplementation of reel windows.

**Hardware validation: PENDING.** No physical iPhone/Safari camera was available
in this environment. The browser sandbox has no physical camera. The missing
RI Warriors footage has not been recovered by this work, and its root cause
has not been established or fixed. Capture-health warnings preserve the running
recorder; they are warnings, not proof of capture or a root-cause fix.

## Repeat

Prerequisites: workspace dependencies, Chromium (or
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`), FFmpeg/FFprobe with H.264/AAC encoding,
drawtext, and the fonts/logo required by the production reel renderer.
No Clerk secrets are needed by the browser fixture. The API package's normal
development configuration must be available for module initialization; this
check makes no database queries.

From the workspace root:

```sh
# One command: fixture typecheck, browser checks, and production reel checks.
pnpm --filter @workspace/hoops-stats run check:recording

# Default: three minutes of actual encoded capture, not a mocked timer.
pnpm --filter @workspace/hoops-stats run test:recording
RECORDING_REEL_CHECK=1 pnpm --filter @workspace/api-server exec vitest run \
  src/lib/__tests__/recordingReliability.media.test.ts

# Full-game synthetic soak: one hour of actual elapsed capture.
RECORDING_SECONDS=3600 pnpm --filter @workspace/hoops-stats run test:recording
# Then repeat the reel command above.
```

`RECORDING_SECONDS=45` is a development smoke check only, not a long-run result.
The browser server is local-only on port 5199 and shuts down with Playwright.
Tests use their own fresh browser contexts and one worker. Do not run multiple
copies concurrently: the evidence directory is shared.

Generated footage and JSON evidence go under the git/deployment-ignored
`generated-artifacts/recording/` directory. Review `capture-report.json`,
`data-stall.json`, `frames-stall.json`, and `reel-report.json` together. A reel
command without a successful preceding browser run is not sufficient evidence.
Do not use a report left over from a previous revision as a current result.

### Assertions

- Native MediaRecorder encodes timestamp text and a machine-readable 100 ms
  visual clock; MP4 selection follows the Safari branch, but the encoder is
  still Chromium, **not Safari**. The report records the actual video/audio
  codecs; Chromium may use VP9/Opus in MP4 rather than Safari's H.264/AAC.
- Three independent sessions exercise split, pause/resume, delayed final stop,
  and saving an active recorder. Paused scoring counts in the box score but is
  not a film event. Stats during delayed split/pause finalization are also
  box-score-only. A 1.8-second finalization delay guards against including that
  dead time in the resumed film timeline.
- The initial upload fails. Reload drops all in-memory blobs. Recovery reads
  all sessions from IndexedDB, retries failed attachment, and removes retry
  markers only after attachment succeeds.
- Empty data events and held nonempty chunks trigger the real 15-second warning
  while encoding continues. Held data is released in order before `stop`.
- Camera-frame callback starvation triggers the independent frame warning even
  while encoded data arrives. This is injected observation starvation, not a
  simulated operating-system camera interruption.
- Stored video packet PTS span matches actual recorder start/stop intervals
  within 1.25 seconds across the three segments. Inter-packet gaps must remain
  under 0.5 seconds after the first three seconds; native encoder/JIT startup
  may have up to a one-second gap, which is still reported. Initial smoke runs
  measured 0.52–0.65 seconds of startup cadence jitter, not a truncated timeline.
  Stall files are checked separately within one second.
- Tagged timestamps must decode the expected visual clock within 1.25 seconds
  in the merged master and in **both** production-generated reels. Reel packet
  gaps must be below 0.15 seconds. Container header duration alone is not used.

Tolerances account for frame cadence, encoder finalization, and stream-copy
segment boundaries; they are not permission to lose multiple seconds per half.
Inspect failures rather than widening tolerances until a test passes.

## Real-device release protocol — NOT YET PERFORMED

Use a non-customer test account and retain every original until all checks pass.
Run separately on the oldest supported iPhone/iOS combination and a current
iPhone/iOS release, in Safari and installed Home Screen mode. Record model,
iOS build, app revision, browser mode, quality setting, orientation, battery,
free storage, network, session/game IDs, and actual wall-clock times in a signed
test record. Avoid sharing tokens or signed storage URLs in that record.

Point the **real rear camera** at another screen showing a running large
stopwatch, second counter, and changing colored numbered cards. Record audible
spoken minute numbers/claps to check audio synchronization independently.
Use a second external timer so the app's own clock cannot validate itself.

### A. Foreground full game

1. Allow camera **and** microphone, disable Auto-Lock, start in landscape before
   Record, and keep Safari foreground for 60–90 minutes (or the longest expected
   game). Test Standard and High quality in separate runs.
2. Tag makes and misses in the opening minute, every 5–10 minutes, immediately
   before/after Start 2nd Half, before Pause, after Resume, and within the last
   10 seconds. Score once while paused: it must affect stats but not film.
3. Leave a 5-minute halftime pause. Note the exact external stopwatch readings
   at stop/resume. Test a camera/lens switch in a separate run.
4. Save while recording, and in another run Stop then immediately Save. Verify
   a nonempty final segment and all earlier segments remain present.
5. Disconnect Wi-Fi during upload, leave the game, reload/reopen the app, then
   restore connectivity. Confirm no duplicate game, no stats loss, and no
   early deletion of local footage. Confirm successful final attachment.

### B. Interruptions (separate, expendable recordings)

For each case, record/tag a minute before and after the interruption: switch
apps, lock/unlock, receive a call, use Control Center, rotate mid-recording,
disconnect camera/mic permission, and temporarily run out of network. Repeat
under low battery/thermal pressure and low free storage without risking customer
data. Note which cases iOS suspends or terminates capture.

Expected: either real capture continues with complete bytes, or the UI clearly
reports uncertainty/stoppage and preserves the playable prefix plus stats.
Warnings must not automatically stop a still-working encoder. A timer, LIVE
badge, or warning alone is never evidence that interrupted footage exists.
After reopening, verify all unfinished game segments can be recovered, not just
the latest game. If iOS killed the page before delivery, report the actual loss.

### C. Stored-media and reel acceptance

1. Download the original saved master and compare **packet** start/end span
   (FFprobe `-show_packets`, `pts_time + duration_time`) with the externally
   observed sum of active capture intervals, excluding pause/switch gaps.
   Reject missing segments or unexplained drift over 1.25 seconds total.
2. Watch the complete full game, not just the first minute or its duration
   label, on a codec-capable iPhone/Safari device. Seek at every 5-minute point
   and each split boundary; verify final minute and audio/clap sync (≤250 ms).
3. Generate highlight and lowlight reels. Match every tagged colored card,
   stopwatch reading, player label, and make/miss to the master. Check plays
   around split/pause boundaries and the final tag. Watch every reel fully
   through clip boundaries, with no frozen/black tail or audio discontinuity.
4. Attach measured durations, tag-to-marker table, playback notes, and explicit
   PASS/FAIL for each scenario. Mark untested cells **PENDING**, not passed.
   A synthetic pass must never fill in the hardware cells.

Only a completed device record can change hardware status from PENDING.
