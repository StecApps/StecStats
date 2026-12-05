import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { activeSeasonPass, seasonPassEnd, type PassReceipt } from "./seasonPassPolicy";
import { syncSeasonPassPromotion } from "./revenueCatSeasonPass";
import { logger } from "./logger";
import { createOneShotWakeup, getBackgroundSweepIntervalMs } from "./backgroundWorkerTiming";

export async function getSeasonPassEnd(userId?: number): Promise<Date | null> {
  if (!userId) return null;
  const rows = await db.execute(sql`SELECT expires_at FROM season_pass_accounts WHERE user_id = ${userId}`);
  const value = rows.rows[0]?.expires_at;
  return value ? new Date(value as string) : null;
}

export async function hasAppleSeasonPass(userId: number): Promise<boolean> {
  const rows = await db.execute(sql`
    SELECT receipt_id FROM season_pass_purchases WHERE user_id = ${userId} AND provider = 'app_store' LIMIT 1
  `);
  return rows.rows.length > 0;
}

export async function recordSeasonPass(
  userId: number, provider: "stripe" | "app_store" | "play_store", receipt: PassReceipt,
): Promise<void> {
  if (!Number.isFinite(receipt.purchasedAt.getTime())) throw new Error("Invalid Season Pass purchase date");
  await db.transaction(async tx => {
    // Serializes different transactions and refunds for one account across replicas.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(88710, ${userId})`);
    await tx.execute(sql`
      INSERT INTO season_pass_purchases (receipt_id, user_id, provider, purchased_at, revoked)
      VALUES (${receipt.receiptId}, ${userId}, ${provider}, ${receipt.purchasedAt}, ${receipt.revoked})
      ON CONFLICT (receipt_id) DO NOTHING
    `);
    const owner = await tx.execute(sql`SELECT user_id FROM season_pass_purchases WHERE receipt_id = ${receipt.receiptId}`);
    if (Number(owner.rows[0]?.user_id) !== userId) throw new Error("Season Pass receipt already belongs to another account");
    if (receipt.revoked) await tx.execute(sql`
      UPDATE season_pass_purchases SET revoked = true WHERE receipt_id = ${receipt.receiptId} AND user_id = ${userId}
    `);
    const rows = await tx.execute(sql`
      SELECT receipt_id, purchased_at, revoked FROM season_pass_purchases WHERE user_id = ${userId}
    `);
    const end = seasonPassEnd(rows.rows.map(r => ({
      receiptId: String(r.receipt_id), purchasedAt: new Date(r.purchased_at as string), revoked: Boolean(r.revoked),
    })));
    await tx.execute(sql`
      INSERT INTO season_pass_accounts (user_id, expires_at, revision, synced_revision, retry_at)
      VALUES (${userId}, ${end}, 1, 0, now())
      ON CONFLICT (user_id) DO UPDATE SET
        expires_at = excluded.expires_at, revision = season_pass_accounts.revision + 1, retry_at = now()
      WHERE season_pass_accounts.expires_at IS DISTINCT FROM excluded.expires_at
    `);
  });
  if (workerStarted) void fulfillSeasonPassUser(userId);
}

export async function synchronizeSeasonPass(userId: number): Promise<void> {
  await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(88710, ${userId})`);
    const rows = await tx.execute(sql`
      SELECT a.*, u.clerk_user_id FROM season_pass_accounts a JOIN users u ON u.id = a.user_id
      WHERE a.user_id = ${userId} AND u.deletion_status = 'active'
    `);
    const account = rows.rows[0];
    if (!account || Number(account.revision) === Number(account.synced_revision)) return;
    const apple = await tx.execute(sql`
      SELECT receipt_id FROM season_pass_purchases WHERE user_id = ${userId} AND provider = 'app_store' LIMIT 1
    `);
    const end = account.expires_at ? new Date(account.expires_at as string) : null;
    // Apple needs a real timed pro grant in CustomerInfo. Web access is read
    // from server billing; Google supplies its own prepaid expiration.
    if (apple.rows.length) {
      // An earlier remote grant may have succeeded even if its HTTP response
      // or our DB acknowledgment was lost. Revoke first even without an ack.
      await syncSeasonPassPromotion(String(account.clerk_user_id), activeSeasonPass(end) ? end : null, true);
    }
    await tx.execute(sql`
      UPDATE season_pass_accounts SET synced_revision = revision,
        rc_synced_until = ${apple.rows.length && activeSeasonPass(end) ? end : null}
      WHERE user_id = ${userId}
    `);
  });
}

let sweepTimer: ReturnType<typeof setInterval> | undefined;
let workerStarted = false;
let running = false;
const retryWakeup = createOneShotWakeup(
  () => runSeasonPassFulfillmentSweep(),
  (error) => logger.error({ error }, "Season Pass retry wake-up failed"),
);

async function scheduleNextSeasonPassRetry(): Promise<void> {
  const result = await db.execute(sql`
    SELECT MIN(a.retry_at) AS next_at
    FROM season_pass_accounts a
    JOIN users u ON u.id = a.user_id
    WHERE a.revision <> a.synced_revision
      AND u.deletion_status = 'active'
  `);
  const value = result.rows[0]?.next_at;
  if (value) retryWakeup.scheduleAt(value instanceof Date ? value : new Date(String(value)));
}

async function fulfillSeasonPassUser(userId: number): Promise<void> {
  try {
    await synchronizeSeasonPass(userId);
  } catch (error) {
    logger.error({ error, userId }, "Season Pass fulfillment will retry");
    try {
      await db.execute(sql`UPDATE season_pass_accounts SET retry_at = now() + interval '1 minute' WHERE user_id = ${userId}`);
      retryWakeup.scheduleIn(60_000);
    } catch (retryError) {
      logger.error({ error: retryError, userId }, "Could not persist the Season Pass retry time");
    }
  }
}

async function runSeasonPassFulfillmentSweep(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const rows = await db.execute(sql`
      SELECT a.user_id FROM season_pass_accounts a JOIN users u ON u.id = a.user_id
      WHERE a.revision <> a.synced_revision AND a.retry_at <= now() AND u.deletion_status = 'active'
      ORDER BY a.retry_at LIMIT 20
    `);
    for (const row of rows.rows) await fulfillSeasonPassUser(Number(row.user_id));
  } catch (error) {
    logger.error({ error }, "Season Pass fulfillment worker failed");
  } finally {
    running = false;
    void scheduleNextSeasonPassRetry().catch((error) =>
      logger.warn({ error }, "Could not schedule the next Season Pass retry"),
    );
  }
}

export function startSeasonPassFulfillmentWorker() {
  if (workerStarted) return;
  workerStarted = true;
  sweepTimer = setInterval(() => void runSeasonPassFulfillmentSweep(), getBackgroundSweepIntervalMs());
  sweepTimer.unref();
  void runSeasonPassFulfillmentSweep();
}
