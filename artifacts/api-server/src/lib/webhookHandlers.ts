import Stripe from "stripe";
import { getStripeCredentials, getStripeSync } from "./stripeClient";
import { recordFirstPaidSubscriptionInvoice } from "./paidSubscriptionTracking";
import { handleSeasonPassStripeEvent } from "./seasonPassWebhooks";
import { logger } from "./logger";

/**
 * Keep StripeSync's managed mirror current for every verified webhook, and
 * separately record the first successful paid subscription invoice. Plan
 * entitlements continue to come from the `stripe.*` schema, never a redirect.
 */
export class WebhookHandlers {
  static async processWebhook(payload: Buffer, signature: string): Promise<void> {
    if (!Buffer.isBuffer(payload)) {
      throw new Error(
        "STRIPE WEBHOOK ERROR: Payload must be a Buffer. " +
          "Received type: " +
          typeof payload +
          ". " +
          "This usually means express.json() parsed the body before reaching this handler. " +
          "FIX: Ensure webhook route is registered BEFORE app.use(express.json()).",
      );
    }

    const credentials = await getStripeCredentials();
    const webhookSecret = process.env["NODE_ENV"] === "production"
      ? process.env.STRIPE_WEBHOOK_SECRET
      : process.env.STRIPE_WEBHOOK_SECRET || credentials.webhookSecret;
    if (!webhookSecret) {
      throw new Error("STRIPE_WEBHOOK_SECRET is required to verify Stripe webhooks");
    }
    const stripe = new Stripe(credentials.secretKey);
    let event: Stripe.Event;
    try {
      event = stripe.webhooks.constructEvent(payload, signature, webhookSecret);
    } catch (error) {
      const errorName = error instanceof Error ? error.name : "UnknownError";
      logger.error(
        {
          endpointId: process.env["STRIPE_WEBHOOK_ENDPOINT_ID"] ?? "not configured",
          endpointUrl: process.env["STRIPE_WEBHOOK_BASE_URL"]
            ? `${process.env["STRIPE_WEBHOOK_BASE_URL"].replace(/\/+$/, "")}/api/stripe/webhook`
            : "https://stecstats.com/api/stripe/webhook",
          errorName,
        },
        "Stripe signature verification failed; confirm STRIPE_WEBHOOK_SECRET matches the configured endpoint signing secret",
      );
      throw new Error(
        "Stripe signature verification failed. Confirm STRIPE_WEBHOOK_SECRET is the signing secret for STRIPE_WEBHOOK_ENDPOINT_ID.",
      );
    }

    if (
      event.object !== "event" ||
      !event.data ||
      typeof event.data.object !== "object" ||
      event.data.object === null
    ) {
      logger.error(
        {
          endpointId: process.env["STRIPE_WEBHOOK_ENDPOINT_ID"] ?? "not configured",
          eventId: event.id,
          eventType: event.type,
          eventObject: event.object,
        },
        "Rejected non-snapshot Stripe payload; configure a classic snapshot webhook endpoint",
      );
      throw new Error(
        "Unsupported Stripe webhook payload. This route requires a classic snapshot event.",
      );
    }

    const eventObject = event.data.object as { id?: unknown };
    if (
      event.type.startsWith("invoice.") &&
      (typeof eventObject.id !== "string" || eventObject.id.length === 0)
    ) {
      logger.info(
        { eventId: event.id, eventType: event.type },
        "Skipped StripeSync mirror for invoice event without an id",
      );
      // The Season Pass handler only processes checkout-session and charge
      // events, so invoice events are safe to pass through and are otherwise
      // ignored there.
      await handleSeasonPassStripeEvent(event, stripe);
      return;
    }

    // Keep stripe-replit-sync's subscription/customer mirror in lockstep for
    // every signed event. Paid-event tracking is additive and invoice-only.
    const sync = await getStripeSync();
    await sync.processWebhook(payload, signature);
    await handleSeasonPassStripeEvent(event, stripe);
    if (event.type === "invoice.payment_succeeded") {
      await recordFirstPaidSubscriptionInvoice(
        event.data.object as unknown as Parameters<
          typeof recordFirstPaidSubscriptionInvoice
        >[0],
      );
    }
  }
}
