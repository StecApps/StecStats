import { describe, expect, it } from "vitest";
import {
  validateClassicStripeWebhook,
  type ClassicStripeWebhookEndpoint,
} from "../stripeWebhookConfig";

const expectedUrl = "https://stecstats.com/api/stripe/webhook";
const endpointId = "we_live_classic";
const requiredEvents = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "charge.refunded",
  "charge.dispute.created",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.payment_succeeded",
];

function endpoint(
  overrides: Partial<ClassicStripeWebhookEndpoint> = {},
): ClassicStripeWebhookEndpoint {
  return {
    id: endpointId,
    url: expectedUrl,
    status: "enabled",
    livemode: true,
    enabled_events: ["*"],
    ...overrides,
  };
}

describe("validateClassicStripeWebhook", () => {
  it("accepts the single enabled live snapshot endpoint with all event types", () => {
    expect(
      validateClassicStripeWebhook({
        endpointId,
        expectedUrl,
        endpoints: [endpoint()],
        requiredEvents,
      }),
    ).toEqual({
      endpointId,
      url: expectedUrl,
      enabledEventCount: requiredEvents.length,
    });
  });

  it("rejects a disabled endpoint instead of silently replacing it", () => {
    expect(() =>
      validateClassicStripeWebhook({
        endpointId,
        expectedUrl,
        endpoints: [endpoint({ status: "disabled" })],
        requiredEvents,
      }),
    ).toThrow(/disabled.*Enable it in the live Stripe dashboard/i);
  });

  it("rejects an endpoint missing checkout, Season Pass, or Pro sync events", () => {
    expect(() =>
      validateClassicStripeWebhook({
        endpointId,
        expectedUrl,
        endpoints: [
          endpoint({
            enabled_events: [
              "checkout.session.completed",
              "customer.subscription.created",
            ],
          }),
        ],
        requiredEvents,
      }),
    ).toThrow(/missing required events/);
  });

  it("rejects a test-mode endpoint", () => {
    expect(() =>
      validateClassicStripeWebhook({
        endpointId,
        expectedUrl,
        endpoints: [endpoint({ livemode: false })],
        requiredEvents,
      }),
    ).toThrow(/test mode/);
  });

  it("requires exactly one enabled live classic endpoint at the URL", () => {
    expect(() =>
      validateClassicStripeWebhook({
        endpointId,
        expectedUrl,
        endpoints: [
          endpoint(),
          endpoint({ id: "we_duplicate" }),
        ],
        requiredEvents,
      }),
    ).toThrow(/exactly one enabled classic live Stripe webhook endpoint/);
  });

  it("rejects thin event-destination IDs", () => {
    expect(() =>
      validateClassicStripeWebhook({
        endpointId: "ed_thin_destination",
        expectedUrl,
        endpoints: [],
        requiredEvents,
      }),
    ).toThrow(/classic Stripe webhook endpoint/);
  });

  it("explains when the configured endpoint is not found in this account or mode", () => {
    expect(() =>
      validateClassicStripeWebhook({
        endpointId,
        expectedUrl,
        endpoints: [],
        requiredEvents,
      }),
    ).toThrow(/configured Stripe account\/key/);
  });
});
