import {
  pgTable,
  serial,
  text,
  integer,
  date,
  timestamp,
  pgEnum,
  uuid,
  boolean,
  jsonb,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { teamsTable } from "./teams";
import { usersTable } from "./users";

export const gameResultEnum = pgEnum("game_result", ["W", "L"]);

export const gamesTable = pgTable("games", {
  id: serial("id").primaryKey(),
  teamId: integer("team_id")
    .notNull()
    .references(() => teamsTable.id, { onDelete: "cascade" }),
  // See players.ts for why this is nullable at the DB level.
  ownerId: integer("owner_id").references(() => usersTable.id),
  opponent: text("opponent").notNull(),
  date: date("date").notNull(),
  result: gameResultEnum("result").notNull(),
  teamScore: integer("team_score").notNull(),
  opponentScore: integer("opponent_score").notNull(),
  videoObjectPath: text("video_object_path"),
  highlightObjectPath: text("highlight_object_path"),
  // Ordered standalone native-playback clips. Object paths remain server-only;
  // API responses derive short-lived signed URLs from these entries.
  highlightClipManifest: jsonb("highlight_clip_manifest").$type<
    Array<{ index: number; objectPath: string; durationMs: number }>
  >(),
  highlightPlaybackVersion: integer("highlight_playback_version"),
  highlightStatus: text("highlight_status"),
  highlightError: text("highlight_error"),
  highlightStartedAt: timestamp("highlight_started_at"),
  highlightProgressStage: text("highlight_progress_stage"),
  highlightProgressCompleted: integer("highlight_progress_completed"),
  highlightProgressTotal: integer("highlight_progress_total"),
  highlightRunToken: uuid("highlight_run_token"),
  highlightLeaseExpiresAt: timestamp("highlight_lease_expires_at"),
  lowlightObjectPath: text("lowlight_object_path"),
  lowlightStatus: text("lowlight_status"),
  lowlightError: text("lowlight_error"),
  lowlightStartedAt: timestamp("lowlight_started_at"),
  lowlightProgressStage: text("lowlight_progress_stage"),
  lowlightProgressCompleted: integer("lowlight_progress_completed"),
  lowlightProgressTotal: integer("lowlight_progress_total"),
  lowlightRunToken: uuid("lowlight_run_token"),
  lowlightLeaseExpiresAt: timestamp("lowlight_lease_expires_at"),
  // Version of the reel-generation code that produced the stored reels.
  // NULL/older than the current GENERATOR_VERSION means the reel was built
  // with outdated clip-timing logic and must be invalidated so it can be
  // rebuilt. See GENERATOR_VERSION in highlightGenerator.ts.
  highlightGeneratorVersion: integer("highlight_generator_version"),
  lowlightGeneratorVersion: integer("lowlight_generator_version"),
  // Music track ID used during the most recent successful (or in-progress)
  // reel generation, e.g. "energetic", "cinematic". NULL means no music.
  // Persisted so the GET endpoint can return it and the UI can show the
  // correct "Generated with: X" indicator after a hard refresh.
  highlightMusicTrack: text("highlight_music_track"),
  lowlightMusicTrack: text("lowlight_music_track"),
  videoOffsetMs: integer("video_offset_ms"),
  videoProxyObjectPath: text("video_proxy_object_path"),
  // Version of the proxy-encoding pipeline that produced videoProxyObjectPath.
  // NULL/stale proxies (e.g. Opus audio that iOS can't play in MP4) are
  // ignored and rebuilt. See PROXY_VERSION in highlightGenerator.ts.
  videoProxyVersion: integer("video_proxy_version"),
  // Set by repair-video when two WebM halves are concatenated.
  // half2StartMs = game-clock timestamp of first event in second half.
  // halftimeGapMs = gap to subtract from second-half event timestamps so
  //                 they map to the correct position in the stitched video.
  videoHalf2StartMs: integer("video_half2_start_ms"),
  videoHalftimeGapMs: integer("video_halftime_gap_ms"),
  // True end of the recorded footage in video-timeline ms, probed from the
  // stored file (WebM tail cluster scan / MP4 header). Used to detect stat
  // events that happened after the recording stopped ("off film").
  videoDurationMs: integer("video_duration_ms"),
  expectedRecordingDurationMs: integer("expected_recording_duration_ms"),
  // Only a completed packet scan of this exact source can verify coverage.
  videoPacketEvidence: jsonb("video_packet_evidence").$type<{
    objectPath: string;
    durationMs: number;
    coveredDurationMs: number;
  }>(),
  // When a coach loses internet mid-game and re-creates the game, they end up
  // with multiple partial game records.  The merge endpoint combines them into
  // one: secondary games are kept for audit purposes but hidden from listings
  // by setting mergedIntoGameId → the primary game's id.
  // Self-referential FK: secondary games point to the primary after a merge.
  // No .references() here to avoid Drizzle's circular-type inference; the
  // integer column is enough — the semantic constraint is enforced in the
  // merge route logic.
  mergedIntoGameId: integer("merged_into_game_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  // Shareable box-score token — generated on first share request, never
  // included in authenticated game lists. Allows a public read-only box score.
  shareToken: uuid("share_token").unique(),
  // Separate opt-in capability: box-score/reel sharing never grants full-film access.
  filmShareToken: uuid("film_share_token"),
  // YouTube video URL after a successful highlight upload. Persisted so the
  // mobile app can re-surface the "View on YouTube" link after remounting.
  highlightYoutubeUrl: text("highlight_youtube_url"),
  // Client-generated UUID for offline-sync idempotency. When a mobile client
  // queues a game while offline and later syncs it, the server uses this field
  // to detect duplicate POSTs (network drop between server write and client ACK)
  // and returns the already-created game instead of inserting a duplicate.
  // NULL for games created without offline support.
  clientGameId: text("client_game_id"),
  // Tracks whether a push notification has already been sent for the current
  // per-game highlight reel. Mirrors the same flag on the teams table.
  // Reset to false whenever a new reel is started so the notification fires
  // again if the coach regenerates the reel.
  highlightNotificationSent: boolean("highlight_notification_sent").default(false),
  // Tracks whether a push notification has already been sent for the current
  // per-game lowlight reel. Reset to false whenever a new lowlight job starts
  // so the notification fires again if the coach regenerates the reel.
  lowlightNotificationSent: boolean("lowlight_notification_sent").default(false),
}, (table) => [
  uniqueIndex("games_film_share_token_unique").on(table.filmShareToken),
]);

export const insertGameSchema = createInsertSchema(gamesTable).omit({
  id: true,
  ownerId: true,
  createdAt: true,
});
export type InsertGame = z.infer<typeof insertGameSchema>;
export type Game = typeof gamesTable.$inferSelect;
