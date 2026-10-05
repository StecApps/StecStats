import { db, playersTable, gamesTable } from "@workspace/db";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { logger } from "./logger";

const SEED_PLAYERS = ["Amyra Stec", "Javiana Stec"];

export async function seedDatabase(): Promise<void> {
  const existing = await db.select({ id: playersTable.id }).from(playersTable).limit(1);
  if (existing.length > 0) {
    return;
  }

  await db.insert(playersTable).values(SEED_PLAYERS.map((name) => ({ name })));
  logger.info({ players: SEED_PLAYERS }, "Seeded initial players");
}

/**
 * Idempotently creates first-paid subscription tracking tables on deployments.
 *
 * The workspace's Drizzle push is not part of production boot, so this
 * additive DDL must run before the HTTP server starts. Keep definitions in
 * sync with lib/db/src/schema/paid-subscriptions.ts.
 */
export async function applyPaidSubscriptionsSchemaAdditions(): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`
      CREATE TABLE IF NOT EXISTS public.ads_attributions (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES public.users(id),
        gclid TEXT,
        gbraid TEXT,
        wbraid TEXT,
        clicked_at TIMESTAMP NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await tx.execute(sql`
      CREATE UNIQUE INDEX IF NOT EXISTS ads_attributions_user_id_unique
      ON public.ads_attributions (user_id)
    `);

    await tx.execute(sql`
      CREATE TABLE IF NOT EXISTS public.paid_subscription_events (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES public.users(id),
        stripe_invoice_id TEXT NOT NULL,
        amount_paid_cents INTEGER NOT NULL,
        currency TEXT NOT NULL,
        paid_at TIMESTAMP NOT NULL,
        ads_upload_status TEXT NOT NULL DEFAULT 'no_click',
        ads_upload_attempts INTEGER NOT NULL DEFAULT 0,
        ads_retry_at TIMESTAMP,
        ads_updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await tx.execute(sql`
      CREATE UNIQUE INDEX IF NOT EXISTS paid_subscription_events_user_id_unique
      ON public.paid_subscription_events (user_id)
    `);
    await tx.execute(sql`
      CREATE UNIQUE INDEX IF NOT EXISTS paid_subscription_events_invoice_id_unique
      ON public.paid_subscription_events (stripe_invoice_id)
    `);
  });
}

/**
 * One-time data fixes for games whose video only covers part of the game.
 * Events were recorded with a running stat clock, so when the footage starts
 * mid-game the event timestamps must be shifted by videoOffsetMs to land on
 * the right spot in the video.
 *
 * Each fix is applied only when the game has NO offset yet (videoOffsetMs is
 * null) OR still holds a superseded value from an earlier version of this
 * list, so a manual adjustment made later in the UI is never overwritten on
 * the next boot.
 *
 * When a fix applies, any stored highlight/lowlight reels are cleared too —
 * their clips were cut with the old sync and must be rebuilt.
 */
const VIDEO_OFFSET_FIXES: ReadonlyArray<{
  gameId: number;
  videoOffsetMs: number;
  /** Earlier auto-applied values this fix may replace. Manual values are never touched. */
  supersedes?: readonly number[];
}> = [
  // Game 154: 2nd-half-only video (35 min); 2nd-half timestamps start ~2,205,276 ms.
  { gameId: 154, videoOffsetMs: 1_809_782 },
  // Game 158: the live stream dropped during the first half and the recording
  // resumed mid-second-half. Calibrated against the user's CONFIRMED anchor:
  // the first 3pt miss on film (event at stat 37:31.368 = 2,251,368 ms) is
  // visible at video 4:27 (267,000 ms). offset = 2,251,368 - 267,000.
  // Verified against prod events: the same 8 events stay on film and the last
  // stat (58:18.060) lands at video 25:14 inside the 25:55 footage.
  // Supersedes the earlier estimate calibrated to a misread anchor of 3:29.
  { gameId: 158, videoOffsetMs: 1_984_368, supersedes: [2_042_368] },
];

