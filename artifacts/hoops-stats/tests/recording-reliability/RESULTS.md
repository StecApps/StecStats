# Recording reliability results — 2026-11-08

## Synthetic check: PASS

Command executed from the workspace root:

```sh
RECORDING_SECONDS=600 pnpm --filter @workspace/hoops-stats run check:recording
```

This ran ten minutes of actual generated capture through the real recording
page, not an accelerated wall clock. Three independent segments included split,
pause/resume, 1.8-second delayed finalization, stats during encoder gaps, active
Save, upload failure, reload recovery from IndexedDB, failed attachment, retry,
and cleanup only after successful attachment.

| Measurement | Observed result |
| --- | --- |
| Represented active capture | 601.7913 s |
| Stored master video packet span | 601.6643 s |
| Difference | 0.1270 s |
| Stored master audio packet span | 601.6354 s |
| Video/audio endpoint difference | 0.0289 s |
| Largest video packet gap | 0.4038 s at startup |
| Largest steady-state video packet gap | 0.2269 s |
| Expected source clock markers | 202.1514, 404.2821, 608.5384 s |
| Decoded master markers | 202.0, 404.1, 608.4 s |
| Production highlight markers | 201.9, 608.4 s |
| Production lowlight marker | 404.1 s |
| Largest tag-to-reel marker difference | 0.2514 s |
| Production highlight packet span | 39.1333 s |
| Production lowlight packet span | 20.0000 s |
| Largest reel packet gap | 0.0334 s |

The source is a 640×360 generated clock/color pattern with synthetic audio,
recorded by Chromium into MP4 using **VP9/Opus**. The production reel renderer
produced **H.264** video. MP4 container selection exercises the Safari branch,
but these are not Safari encoder results or high-bitrate camera-load results.

Both separate liveness scenarios passed:

- Data starvation: three empty events and three held nonempty chunks; no
  automatic stop; after release/save, packet span 18.7231 s versus 18.7978 s
  represented.
- Camera-frame observation starvation: warning while encoded data continued;
  no automatic stop; saved packet span 22.8183 s versus 22.8518 s represented.

Three browser integration scenarios and the production-renderer integration
check passed. The 34 existing health/video/recovery unit tests and frontend
fixture/backend type checks also passed. The public app loaded after workflow
restart. The broader existing browser suite's discovery is blocked by a
pre-existing duplicate onboarding test title; this dedicated check is isolated
from that suite and is excluded from its default discovery.

Raw evidence is in `generated-artifacts/recording/`: capture/stall/reel JSON,
uploaded segment bodies, merged master, and production reels. These generated
files are intentionally excluded from Git and deployment. The master hash in
the capture report must match the bytes consumed by the reel check.

## Timing correction

Pause exclusion now begins when the encoder stops, not when asynchronous
finalization finishes. Film tags also require the encoder to be actively
recording, so stats logged during split/pause finalization remain box-score-only.
The delayed-finalization integration scenario exercises both boundaries.

This corrects timeline accounting; it does not establish the cause of a
previously truncated camera recording.

Saved-game coverage assessment also uses a fixed **1.25-second** finalization
allowance, never a percentage of game length. Regression cases reject an hour
missing its final minute and an hour with an internal minute of missing packets,
and check the exact allowance boundary for short and multi-hour recordings.

## Hardware validation: PENDING

No physical iPhone, Safari rear-camera recording, installed Home Screen capture,
60–90 minute real game, iOS interruption, or complete device playback test was
performed. The one-hour synthetic soak command is available but was **not run**
in this verification. Follow the device matrix in [README.md](README.md) before
claiming phone recording reliability.

HTTP, storage URLs, and attachment responses were isolated fixtures; real cloud
storage and job scheduling were not validated. The real production planner,
renderer, and final reel concat were executed locally on uploaded fixture bytes.

**The missing RI Warriors footage was not recovered. Its root cause has not
been established or fixed. A capture-health warning is not proof that missing
footage exists and is not a root-cause fix.**
