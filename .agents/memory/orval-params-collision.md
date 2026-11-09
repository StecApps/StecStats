---
name: Orval params naming collision
description: TS2308 name collisions across Orval's Zod and TypeScript generators for parameters and inline request bodies.
---

When an operation has both a path param and a query param, Orval's zod
generator bundles all params (path+query) into one `<OperationId>Params`
zod object, while the TS client/types generator emits a *separate*
`<OperationId>Params` type for the query-only params. Both land in
generated output with the same name, causing a TS2308 redeclaration error.

**Why:** the zod and TS-client generators use different, inconsistent
naming conventions for the "same" operation's parameters, and this only
surfaces when an operation mixes path + query params together.

**How to apply:** avoid combining a path param with a query param on the
same OpenAPI operation. Prefer filtering client-side after fetching the
path-scoped resource, or split into distinct endpoints/path segments
instead of a query string, to sidestep the collision entirely.

Use explicitly named reusable component schemas for request bodies rather than inline body schemas.

**Why:** An inline request body can make both generators export the same operation-derived `Body` identifier through the shared Zod barrel, causing another TS2308 collision. A named component schema keeps its type name distinct from the operation's validator.

**How to apply:** Reference the body component from the endpoint and rerun codegen; never repair the generated barrel or generated types by hand.
