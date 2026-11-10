export const SEASON_PASS_MONTHS = 6;
export const SEASON_PASS_CENTS = 2999;
export const SEASON_PASS_STRIPE_PRODUCT = "STECSTATS Season Pass";
export const SEASON_PASS_APPLE_PRODUCT = "StecStatsSeasonPass";
export const SEASON_PASS_GOOGLE_PRODUCT = "stecstats_season_pass";

export function isSeasonPassProduct(product: unknown): product is string {
  return product === SEASON_PASS_APPLE_PRODUCT || product === SEASON_PASS_GOOGLE_PRODUCT ||
    product === `${SEASON_PASS_GOOGLE_PRODUCT}:season`;
}

/** Six calendar months, UTC, clamped at month end (Aug 31 -> Feb 28/29). */
export function addSeasonPassTerm(date: Date): Date {
  const result = new Date(date);
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + SEASON_PASS_MONTHS);
  const last = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(day, last));
  return result;
}

export interface PassReceipt {
  receiptId: string;
  purchasedAt: Date;
  revoked: boolean;
}

/** Replays receipts rather than incrementing a mutable date on webhook delivery. */
export function seasonPassEnd(receipts: PassReceipt[]): Date | null {
  let end: Date | null = null;
  const seen = new Set<string>();
  for (const receipt of [...receipts].sort((a, b) =>
    a.purchasedAt.getTime() - b.purchasedAt.getTime() || a.receiptId.localeCompare(b.receiptId))) {
    if (receipt.revoked || seen.has(receipt.receiptId)) continue;
    seen.add(receipt.receiptId);
    end = addSeasonPassTerm(end && end > receipt.purchasedAt ? end : receipt.purchasedAt);
  }
  return end;
}

export function activeSeasonPass(end: Date | null, now = new Date()): boolean {
  return !!end && Number.isFinite(end.getTime()) && end > now;
}
