import Stripe from "stripe";
import { and, eq } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import { logger } from "./logger";
import { resolveRevenueCatEventUser } from "./revenueCatIdentity";
import { recordSeasonPass, synchronizeSeasonPass, hasAppleSeasonPass } from "./seasonPasses";
import { isSeasonPassProduct, SEASON_PASS_CENTS } from "./seasonPassPolicy";

/** Must run before generic RC entitlement handling: Apple has no entitlement mapping. */
export async function handleSeasonPassRevenueCatEvent(event: Record<string, unknown>): Promise<boolean> {
  if (event.store === "PROMOTIONAL") {
    // Managed promotional pro expires in RC and in our ledger. Never turn
    // its own grant/expiry webhook into an indefinite users.pro value.
    const ids = [event.entitlement_id, ...(Array.isArray(event.entitlement_ids) ? event.entitlement_ids : [])];
    if (ids.some(id => id === "premium" || id === "soccer")) return false;
    const resolution = await resolveRevenueCatEventUser(event);
    if (resolution.reason === "ambiguous") {
      logger.warn(
        { identities: resolution.identities, eventType: event.type },
        "RevenueCat promotional event matches multiple registered users; skipping",
      );
      return true;
    }
    const user = resolution.user;
    return !!user && await hasAppleSeasonPass(user.id);
  }
  if (!isSeasonPassProduct(event.product_id)) return false;
  const type = String(event.type);
  const grant = ["NON_RENEWING_PURCHASE", "INITIAL_PURCHASE", "RENEWAL"].includes(type);
  const revoke = ["CANCELLATION", "REFUND", "REVOKE"].includes(type);
  if (!grant && !revoke) return true; // EXPIRATION is enforced by the local clock.
  if (!["APP_STORE", "PLAY_STORE"].includes(String(event.store))) throw new Error("Invalid Season Pass store");
  if (typeof event.transaction_id !== "string" || !event.transaction_id) throw new Error("Missing Season Pass transaction ID");
  if (typeof event.purchased_at_ms !== "number" || !Number.isFinite(event.purchased_at_ms)) {
    throw new Error("Missing Season Pass purchase time");
  }
  const resolution = await resolveRevenueCatEventUser(event);
  if (resolution.reason === "ambiguous") {
    logger.warn(
      { identities: resolution.identities, eventType: event.type },
      "RevenueCat Season Pass event matches multiple registered users; skipping",
    );
    return true;
  }
  const user = resolution.user;
  if (!user) throw new Error("Season Pass account is not registered yet; retry webhook");
  if (user.deletionStatus !== "active") return true; // Never revive deleted identities.
  const provider = event.store === "APP_STORE" ? "app_store" : "play_store";
  await recordSeasonPass(user.id, provider, {
    receiptId: `${provider}:${String(event.environment ?? "PRODUCTION").toLowerCase()}:${event.transaction_id}`,
    purchasedAt: new Date(event.purchased_at_ms),
    revoked: revoke,
  });
  await synchronizeSeasonPass(user.id);
  return true;
}

export async function handleSeasonPassStripeEvent(event: Stripe.Event, stripe: Stripe) {
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    const session = event.data.object as Stripe.Checkout.Session;
    if (session.metadata?.purchaseKind !== "season_pass" || session.mode !== "payment") return;
    if (session.payment_status !== "paid") return;
    if (session.currency !== "usd" || (session.amount_total ?? 0) < SEASON_PASS_CENTS) {
      throw new Error("Unexpected Season Pass payment amount");
    }
    const intent = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
    if (!intent) throw new Error("Season Pass payment intent missing");
    // Use the payment's provider timestamp, not retry/webhook delivery time.
    const userId = Number(session.metadata.userId);
    const [user] = await db.select().from(usersTable).where(and(
      eq(usersTable.id, userId), eq(usersTable.deletionStatus, "active"),
    )).limit(1);
    if (!user) return;
    await recordSeasonPass(userId, "stripe", {
      receiptId: `stripe:${intent}`, purchasedAt: new Date(event.created * 1000), revoked: false,
    });
    return;
  }
  if (event.type === "charge.refunded" || event.type === "charge.dispute.created") {
    const charge = event.type === "charge.refunded"
      ? event.data.object as Stripe.Charge
      : await stripe.charges.retrieve((event.data.object as Stripe.Dispute).charge as string);
    const intentId = typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id;
    if (!intentId) return;
    const intent = await stripe.paymentIntents.retrieve(intentId);
    if (intent.metadata.purchaseKind !== "season_pass") return;
    const userId = Number(intent.metadata.userId);
    const [user] = await db.select().from(usersTable).where(and(
      eq(usersTable.id, userId), eq(usersTable.deletionStatus, "active"),
    )).limit(1);
    if (!user) return;
    // A partial refund also revokes this purchase; never touch other receipts.
    await recordSeasonPass(userId, "stripe", {
      receiptId: `stripe:${intentId}`, purchasedAt: new Date(intent.created * 1000), revoked: true,
    });
  }
}
