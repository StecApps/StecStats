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
