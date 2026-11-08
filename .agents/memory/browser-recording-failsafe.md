---
name: Browser recording fail-safe policy
description: Why a capture-health warning must preserve the running recorder and existing footage.
---

Browser capture-health timeouts must warn without automatically stopping or discarding the recording.

**Why:** A timer or MediaRecorder state alone is not evidence of captured footage, but delayed chunk delivery is also not proof that capture failed. An automatic stop based on that uncertainty could itself cause footage loss.

**How to apply:** Keep the existing footage and recorder intact when a liveness check fails, make the uncertainty visible, and require actual camera-device validation before describing browser recording as reliable. A warning-only safeguard is not a root-cause fix.

Saved recording completeness must compare encoder-active segment time and reel-eligible event times with packet evidence for the exact uploaded source. Container duration and file-size/bitrate estimates alone must remain uncertain.

**Why:** A real recording contained about 175 seconds of packets while tagged plays reached nearly 59 minutes. A moving timer, successful upload, or finished reel encode did not establish that the game was captured.

**How to apply:** Exclude pause/switch gaps from expected capture time, preserve footage and stats unchanged, and keep incomplete/unverified warnings visible after upload recovery and on saved-game/reel views. Only development schema changes are authorized; production schema changes use the managed Publish migration.
