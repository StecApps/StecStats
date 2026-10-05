---
name: Generator version stamping for cached derived media
description: Track generated-media versions without making saved reels disappear on a normal read.
---

Pattern: any derived media artifact (highlight reel, lowlight reel, playback proxy) that is cached in the DB as `status="ready"` must carry a generator version column stamped in the SAME update that sets ready. Bump the exported version constant whenever the generation logic changes in a way that makes old outputs wrong.

- Completed highlights and lowlights must remain available across code updates. Do not clear their stored status/path or delete their objects merely because a GET finds an older generator version. Regeneration is explicit, or follows a meaningful source/stat edit; version stamps still identify which generator produced a file.
- Chunked/cache intermediate objects (e.g. GCS proxy chunks) must namespace the version into their keys (`proxy_chunk_v${N}_...`) so old chunks can't be reused.

**Why:** The user asked why downloaded highlights and lowlights disappeared in both versions. Automatically deleting older-generation reels on read made previously saved media and public links unavailable. Publishing new code alone still cannot repair an already-generated file, but availability must not be sacrificed to force a repair.

**How to apply:** Stamp and bump versions when changing timing/encoding/container. Preserve completed user-facing reels until an explicit rebuild. Playback proxies and versioned intermediate chunks remain replaceable; don't confuse their cache lifecycle with user-facing reel retention.
