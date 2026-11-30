---
name: Android Live camera capability gate
description: Safety rule for enabling the Android full-quality local copy during Live.
---

Keep the Android local-copy capability disabled until both the native WebRTC custom-frame bridge and the shared camera/recording path are present.

**Why:** The user requires OTA-safe behavior while the camera step is incomplete; a bridge by itself must not make the app select a capture path it cannot fulfill.

**How to apply:** The Android capability check must require the bridge and the integrated camera/recorder APIs. Until then, retain Daily's existing camera and cloud-recording fallback.
