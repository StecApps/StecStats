---
name: Master game-film retention and sharing
description: Durable rules for recording retention, owner download access, and branded-only public sharing.
---

The full recorded game is the master asset. Highlight, Lowlight, proxy, and HLS files are replaceable derivatives and must never be treated as the only copy.

**Why:** Native recording and recovery have several asynchronous boundaries—offline completion, upload, game creation, attachment, app termination, and reel generation. Clearing local footage or deleting the server master at any earlier boundary can permanently lose an important game.

**How to apply:** Persist a stable pending-master record before upload; serialize foreground and recovery workers; retain local URIs until the server confirms owner-scoped attachment; trigger derivatives only after attachment. Protect every attached, replaced, merged, or repaired master in a durable retention ledger before changing game linkage. Normal game deletion and generic cleanup may remove derivatives but not masters. Explicit authenticated account deletion/privacy erasure is the retention exception.

Make full-film downloading easy to find, independent of reel generation and playback state.

**Why:** The user repeatedly could not find the full-video download after being directed into Film Room. Keeping a working action buried below reels does not meet their needs.

**How to apply:** Preserve direct download access from the recorded-game summary; playback loading, errors, or a replacement preview must not hide access to the already-saved master.

The user wants “StecStats” in a corner of downloaded full videos for parents to share.

**Why:** A few parents asked for it, and the user sees it as a way to promote StecStats.

**How to apply:** Treat the visible branding as part of the exported video, not just the web player. Preserve the untouched master when preparing a branded derivative.

The user chose an optional branded download, with the original still available immediately. This feature's requested release scope is website/PWA only.

**Why:** The user selected the optional-copy approach and explicitly excluded a native app update.

**How to apply:** Keep preparation separate from original downloads. Do not make branding mandatory or include a native release in this feature without a new request.

Public full-film share links must expose only the branded copy, not the untouched original.

**Why:** The user agreed to branded-only sharing after having trouble sending the other version by email.

**How to apply:** Require a current, completed branded copy before enabling public sharing. Keep the original available only through the coach's authenticated controls; never fall back to it on a public film link.

Public film links must let recipients watch on the page; downloading is optional.

**Why:** The user clarified, “I can see the link but this doesn't just play the video.” They need an emailed watch link, not merely another way to download a large file.

**How to apply:** Keep page links distinct from file-download links. Reuse the already-prepared branded copy rather than requiring another download or branding run, and verify actual playback separately from link creation and file delivery.

Large branded fragmented MP4s need a native-HLS watch path on iPads; correcting the AVC level alone is not sufficient proof of compatibility.

**Why:** The user’s iPad Chrome still showed a black player after the live AVC-level correction. Legacy exports also declared an unrealistic SPS frame clock despite normal frame timestamps.

**How to apply:** Reuse the existing fragments through bounded SDK byte ranges and a separately normalized initialization movie. Preserve original track IDs and timescales when rewriting decoder settings, and never change stored master footage. Keep segment traffic separate from low-volume page/API limits. Confirm visible, advancing playback on a codec-capable browser; software decoding or a successful HTTP response is not that confirmation.

Watch-page initialization must not depend on launching FFmpeg during a request.

**Why:** The published initialization processor repeatedly exceeded its timeout, so otherwise valid watch links omitted their HLS source and initialization requests returned 503. Local subprocess tests did not reproduce the production failure.

**How to apply:** Rewrite only the bounded MP4/SPS initialization metadata in-process, preserving track identities, timescales, and all media samples. Include an HTTP regression that confirms ready legacy film metadata actually advertises HLS and its initialization responds successfully.