---
name: Daily React Native input settings guard
description: Daily's React Native runtime rejects an input-settings method that works in browser Daily, causing Live startup rollback.
---

Do not call Daily's `updateInputSettings()` on React Native as part of Live startup. The installed Daily JS runtime explicitly throws "This daily-js method is not currently supported in React Native" from that method before cloud recording starts.

**Why:** An attempted mobile Live session raised this exact alert and then sent a stop request to the server through the app's startup rollback. It produced no Daily recording. The fact that the reproduction used an iPhone does not make the failure phone-specific; the method is unsupported in React Native, including iPad.

**How to apply:** Use Daily's supported React Native camera selection path, verify the rear camera on a physical device, and start cloud recording only after camera setup succeeds. Keep separate local device recordings distinct from Daily cloud recordings when evaluating a test's duration and orientation.