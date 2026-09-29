import { Router, type IRouter } from "express";
import { and, count, desc, eq } from "drizzle-orm";
import {
  adsAttributionsTable,
  db,
  paidSubscriptionEventsTable,
  usersTable,
} from "@workspace/db";
import { requireAuth } from "../middlewares/requireAuth";
import { promoteNoClickPaidEvent } from "../lib/paidSubscriptionTracking";
import { attemptPaidConversionUpload } from "../lib/paidAdsConversions";

const router: IRouter = Router();
const CLICK_ID_RE = /^[A-Za-z0-9._~-]{1,512}$/;
const MAX_CLICK_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;

function parseAttribution(body: unknown): {
  gclid: string | null;
  gbraid: string | null;
  wbraid: string | null;
  clickedAt: Date;
} | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const value = body as Record<string, unknown>;
  const allowedKeys = new Set(["gclid", "gbraid", "wbraid", "clickedAt"]);
  if (Object.keys(value).some((key) => !allowedKeys.has(key))) return null;

  const ids = ["gclid", "gbraid", "wbraid"]
    .filter((key) => value[key] !== undefined && value[key] !== null)
    .map((key) => [key, value[key]] as const);
  if (ids.length !== 1) return null;
  const [field, clickId] = ids[0]!;
  if (typeof clickId !== "string" || !CLICK_ID_RE.test(clickId)) return null;
  if (
    typeof value.clickedAt !== "string" ||
    value.clickedAt.length > 40 ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value.clickedAt,
    )
  ) {
    return null;
  }
  const clickedAt = new Date(value.clickedAt);
  const age = Date.now() - clickedAt.getTime();
  if (
    !Number.isFinite(clickedAt.getTime()) ||
    age < -MAX_FUTURE_SKEW_MS ||
    age > MAX_CLICK_AGE_MS
  ) {
    return null;
  }

  return {
    gclid: field === "gclid" ? clickId : null,
    gbraid: field === "gbraid" ? clickId : null,
    wbraid: field === "wbraid" ? clickId : null,
    clickedAt,
  };
}

// POST /api/ads/attribution — save authenticated, immutable first-touch click.
router.post("/ads/attribution", requireAuth, async (req, res) => {
  const attribution = parseAttribution(req.body);
  if (!attribution) {
    res.status(400).json({ error: "Invalid ad attribution" });
    return;
  }

  await db
    .insert(adsAttributionsTable)
    .values({ userId: req.appUser!.id, ...attribution })
    .onConflictDoNothing();

  // Use the persisted first-touch row, including when this request conflicts
  // with an attribution that was saved earlier.
  const storedAttribution = await db.query.adsAttributionsTable.findFirst({
    where: eq(adsAttributionsTable.userId, req.appUser!.id),
    columns: { gclid: true, gbraid: true, wbraid: true, clickedAt: true },
  });
  const noClickEvents = await db
    .select({
      id: paidSubscriptionEventsTable.id,
      paidAt: paidSubscriptionEventsTable.paidAt,
    })
    .from(paidSubscriptionEventsTable)
    .where(
      and(
        eq(paidSubscriptionEventsTable.userId, req.appUser!.id),
        eq(paidSubscriptionEventsTable.adsUploadStatus, "no_click"),
      ),
    );
  for (const event of noClickEvents) {
    await promoteNoClickPaidEvent(event, storedAttribution ?? null, {
      promoteNoClickEvent: async (eventId) => {
        const updated = await db
          .update(paidSubscriptionEventsTable)
          .set({
            adsUploadStatus: "pending",
            adsRetryAt: null,
            adsUpdatedAt: new Date(),
          })
          .where(
            and(
              eq(paidSubscriptionEventsTable.id, eventId),
              eq(paidSubscriptionEventsTable.adsUploadStatus, "no_click"),
            ),
          )
          .returning({ id: paidSubscriptionEventsTable.id });
        return updated.length > 0;
      },
      attemptUpload: attemptPaidConversionUpload,
    });
  }

  res.json({ ok: true });
});

// Owner-only, read-only view of genuine first-paid Stripe subscription events.
router.get("/admin/paid-subscriptions", requireAuth, async (req, res) => {
  if (req.appUser!.id !== 1) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const [countResult, events] = await Promise.all([
    db.select({ count: count() }).from(paidSubscriptionEventsTable),
    db
      .select({
        id: paidSubscriptionEventsTable.id,
        userId: paidSubscriptionEventsTable.userId,
        email: usersTable.email,
        stripeInvoiceId: paidSubscriptionEventsTable.stripeInvoiceId,
        amountPaidCents: paidSubscriptionEventsTable.amountPaidCents,
        currency: paidSubscriptionEventsTable.currency,
        paidAt: paidSubscriptionEventsTable.paidAt,
        adsUploadStatus: paidSubscriptionEventsTable.adsUploadStatus,
      })
      .from(paidSubscriptionEventsTable)
      .innerJoin(
        usersTable,
        eq(paidSubscriptionEventsTable.userId, usersTable.id),
      )
      .orderBy(desc(paidSubscriptionEventsTable.paidAt))
      .limit(500),
  ]);
  res.json({ count: countResult[0]?.count ?? 0, events });
});

export default router;