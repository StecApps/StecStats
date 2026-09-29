import {
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { usersTable } from "./users";

/**
 * First-touch Google Ads click attribution. One immutable attribution per
 * local account; account deletion removes this row.
 */
export const adsAttributionsTable = pgTable(
  "ads_attributions",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => usersTable.id),
    gclid: text("gclid"),
    gbraid: text("gbraid"),
    wbraid: text("wbraid"),
    clickedAt: timestamp("clicked_at").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [uniqueIndex("ads_attributions_user_id_unique").on(table.userId)],
);

/**
 * The first genuine paid Stripe subscription invoice per account, plus a
 * durable Google Ads upload queue. Stripe invoice/user uniqueness makes
 * webhook replay harmless.
 */
export const paidSubscriptionEventsTable = pgTable(
  "paid_subscription_events",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => usersTable.id),
    stripeInvoiceId: text("stripe_invoice_id").notNull(),
    amountPaidCents: integer("amount_paid_cents").notNull(),
    currency: text("currency").notNull(),
    paidAt: timestamp("paid_at").notNull(),
    adsUploadStatus: text("ads_upload_status").notNull().default("no_click"),
    adsUploadAttempts: integer("ads_upload_attempts").notNull().default(0),
    adsRetryAt: timestamp("ads_retry_at"),
    adsUpdatedAt: timestamp("ads_updated_at").notNull().defaultNow(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("paid_subscription_events_user_id_unique").on(table.userId),
    uniqueIndex("paid_subscription_events_invoice_id_unique").on(
      table.stripeInvoiceId,
    ),
  ],
);