# StecStats acquisition review — preliminary baseline

Reviewed October 13, 2026, approximately 00:08–00:10 UTC.

## Answer

There is **no measured evidence yet that template ad clicks became new StecStats users**. Neither ad group recorded attributed verified web signups in the reporting week, and the production database recorded no new local accounts during that week.

This is **not a reliable verdict on the new template funnel**. Its tracking was committed on October 12 at 23:03:57 UTC, after the reporting week. All seven event names are now present in the published website bundle, but no custom events were collected in the recent readiness check. The exact publication time is not available from the deployment metadata. Meaningful post-publication acquisition activity has not yet accumulated, so the requested mature outcome review remains pending.

## Period and scope

- Main comparison: **October 5–11, 2026 inclusive, America/New_York**, seven complete Google Ads account days.
- Equivalent website/database bounds: **October 5 04:00 UTC through October 12 04:00 UTC, end exclusive**.
- Readiness check: October 12 23:03:57 UTC through the query time on October 13, approximately 00:08 UTC. This is a commit-based diagnostic window, **not a verified post-publication cohort**.
- October 12 account-day Ads activity is shown separately because that day was still in progress.
- Google Ads account business name was verified as STECCO LLC; currency USD. Reporting is confined to **StecStats | US Search | Stats & Excel Import**, excluding PayDock and the older ended StecStats campaign.
- Production URL obtained from deployment metadata: https://stecstats.com. Deployment is public with a successful current build.
- Website analytics are for the root website, excluding `/__mockup` and its children. No hostname filter was applied.

## Paid acquisition: Google Ads

| Ad group | Impressions | Clicks | Spend USD | Average CPC USD | Attributed web signups | Attributed first-paid subscriptions |
|---|---:|---:|---:|---:|---:|---:|
| Basketball Stats Templates | 77 | 9 | $8.86 | $0.98 | 0 reported | 0 reported |
| Basketball Stats Tracker | 28 | 2 | $1.40 | $0.70 | 0 reported | 0 reported |
| Total | 105 | 11 | $10.26 | $0.93 | 0 reported | 0 reported |

Spend is `metrics.cost_micros / 1,000,000`; CPC is spend divided by clicks, rounded for display. The dedicated conversion actions are **StecStats - Web signup** and **StecStats - First paid subscription**, both enabled and secondary at account level. The action-segmented query included both `metrics.conversions` and `metrics.all_conversions`; it returned no conversion rows for either group. That is no recorded attribution, not proof that no signup tag ever fired.

Cost per signup is **not calculable**, rather than $0. With only nine template clicks and two tracker clicks, there is no defensible winning campaign.

Current campaign readback: enabled, primary status eligible, manual CPC, average daily budget $5. These are observed settings, not recommendations or proof of ongoing delivery on their own.

October 12 partial account day: template 15 impressions, tracker 3 impressions, **0 clicks and $0 spend in each**, as of retrieval. These are excluded from the weekly comparison.

Ads reporting uses interaction-date attribution, not an exact signup-date cohort. Later conversions and reporting delays can revise these figures. Visits and ad clicks are different measures and need not reconcile one-to-one.

## Website traffic, separate from paid attribution

The same seven-day period collected **136 pageviews from 47 approximate visitors**. Seven visitor identifiers appeared in more than one visit during the week. This measures repeat visits within October, not seven verified returning account holders.

- Template page: **14 pageviews / 13 approximate visitors**.
- Of those pageviews, **11 had an ad-click identifier**, involving 10 approximate visitors.
- **2 template pageviews** were Google referrals without an ad-click identifier: possible organic traffic, not proven organic.
- **1 template pageview** was direct/unknown.
- Signup page: **4 pageviews / 4 approximate visitors**. These are page visits, not signup starts or completions.
- Dashboard: 18 pageviews / 7 approximate visitors; games page: 24 / 7. These reflect product use, not newly acquired users.

Across the website, Google referrals accounted for 13 pageviews, 11 with click identifiers; direct/unknown accounted for 68, 2 with identifiers. The other referrals were mainly the site's own domain and Google account navigation, plus one Gmail-app referral. Source-level visitor counts overlap and must not be added.

An ad-click identifier is a traffic diagnostic, not verified ad-group attribution or a completed signup. All observed source/medium fields were empty. Google referral alone cannot distinguish organic from paid when identifiers or tags are absent. Direct/unknown is not automatically organic. Self-referrals and repeat product-page activity are not acquisition conversions.

## Required website events

