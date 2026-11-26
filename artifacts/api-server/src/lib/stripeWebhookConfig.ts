export const SEASON_PASS_STRIPE_WEBHOOK_EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "charge.refunded",
  "charge.dispute.created",
] as const;

export interface ClassicStripeWebhookEndpoint {
  id: string;
  url: string;
  status: string;
  livemode: boolean;
  enabled_events: string[];
}

export interface StripeWebhookValidationResult {
  endpointId: string;
  url: string;
  enabledEventCount: number;
}

/**
 * Validates an explicitly provisioned classic (snapshot) live endpoint without
 * creating, updating, enabling, or deleting anything in Stripe.
 */
export function validateClassicStripeWebhook({
  endpointId,
  expectedUrl,
  endpoints,
  requiredEvents,
}: {
  endpointId: string;
  expectedUrl: string;
  endpoints: ClassicStripeWebhookEndpoint[];
  requiredEvents: string[];
}): StripeWebhookValidationResult {
  if (!endpointId.trim()) {
    throw new Error(
      "STRIPE_WEBHOOK_ENDPOINT_ID is required in production. Set it to the live classic webhook endpoint ID.",
    );
  }
  if (!endpointId.startsWith("we_")) {
    throw new Error(
      "STRIPE_WEBHOOK_ENDPOINT_ID must identify a classic Stripe webhook endpoint (we_...). Thin event destinations are not supported.",
    );
  }

  const configured = endpoints.find((endpoint) => endpoint.id === endpointId);
  if (!configured) {
    throw new Error(
      `Configured Stripe webhook endpoint ${endpointId} was not found using the configured Stripe account/key. Check STRIPE_SECRET_KEY and STRIPE_WEBHOOK_ENDPOINT_ID.`,
    );
  }
  if (configured.url !== expectedUrl) {
    throw new Error(
      `Configured Stripe webhook endpoint ${endpointId} targets ${configured.url}, not ${expectedUrl}.`,
    );
  }
  if (!configured.livemode) {
    throw new Error(
      `Configured Stripe webhook endpoint ${endpointId} is in test mode; production requires a live endpoint.`,
    );
  }
  if (configured.status !== "enabled") {
    throw new Error(
      `Configured Stripe webhook endpoint ${endpointId} is disabled. Enable it in the live Stripe dashboard.`,
    );
  }

  const enabledLiveEndpointsForUrl = endpoints.filter(
    (endpoint) =>
      endpoint.url === expectedUrl &&
      endpoint.livemode &&
      endpoint.status === "enabled",
  );
  if (
    enabledLiveEndpointsForUrl.length !== 1 ||
    enabledLiveEndpointsForUrl[0]?.id !== endpointId
  ) {
    throw new Error(
      `Expected exactly one enabled classic live Stripe webhook endpoint for ${expectedUrl}, configured as ${endpointId}; found ${enabledLiveEndpointsForUrl.length}.`,
    );
  }

  const enabledEvents = new Set(configured.enabled_events);
  const missingEvents = requiredEvents.filter(
    (event) => !enabledEvents.has("*") && !enabledEvents.has(event),
  );
  if (missingEvents.length > 0) {
    throw new Error(
      `Stripe webhook endpoint ${endpointId} is missing required events: ${missingEvents.join(", ")}.`,
    );
  }

  return {
    endpointId,
    url: expectedUrl,
    enabledEventCount: enabledEvents.has("*")
      ? requiredEvents.length
      : configured.enabled_events.length,
  };
}
