import { logger } from "./logger";
import {
  isSeasonPassProduct,
  SEASON_PASS_APPLE_PRODUCT,
  SEASON_PASS_GOOGLE_PRODUCT,
} from "./seasonPassPolicy";

class RevenueCatRequestError extends Error {
  constructor(public status: number, method: string) {
    super(`RevenueCat ${method} failed (${status})`);
  }
}
/** Server-only connector access. Never expose these credentials to either app. */
async function revenueCatToken(): Promise<string> {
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
  return token;
}

async function revenueCatApiRequest<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  const token = await revenueCatToken();
  const response = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new RevenueCatRequestError(response.status, method);
  return response.status === 204 ? undefined as T : await response.json() as T;
}

async function revenueCatRequest<T>(suffix: string, method = "GET", body?: unknown): Promise<T> {
  const project = process.env.REVENUECAT_PROJECT_ID;
  if (!project) throw new Error("RevenueCat fulfillment is not configured");
  return revenueCatApiRequest(
    `https://api.revenuecat.com/v2/projects/${encodeURIComponent(project)}${suffix}`,
    method,
    body,
  );
}

async function revenueCatLegacyRequest<T>(appUserId: string): Promise<T> {
  return revenueCatApiRequest(
    `https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(appUserId)}`,
  );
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

export interface SeasonPassReceipt {
  provider: "app_store" | "play_store";
  receiptId: string;
  purchasedAt: Date;
  revoked: boolean;
}

function uniqueReceipts(receipts: SeasonPassReceipt[]): SeasonPassReceipt[] {
  const byReceipt = new Map<string, SeasonPassReceipt>();
  for (const receipt of receipts) {
    const current = byReceipt.get(receipt.receiptId);
    if (!current || (receipt.revoked && !current.revoked)) byReceipt.set(receipt.receiptId, receipt);
  }
  return [...byReceipt.values()];
}

function receiptFromV2Purchase(purchase: {
  store: string;
  environment: string;
  store_purchase_identifier: string;
  purchased_at: number;
  status: string;
}): SeasonPassReceipt | null {
  const store = purchase.store.toLowerCase();
  if (store !== "app_store" && store !== "play_store") return null;
  if (!purchase.store_purchase_identifier || !Number.isFinite(purchase.purchased_at)) return null;
  return {
    provider: store,
    receiptId: `${store}:${purchase.environment.toLowerCase()}:${purchase.store_purchase_identifier}`,
    purchasedAt: new Date(purchase.purchased_at),
    revoked: purchase.status.toLowerCase() === "refunded",
  };
}

interface LegacyPurchase {
  id?: string;
  store_transaction_id?: string;
  purchase_date?: string | number;
  is_sandbox?: boolean;
  store?: string;
  status?: string;
  is_refunded?: boolean;
  refunded_at?: string | number | null;
}

interface LegacySubscriberResponse {
  subscriber?: {
    aliases?: string[];
    original_app_user_id?: string;
    non_subscriptions?: Record<string, LegacyPurchase[]>;
  };
}

function legacySeasonPassReceipts(response: LegacySubscriberResponse): SeasonPassReceipt[] {
  const purchases = response.subscriber?.non_subscriptions ?? {};
  const receipts: SeasonPassReceipt[] = [];
  for (const [productId, items] of Object.entries(purchases)) {
    if (!isSeasonPassProduct(productId)) continue;
    for (const item of items) {
      const store = item.store?.toLowerCase();
      const provider = store === "app_store" || store === "play_store" ? store : null;
      const transactionId = item.store_transaction_id ?? item.id;
      const purchasedAt = item.purchase_date === undefined ? NaN : new Date(item.purchase_date).getTime();
      if (!provider || !transactionId || !Number.isFinite(purchasedAt)) continue;
      receipts.push({
        provider,
        receiptId: `${provider}:${item.is_sandbox ? "sandbox" : "production"}:${transactionId}`,
        purchasedAt: new Date(purchasedAt),
        revoked: item.is_refunded === true || !!item.refunded_at || item.status?.toLowerCase() === "refunded",
      });
    }
  }
  return uniqueReceipts(receipts);
}

export async function getSeasonPassReceipts(customerId: string): Promise<SeasonPassReceipt[]> {
  const products = await allPages<{ id: string; store_identifier: string }>("/products");
  const appleIds = new Set(products.filter(p => p.store_identifier === SEASON_PASS_APPLE_PRODUCT).map(p => p.id));
  const playIds = new Set(products.filter(p =>
    p.store_identifier === SEASON_PASS_GOOGLE_PRODUCT ||
    p.store_identifier === `${SEASON_PASS_GOOGLE_PRODUCT}:season`,
  ).map(p => p.id));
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
  const v2Receipts = uniqueReceipts(purchases
    .filter(p =>
      (p.store === "app_store" && appleIds.has(p.product_id)) ||
      (p.store === "play_store" && playIds.has(p.product_id)),
    )
    .map(receiptFromV2Purchase)
    .filter((receipt): receipt is SeasonPassReceipt => receipt !== null));
  if (v2Receipts.length > 0) return v2Receipts;

  // v1 subscriber lookup resolves the canonical customer and its anonymous aliases.
  // If it is unavailable, preserve the v2 result and let the caller finish normally.
  try {
    const legacy = await revenueCatLegacyRequest<LegacySubscriberResponse>(customerId);
    return uniqueReceipts([...v2Receipts, ...legacySeasonPassReceipts(legacy)]);
  } catch (error) {
    logger.warn({ customerId, error }, "RevenueCat legacy subscriber lookup failed; keeping v2 purchase history");
    return v2Receipts;
  }
}
