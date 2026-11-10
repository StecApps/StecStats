# Season Pass — six-month setup and release checklist

## Purchase terms

- **6 calendar months of Pro** from the purchase/payment date.
- **$29.99 USD**, one payment, **no automatic renewal, no free trial**.
- A distinct purchase while a Season Pass is active adds 6 calendar months
  to its current end date. An expired pass starts again on purchase.
- Month ends are clamped in UTC: August 31 + 6 months is February 28/29.
- A pass does not cancel, replace or change an existing Monthly/Annual subscription.
- The phone displays the localized store price; web checkout requires an active
  USD one-time price of exactly 2999 cents.

## Implemented in code

- The phone recognizes the optional `season_pass` package in the current
  `default` offering. Without it, Monthly/Annual choices remain unchanged.
- Apple non-renewing transactions are recorded independently of entitlement IDs.
  The product must **not** be mapped directly to lifetime `pro`.
- Authenticated RevenueCat webhooks and server-verified Apple restore history
  enter a durable receipt ledger. Store transaction ID + environment identifies
  a purchase, not webhook event ID or delivery time.
- Per-account PostgreSQL transaction locks and unique receipt IDs prevent replay,
  restore, or concurrent delivery from stacking extra time.
- The server maintains six-month access independently of RevenueCat expiration
  events. Apple receives the existing `pro` entitlement through a time-limited
  promotional grant with the exact computed expiry in milliseconds.
- A durable fulfillment outbox retries failed RevenueCat grants/revocations.
  The worker runs every 30 seconds; failed work waits at least one minute.
  No process-local queue is the source of truth.
- Refunds/revocations permanently tombstone the affected receipt and recompute
  access from remaining paid receipts. Late purchase events/restore cannot
  resurrect refunded receipts. Promotional access is revoked before re-granting
  a shortened expiry. Other paid store/Stripe subscriptions are not canceled.
- Stripe Checkout uses **payment** mode for Season Pass, not subscription mode,
  with no trial options. Access comes from signed paid-payment webhooks, not
  the success-page redirect. Unpaid sessions do not grant access.
- A Stripe refund (including a partial refund) or dispute revokes that purchase.
  A won dispute is not automatically reinstated; treat reinstatement as an
  explicit support action rather than replaying an old paid event.
- Billing returns `seasonPassEnd`; pass-only access has `status: season_pass`
  so the web page says access ends, not that it renews.
- Web prices and annual savings come from the same Stripe price selection
  as checkout. There is no hardcoded $59.99 annual checkout price.
- Free inclusions and existing subscription products/trials remain unchanged.

## Database and server prerequisites

Two additive tables are defined: `season_pass_purchases` and
`season_pass_accounts`, plus an index on purchase user ID. No existing table
or column is renamed or dropped. Development tables were created for validation;
production schema must go through the normal reviewed Publish schema diff.
There is no production migration script or startup DDL for this feature.

Existing RevenueCat connector credentials must allow customer purchase-history
reads, entitlement reads, promotional entitlement grants and revocations.
The API server needs its existing `REVENUECAT_PROJECT_ID` and authenticated
connector access. The existing `REVENUECAT_WEBHOOK_SECRET` must protect production
webhooks. No new secret values or dashboard configuration were changed here.

## App Store Connect — user setup

1. Keep existing `StecStats` (Monthly), `StecStatsAnnual` (Annual), their prices,
   subscription group and 14-day introductory trials unchanged.
2. Under the existing app create a separate **Non-Renewing Subscription**
   in In-App Purchases:
   - Product ID: **`StecStatsSeasonPass`** (exact).
   - Display name: **Season Pass**.
   - US price: **$29.99**; configure other storefront prices as appropriate.
   - Terms: **6 months of Pro, one payment, no renewal, no free trial**.
   - Duration is fulfilled by the server; Apple does not supply an expiry for
     this non-renewing product. Do not put it in an auto-renewing subscription
     group or attach the subscription introductory trial.
3. Complete localization, availability, tax category, review screenshot and
   review metadata, then submit the IAP through the supported App Store flow.
4. Test using an Apple sandbox account/TestFlight. Purchases there are not
   real-money customer revenue.

## Google Play Console — user setup

