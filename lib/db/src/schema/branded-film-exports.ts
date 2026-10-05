import { pgTable, integer, text, uuid, timestamp, doublePrecision } from "drizzle-orm/pg-core";
import { gamesTable } from "./games";
import { usersTable } from "./users";

export const brandedFilmExportsTable = pgTable("branded_film_exports", {
  gameId: integer("game_id").primaryKey().references(() => gamesTable.id, { onDelete: "cascade" }),
  ownerId: integer("owner_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  sourceObjectPath: text("source_object_path").notNull(),
  sourceGeneration: text("source_generation").notNull(),
  status: text("status").notNull(),
  objectPath: text("object_path"),
  error: text("error"),
  progressSeconds: doublePrecision("progress_seconds").notNull().default(0),
  runToken: uuid("run_token"),
  leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  attempts: integer("attempts").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});