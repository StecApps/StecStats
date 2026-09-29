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

The Cloud organization for the existing Explorer-access project enforces `iam.disableServiceAccountKeyCreation`. Do not weaken the organization policy for this integration; use user OAuth authorization from the owner's Google Ads account instead of a JSON service-account key. The service account's Ads access alone cannot authenticate it without a suitable keyless workload identity.

**Why:** Key creation was blocked at the organization level during setup, and OAuth is a supported keyless path for a server-side Google Ads connection.

**How to apply:** Offer an owner-only Connect Google Ads OAuth flow with offline access; secure its client secret and refresh token, ensure the OAuth Cloud project has Explorer access, and eventually remove unused service-account Ads access once the new path works.