1. Preserve current Monthly/Annual products, base plans, prices and offers.
2. Create a subscription:
   - Subscription ID: **`stecstats_season_pass`**.
   - Prepaid base plan ID: **`season`**.
   - Duration: **6 months (`P6M`)**.
   - **Prepaid, no auto-renewal**, **$29.99 USD**, no trial.
   - Store identifier used in RevenueCat: **`stecstats_season_pass:season`**.
3. Configure availability, local prices, licensed testers and Developer API /
   real-time developer notifications for RevenueCat.
4. The Android production build must have its existing RevenueCat Android app
   key available. This work does not add a key or establish Play publication.
5. Verify native prepaid expiry, top-up, refund and restore in Play testing.
   Google supplies its own prepaid entitlement expiry; server receipt processing
   also enforces the six-month access projection.

## RevenueCat — user setup

1. Keep `pro`, `default`, `$rc_monthly`, `$rc_annual`, `StecStats` and
   `StecStatsAnnual` unchanged.
2. Import `StecStatsSeasonPass` into the existing Apple app.
   **Do not directly attach this Apple non-renewing product to `pro`**:
   RevenueCat would otherwise treat it as lifetime. The server grants timed
   promotional `pro` instead.
3. Import the Google prepaid product/base plan into the Android app.
   Attach that prepaid product to the existing `pro` entitlement; its store
   expiry is finite.
4. Add a **custom package `season_pass`** to the current **`default`** offering.
   Attach the correct product for each platform. Do not use `$rc_lifetime` or
   replace the Monthly/Annual packages.
5. Configure the existing authenticated endpoint
   **`https://stecstats.com/api/revenuecat/webhook`**, using the existing bearer
   secret, for purchase/renewal, cancellation/refund/revocation and expiry events.
   Include non-renewing purchases **even when entitlement IDs are empty**.
   Send sandbox events during testing as well as production events.
6. Keep purchases tied to the original signed-in StecStats account during restore.
   This implementation intentionally rejects moving an owned receipt to a
   different account; it does not implement paid-access transfers.
7. Verify connector permissions for purchase history and promotional fulfillment.
   Enable the package for customers only after sandbox purchase, duplicate-event,
   repeat-purchase, restore, refund and expiry checks pass.

## Stripe — user setup

1. In the correct **live StecStats account**, create an active product named
   exactly **`STECSTATS Season Pass`**.
2. Add an active **one-time USD price of $29.99**. No recurring interval,
   no trial, no subscription schedule. The app discovers the product by name;
   no price ID needs to be pasted into app code.
3. Ensure the existing signed webhook **`/api/stripe/webhook`** receives:
   - `checkout.session.completed`
   - `checkout.session.async_payment_succeeded`
   - `charge.refunded`
   - `charge.dispute.created`
   Preserve all existing subscription events.
4. Do not change any existing products/prices on the app's behalf.
   If you want web Annual at $59.99, first verify the actual live annual price.
   If needed, create the $59.99 recurring annual price yourself. The app prefers
   an eligible product default price, otherwise the newest active eligible price.
   Make that selection unambiguous before release and verify Checkout's amount.
5. The available connector exposed sandbox data, not a verified live StecStats
   account. The production database mirror showed an active annual 5900-cent
   price for legacy name `STEC STATS Pro`, marked **livemode=false**.
   That is a sandbox price, **not live Stripe confirmation**.
   Do not assume the live annual price is $59.99 or $79.

## Publish / release order — user actions, not performed here

1. Review these setup decisions and configure products, permissions and webhooks
   yourself. Keep the Season Pass package unavailable until the backend is ready.
2. Publish the **API/server and web** through the existing project publishing
   flow. Review the schema diff: only the two new tables/index are intended for
   this feature; review any other pending project changes separately.
3. Check live `/api/billing/prices` against real Checkout. Confirm missing Season
   Pass configuration gives the friendly unavailable message, not a substitute
   subscription purchase. Verify pass-only Billing shows the correct end date.
4. Deliver phone JavaScript through an approved update for a compatible native
   runtime, or include it in the next store build. These changes add **no native
   dependency** and do not change build number, runtime, channel or update settings.
   Existing authentication-related OTA problems must be resolved and checked on
   a real TestFlight device before releasing another update.
5. Apple may still require IAP review/submission independently of JS delivery.
6. Verify sandbox purchase, second purchase, restore, expiry/refund and existing
   Monthly/Annual trial flows on real phones before making the package available.
7. No build, submission, publish or OTA update was started by this work.