export async function applyVideoOffsetFixes(): Promise<void> {
  for (const fix of VIDEO_OFFSET_FIXES) {
    try {
      const replaceable = fix.supersedes?.length
        ? or(
            isNull(gamesTable.videoOffsetMs),
            inArray(gamesTable.videoOffsetMs, [...fix.supersedes]),
          )
        : isNull(gamesTable.videoOffsetMs);
      const updated = await db
        .update(gamesTable)
        .set({
          videoOffsetMs: fix.videoOffsetMs,
          // Reels cut with the old (or missing) sync are stale — clear them
          // so they regenerate from the corrected event→video mapping.
          highlightObjectPath: null,
          highlightClipManifest: null,
          highlightPlaybackVersion: null,
          highlightStatus: null,
          highlightError: null,
          highlightStartedAt: null,
          highlightProgressStage: null,
          highlightProgressCompleted: null,
          highlightProgressTotal: null,
          highlightGeneratorVersion: null,
          lowlightObjectPath: null,
          lowlightStatus: null,
          lowlightError: null,
          lowlightStartedAt: null,
          lowlightProgressStage: null,
          lowlightProgressCompleted: null,
          lowlightProgressTotal: null,
          lowlightGeneratorVersion: null,
        })
        .where(and(eq(gamesTable.id, fix.gameId), replaceable))
        .returning({ id: gamesTable.id });
      if (updated.length > 0) {
        logger.info(
          { gameId: fix.gameId, videoOffsetMs: fix.videoOffsetMs },
          "Applied video offset fix",
        );
      }
    } catch (err) {
      logger.warn(
        { err, gameId: fix.gameId },
        "Could not apply video offset fix (game may not exist in this env)",
      );
    }
  }
}

/**
 * Idempotent boot-time schema additions.
 *
 * Columns that cannot be created through drizzle-kit push (e.g. due to a
 * pre-existing type-cast conflict on an unrelated column) are applied here via
 * raw SQL with `IF NOT EXISTS` guards. Safe to run on every boot — no-ops when
 * the column already exists.
 */
export async function applySchemaAdditions(): Promise<void> {
  // Opt-in full-film capability; never reuse an existing box-score token.
  await db.execute(sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS film_share_token uuid`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS games_film_share_token_unique ON games (film_share_token)`);
  // Added for YouTube highlight upload persistence. The column stores the
  // YouTube video URL after a successful upload so the mobile app can
  // re-surface the "View on YouTube" link across remounts.
  await db.execute(sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS highlight_youtube_url text`);
  await db.execute(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS first_name text`);
  await db.execute(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS last_name text`);
  // Offline-sync idempotency key — client-generated UUID stored with each game
  // that was saved while offline, used to detect duplicate POSTs on retry.
  await db.execute(sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS client_game_id text`);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS games_owner_client_game_id_uidx
      ON games (owner_id, client_game_id)
      WHERE client_game_id IS NOT NULL
  `);
  // Added for push notifications — stores the coach's Expo push token so the
  // server can notify them when their highlight reel is ready.
  await db.execute(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS push_token text`);
  await db.execute(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS deletion_status text NOT NULL DEFAULT 'active'`);
  await db.execute(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS deletion_started_at timestamp`);
  await db.execute(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_upload_expires_at timestamp`);
  // Added for push notifications — guards against duplicate highlight-ready
  // notifications when the server re-processes the same reel.
  await db.execute(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS highlight_notification_sent boolean DEFAULT false`);
  // Per-game highlight notification guard — mirrors the teams column but scoped
  // to individual game reels generated from the film room.
  await db.execute(sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS highlight_notification_sent boolean DEFAULT false`);
  // Per-game lowlight notification guard — prevents duplicate push notifications
  // when the coach's lowlight reel is ready. Reset to false when a new lowlight
  // job starts so the notification fires again if the reel is regenerated.
  await db.execute(sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS lowlight_notification_sent boolean DEFAULT false`);
  logger.info("Schema additions applied");
}

export async function applyReelLeaseSchemaAdditions(): Promise<void> {
  await db.execute(sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS highlight_run_token uuid`);
  await db.execute(sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS highlight_lease_expires_at timestamp`);
  await db.execute(sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS lowlight_run_token uuid`);
  await db.execute(sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS lowlight_lease_expires_at timestamp`);
  // Generated game queries select these immediately, and publication relies on
  // them being present alongside the lease columns. This boot step is fatal on
  // failure (see index.ts), so an older production DB never accepts traffic
  // with a partially upgraded Highlight schema.
  await db.execute(sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS highlight_clip_manifest jsonb`);
  await db.execute(sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS highlight_playback_version integer`);
  await db.execute(sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS highlight_progress_stage text`);
  await db.execute(sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS highlight_progress_completed integer`);
  await db.execute(sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS highlight_progress_total integer`);
  await db.execute(sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS lowlight_progress_stage text`);
  await db.execute(sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS lowlight_progress_completed integer`);
  await db.execute(sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS lowlight_progress_total integer`);
  logger.info("Database-owned game reel lease, playback, and progress columns are ready");
}
