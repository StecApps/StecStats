---
name: Google Ads Cloud-managed API access
description: Avoid relying on the legacy developer-token flow when connecting an existing Google Ads manager account.
---

Google Ads' legacy manager-account API Center may still show a masked developer token and Explorer status, but its current notice says developer tokens are no longer required and access levels are managed in Google Cloud. Verify the access level on the Google Ads API Overview page for the Cloud project. Explorer access permits production reporting and most campaign management, even if a Basic upgrade was rejected.

**Why:** The legacy API Center and older quick-start guidance can lead to requesting a token unnecessarily, while the user's Cloud project already has Explorer access. Google's 2026 guidance ties permissions to the Cloud project.

**How to apply:** For a new app connection, identify the Cloud project, create a dedicated service account there, and grant that account least-privilege access to the specific Ads customer account. Keep any service account credentials in Secrets, never chat or source code. Confirm current Google Ads documentation again before implementation because this policy is recent.

For StecStats, the owner wants the marketing console to create and run campaigns, not just report. Google Ads **Standard** user access on the specific customer account is the appropriate starting role for its service account; avoid manager-account-wide access and unnecessary Ads Admin access. Explorer API access permits most campaign management but restricts account creation, user management, planning, and billing services.

**Why:** A read-only user would make the requested manager nonfunctional; broad manager-account permission would expose unrelated campaigns.

**How to apply:** Keep spending controls explicit in the app and obtain a campaign budget/launch decision before activating live spend.

The Cloud organization showed `iam.disableServiceAccountKeyCreation` when creating a new key in the UI. Do not weaken the organization policy for this integration. A valid service-account JSON key was subsequently supplied through Replit Secrets and authenticated successfully for a read-only Ads API query; the key's provenance was not established, so do not assume new key creation is possible or that OAuth is still required.

**Why:** The UI restriction initially suggested OAuth was mandatory, but a working key later became available. Treat the live credential check as stronger evidence of connectivity than the failed key-creation attempt.

**How to apply:** Use the existing Replit Secret at runtime without printing its contents or embedding it in code. Restrict access to the specific Ads customer and obtain budget/launch approval before write operations. If the key is revoked or rotated and new creation remains blocked, offer an owner-only OAuth flow with offline access rather than disabling the organization policy.

Do not assume the development workspace contains the same Google Ads customer configuration as production.

**Why:** Read-only campaign review authenticated successfully with the existing service account, but the development customer setting was absent. That was a configuration gap, not a revoked credential or a reason to request a new key.

**How to apply:** For read-only reviews, use Google's accessible-customer listing and verify the returned business and campaign names before selecting the account. Keep unrelated products' results separate, and never change production configuration just to retrieve a report.

Google Ads' configured **Enabled** status does not mean a campaign is currently serving; inspect the effective primary/serving status and schedule before telling the owner ads are live. In the current API version, the campaign schedule uses datetime fields rather than the older date-only names.

**Why:** An earlier StecStats campaign remained Enabled in configuration after its end date, while the API reported its effective status as Ended and recent impressions as zero. A check of the configured status alone would have been misleading.

**How to apply:** For "are ads running?" questions, confirm effective status and recent impressions for all non-removed campaigns in the specified customer account; do not mutate campaigns merely to verify.

Do not optimize StecStats paid acquisition toward shared-account page-view or generic purchase conversions. The meaningful first conversion is a verified StecStats signup or trial start, with paid subscription as a later value signal. The old website "signup" event was actually sending to an Ads action named Page view; a dedicated StecStats web-signup action has since been created as a secondary goal.

**Why:** The Ads account contains legacy conversions for several properties. The old hardcoded send_to label mapped to Page view despite the site's signup event name, so the label itself is not proof of the outcome being measured. The new action is intentionally secondary to avoid affecting unrelated campaigns before validation.

**How to apply:** After publishing the updated site, verify a real landing-to-signup conversion appears in the dedicated action. Only then choose campaign-specific goals, set a limited budget, and confirm launch with the owner. The owner has chosen web/PWA acquisition instead of app-store installs; do not advertise native installs.

A separate StecStats US Search campaign was created rather than reopening the older ended campaign. It targets people physically in the US, English, Search only (no Search partners or Display), with an average $5/day budget and narrow basketball-stat keywords. It uses manual CPC until meaningful conversion measurement exists. After the user verified the signup tag and the published landing copy was confirmed, the campaign, ad group, and approved ad were enabled on 2026-09-28. Query current serving status and spend before making claims; configured Enabled is not proof of impressions.

