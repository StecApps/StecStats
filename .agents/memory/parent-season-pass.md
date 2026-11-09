---
name: Parent positioning and Season Pass
description: Parent-first messaging and safeguards for a non-renewing seasonal Pro option.
---

Aim StecStats marketing at parents tracking their own player; coaches are secondary. Use gender-neutral family, player-progress, career-history, and sharing language.

**Why:** The user identifies parents as the people who will pay and explicitly requested this positioning.

**How to apply:** Keep plan copy and store-listing claims consistent with implemented features. Marketing changes must not alter Free inclusions or the existing Monthly/Annual products, prices, `pro` entitlement, `default` offering, or 14-day trial.

Do not enable an Apple non-renewing Season Pass by directly mapping the product to `pro` and assuming RevenueCat will expire it.

**Why:** Apple provides no expiry for non-renewing purchases; RevenueCat staff confirms that a directly mapped entitlement remains active indefinitely. A seasonal product must not silently become lifetime access.

**How to apply:** Define the access period first, implement and verify timed entitlement fulfillment, expiry, refund and restore behavior, and only then enable the package. RevenueCat's supported alternative is a time-limited promotional entitlement from authenticated purchase fulfillment. Keep web Stripe checkout separate from native store offerings unless a real web purchase path is explicitly implemented.
