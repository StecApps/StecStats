import { boolean, index, integer, jsonb, pgTable, serial, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { gamesTable } from "./games";

/**
 * One row per game that was combined from separately saved recordings.
 * Created at server start (applyGameCombineSchema), never by hand.
 */
export const gameCombinesTable = pgTable("game_combines", {
  gameId: integer("game_id").primaryKey().references(() => gamesTable.id, { onDelete: "cascade" }),
  ownerId: integer("owner_id").notNull(),
  /** joining = several films are being joined; ready; failed = parts are safe, join can be retried. */
  status: text("status").notNull(),
  progress: integer("progress").notNull().default(0),
  error: text("error"),
  /** Where every part sits on the combined game's timeline. See gameCombineLayout.ts. */
  layout: jsonb("layout").notNull(),
  attempts: integer("attempts").notNull().default(0),
  runToken: uuid("run_token"),
  leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * The original parts, exactly as they were saved. `snapshot` is what
 * "Separate" puts back; it is never rewritten after the combine.
 */
export const gameCombinePartsTable = pgTable("game_combine_parts", {
  id: serial("id").primaryKey(),
  gameId: integer("game_id").notNull().references(() => gamesTable.id, { onDelete: "cascade" }),
  partGameId: integer("part_game_id").notNull(),
  ownerId: integer("owner_id").notNull(),
  position: integer("position").notNull(),
  /** This part's own film. Filled in later when its upload finishes after the combine. */
  filmObjectPath: text("film_object_path"),
  filmDurationMs: integer("film_duration_ms"),
  /** True once filmDurationMs was measured from the file, not estimated. */
  filmDurationMeasured: boolean("film_duration_measured").notNull().default(false),
  snapshot: jsonb("snapshot").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("game_combine_parts_part_unique").on(table.partGameId),
  index("game_combine_parts_game_idx").on(table.gameId),
]);
