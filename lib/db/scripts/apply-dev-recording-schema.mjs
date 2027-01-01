// Development post-merge setup only. Never invoke from app startup or build.
import pg from "pg";

if (process.env.NODE_ENV === "production") {
  throw new Error("Recording schema setup is development-only.");
}
if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required for development schema setup.");
}

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 10_000,
});

try {
  await client.connect();
  await client.query("BEGIN");
  await client.query("SET LOCAL lock_timeout = '5s'");
  await client.query("SET LOCAL statement_timeout = '15s'");
  await client.query(`
    ALTER TABLE public.games
      ADD COLUMN IF NOT EXISTS expected_recording_duration_ms integer,
      ADD COLUMN IF NOT EXISTS video_packet_evidence jsonb
  `);
  // Production makes these at server start (applyGameCombineSchema in
  // api-server/src/lib/gameCombines.ts). Development needs the same tables, or
  // the next publish offers to drop them from production. Keep both the same.
  await client.query(`
    CREATE TABLE IF NOT EXISTS game_combines (
      game_id integer PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,
      owner_id integer NOT NULL,
      status text NOT NULL,
      progress integer NOT NULL DEFAULT 0,
      error text,
      layout jsonb NOT NULL,
      attempts integer NOT NULL DEFAULT 0,
      run_token uuid,
      lease_expires_at timestamptz,
      next_attempt_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT NOW(),
      updated_at timestamptz NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS game_combine_parts (
      id serial PRIMARY KEY,
      game_id integer NOT NULL REFERENCES games(id) ON DELETE CASCADE,
      part_game_id integer NOT NULL,
      owner_id integer NOT NULL,
      position integer NOT NULL,
      film_object_path text,
      film_duration_ms integer,
      film_duration_measured boolean NOT NULL DEFAULT false,
      snapshot jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS game_combine_parts_part_unique ON game_combine_parts (part_game_id);
    CREATE INDEX IF NOT EXISTS game_combine_parts_game_idx ON game_combine_parts (game_id)
  `);
  // Same again for the zoomed copies (applyFilmZoomSchema in
  // api-server/src/lib/filmZooms.ts).
  await client.query(`
    CREATE TABLE IF NOT EXISTS game_film_zooms (
      game_id integer PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,
      owner_id integer NOT NULL,
      source_object_path text NOT NULL,
      settings jsonb NOT NULL,
      status text NOT NULL,
      progress double precision NOT NULL DEFAULT 0,
      object_path text,
      upload_object_path text,
      note text,
      error text,
      attempts integer NOT NULL DEFAULT 0,
      run_token uuid,
      lease_expires_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT NOW(),
      updated_at timestamptz NOT NULL DEFAULT NOW()
    )
  `);
  await client.query("COMMIT");
  console.log("Development recording schema is ready.");
} catch {
  await client.query("ROLLBACK").catch(() => {});
  // Avoid logging connection details from database errors.
  console.error("Development recording schema setup failed; setup cannot continue.");
  process.exitCode = 1;
} finally {
  await client.end();
}
