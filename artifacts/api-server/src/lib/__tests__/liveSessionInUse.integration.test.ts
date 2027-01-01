import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db, liveSessionsTable, pool, usersTable } from "@workspace/db";
import { liveSessionInUse } from "../liveDemandWorker";

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);

// Which live sessions keep the once-a-second workers, and so the database, awake.
describe.skipIf(!process.env.DATABASE_URL)("live sessions that keep the workers awake", () => {
  const tag = `inuse-${Date.now()}`;
  let ownerId: number;

  beforeAll(async () => {
    const [user] = await db.insert(usersTable).values({ clerkUserId: tag, email: `${tag}@example.com` }).returning({ id: usersTable.id });
    ownerId = user.id;
    const session = (code: string, more: object) => ({ ownerId, code: `${tag}-${code}`, opponent: "Away", teamName: "Home", ...more });
    await db.insert(liveSessionsTable).values([
      session("just-started", {}),
      session("quiet-half-time", { lastSeenAt: hoursAgo(1) }),
      session("left-open-with-room", { lastSeenAt: hoursAgo(24 * 90), dailyRoomName: "old-room", youtubeLifecycleStatus: "live" }),
      session("left-open-yesterday", { lastSeenAt: hoursAgo(20) }),
      session("waiting-to-close", { lastSeenAt: hoursAgo(5), youtubeLifecycleStatus: "ending", youtubeEndingAt: new Date(Date.now() + 10_000) }),
      session("close-failed", { lastSeenAt: hoursAgo(5), youtubeLifecycleStatus: "ending_error", youtubeEndingAt: hoursAgo(5) }),
      session("ended", { active: false }),
    ]);
  });

  afterAll(async () => {
    await db.execute(sql`DELETE FROM users WHERE id = ${ownerId}`);
    await pool.end();
  });

  it("counts games being played and games still closing, not ones left open", async () => {
    const result = await db.execute(sql`SELECT code FROM live_sessions WHERE owner_id = ${ownerId} AND (${liveSessionInUse}) ORDER BY code`);
    expect(result.rows.map((row) => String(row.code).replace(`${tag}-`, ""))).toEqual([
      "close-failed", "just-started", "quiet-half-time", "waiting-to-close",
    ]);
  });
});
