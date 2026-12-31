import { doublePrecision, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { gamesTable } from "./games";

/** How the zoomed copy should find the play. Corners are shares of the picture, 0 to 1. */
export type FilmZoomSettings =
  | { filmed: "stand"; outline: Array<[number, number]> }
  | { filmed: "hand"; teams: string[] };

/**
 * One zoomed copy per game: a second film that follows the play. The wide
 * recording stays the game's film. Created at server start
 * (applyFilmZoomSchema), and only once the feature is switched on.
 */
export const gameFilmZoomsTable = pgTable("game_film_zooms", {
  gameId: integer("game_id").primaryKey().references(() => gamesTable.id, { onDelete: "cascade" }),
  ownerId: integer("owner_id").notNull(),
  /** The exact recording this copy was made from. A new recording makes the copy out of date. */
  sourceObjectPath: text("source_object_path").notNull(),
  settings: jsonb("settings").$type<FilmZoomSettings>().notNull(),
  /** queued, processing, ready or failed. */
  status: text("status").notNull(),
  progress: doublePrecision("progress").notNull().default(0),
  objectPath: text("object_path"),
  /** Where the running job is saving. Becomes objectPath only when the job finishes. */
  uploadObjectPath: text("upload_object_path"),
  note: text("note"),
  error: text("error"),
  attempts: integer("attempts").notNull().default(0),
  runToken: uuid("run_token"),
  leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
