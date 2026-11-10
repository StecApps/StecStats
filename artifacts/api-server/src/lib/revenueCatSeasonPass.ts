import { SEASON_PASS_APPLE_PRODUCT } from "./seasonPassPolicy";

class RevenueCatRequestError extends Error {
  constructor(public status: number, method: string) {
    super(`RevenueCat ${method} failed (${status})`);
  }
}
/** Server-only connector access. Never expose these credentials to either app. */
async function revenueCatRequest<T>(suffix: string, method = "GET", body?: unknown): Promise<T> {
  const host = process.env.REPLIT_CONNECTORS_HOSTNAME;
  const identity = process.env.REPL_IDENTITY
    ? `repl ${process.env.REPL_IDENTITY}`
    : process.env.WEB_REPL_RENEWAL ? `depl ${process.env.WEB_REPL_RENEWAL}` : null;
  const project = process.env.REVENUECAT_PROJECT_ID;
  if (!host || !identity || !project) throw new Error("RevenueCat fulfillment is not configured");
  const connection = await fetch(`https://${host}/api/v2/connection?include_secrets=true`, {
    headers: { X_REPLIT_TOKEN: identity }, signal: AbortSignal.timeout(10_000),
  });
  if (!connection.ok) throw new Error(`RevenueCat connector unavailable (${connection.status})`);
  const payload = await connection.json() as {
    items?: { connector_name?: string; settings?: Record<string, string> }[];
  };
  const settings = payload.items?.find(
    (item: { connector_name?: string }) => item.connector_name === "revenuecat",
  )?.settings;
  const token = settings?.access_token ?? settings?.api_key ?? settings?.secret_key ?? settings?.secret;
  if (!token) throw new Error("RevenueCat fulfillment credential unavailable");
  const response = await fetch(`https://api.revenuecat.com/v2/projects/${encodeURIComponent(project)}${suffix}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new RevenueCatRequestError(response.status, method);
  return response.status === 204 ? undefined as T : await response.json() as T;
}

interface Page<T> { items: T[]; next_page?: string | null }
async function allPages<T>(suffix: string, environment?: "production" | "sandbox"): Promise<T[]> {
  const result: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 100; page++) {
    const data: Page<T & { id: string }> = await revenueCatRequest(
      `${suffix}?limit=100${environment ? `&environment=${environment}` : ""}${cursor ? `&starting_after=${encodeURIComponent(cursor)}` : ""}`,
    );
    result.push(...data.items);
    if (!data.next_page) return result;
    cursor = data.items.at(-1)?.id ?? null;
    if (!cursor) throw new Error("Invalid RevenueCat pagination");
  }
  throw new Error("RevenueCat purchase history exceeds safe pagination limit");
}

export async function syncSeasonPassPromotion(customerId: string, until: Date | null, hadGrant: boolean) {
  const entitlements = await allPages<{ id: string; lookup_key: string }>("/entitlements");
  const pro = entitlements.find(e => e.lookup_key === "pro");
  if (!pro) throw new Error("RevenueCat pro entitlement is missing");
  const base = `/customers/${encodeURIComponent(customerId)}/actions`;
  // Revoking only promotional access never cancels a paid store subscription.
  // Revoke before re-granting to support shortening a previously extended pass.
  if (hadGrant) {
    try {
      await revenueCatRequest(`${base}/revoke_granted_entitlement`, "POST", { entitlement_id: pro.id });
    } catch (error) {
      if (!(error instanceof RevenueCatRequestError) || error.status !== 404) throw error;
    }
  }
  if (until && until > new Date()) {
    await revenueCatRequest(`${base}/grant_entitlement`, "POST", {
      entitlement_id: pro.id, expires_at: until.getTime(),
    });
  }
}

export async function getAppleSeasonPassReceipts(customerId: string) {
  const products = await allPages<{ id: string; store_identifier: string }>("/products");
  const appleIds = new Set(products.filter(p => p.store_identifier === SEASON_PASS_APPLE_PRODUCT).map(p => p.id));
  type StorePurchase = {
    id: string; product_id: string; store: string; environment: string;
    store_purchase_identifier: string; purchased_at: number; status: string;
  };
  const history = `/customers/${encodeURIComponent(customerId)}/purchases`;
  // The API defaults to production; explicitly include TestFlight sandbox
  // history so Restore also works when a sandbox webhook was missed.
  const purchases = (await Promise.all([
    allPages<StorePurchase>(history, "production"),
    allPages<StorePurchase>(history, "sandbox"),
  ])).flat();
  return purchases.filter(p => p.store === "app_store" && appleIds.has(p.product_id)).map(p => ({
    receiptId: `app_store:${p.environment.toLowerCase()}:${p.store_purchase_identifier}`,
    purchasedAt: new Date(p.purchased_at), revoked: p.status === "refunded",
  }));
}
