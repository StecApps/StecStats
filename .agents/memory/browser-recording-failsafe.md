---
name: Browser recording fail-safe policy
description: Why a capture-health warning must preserve the running recorder and existing footage.
---

Browser capture-health timeouts must warn without automatically stopping or discarding the recording.

**Why:** A timer or MediaRecorder state alone is not evidence of captured footage, but delayed chunk delivery is also not proof that capture failed. An automatic stop based on that uncertainty could itself cause footage loss.

**How to apply:** Keep the existing footage and recorder intact when a liveness check fails, make the uncertainty visible, and require actual camera-device validation before describing browser recording as reliable. A warning-only safeguard is not a root-cause fix.
