---
name: Stripe payout diagnostics across environments
description: Avoid confusing sandbox balances and incomplete production mirrors with actual merchant funds.
---

For payment-proceeds questions, verify the Stripe client's live mode and the relevant merchant account before interpreting balances or payouts. A working workspace connection can be sandbox-only while production has separate live merchant records.

**Why:** A read-only investigation returned an empty sandbox balance, while production's synced account records described distinct live merchants. The production mirror also had no live charge or payout rows, so neither source established the real payment balance or destination.

**How to apply:** Treat synced payout schedules as recorded configuration, not proof of current funds or bank settlement. Match a specific payment and its payout using the actual live Stripe account or an owner-provided live dashboard view. Never claim that no payout occurred merely because mirrored tables are empty.