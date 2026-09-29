import { and, eq, sql } from "drizzle-orm";
import {
  adsAttributionsTable,
  db,
  paidSubscriptionEventsTable,
  usersTable,
} from "@workspace/db";
import { logger } from "./logger";
import { getUncachableStripeClient } from "./stripeClient";

const SUBSCRIPTION_BILLING_REASONS = new Set([
  "subscription_create",
  "subscription_cycle",
  "subscription_update",
  "subscription_threshold",
]);

type InvoiceLike = {
  id?: unknown;
  customer?: unknown;
  subscription?: unknown;
  parent?: {
    subscription_details?: { subscription?: unknown } | null;
  } | null;
  billing_reason?: unknown;
  amount_paid?: unknown;
  currency?: unknown;
  status?: unknown;
  paid_out_of_band?: unknown;
  status_transitions?: { paid_at?: unknown } | null;
  created?: unknown;
};

export type QualifiedPaidInvoice = {
  invoiceId: string;
  stripeCustomerId: string;
  amountPaidCents: number;
  paidAt: Date;
};

function stripeObjectId(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "id" in value) {
    const id = (value as { id?: unknown }).id;
    return typeof id === "string" ? id : null;
  }
  return null;
}

/** Strictly narrows invoice.payment_succeeded to a real paid subscription invoice. */
export function qualifyPaidSubscriptionInvoice(
  invoice: InvoiceLike,
): QualifiedPaidInvoice | null {
  const invoiceId = typeof invoice.id === "string" ? invoice.id : "";
  const stripeCustomerId = stripeObjectId(invoice.customer);
  const subscriptionId =
    stripeObjectId(invoice.subscription) ??
    stripeObjectId(invoice.parent?.subscription_details?.subscription);
  const amountPaidCents = invoice.amount_paid;
  if (
    invoiceId.length < 3 ||
    invoiceId.length > 255 ||
    !stripeCustomerId ||
    stripeCustomerId.length > 255 ||
    !subscriptionId ||
    !SUBSCRIPTION_BILLING_REASONS.has(String(invoice.billing_reason)) ||
    invoice.status !== "paid" ||
    invoice.paid_out_of_band === true ||
    !Number.isSafeInteger(amountPaidCents) ||
    (amountPaidCents as number) <= 0 ||
    invoice.currency !== "usd"
  ) {
    return null;
  }

  const paidAtSeconds = invoice.status_transitions?.paid_at;
  if (
    typeof paidAtSeconds !== "number" ||
    !Number.isFinite(paidAtSeconds) ||
    paidAtSeconds <= 0
  ) {
    return null;
  }

  return {
    invoiceId,
    stripeCustomerId,
    amountPaidCents: amountPaidCents as number,
    paidAt: new Date(paidAtSeconds * 1000),
  };
}

/** Picks the earliest qualifying payment, not whichever webhook arrived first. */
export function selectEarliestPaidSubscriptionInvoice(
  invoices: Iterable<InvoiceLike>,
  stripeCustomerId: string,
): QualifiedPaidInvoice | null {
  const qualified = [...invoices]
    .map(qualifyPaidSubscriptionInvoice)
    .filter(
      (candidate): candidate is QualifiedPaidInvoice =>
        !!candidate && candidate.stripeCustomerId === stripeCustomerId,
    )
    .sort(
      (left, right) =>
        left.paidAt.getTime() - right.paidAt.getTime() ||
        left.invoiceId.localeCompare(right.invoiceId),
    );
  return qualified[0] ?? null;
}

export type FirstPaidTrackingDependencies = {
  findLocalUser: (stripeCustomerId: string) => Promise<{ id: number } | null>;
  hasExistingPaidEvent: (userId: number) => Promise<boolean>;
  findFirstPaidInvoice: (
    stripeCustomerId: string,
    observedInvoice: InvoiceLike,
  ) => Promise<InvoiceLike | null>;
  findAttribution: (userId: number) => Promise<{
    gclid: string | null;
    gbraid: string | null;
    wbraid: string | null;
    clickedAt: Date;
  } | null>;
  insertFirstPaidEvent: (
    input: QualifiedPaidInvoice & { userId: number; hasValidClick: boolean },
  ) => Promise<number | null>;
  promoteNoClickEvent: (eventId: number) => Promise<boolean>;
  attemptUpload: (eventId: number) => Promise<void>;
};

const MAX_CLICK_TO_CONVERSION_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const CLICK_ID_PATTERN = /^[A-Za-z0-9._~-]{1,512}$/;

export function hasEligibleClick(
  attribution: Awaited<ReturnType<FirstPaidTrackingDependencies["findAttribution"]>>,
  paidAt: Date,
): attribution is NonNullable<typeof attribution> {
  if (!attribution) return false;
  const ids = [attribution.gclid, attribution.gbraid, attribution.wbraid].filter(
    (value) => value !== null,
  );
  const age = paidAt.getTime() - attribution.clickedAt.getTime();
  return (
    ids.length === 1 &&
    typeof ids[0] === "string" &&
    CLICK_ID_PATTERN.test(ids[0]) &&
    Number.isFinite(attribution.clickedAt.getTime()) &&
    age >= 0 &&
    age <= MAX_CLICK_TO_CONVERSION_AGE_MS
  );
}

export async function promoteNoClickPaidEvent(
  event: { id: number; paidAt: Date },
  attribution: Awaited<
    ReturnType<FirstPaidTrackingDependencies["findAttribution"]>
  >,
  deps: Pick<
    FirstPaidTrackingDependencies,
    "promoteNoClickEvent" | "attemptUpload"
  >,
): Promise<boolean> {
  if (!hasEligibleClick(attribution, event.paidAt)) return false;
  const promoted = await deps.promoteNoClickEvent(event.id);
  if (!promoted) return false;
  try {
    await deps.attemptUpload(event.id);
  } catch {
    logger.warn("Paid conversion upload deferred");
  }
  return true;
}

