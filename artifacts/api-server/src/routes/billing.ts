import { Router, type IRouter } from "express";
import { eq, sql } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import {
  CreateCheckoutSessionBody,
  GetBillingStatusResponse,
  CreateCheckoutSessionResponse,
  CreateBillingPortalSessionResponse,
} from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { getUncachableStripeClient, getStripeSync } from "../lib/stripeClient";
import { getEntitlements } from "../lib/entitlements";
import { stecStatsPortalConfiguration, trialCheckoutOptions } from "../lib/stripeTrial";

const router: IRouter = Router();

function getAppBaseUrl(req: { protocol: string; get: (name: string) => string | undefined }): string {
  const domain = process.env.REPLIT_DOMAINS?.split(",")[0];
  if (domain) return `https://${domain}`;
  return `${req.protocol}://${req.get("host")}`;
}

router.get("/billing/status", requireAuth, async (req, res) => {
  const entitlements = await getEntitlements(
    req.appUser!.stripeCustomerId,
    req.appUser!.email,
    req.appUser!.revenueCatEntitlement,
  );
  res.json(
    GetBillingStatusResponse.parse({
      plan: entitlements.plan,
      status: entitlements.status,
      currentPeriodEnd: entitlements.currentPeriodEnd,
      trialEnd: entitlements.trialEnd,
      cancelAtPeriodEnd: entitlements.cancelAtPeriodEnd,
      hasSoccer: entitlements.hasSoccer,
    }),
  );
});

router.post("/billing/checkout", requireAuth, async (req, res) => {
  const { interval, tier = "pro" } = CreateCheckoutSessionBody.parse(req.body);
  const appUser = req.appUser!;

  const stripe = await getUncachableStripeClient();

  // Look up the product/price fresh from Stripe rather than hardcoding price
  // ids, so re-seeding (e.g. in a new environment) doesn't require a code
  // change. Product names in the live StecStats Stripe account (no space):
  // "STECSTATS Pro", "STECSTATS Premium", "STECSTATS Soccer".
  const productName =
    tier === "premium" ? "STECSTATS Premium" :
    tier === "soccer"  ? "STECSTATS Soccer"  :
    "STECSTATS Pro";
  const products = await stripe.products.search({ query: `name:'${productName}' AND active:'true'` });
  const product = products.data[0];
  if (!product) {
    // Log all active products so we can diagnose name mismatches in production
    const allProducts = await stripe.products.list({ active: true, limit: 20 });
    req.log.error(
      { searchedName: productName, activeProducts: allProducts.data.map((p) => p.name) },
      "Stripe product not found — name mismatch?",
    );
    res.status(400).json({ error: `${tier === "premium" ? "Premium" : "Pro"} plan is not configured yet. Please try again later.` });
    return;
  }

  const prices = await stripe.prices.list({ product: product.id, active: true, limit: 10 });
  const price = prices.data.find((p) => p.recurring?.interval === interval);
  if (!price) {
    req.log.error(
      { productId: product.id, productName: product.name, interval, prices: prices.data.map((p) => ({ id: p.id, interval: p.recurring?.interval })) },
      "Stripe price not found for interval",
    );
    res.status(400).json({ error: `No active ${interval}ly price found for the ${tier === "premium" ? "Premium" : "Pro"} plan.` });
    return;
  }

  let customerId = appUser.stripeCustomerId;
  if (!customerId) {
    const customer = await stripe.customers.create({
      email: appUser.email ?? undefined,
      metadata: { appUserId: String(appUser.id) },
    });
    customerId = customer.id;
    await db.update(usersTable).set({ stripeCustomerId: customerId }).where(eq(usersTable.id, appUser.id));
  }

  const baseUrl = getAppBaseUrl(req);
  let session;
  try {
    session = await stripe.checkout.sessions.create({
      customer: customerId,
      mode: "subscription",
      line_items: [{ price: price.id, quantity: 1 }],
      ...trialCheckoutOptions(),
      success_url: `${baseUrl}/billing?checkout=success`,
      cancel_url: `${baseUrl}/billing?checkout=cancel`,
    });
  } catch (err: unknown) {
    const stripeErr = err as { code?: string; type?: string };
    if (stripeErr?.code === "resource_missing") {
      // Customer ID belongs to a different Stripe account (e.g. after switching
      // from test → live or migrating accounts). Clear it and create a fresh one.
      req.log.warn({ staleCustomerId: customerId }, "Stale Stripe customer ID — creating fresh customer");
      const freshCustomer = await stripe.customers.create({
        email: appUser.email ?? undefined,
        metadata: { appUserId: String(appUser.id) },
      });
      customerId = freshCustomer.id;
      await db.update(usersTable).set({ stripeCustomerId: customerId }).where(eq(usersTable.id, appUser.id));
      session = await stripe.checkout.sessions.create({
        customer: customerId,
        mode: "subscription",
        line_items: [{ price: price.id, quantity: 1 }],
        ...trialCheckoutOptions(),
        success_url: `${baseUrl}/billing?checkout=success`,
        cancel_url: `${baseUrl}/billing?checkout=cancel`,
      });
    } else {
      throw err;
    }
  }

  if (!session.url) {
    res.status(500).json({ error: "Failed to create checkout session" });
    return;
  }

  res.json(CreateCheckoutSessionResponse.parse({ url: session.url }));
});

