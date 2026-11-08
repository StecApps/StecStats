---
name: Background upload resilience pattern
description: How IndexedDB session lifetime and localStorage markers keep game footage recoverable after a failed background upload.
---

# Background upload resilience

## Post-game expectation
The user wants highlights and lowlights to start automatically after the game's video finishes uploading, with an explanation immediately after saving the game that uploading can wait for internet.

**Why:** The user wants to finish the game without separately starting both reels later.

**How to apply:** Say “upload,” not device “download.” Explain that phone-browser transfers require StecStats to remain open or be reopened; do not promise uploads while the browser is suspended. Reels require matching tagged plays, and completed reels must survive upload retries.

## The rule
The IndexedDB recording and durable recovery marker must survive until the server confirms the correct game's video attachment. Failed lookups (including 401, 403, 404, and 5xx), temporarily missing chunks, age limits, and legacy-marker reads must never automatically erase the only remaining footage.

Footage preservation is an existing product requirement, not an optional improvement to propose again after a regression.

**Why:** The user explicitly corrected a repeated loss: “We did that because this was never supposed to happen!!!”

**How to apply:** Enforce preservation across every recording path, including pause, halftime splits, save timeouts, and explicit stats-only saves. Keep all independent segments until confirmed attachment or an explicit discard. Distinguish a reproducible failure path from proof of what happened on a particular phone; never promise recovery of footage that has not been verified.

## Why
**Why:** Stats save before the video upload finishes. Real phone uploads can complete much later through retries; deleting local footage during navigation, transient sign-in failures, or arbitrary recovery expiry can turn a recoverable delay into permanent loss.

## How to apply

**How to apply:** Treat recovery reads as non-destructive and clean up only the game whose attachment is confirmed. Before declaring film lost or recovered, verify the server's actual media state. An issued upload URL or empty storage placeholder does not prove that the video arrived.

## Long upload deadlines
Use advancing byte counts to detect upload inactivity, not a fixed total request deadline.

**Why:** A full-game recording can legitimately take more than ten minutes to transfer. A total XHR timeout aborts even a healthy, progressing upload; that code defect alone is not proof of why a particular device failed.

**How to apply:** Keep cancellation immediate, bound genuinely stalled transfers and final acknowledgments, and retain local footage and retry markers on every failure. Do not ask the coach to refresh an open failed upload before checking recovery options.
