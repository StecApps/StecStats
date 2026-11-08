---
name: Merged game source timelines
description: Why independently recorded game videos must be normalized before derivative reel generation
---

Never stream-copy independently recorded game videos into a merged master. Rebuild one continuous CFR video/audio timeline before attaching the merged source or generating Highlights and Lowlights from it.

**Why:** A concat-demuxed WebM can appear as one valid, decodable container while retaining a timestamp or keyframe discontinuity. Regenerated reels then fail deterministically shortly after entering the second source clip, so cache resets and playback retries cannot fix it.

**How to apply:** Future merge jobs should encode continuous H.264/AAC timestamps. For an existing malformed merged WebM, force a full 720p repair of the master before regenerating derivatives; metadata-only repair is insufficient.

Preserve elapsed capture timestamps when converting low/variable-frame-rate recordings to CFR. Never assign video timestamps from frame count at an assumed 30 fps before frame-rate conversion.

**Why:** A real merged recording contained roughly 53 minutes of audio but only 18 minutes of video after this assumption compressed its lower-frame-rate footage. The container probed as valid, while reel jobs repeatedly timed out and event timestamps pointed beyond the video.

**How to apply:** Check video and audio stream durations against the total measured duration of the original recordings, not only container duration or ffmpeg exit status. Matching tracks can both be incomplete. Rebuild a time-compressed master from retained original recordings; re-encoding the already-compressed master cannot recover the lost original timing. Test with actual low-frame-rate video, not only argument-string assertions.

Distinguish publishing a preventive code fix from recovering an existing damaged master. Prepare and verify the actual rebuilt film before telling the user that publishing will recover that game.

**Why:** A code-only fix does not repair stored footage, and separate publish prompts for the fix and recovery caused confusion.

**How to apply:** For operator-approved recovery, preserve originals and stats, attach only if the owner and expected old master still match, then queue both reels. Heavy recovery encodes can run in the workspace instead of competing with the production API.

Live WebM originals can omit container duration entirely. Supply actual source durations from a bounded-memory packet-timestamp scan before concat-demuxer joining, rather than allowing ffmpeg to guess the next file's offset.

**Why:** Preserving PTS alone fixed low-frame-rate compression but not the join: durationless recordings caused the second video's timestamps to overlap the first, while audio kept accumulating.

**How to apply:** Regression fixtures must use live/durationless WebM, not ordinary ffmpeg WebM with duration metadata. Validate final audio/video agreement before publishing any rebuilt master.

After the concat demuxer assigns continuous PTS, do not apply `setpts=PTS-STARTPTS` to the merged stream.

**Why:** Switching source resolution (720p to 1080p) reinitializes the filter graph. STARTPTS then rebases the second source to zero and its video frames are dropped while audio continues.

**How to apply:** Preserve the demuxer's global PTS and normalize frame rate without rebasing. Regression inputs must differ in both frame rate and resolution as well as omit duration metadata.

Search hidden secondary game records as well as the film-retention ledger when looking for recovery sources.

**Why:** Older merged games can still point at only one original recording while the other part remains attached to a hidden secondary game. Cached combined durations can make the linked single-part video appear longer than its actual packets.

**How to apply:** Inspect each original source's video and audio timelines independently before concluding footage is lost. Preserve both sources and reconstruct the complete master only after their order and event-time mapping are established.