# Production update guard

Run the **guard only** from `artifacts/hoops-mobile`:

```sh
pnpm check:prod
```

Equivalently, `node scripts/production-update-guard.cjs` from that folder.
These commands only read configuration, query Expo's production environment,
and GET the production Clerk proxy. They cannot publish, upload, or build.
The existing `release:prod` package script also belongs to this folder, and now
awaits this same guard before its existing publishing subprocess can run.

## Sources and precedence

1. Inherited shell/Replit environment.
2. `eas.json` → `build.production.env`.
3. Readable EAS **production** variables for the Expo project in `app.json`.
   This matches the remote-over-inherited precedence used by EAS's exporter.
4. `EXPO_NO_DOTENV=1` is forced, so `.env`, `.env.local`, `.env.production` and
   `.env.production.local` cannot silently change the bundle.

The Clerk key **must come from readable EAS production variables**, not a
Replit secret, shell fallback, or local file. Plain text or sensitive visibility
works; secret/file variables cannot supply a public client-bundling value.
The existing Replit `EXPO_TOKEN` authorizes the read-only GraphQL request.
No environment values, secrets or dashboard settings are written.

The guard requires:
- `APP_ENV=production`;
- `EXPO_PUBLIC_DOMAIN=stecstats.com`;
- `EXPO_PUBLIC_CLERK_PROXY_URL=https://stecstats.com/api/__clerk`;
- `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` is `pk_live` and decodes to
  `clerk.stecstats.stecco.org` using the existing decoder;
- OTA target runtime must match the selected `app.json` runtime;
- by default, the release uses the current app runtime, currently
  `1.0.0-daily-20260968` / iOS build number `20260968`;
- older runtime `1.0.0-daily-20260966` can be selected only explicitly with
  `--runtime 1.0.0-daily-20260966`;
- production profile selects production environment and channel;
- the proxy's `/v1/environment` returns a successful Clerk environment document.

An EAS value that conflicts with these requirements stops the check; it is not
silently replaced while the exporter would still use the conflicting value.
There is no fallback when Expo's settings cannot be read.

The validated environment is passed intact to the existing release process.
A release temporarily changes only the in-memory working copy of `app.json` to
the OTA target runtime while EAS exports the update, then restores the original
file even when the command fails. This keeps future native builds on their
build-number runtime.
A Node preload rechecks and locks auth values in export subprocesses, including
explicit `extraEnv` overrides from a subsequent EAS settings fetch. It refuses
changes to the preload or dotenv isolation as well. Shell `NODE_OPTIONS` is not
inherited; an EAS `NODE_OPTIONS` setting is rejected rather than allowed to
disable validation.

Only key type, source, validity and fixed public host/runtime information is
logged—never key values or the complete environment. No `.env` files were found
in the mobile or repository root during the check on 2026-11-10.

## What this does not prove

A passing check proves safe inputs and a responding proxy, **not working device
sign-in**. Email and Apple sign-in must still be tested on the actual TestFlight
binary after any separately authorized release. No runtime, build number,
channel, native project, Clerk configuration or Replit secret is changed.
