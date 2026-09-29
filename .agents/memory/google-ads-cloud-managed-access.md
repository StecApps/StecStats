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

Google Ads' configured **Enabled** status does not mean a campaign is currently serving; inspect the effective primary/serving status and schedule before telling the owner ads are live. In the current API version, the campaign schedule uses datetime fields rather than the older date-only names.

**Why:** An earlier StecStats campaign remained Enabled in configuration after its end date, while the API reported its effective status as Ended and recent impressions as zero. A check of the configured status alone would have been misleading.

**How to apply:** For "are ads running?" questions, confirm effective status and recent impressions for all non-removed campaigns in the specified customer account; do not mutate campaigns merely to verify.

Do not optimize StecStats paid acquisition toward shared-account page-view or generic purchase conversions. The meaningful first conversion is a verified StecStats signup or trial start, with paid subscription as a later value signal. The old website "signup" event was actually sending to an Ads action named Page view; a dedicated StecStats web-signup action has since been created as a secondary goal.

**Why:** The Ads account contains legacy conversions for several properties. The old hardcoded send_to label mapped to Page view despite the site's signup event name, so the label itself is not proof of the outcome being measured. The new action is intentionally secondary to avoid affecting unrelated campaigns before validation.

**How to apply:** After publishing the updated site, verify a real landing-to-signup conversion appears in the dedicated action. Only then choose campaign-specific goals, set a limited budget, and confirm launch with the owner. The owner has chosen web/PWA acquisition instead of app-store installs; do not advertise native installs.