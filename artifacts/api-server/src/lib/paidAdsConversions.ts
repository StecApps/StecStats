import { and, eq, isNull, lte, or, sql } from "drizzle-orm";
import { google } from "googleapis";
import {
  adsAttributionsTable,
  db,
  paidSubscriptionEventsTable,
  usersTable,
} from "@workspace/db";
import { logger } from "./logger";
import { hasEligibleClick } from "./paidSubscriptionTracking";
import { createOneShotWakeup, getBackgroundSweepIntervalMs } from "./backgroundWorkerTiming";

const ADS_SCOPE = "https://www.googleapis.com/auth/adwords";
const ADS_API_VERSION = "v23";
const UPLOAD_LEASE_MS = 10 * 60_000;
const MAX_RETRY_DELAY_MS = 24 * 60 * 60_000;
const CLICK_RETENTION_MS = 90 * 24 * 60 * 60_000;

type ConversionEvent = {
  id: number;
  userId: number;
  stripeInvoiceId: string;
  amountPaidCents: number;
  currency: string;
  paidAt: Date;
};

type ClickAttribution = {
  gclid: string | null;
  gbraid: string | null;
  wbraid: string | null;
  clickedAt: Date;
};

function requiredNumericConfig(name: string): string {
  const value = process.env[name]?.replace(/-/g, "");
  if (!value || !/^\d{5,20}$/.test(value)) {
    throw new Error(`Invalid ${name} configuration`);
  }
  return value;
}

function conversionActionResource(customerId: string, configuredActionId: string): string {
  const actionId = configuredActionId.split("/").filter(Boolean).at(-1);
  if (!actionId || !/^\d{1,30}$/.test(actionId)) {
    throw new Error("Invalid Google Ads paid conversion action configuration");
  }
  return `customers/${customerId}/conversionActions/${actionId}`;
}

function adsDateTime(date: Date): string {
  return date.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "+00:00");
}

function makeConversion(event: ConversionEvent, attribution: ClickAttribution) {
  const clickId =
    attribution.gclid ?? attribution.gbraid ?? attribution.wbraid;
  if (!clickId || !hasEligibleClick(attribution, event.paidAt)) {
    throw new Error("No eligible click attribution");
  }
  if (event.currency !== "usd" || event.amountPaidCents <= 0) {
    throw new Error("Invalid paid conversion value");
  }
  const customerId = requiredNumericConfig("GOOGLE_ADS_CUSTOMER_ID");
  const configuredActionId = process.env.GOOGLE_ADS_PAID_ACTION_ID;
  if (!configuredActionId) {
    throw new Error("Google Ads paid conversion action is not configured");
  }

  const conversion: Record<string, string | number> = {
    conversionAction: conversionActionResource(customerId, configuredActionId),
    conversionDateTime: adsDateTime(event.paidAt),
    conversionValue: event.amountPaidCents / 100,
    currencyCode: "USD",
    orderId: event.stripeInvoiceId,
  };
  if (attribution.gclid) conversion.gclid = attribution.gclid;
  if (attribution.gbraid) conversion.gbraid = attribution.gbraid;
  if (attribution.wbraid) conversion.wbraid = attribution.wbraid;
  return { customerId, conversion };
}

async function googleAdsAccessToken(): Promise<string> {
  let credentials: Record<string, unknown> | undefined;
  const encoded =
    process.env.GOOGLE_ADS_SERVICE_ACCOUNT_JSON ??
    process.env.GOOGLE_SERVICE_ACCOUNT_JSON ??
    process.env.GOOGLE_SERVICE_ACCOUNT_KEY_JSON ??
    process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
  if (encoded) {
    try {
      credentials = JSON.parse(encoded) as Record<string, unknown>;
    } catch {
      throw new Error("Invalid Google service account configuration");
    }
  }
  const auth = new google.auth.GoogleAuth({
    ...(credentials ? { credentials } : {}),
    ...(process.env.GOOGLE_APPLICATION_CREDENTIALS
      ? { keyFile: process.env.GOOGLE_APPLICATION_CREDENTIALS }
      : {}),
    scopes: [ADS_SCOPE],
  });
  const client = await auth.getClient();
  const tokenResult = await client.getAccessToken();
  const token = typeof tokenResult === "string" ? tokenResult : tokenResult?.token;
  if (!token) throw new Error("Google Ads service account could not authenticate");
  return token;
}

