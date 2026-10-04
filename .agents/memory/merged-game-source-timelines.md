---
name: Merged game source timelines
description: Why independently recorded game videos must be normalized before derivative reel generation
---

Never stream-copy independently recorded game videos into a merged master. Rebuild one continuous CFR video/audio timeline before attaching the merged source or generating Highlights and Lowlights from it.

**Why:** A concat-demuxed WebM can appear as one valid, decodable container while retaining a timestamp or keyframe discontinuity. Regenerated reels then fail deterministically shortly after entering the second source clip, so cache resets and playback retries cannot fix it.

**How to apply:** Future merge jobs should encode continuous H.264/AAC timestamps. For an existing malformed merged WebM, force a full 720p repair of the master before regenerating derivatives; metadata-only repair is insufficient.

Preserve elapsed capture timestamps when converting low/variable-frame-rate recordings to CFR. Never assign video timestamps from frame count at an assumed 30 fps before frame-rate conversion.

**Why:** A real merged recording contained roughly 53 minutes of audio but only 18 minutes of video after this assumption compressed its lower-frame-rate footage. The container probed as valid, while reel jobs repeatedly timed out and event timestamps pointed beyond the video.

**How to apply:** Check video and audio stream durations, not only container duration or ffmpeg exit status. Rebuild a time-compressed master from retained original recordings; re-encoding the already-compressed master cannot recover the lost original timing. Test with actual low-frame-rate video, not only argument-string assertions.