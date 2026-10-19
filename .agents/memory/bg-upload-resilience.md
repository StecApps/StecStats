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

## Why
**Why:** Stats save before the video upload finishes. Real phone uploads can complete much later through retries; deleting local footage during navigation, transient sign-in failures, or arbitrary recovery expiry can turn a recoverable delay into permanent loss.

## How to apply

**How to apply:** Treat recovery reads as non-destructive and clean up only the game whose attachment is confirmed. Before declaring film lost or recovered, verify the server's actual media state. An issued upload URL or empty storage placeholder does not prove that the video arrived.
In `record.tsx` background-upload path:
1. Capture `recordingSessionIdRef.current` into `capturedSessionId` BEFORE clearing it.
2. Write `stec:pending-video-upload` to localStorage: `{ gameId, opponent, sessionId, mimeType, savedAt }`.
3. Set `recordingSessionIdRef.current = null` but do NOT call `deleteSession`.
4. Inside the `onVideoReady` callback (runs only on success): call `deleteSession(capturedSessionId)` and `localStorage.removeItem(PENDING_VIDEO_UPLOAD_KEY)`.

On next app load, `PendingVideoUploadRecoverer` in `App.tsx`:
- Reads the localStorage marker.
- Checks if the game still has no video via `/api/games/:id`.
- Reassembles blob from IDB chunks via `getOrderedChunks`.
- Calls `backgroundUpload.start(...)` to retry automatically.

## Auto-retry
`backgroundUpload.ts` retries up to 3 times (4s, 8s backoff) on network errors before setting `status: 'failed'`. The banner shows a "Retry" button that re-runs the stored `doUpload`/`onVideoReady` closures (in-memory, not IDB).

## Key constant
`PENDING_VIDEO_UPLOAD_KEY = "stec:pending-video-upload"` — exported from `backgroundUpload.ts`, imported by both `record.tsx` and `App.tsx`.
