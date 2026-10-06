---
name: Playwright Chromium cannot decode H.264/AAC
description: Sandbox H.264 limitations and the difference between transport checks and actual browser playback verification.
---

Rule: the Playwright test browser used by `runTest` has no proprietary codecs — `canPlayType('video/mp4; codecs="avc1..., mp4a...")` returns `""` while VP9/WebM returns `"probably"`. Any e2e step that plays an H.264/AAC MP4 fails with `MEDIA_ERR_SRC_NOT_SUPPORTED` even when the app is serving the file perfectly.

**Why:** Discovered while verifying the film-room proxy MP4 fix — playback "failed" in e2e despite the signed URL serving 206 + video/mp4; the sandbox codec gap mimicked an app bug.

**How to apply:** In the sandbox, fetch the playback URL in-page and verify Range status, MIME, absence of unsigned query additions, and decodable media. These prove transport and media integrity, NOT working browser playback. H.264 support does not guarantee support for every declared profile/level/container. Use a codec-capable browser to verify advancing playback and seeking, and report physical Safari validation as unverified when unavailable. Do not substitute a VP9 fixture and claim that the actual H.264 watch link plays.

**Why this distinction matters:** The user reported that an emailed branded-film page would not play even though previous byte-range and FFmpeg checks had passed. A download or successful frame decode is not sufficient evidence that a parent's phone can watch the page.
