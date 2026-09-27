---
name: Mobile product surface
description: Coach media surfaces and the browser PWA's prior use
---

The installed iPad app and browser PWA are distinct coach media workflows. The user reports successfully streaming basketball games through the PWA last season and wants the browser-delivered workflow available without App Store approval. In a later development PWA session with a built-in camera, they confirmed the live preview worked smoothly and the complete session video and stats saved. This establishes the short-session flow, not full-game durability.

The desired PWA filming sources are the built-in rear cameras on the coach's iPhone or iPad, while scoring on that same device. Do not interpret "streaming camera" as a request for a separate Wi-Fi, RTMP, or USB camera without explicit clarification.

**Why:** An earlier server-side reel change could not be accessed from the installed app, so suggesting a web control was wrong for that moment. The user later corrected the broader inference: the PWA itself had been a working game-day product for them. They also clarified that they want to film using the same iPad they have always used, or their iPhone; an external-camera picker did not address their problem. A subsequent server change made every live session a Daily room, which sent web viewers to an empty Daily feed while the PWA continued publishing WebRTC. Browser live sessions must explicitly choose WebRTC; iPad live sessions remain Daily with cloud recording. Conflating those paths breaks one of them.

**How to apply:** Prefer the device's built-in rear camera for the PWA; preserve scoring and recording on one device. Do not claim that PWA WebRTC streams gain Daily cloud recording or YouTube relay; the browser's local recorder/upload and native app's Daily recording have different durability limits. Preserve explicit transport selection when changing server live-session behavior. Before directing coaches to use the PWA for games, run real-device, full-game validation of capture, live playback, and save/recovery. Do not assume an App Store release is necessary for a browser-delivered coach workflow.