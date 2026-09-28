---
name: Google Ads Cloud-managed API access
description: Avoid relying on the legacy developer-token flow when connecting an existing Google Ads manager account.
---

Google Ads' legacy manager-account API Center may still show a masked developer token and Explorer status, but its current notice says developer tokens are no longer required and access levels are managed in Google Cloud. Verify the access level on the Google Ads API Overview page for the Cloud project. Explorer access permits production reporting and most campaign management, even if a Basic upgrade was rejected.

**Why:** The legacy API Center and older quick-start guidance can lead to requesting a token unnecessarily, while the user's Cloud project already has Explorer access. Google's 2026 guidance ties permissions to the Cloud project.

**How to apply:** For a new app connection, identify the Cloud project, create a dedicated service account there, and grant that account least-privilege access to the specific Ads customer account. Keep any service account credentials in Secrets, never chat or source code. Confirm current Google Ads documentation again before implementation because this policy is recent.