**Why:** The older ended StecStats campaign mixed irrelevant broad terms such as jobs and basketball shoes and allowed Search partners and Display. The dedicated web-signup action had no recorded conversions at draft creation, while the existing checkout-completed event represents trial activation, not a first successful payment. Activating conversion bidding or spend against these signals would misrepresent paid acquisition.

**How to apply:** Do not duplicate the US Search campaign or raise spend just because the tag is present in the published bundle. Keep real paid subscription measurement separate from 14-day trial starts. Google's average daily budget can bill up to twice the daily amount on a single day and about 30.4 times it in a month; disclose that distinction when discussing the budget.

The owner chose verified web signups as the initial acquisition goal while first successful payments remain a separately measured later goal. Isolate the StecStats campaign with its own custom conversion goal containing only the dedicated web-signup action, and disable the campaign's inherited category goals; leave the signup action secondary at the account level. The Search draft still uses manual CPC, so assigning the goal does not itself turn on automated conversion bidding.

**Why:** The shared Ads account has unrelated app-download, checkout, and contact category goals from other products. Making signup primary account-wide or inheriting those goals would contaminate reporting and optimization for both StecStats and the other campaigns.

**How to apply:** Recheck live campaign goals and statuses before further budget or bidding changes. Tag Assistant recorded the dedicated signup label on the published site's sign-up-to-dashboard transition. Its two Google conversion destinations shared one transaction ID and timestamp, so they were one signup event, not two separate signups. Zero attributed Ads conversions immediately afterward did not imply a broken tag—Ads conversion counts require an attributable ad interaction. Do not treat checkout success during the 14-day trial as a paid sale.

The first paid StecStats subscription is a separate, secondary Google Ads offline-click conversion, not part of the Search campaign's signup-only goal. Its source is a verified, nonzero Stripe subscription payment invoice linked to a first-party ad click identifier; a 14-day trial start is never revenue. The connected service account successfully created the offline conversion action through the Cloud-managed Ads API without a developer-token header, so generic legacy-token requirements do not apply to this account.

**Why:** The account has unrelated purchase goals and live signup optimization. Mixing trial activation or unrelated products into paid ROI would report revenue that has not occurred and alter bidding signals.

**How to apply:** Keep paid reporting and Ads upload distinct from browser signup and checkout-return events. Verify actual Ads upload only after a genuine charge, and recheck current API access rather than requesting a legacy developer token on assumption.

The owner permits a narrowly scoped $1 maximum CPC experiment for basketball spreadsheet/Excel-intent keywords, replacing the earlier sub-$0.70 ceiling only for those terms. Other coach/tracker bids remain under their previous limits; keep the campaign's $5 average daily budget and signup-only goal. The owner's "can go up to 10 a day" comment was treated as acceptance of Google's possible $10 single-day spend under the existing $5 average budget, not an instruction to double that average budget.

**Why:** The approved Search campaign remained eligible with no impressions after expanding relevant low-bid terms. The owner approved a higher click ceiling specifically for a free-template offer, not expensive tracker searches or broader spending. This is a controlled delivery experiment, not evidence that $1 bids will win auctions. The connected service account received a permission denial for keyword planning, so untested terms have no reliable pre-launch volume or CPC forecast.

**How to apply:** Keep higher bids confined to spreadsheet/Excel intent and verify the template landing page and download are live before using them in ads. Review ad and keyword approval, search terms, actual CPC, impressions, clicks, and signup outcomes after several days. Do not promise cheaper traffic from estimates or mistake Google Ads impressions for site visits. Confirm with the owner before further bid increases, increasing the average daily budget, loosening match types, or changing campaign goals.

After the no-impression Search diagnosis, the owner chose relevant website visits and signups over low-quality ad/video impressions or faster but more expensive Search visibility. Use a practical, freely accessible basketball-stats template as a content and coach-outreach entry point, with free account signup to import and track filled data.

**Why:** An approved ad can still receive no impressions at low rank; more cheap impressions from Display or video would not establish interest in the product. A genuinely usable template gives coaches something worth visiting and sharing without misrepresenting the free tier.

**How to apply:** Do not treat an unpublished landing page as live inventory, and do not redirect Google Ads to it before publication and verification. Measure actual landing visits/downloads/signups after distribution; keep first paid subscriptions separate from signup optimization. Seek owner consent before changing bids, average budget, or campaign goals.

Spreadsheet offers can receive Google's `FREE_DESKTOP_SOFTWARE` restriction even when the download is an ordinary macro-free Excel workbook. Inspect asset-level policy findings as well as the overall ad status before blaming low bids for ongoing nondelivery.