/** Upload one real paid conversion. No identifiers or credential values are logged. */
export async function uploadPaidConversion(
  event: ConversionEvent,
  attribution: ClickAttribution,
): Promise<void> {
  const { customerId, conversion } = makeConversion(event, attribution);
  const developerToken = process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
  const token = await googleAdsAccessToken();
  let response: Response;
  try {
    response = await fetch(
      `https://googleads.googleapis.com/${ADS_API_VERSION}/customers/${customerId}:uploadClickConversions`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          ...(developerToken ? { "developer-token": developerToken } : {}),
          "content-type": "application/json",
        },
        body: JSON.stringify({
          conversions: [conversion],
          partialFailure: true,
          validateOnly: false,
        }),
        signal: AbortSignal.timeout(15_000),
      },
    );
  } catch {
    throw new Error("Google Ads conversion request failed");
  }
  if (!response.ok) {
    throw new Error(`Google Ads conversion request failed (${response.status})`);
  }

  let result: { partialFailureError?: unknown; results?: unknown[] };
  try {
    result = (await response.json()) as {
      partialFailureError?: unknown;
      results?: unknown[];
    };
  } catch {
    throw new Error("Google Ads returned an invalid response");
  }
  if (result.partialFailureError) {
    throw new Error("Google Ads rejected the paid conversion");
  }
  if (!Array.isArray(result.results) || result.results.length !== 1) {
    throw new Error("Google Ads did not confirm the paid conversion");
  }
}

