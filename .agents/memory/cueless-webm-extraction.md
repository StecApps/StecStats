---
name: Cueless WebM clip extraction from GCS
description: How to cut highlight clips from large live-recorded WebM in GCS — event-derived pseudo-duration + one linear stream-copy pass; never proxy-transcode or per-clip seek.
---

## The rule
For long remote sources, use an authenticated loopback Range server backed by the GCS SDK, then cut clips in two phases:
- **Phase A**: ONE ffmpeg invocation reads the URL linearly and stream-copies every clip window to a small local intermediate: per output `-map 0 -c copy -ss winStart -to end -avoid_negative_ts make_zero win_i.mkv`. No decode — runs at network/demux speed and stops after the last `-to`.
- **Phase B**: precise caption/watermark encode from each intermediate using a RELATIVE seek (`seg.start - winStart`), since ffmpeg shifts output-seek copy timestamps so each intermediate has `start_time=0` (empirically verified).

**Why:** MediaRecorder live-recorded WebM has no duration header and no Cues index. Every remote `-ss` is a linear scan from byte 0 (O(clips × filesize)); duration probes all return N/A; VBR makes bitrate estimates wildly wrong (measured 4x error). In production, a long-game proxy encode advanced at less than real-time speed, hit its 90-minute watchdog, then repeatedly stalled when resuming from a later chunk. Extracting only the tagged windows avoids decoding the entire game before a reel can exist. Signed-URL Range reads are unreliable in production, so serve the master from a loopback URL using SDK byte reads instead.

**How to apply:**
- Duration surrogate for segment building: `max(event timestamp) + POST_SECONDS + 60` — duration is only used to clamp windows. After Phase A, drop windows whose file is < 20 KB (event past true EOF).
- Keyframe pre-pad: MediaRecorder VP9 keyframes are ~2s apart; a 6s pad before clip start is safe.
- Measured on 2-core container: linear read ≈ 10-15 MB/s through ffmpeg (URL input and SDK-stream-to-stdin pipe are equally fast — CPU-bound, not network); a 3 GB pass ≈ 4-6 min. Give the pass a 30-min timeout.
- Probing dims/rotation/audio from the URL is fine — WebM Tracks are in the header (fast reads).
- Local-file sources keep the old absolute-seek path; only URL sources go through Phase A.

**How to apply:** For long game reels, prefer the existing single-pass URL-source extraction over full proxy encoding; keep the source private and stream it through the loopback server so no full master is stored in RAM-backed temporary space. Keep shorter-game proxy paths as needed; do not assume the old chunked-proxy path is gone everywhere.