**Why:** A verified non-executable workbook offer was classified under the desktop-software policy at the headline level. Google's official policy explicitly excludes cloud services, so registration as a desktop-software distributor is not automatically the appropriate remedy for a browser-based app and a data-document offer.

**How to apply:** Verify the actual download and distinguish spreadsheet documents from installable software in a truthful policy dispute. Consult https://support.google.com/adspolicy/answer/13528034 and the current appeal instructions. Keep budgets and bids unchanged while diagnosing policy restrictions; do not repeatedly edit or appeal without evidence, as Google limits appeals.

Keep template-download and browser-tracker search intent separate, with matching ad copy and landing pages. The owner approved this separation without changing keyword match types, click ceilings, the average daily budget, or the signup-only goal.

**Why:** Sending tracker/app searches to a spreadsheet offer mismatches intent. Google's Ad Strength is creative feedback, not an input to Ad Rank or auction eligibility; improving its grade is not a guarantee of more impressions.

**How to apply:** Preserve effective inherited bids when moving keywords between groups. Query Google Ads nested fields individually rather than selecting whole message objects, validate mutations before applying them, and compare live budget, targeting, goals, and keyword bids afterward. Allow Ad Strength and policy review to finish before reporting a new rating.

GAQL verification queries must respect resource compatibility and field sortability, not ordinary SQL assumptions.

**Why:** A combined readback failed because a resource field was incompatible with its FROM resource; another failed because a selected field was not permitted in ORDER BY. These were query-validation failures, not credential or mutation failures.

**How to apply:** Check the current field contract, split resource snapshots when necessary, and canonically sort returned rows locally before comparing snapshots. Do not repeat mutations merely because a verification query was invalid.

Disclose AI-generated ad images through Google's synthetic-content attestation rather than modifying an already-approved creative with a text stamp. Crops of real app screenshots remain non-synthetic.

**Why:** Google's current AI disclosure setting provides consumer-facing transparency, including visible regional labels, while preserving the user's approved images. A successful upload or Enabled association is not proof of policy approval.

**How to apply:** Verify the current official API disclosure contract, attest generated and genuine assets accurately, and read back the saved disclosure after attaching them. Report submission separately from approval. GAQL exposes fewer fields than the resource schema; check asset-level policy information rather than assuming equivalent policy fields exist on campaign associations.

Keep paid template targeting focused on Excel/CSV stat tracking, not Word-document score-sheet intent.

**Why:** The owner approved excluding Word-document searches after questioning whether paid template traffic was producing StecStats customers. This was a targeting adjustment, not approval to change budgets or bids.

**How to apply:** Preserve that audience distinction when reorganizing the template ads. Do not remove the Word-document exclusion simply to increase traffic without a new owner decision.

Template-entry context is not proof of paid-ad attribution, and a download-button click is not proof that a file finished downloading.

**Why:** The same ungated template is available to organic visitors and paid visitors. Combining those audiences, or treating a click as a completed download, would exaggerate the paid campaign's results.

**How to apply:** Use website events to diagnose the overall download-to-signup-to-import path. Attribute paid outcomes only through verified ad-click attribution or Google Ads reporting. Keep these intermediate website events separate from the campaign's verified-signup conversion goal.

Acquisition should reach people outside the owner's personal circle without requiring the owner to become public or create a Facebook page.

**Why:** The owner explicitly requested behind-the-scenes help and rejected relying on personal-network outreach or a Facebook page.

**How to apply:** Offer StecStats-branded acquisition rather than personal posting or introductions. Keep campaign spending and launch decisions subject to the existing approval boundaries.

The owner approved pausing paid template acquisition while retaining the existing tracker ads, bids and campaign budget.

**Why:** The acquisition objective is a genuine free account, not a spreadsheet download; template searches were consuming most of the observed spend.

**How to apply:** Keep the free template accessible on the website, but obtain approval before resuming its paid ad group. This decision does not authorize higher bids, a higher budget, new campaigns or changes to unrelated products.

Reconcile Ads conversion totals with first-party account attribution before declaring that a campaign produced no accounts.

**Why:** Google reported zero Conversions and All conversions despite a production account record carrying a click identifier that matched this campaign's Google Ads click report. Matching tag and goal configuration alone does not prove event delivery.

**How to apply:** Check both reporting columns and independently validate stored attribution against click_view for a single day in the Ads account's timezone. Compare hashes rather than printing click identifiers. A new local account record is not necessarily a newly created Clerk identity, an outside-circle customer, or revenue. Do not upload invented conversions or declare measurement repaired without delivery evidence.