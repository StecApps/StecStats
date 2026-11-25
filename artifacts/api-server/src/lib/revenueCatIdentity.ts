import { inArray } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";

export interface RevenueCatIdentityResolution {
  identities: string[];
  user: typeof usersTable.$inferSelect | null;
  reason: "matched" | "not_found" | "ambiguous";
}

function identityValues(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value.trim()] : [];
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => typeof item === "string" && item.trim() ? [item.trim()] : []);
}

/** RevenueCat can report the same customer under an anonymous ID and aliases. */
export function collectRevenueCatEventIdentities(event: Record<string, unknown>): string[] {
  return [...new Set([
    ...identityValues(event.app_user_id),
    ...identityValues(event.original_app_user_id),
    ...identityValues(event.aliases),
    ...identityValues(event.transferred_to),
    ...identityValues(event.transferred_from),
  ])];
}

export async function resolveRevenueCatEventUser(
  event: Record<string, unknown>,
): Promise<RevenueCatIdentityResolution> {
  const identities = collectRevenueCatEventIdentities(event);
  if (identities.length === 0) return { identities, user: null, reason: "not_found" };

  // Two rows are enough to detect ambiguity and keep this query bounded.
  const candidates = await db.select().from(usersTable)
    .where(inArray(usersTable.clerkUserId, identities))
    .limit(2);
  const identitySet = new Set(identities);
  const matches = candidates.filter(user => identitySet.has(user.clerkUserId));
  if (matches.length === 1) return { identities, user: matches[0], reason: "matched" };
  return { identities, user: null, reason: matches.length > 1 ? "ambiguous" : "not_found" };
}
