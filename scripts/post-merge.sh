#!/bin/bash
set -e
pnpm install --no-frozen-lockfile
# Apply these additive changes to development before rebuilding consumers.
# Do not use a broad schema push: legacy columns must be retained.
# Production schema changes belong to the platform's schema synchronization.
node lib/db/scripts/apply-dev-recording-schema.mjs
pnpm -w run typecheck:libs