router.post("/billing/portal", requireAuth, async (req, res) => {
  const appUser = req.appUser!;
  if (!appUser.stripeCustomerId) {
    res.status(404).json({ error: "No billing account found for this user yet." });
    return;
  }

  const stripe = await getUncachableStripeClient();
  const baseUrl = getAppBaseUrl(req);
  const configuration = await stecStatsPortalConfiguration(stripe);
  const session = await stripe.billingPortal.sessions.create({
    customer: appUser.stripeCustomerId,
    configuration,
    return_url: `${baseUrl}/billing`,
  });

  res.json(CreateBillingPortalSessionResponse.parse({ url: session.url }));
});

/**
 * POST /api/admin/stripe/sync
 *
 * Owner-only endpoint that triggers a full Stripe data backfill, re-syncing
 * all customers, subscriptions, products, and prices from the Stripe API into
 * the stripe.* schema tables.
 *
 * Use this to recover from missed webhook events (e.g. the webhook endpoint
 * was not registered when purchases occurred). Accepts an optional `sinceDate`
 * ISO string to limit the sync to objects created after that timestamp;
 * defaults to 30 days ago so routine calls stay fast.
 *
 * Example:
 *   curl -X POST /api/admin/stripe/sync \
 *     -H "Authorization: Bearer <clerk-token>" \
 *     -H "Content-Type: application/json" \
 *     -d '{"sinceDate":"2026-07-01T00:00:00Z"}'
 */
router.post("/admin/stripe/sync", requireAuth, async (req, res) => {
  if (req.appUser!.id !== 1) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  // Optional ISO date string — default to 30 days ago so a plain POST without
  // a body still catches typical missed-event windows without doing a full
  // historical sweep every time.
  const { sinceDate } = req.body as { sinceDate?: string };
  const sinceTimestamp = sinceDate
    ? Math.floor(new Date(sinceDate).getTime() / 1000)
    : Math.floor(Date.now() / 1000) - 30 * 24 * 60 * 60;

  if (!Number.isFinite(sinceTimestamp) || sinceTimestamp <= 0) {
    res.status(400).json({ error: "Invalid sinceDate — must be an ISO 8601 date string." });
    return;
  }

  try {
    const sync = await getStripeSync();
    const result = await sync.syncBackfill({
      object: "all",
      created: { gte: sinceTimestamp },
    });

    res.json({
      ok: true,
      sinceDate: new Date(sinceTimestamp * 1000).toISOString(),
      result,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: `Stripe sync failed: ${message}` });
  }
});

/**
 * GET /api/admin/stripe/sync-status
 *
 * Owner-only endpoint that returns a snapshot of Stripe sync health:
 * - Newest subscription and customer record timestamps from the stripe.* tables
 * - Managed webhook endpoint URL, enabled flag, and status
 * - Per-resource sync status from stripe._sync_status
 */
router.get("/admin/stripe/sync-status", requireAuth, async (req, res) => {
  if (req.appUser!.id !== 1) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  try {
    // Query newest record timestamps and webhook info in parallel
    const [subResult, custResult, webhookResult, syncResult] = await Promise.all([
      db.execute(sql`
        SELECT MAX(_updated_at) AS newest_subscription_at
        FROM stripe.subscriptions
      `),
      db.execute(sql`
        SELECT MAX(_updated_at) AS newest_customer_at
        FROM stripe.customers
      `),
      db.execute(sql`
        SELECT id, url, enabled, status, created, last_synced_at
        FROM stripe._managed_webhooks
        ORDER BY created DESC
        LIMIT 5
      `),
      db.execute(sql`
        SELECT resource, status, last_synced_at, last_incremental_cursor, error_message, updated_at
        FROM stripe._sync_status
        ORDER BY resource ASC
      `),
    ]);

    res.json({
      newestSubscriptionAt: subResult.rows[0]?.newest_subscription_at ?? null,
      newestCustomerAt: custResult.rows[0]?.newest_customer_at ?? null,
      managedWebhooks: webhookResult.rows,
      syncStatus: syncResult.rows,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: `Failed to fetch sync status: ${message}` });
  }
});

export default router;
