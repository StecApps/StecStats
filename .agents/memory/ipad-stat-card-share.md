---
name: iPad stat-card sharing
description: Why image preparation and opening the iOS share sheet need separate user actions
---

Prepare the PNG before presenting a Share action in the browser PWA. Open the iOS share sheet directly from the coach's subsequent tap, not from an async image-rendering effect.

**Why:** The earlier dashboard generated the card asynchronously and then attempted to invoke `navigator.share` without a live user gesture. iPad Safari/PWA may reject that, leaving the coach without a usable downloaded file. An off-screen capture container must not have `opacity: 0`, or the rendered PNG may be transparent.

**How to apply:** Any new client-generated image or file share flow should offer a ready preview and explicit Share and Download actions. Validate actual saving to Photos or Files on a physical iPad; browser previews alone cannot prove this works.