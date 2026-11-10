import { boolean, index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { usersTable } from "./users";

/** Immutable store transaction identity; refunds are permanent tombstones. */
export const seasonPassPurchasesTable = pgTable("season_pass_purchases", {
  receiptId: text("receipt_id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  purchasedAt: timestamp("purchased_at", { withTimezone: true }).notNull(),
  revoked: boolean("revoked").notNull().default(false),
}, table => [index("season_pass_purchases_user_idx").on(table.userId)]);

/** Rebuildable access projection and durable RevenueCat fulfillment outbox. */
export const seasonPassAccountsTable = pgTable("season_pass_accounts", {
  userId: integer("user_id").primaryKey().references(() => usersTable.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  revision: integer("revision").notNull().default(0),
  syncedRevision: integer("synced_revision").notNull().default(0),
  rcSyncedUntil: timestamp("rc_synced_until", { withTimezone: true }),
  retryAt: timestamp("retry_at", { withTimezone: true }).notNull().defaultNow(),
});
