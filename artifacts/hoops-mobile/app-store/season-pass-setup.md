# Season Pass setup — not enabled or released

The code recognizes a custom `season_pass` package in `offerings.current`.
It displays that package's localized `product.priceString`, purchases the
actual package object, and switches the purchase disclosure to a single
payment with no renewal. Without that package, the existing Monthly/Annual
choices remain. No store or RevenueCat catalog settings were changed.

## Decisions required before enabling purchases

1. Define “this season”: a duration after purchase or a fixed end date.
2. Complete and test timed entitlement fulfillment for Apple before attaching
   the package to the current offering. **Do not attach an Apple non-renewing
   product directly to `pro` and assume it will expire.** Apple supplies no
   expiration date; RevenueCat treats such a mapped entitlement as lifetime.
   A time-limited promotional `pro` grant from an authenticated, idempotent
   purchase webhook is a supported approach. It still requires implementation,
   expiry/revocation handling and purchase/restore validation for the chosen
   duration. This change adds package UI and recognition of
   `NON_RENEWING_PURCHASE`; it does not implement that seasonal fulfillment.
3. Choose the website purchase path. The website currently uses Stripe
   subscriptions, not RevenueCat offerings. It has no StoreKit/Play price or
   purchase session. Its existing checkout is unchanged, with no pretend
   Season Pass purchase button or hardcoded app-store price. A web Season
   Pass requires a separately configured one-time web checkout and the same
   timed-entitlement fulfillment, or a RevenueCat Web Billing integration.

## App Store Connect

- Leave `StecStats`, `StecStatsAnnual`, existing prices, subscription group,
  and existing 14-day introductory trials unchanged.
- Under the existing app, create a separate **Non-Renewing Subscription**
  in In-App Purchases, not an auto-renewing subscription or lifetime unlock.
- Suggested new product ID: `StecStatsSeasonPass`; display/reference name:
  `Season Pass`. The client matches the RevenueCat package, not this ID.
- Set its price in App Store Connect (the intended approximate price is
  $29.99; do not put that price in app code). Configure territories, tax
  category, localized name/description, purchase review screenshot and other
  required metadata.
- Describe the exact access duration once chosen. Do not attach the existing
  subscription free trial to this one-time option.
- Test through the Apple sandbox when the timed fulfillment is ready.
  No build, submission or release was started here.

## Google Play Console

- Preserve existing monthly/annual subscription products, base plans, prices
  and trial offers.
- For fixed-duration non-renewing access, create a separate **prepaid
  subscription base plan**, with no auto-renewal. Choose its period after the
  season length is defined. Suggested new subscription ID:
  `stecstats_season_pass`; suggested prepaid base plan ID: `season`.
- Set the store price, regions/availability, purchase terms and required
  metadata. Do not use an ordinary non-consumable product while assuming it
  automatically expires.
- In RevenueCat, select this exact prepaid product/base plan for the Android
  product attached to the custom package. Test purchase, expiry, restore,
  refund and any supported top-up behavior with licensed testers.
- Configure Play Developer API access and real-time developer notifications
  for the RevenueCat app if not already configured.

## RevenueCat

- Keep entitlement `pro`, offering `default`, `$rc_monthly` and `$rc_annual`
  and their existing product assignments unchanged.
- Import the separate Apple non-renewing and Google prepaid products into
  the appropriate existing apps. Use the actual store product IDs, not
  their reference/display names.
- Create a **custom** package with identifier exactly `season_pass` in
  `default`; do not use `$rc_lifetime` and do not replace standard packages.
- Attach the correct product for each platform (one product per app/store).
- The purchase must ultimately grant the existing **`pro`** entitlement.
  Google prepaid plans can supply store expiry. Apple requires the timed
  fulfillment described above rather than permanent product-to-entitlement
  mapping. Do not change `premium` or invent a different base entitlement.
- Keep `default` current. Verify the authenticated webhook, Clerk app-user
  identity mapping, refunds, expiration and restore behavior. The server now
  recognizes `NON_RENEWING_PURCHASE` events carrying `pro`.
- Only enable the package after the duration, fulfillment, and sandbox
  purchase/expiry checks are complete. RevenueCat Test Store does not offer
  an Apple non-renewing subscription product type; use Apple sandbox.

## References

- https://www.revenuecat.com/docs/platform-resources/non-subscriptions
- https://community.revenuecat.com/general-questions-7/is-there-an-officially-supported-way-to-configure-ios-non-renewing-subscriptions-in-revenuecat-7808

## Checks performed for the code change

Package selection, optional-package absence, localized price display,
non-renewing disclosures, context headlines and shared Free copy have automated
coverage. A RevenueCat webhook test verifies that a non-renewing purchase
carrying the existing `pro` entitlement produces Pro server billing status.
No real-money store purchase, timed-expiry fulfillment, or web Season Pass
checkout was performed or enabled.