| Event | Recorded in main week | Recorded in readiness window | Meaning |
|---|---:|---:|---|
| `template_download_clicked` | 0 | 0 | XLSX/CSV download button clicked; not a completed download |
| `template_signup_clicked` | 0 | 0 | Template signup CTA clicked |
| `signup_started` | 0 | 0 | Signup route intent, deduplicated within recent session context |
| `signup_completed` | 0 | 0 | Recently created Clerk account with recent signup intent, deduplicated per destination |
| `stats_import_started` | 0 | 0 | Nonempty preview submitted for import |
| `stats_import_completed` | 0 | 0 | Import API resolved successfully; properties include created records |
| `stats_import_failed` | 0 | 0 | Import API rejected; not a count of all parsing/mapping errors |

These zeros mean **no collected events**, not zero real downloads or zero real import activity. The main week predates the new instrumentation. The readiness query saw only one pageview and no custom events or event properties. Review-related requests may contribute to recent diagnostic traffic.

No observed `entry_source`, format, row-count, games-created, or stat-lines-created values were available to analyze. Consequently, template-click-to-signup, signup-to-import, and import-failure rates are **not measurable**. They must not be reported as 0% funnel conversion.

## Accounts, trials, and money — production database

For the main week:

- **0 new non-deletion-pending local accounts**.
- **0 new local accounts with stored ad-click attribution**.
- **0 recorded first-paid subscription events** with a positive payment amount.
- **0 new live Stripe trial subscriptions found** among Stripe customers linked to StecStats users.
- **No live, nonzero paid subscription invoices found** in the Stripe mirror for those users and payment dates.

Local account creation is not an independent count of verified browser signups: the database does not expose a signup verification timestamp or template-entry cohort. Stripe mirror queries are corroboration, not a live Stripe ledger audit, and do not establish RevenueCat/App Store revenue or billing reconciliation completeness. The invoice query used the mirror's subscription field; newer invoice shapes or missing mirror rows can limit coverage.

No paid ROAS can be established. Free signup, checkout-return/trial activation, and an actual first successful subscription charge are distinct outcomes. The shared account's generic Purchase and checkout-page actions were not counted as revenue or StecStats verified signups.

## Tracking limitations

1. Bundle presence confirms deployed code, not collection or successful destination receipt. Analytics can be blocked, unavailable, or delayed; the wrapper expires queued events after 30 seconds.
2. `entry_source=template` records a recent template visit in the same browser session context, whether paid, organic, direct, or returning. It does not identify an ad group.
3. `signup_completed` requires signup intent and a recent account-creation time; returning-user sign-ins are intentionally excluded. Cross-device or lost-session journeys can be missed. Accepted client calls are not server-confirmed analytics receipts.
4. Imports can be performed by existing users. Raw import counts must not be treated as activation of newly acquired users without an ordered cohort.
5. Approximate visitor IDs are device/browser-dependent and rotate monthly. No cross-device identity or cross-month returning-user claim is made.
6. No events were generated deliberately, no test accounts were created, and no campaign, budget, bid, goal, activation, or production-data changes were made.

## Recommendations only

1. **Do not declare a winner or change budgets/bids/goals now.** The comparison is 11 clicks with no attributed signups, and the new funnel lacks observed activity.
2. Confirm actual published collection through a consented genuine new-account journey, then a separate returning-user import journey. Verify destination receipt, not only the presence of event names. Label/exclude controlled test activity.
3. Repeat the read-only review after at least seven complete days of verified collection and meaningful funnel activity. If traffic remains sparse, extend the observation window and continue reporting uncertainty. Use matched account-timezone bounds, separate partial days, and allow attribution to settle.
4. In that review, report ordered template click → signup → import behavior separately for paid-identified, possible organic/referral, direct/unknown, and repeat-visit activity. Do not assign website template-context events to an Ads group without verified attribution.
5. Keep first-paid subscription measurement separate from free accounts and trials. Check the genuine payment and upload result before using it for paid acquisition ROI.

## Read-only evidence and reproducibility

- Google Ads REST v23 `customers:listAccessibleCustomers`, then GAQL `googleAds:searchStream` for customer metadata, non-removed campaigns/actions, campaign-specific ad groups and action-segmented conversion metrics.
- Ads range: `segments.date BETWEEN '2026-10-05' AND '2026-10-11'`; October 12 queried separately.
- Website: aggregate `website_event` queries over matching UTC bounds; custom-event and `event_data` readiness queries; approximate repeat visits via distinct `visit_id` per `session_id`.
- Production: read-only aggregate queries of `users`, `ads_attributions`, `paid_subscription_events`, and linked live Stripe mirror invoices/subscriptions.
- Published page HTTP 200; fetched its public JS bundle and confirmed all seven required event strings.
- Reviewed `artifacts/hoops-stats/src/lib/marketingFunnel.ts`, `analytics.ts`, and import event call sites to interpret event semantics.
- Google API query contract: https://developers.google.com/google-ads/api/rest/common/search.

This report completes the available baseline and readiness investigation. It does **not** substitute for the mature post-tracking outcome review; that review is deferred because its required observation period has not occurred.
