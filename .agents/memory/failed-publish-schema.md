---
name: Failed publish can still apply schema
description: Production schema changes can complete even when a later virtual-machine readiness check fails.
---

A failed publish is not necessarily an atomic rollback. In one failed VM publish, the additive database tables were already present in production while the prior application version remained live.

**Why:** The build and schema migration completed before the new VM timed out waiting for readiness, so assuming both code and schema rolled back would mislead the next diagnosis.

**How to apply:** When a publish fails after the migration phase, check both the active application route/version and the production schema read-only before planning another migration or retry. Do not assume the new code is live just because its tables exist.

Publishing compares the actual development database with production, not the TypeScript schema. If both databases lack a new field, the publish diff reports no changes even when the app requires that field.

**Why:** A post-merge setup that skips development schema application can leave a successful build querying missing fields after publication.

**How to apply:** Check the actual development schema first. Apply narrowly scoped, additive development changes, verify a full ORM query, and confirm the publish diff contains the intended additions before asking for another publish. Never compensate with production startup DDL.