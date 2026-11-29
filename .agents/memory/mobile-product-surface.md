---
name: Mobile product surface
description: Coach media surfaces and the browser PWA's prior use
---

The installed iPad app and browser PWA are distinct coach media workflows. The user reports successfully streaming basketball games through the PWA last season and wants the browser-delivered workflow available without App Store approval. In a development PWA session with a built-in camera, they confirmed the live preview worked smoothly and the complete session video and stats saved. Later, the user reported nearly 60 minutes of simultaneous browser Live and recording on one iPad, with the game video already on the site. This is real-game confirmation of that setup, not proof that every future upload or connection will succeed.

The desired PWA filming sources are the built-in rear cameras on the coach's iPhone or iPad, while scoring on that same device. Do not interpret "streaming camera" as a request for a separate Wi-Fi, RTMP, or USB camera without explicit clarification.

**Why:** An earlier server-side reel change could not be accessed from the installed app, so suggesting a web control was wrong for that moment. The user later corrected the broader inference: the PWA itself had been a working game-day product for them. They also clarified that they want to film using the same iPad they have always used, or their iPhone; an external-camera picker did not address their problem. A subsequent server change made every live session a Daily room, which sent web viewers to an empty Daily feed while the PWA continued publishing WebRTC. Browser live sessions must explicitly choose WebRTC; iPad live sessions remain Daily with cloud recording. Conflating those paths breaks one of them.

**How to apply:** Prefer the device's built-in rear camera for the PWA; preserve scoring and recording on one device. Do not claim that PWA WebRTC streams gain Daily cloud recording or YouTube relay; the browser's local recorder/upload and native app's Daily recording have different durability limits. Preserve explicit transport selection when changing server live-session behavior. Treat the user's successful nearly hour-long game as evidence for the current workflow, but separately validate reliability and recovery before promising it broadly to customers. Do not assume an App Store release is necessary for a browser-delivered coach workflow.

For the native phone scorekeeper, new users should default to Live video; keep Score only as an explicit choice and continue honoring each coach's saved choice. Do not lower Daily's capture/send quality when changing the default.

**Why:** The owner wants traveling family members to watch games, while keeping the saved film and highlights at today's quality.

**How to apply:** Change only the preference default unless asked to adjust video quality separately; preserve the current Daily camera resolution, cloud recording profile, and quality-optimized send settings.

The owner has decided not to pursue App Store or Play Store release for this product; customer acquisition and publishing should focus on the browser PWA.

**Why:** After months of attempts, the recording behavior that works in the PWA has not transferred reliably to the native builds. Advertising install availability or treating native release as the gate to selling would misrepresent the product.

**How to apply:** Recommend web/PWA landing and conversion flows rather than app-install campaigns or store links. Do not restart native-store release work unless the owner explicitly changes direction. Hosting choices for the PWA should be evaluated on its actual live and media workload, not on store distribution.