/** Handles only the verified invoice event; insert uniqueness is authoritative. */
export async function handleFirstPaidSubscriptionInvoice(
  invoice: InvoiceLike,
  deps: FirstPaidTrackingDependencies,
): Promise<void> {
  const qualified = qualifyPaidSubscriptionInvoice(invoice);
  if (!qualified) return;

  const user = await deps.findLocalUser(qualified.stripeCustomerId);
  if (!user) return;
  if (await deps.hasExistingPaidEvent(user.id)) return;

  // Reconcile all paid subscription invoices before the first insert. Stripe
  // may deliver payment_succeeded webhooks out of chronological order.
  const firstInvoice = await deps.findFirstPaidInvoice(
    qualified.stripeCustomerId,
    invoice,
  );
  const firstPaid = firstInvoice
    ? qualifyPaidSubscriptionInvoice(firstInvoice)
    : null;
  if (!firstPaid || firstPaid.stripeCustomerId !== qualified.stripeCustomerId) {
    return;
  }

  const attribution = await deps.findAttribution(user.id);
  const eventId = await deps.insertFirstPaidEvent({
    ...firstPaid,
    userId: user.id,
    hasValidClick: hasEligibleClick(attribution, firstPaid.paidAt),
  });
  // A unique invoice/user conflict is a replay or a later subscription payment.
  if (eventId === null) return;

  // Upload failure must never lose the paid event. The database row remains
  // pending and the durable queue retries it independently.
  if (hasEligibleClick(attribution, firstPaid.paidAt)) {
    try {
      await deps.attemptUpload(eventId);
    } catch {
      logger.warn("Paid conversion upload deferred");
    }
  } else {
    // Attribution may have arrived after the first lookup but before this
    // no_click event was inserted. Recheck to close that race.
    const latestAttribution = await deps.findAttribution(user.id);
    await promoteNoClickPaidEvent(
      { id: eventId, paidAt: firstPaid.paidAt },
      latestAttribution,
      deps,
    );
  }
}

export async function recordFirstPaidSubscriptionInvoice(
  invoice: InvoiceLike,
): Promise<void> {
  await handleFirstPaidSubscriptionInvoice(invoice, {
    findLocalUser: async (stripeCustomerId) => {
      const user = await db.query.usersTable.findFirst({
        where: and(
          eq(usersTable.stripeCustomerId, stripeCustomerId),
          eq(usersTable.deletionStatus, "active"),
        ),
        columns: { id: true },
      });
      return user ?? null;
    },
    hasExistingPaidEvent: async (userId) => {
      const existing = await db.query.paidSubscriptionEventsTable.findFirst({
        where: eq(paidSubscriptionEventsTable.userId, userId),
        columns: { id: true },
      });
      return !!existing;
    },
    findFirstPaidInvoice: async (stripeCustomerId, observedInvoice) => {
      const stripe = await getUncachableStripeClient();
      const paidInvoices: InvoiceLike[] = [observedInvoice];
      for await (const candidate of stripe.invoices.list({
        customer: stripeCustomerId,
        status: "paid",
        limit: 100,
      })) {
        paidInvoices.push(candidate as unknown as InvoiceLike);
      }
      const first = selectEarliestPaidSubscriptionInvoice(
        paidInvoices,
        stripeCustomerId,
      );
      if (!first) return null;
      return (
        paidInvoices.find((candidate) => candidate.id === first.invoiceId) ?? null
      );
    },
    findAttribution: async (userId) => {
      const row = await db.query.adsAttributionsTable.findFirst({
        where: eq(adsAttributionsTable.userId, userId),
        columns: { gclid: true, gbraid: true, wbraid: true, clickedAt: true },
      });
      return row ?? null;
    },
    insertFirstPaidEvent: async ({
      userId,
      invoiceId,
      amountPaidCents,
      paidAt,
      hasValidClick,
    }) => {
      return db.transaction(async (tx) => {
        // A remote Stripe reconciliation can finish after account deletion
        // started. Serialize this insert with the deletion write barrier.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(7541201, ${userId})`);
        const activeUser = await tx.query.usersTable.findFirst({
          where: and(
            eq(usersTable.id, userId),
            eq(usersTable.deletionStatus, "active"),
          ),
          columns: { id: true },
        });
        if (!activeUser) return null;
        const inserted = await tx
          .insert(paidSubscriptionEventsTable)
          .values({
            userId,
            stripeInvoiceId: invoiceId,
            amountPaidCents,
            currency: "usd",
            paidAt,
            adsUploadStatus: hasValidClick ? "pending" : "no_click",
            adsRetryAt: null,
            adsUpdatedAt: new Date(),
          })
          .onConflictDoNothing()
          .returning({ id: paidSubscriptionEventsTable.id });
        return inserted[0]?.id ?? null;
      });
    },
    promoteNoClickEvent: async (eventId) => {
      const promoted = await db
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
      return promoted.length > 0;
    },
    attemptUpload: attemptPaidConversionUpload,
  });
}

// Import is deliberately deferred so this core webhook module remains easy to
// unit-test without loading the Google Ads client.
async function attemptPaidConversionUpload(eventId: number): Promise<void> {
  const { attemptPaidConversionUpload: attempt } = await import(
    "./paidAdsConversions"
  );
  await attempt(eventId);
}