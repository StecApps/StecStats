---
name: Schema drift safety
description: Apply additive changes without deleting unrelated legacy database columns.
---

When a schema push proposes dropping unrelated existing columns, do not force it to apply the current feature.

**Why:** The project's development database can contain legacy columns not represented by the current ORM schema. A narrowly scoped addition must not silently remove that data.

**How to apply:** Stop at the destructive warning. Use idempotent, targeted additive migrations for the requested change and preserve unrelated columns. Investigate legacy-column removal separately with informed user approval.