async function uploadQueueCandidate(eventId: number, now: Date): Promise<void> {
  const staleAt = new Date(now.getTime() - UPLOAD_LEASE_MS);
  const claimed = await db
    .update(paidSubscriptionEventsTable)
    .set({
      adsUploadStatus: "uploading",
      adsUploadAttempts: sql`${paidSubscriptionEventsTable.adsUploadAttempts} + 1`,
      adsUpdatedAt: now,
    })
    .where(
      and(
        eq(paidSubscriptionEventsTable.id, eventId),
        or(
          and(
            eq(paidSubscriptionEventsTable.adsUploadStatus, "pending"),
            or(
              isNull(paidSubscriptionEventsTable.adsRetryAt),
              lte(paidSubscriptionEventsTable.adsRetryAt, now),
            ),
          ),
          and(
            eq(paidSubscriptionEventsTable.adsUploadStatus, "uploading"),
            lte(paidSubscriptionEventsTable.adsUpdatedAt, staleAt),
          ),
        ),
      ),
    )
    .returning({ id: paidSubscriptionEventsTable.id });
  if (!claimed.length) return;

  const event = await db.query.paidSubscriptionEventsTable.findFirst({
    where: eq(paidSubscriptionEventsTable.id, eventId),
    columns: {
      id: true,
      userId: true,
      adsUploadAttempts: true,
    },
  });
  if (!event) return;

  try {
    // Hold the same per-user lock used when account deletion sets its write
    // barrier. Recheck account state under the lock before any external upload:
    // deletion either waits for an in-flight upload or prevents it entirely.
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(7541201, ${event.userId})`);
      const liveEvent = await tx.query.paidSubscriptionEventsTable.findFirst({
        where: and(
          eq(paidSubscriptionEventsTable.id, eventId),
          eq(paidSubscriptionEventsTable.adsUploadStatus, "uploading"),
        ),
        columns: {
          id: true,
          userId: true,
          stripeInvoiceId: true,
          amountPaidCents: true,
          currency: true,
          paidAt: true,
        },
      });
      if (!liveEvent) return;
      const user = await tx.query.usersTable.findFirst({
        where: and(
          eq(usersTable.id, event.userId),
          eq(usersTable.deletionStatus, "active"),
        ),
        columns: { id: true },
      });
      const attribution = await tx.query.adsAttributionsTable.findFirst({
        where: eq(adsAttributionsTable.userId, event.userId),
        columns: { gclid: true, gbraid: true, wbraid: true, clickedAt: true },
      });
      if (!user || !attribution || !hasEligibleClick(attribution, liveEvent.paidAt)) {
        await tx.update(paidSubscriptionEventsTable).set({
          adsUploadStatus: "no_click",
          adsRetryAt: null,
          adsUpdatedAt: new Date(),
        }).where(eq(paidSubscriptionEventsTable.id, eventId));
        return;
      }
      await uploadPaidConversion(liveEvent, attribution);
      await tx.update(paidSubscriptionEventsTable).set({
        adsUploadStatus: "uploaded",
        adsRetryAt: null,
        adsUpdatedAt: new Date(),
      }).where(eq(paidSubscriptionEventsTable.id, eventId));
    });
  } catch {
    const attempts = event.adsUploadAttempts ?? 1;
    const retryDelay = Math.min(30_000 * 2 ** Math.max(0, attempts - 1), MAX_RETRY_DELAY_MS);
    await db
      .update(paidSubscriptionEventsTable)
      .set({
        adsUploadStatus: "pending",
        adsRetryAt: new Date(Date.now() + retryDelay),
        adsUpdatedAt: new Date(),
      })
      .where(eq(paidSubscriptionEventsTable.id, eventId));
    logger.warn("Paid conversion upload failed; retry scheduled");
  }
}

export async function attemptPaidConversionUpload(eventId: number): Promise<void> {
  await uploadQueueCandidate(eventId, new Date());
}

let sweepTimer: NodeJS.Timeout | undefined;
let retryInProgress = false;
let retryRequested = false;
let lastCleanupAt = 0;
let workerStarted = false;
const retryWakeup = createOneShotWakeup(
  () => processPending(),
  (error) => logger.warn({ err: error }, "Paid conversion retry wake-up failed"),
);

async function scheduleNextPaidAdsWakeup(): Promise<void> {
  const result = await db.execute(sql`
    SELECT MIN(CASE
      WHEN ads_upload_status = 'pending' THEN COALESCE(ads_retry_at, NOW())
      ELSE ads_updated_at + INTERVAL '10 minutes'
    END) AS next_at
    FROM paid_subscription_events
    WHERE ads_upload_status = 'pending'
       OR (ads_upload_status = 'uploading' AND ads_updated_at <= NOW() - INTERVAL '10 minutes')
  `);
  const value = result.rows[0]?.next_at;
  if (value) retryWakeup.scheduleAt(value instanceof Date ? value : new Date(String(value)));
}

async function processPending(): Promise<void> {
  if (retryInProgress) {
    retryRequested = true;
    return;
  }
  retryInProgress = true;
  try {
    do {
      retryRequested = false;
      const now = new Date();
      if (now.getTime() - lastCleanupAt > 24 * 60 * 60_000) {
        // Click identifiers have no attribution value beyond the action's
        // 90-day window; payment records remain for internal reporting.
        await db.delete(adsAttributionsTable).where(
          lte(adsAttributionsTable.clickedAt, new Date(now.getTime() - CLICK_RETENTION_MS)),
        );
        lastCleanupAt = now.getTime();
      }
      const staleAt = new Date(now.getTime() - UPLOAD_LEASE_MS);
      const candidates = await db
        .select({ id: paidSubscriptionEventsTable.id })
        .from(paidSubscriptionEventsTable)
        .where(
          or(
            and(
              eq(paidSubscriptionEventsTable.adsUploadStatus, "pending"),
              or(
                isNull(paidSubscriptionEventsTable.adsRetryAt),
                lte(paidSubscriptionEventsTable.adsRetryAt, now),
              ),
            ),
            and(
              eq(paidSubscriptionEventsTable.adsUploadStatus, "uploading"),
              lte(paidSubscriptionEventsTable.adsUpdatedAt, staleAt),
            ),
          ),
        )
        .limit(25);
      for (const candidate of candidates) {
        await uploadQueueCandidate(candidate.id, new Date());
      }
    } while (retryRequested);
  } catch {
    logger.warn("Could not process the paid conversion retry queue");
  } finally {
    retryInProgress = false;
    void scheduleNextPaidAdsWakeup().catch(() =>
      logger.warn("Could not schedule the next paid conversion retry"),
    );
    if (retryRequested) {
      retryRequested = false;
      void processPending();
    }
  }
}

export function startPaidAdsUploadRetries(): void {
  if (retryTimer) return;
  const processPending = async () => {
    if (retryInProgress) return;
    retryInProgress = true;
    try {
      const now = new Date();
      if (now.getTime() - lastCleanupAt > 24 * 60 * 60_000) {
        // Click identifiers have no attribution value beyond the action's
        // 90-day window; payment records remain for internal reporting.
        await db.delete(adsAttributionsTable).where(
          lte(adsAttributionsTable.clickedAt, new Date(now.getTime() - CLICK_RETENTION_MS)),
        );
        lastCleanupAt = now.getTime();
      }
      const staleAt = new Date(now.getTime() - UPLOAD_LEASE_MS);
      const candidates = await db
        .select({ id: paidSubscriptionEventsTable.id })
        .from(paidSubscriptionEventsTable)
        .where(
          or(
            and(
              eq(paidSubscriptionEventsTable.adsUploadStatus, "pending"),
              or(
                isNull(paidSubscriptionEventsTable.adsRetryAt),
                lte(paidSubscriptionEventsTable.adsRetryAt, now),
              ),
            ),
            and(
              eq(paidSubscriptionEventsTable.adsUploadStatus, "uploading"),
              lte(paidSubscriptionEventsTable.adsUpdatedAt, staleAt),
            ),
          ),
        )
        .limit(25);
      for (const candidate of candidates) {
        await uploadQueueCandidate(candidate.id, new Date());
      }
    } catch {
      logger.warn("Could not process the paid conversion retry queue");
    } finally {
      retryInProgress = false;
    }
  };

  void processPending();
  retryTimer = setInterval(() => void processPending(), RETRY_INTERVAL_MS);
  retryTimer.unref?.();
}