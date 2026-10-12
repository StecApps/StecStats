import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import { db, gamesTable, pool, teamsTable } from "@workspace/db";
import { claimReelLease, renewReelLease, updateReelIfOwner, type ReelKind } from "../reelLease";

let teamId: number;
const gameIds: number[] = [];

beforeAll(async () => {
  const [team] = await db
    .insert(teamsTable)
    .values({ name: "Reel lease concurrency test", sport: "basketball" })
    .returning({ id: teamsTable.id });
  teamId = team.id;
});


afterAll(async () => {
  for (const gameId of gameIds) {
    await db.delete(gamesTable).where(eq(gamesTable.id, gameId));
  }
  if (teamId) {
    await db.delete(teamsTable).where(eq(teamsTable.id, teamId));
  }
});

async function createExpiredLease(kind: ReelKind) {
  const expiredAt = new Date(Date.now() - 60_000);
  const oldToken = crypto.randomUUID();
  const values =
    kind === "highlight"
      ? {
          highlightStatus: "processing",
          highlightRunToken: oldToken,
          highlightStartedAt: new Date(expiredAt.getTime() - 60_000),
          highlightLeaseExpiresAt: expiredAt,
        }
      : {
          lowlightStatus: "processing",
          lowlightRunToken: oldToken,
          lowlightStartedAt: new Date(expiredAt.getTime() - 60_000),
          lowlightLeaseExpiresAt: expiredAt,
        };
  const [game] = await db
    .insert(gamesTable)
    .values({
      teamId,
      opponent: "Lease rival",
      date: "2026-09-07",
      result: "W",
      teamScore: 1,
      opponentScore: 0,
      ...values,
    })
    .returning({ id: gamesTable.id });
  gameIds.push(game.id);
  return { gameId: game.id, oldToken };
}

describe("PostgreSQL reel lease concurrency", () => {
  describe.each(["highlight", "lowlight"] as const)("%s renewal versus takeover", (kind) => {
    it.each(["renewal", "takeover"] as const)(
      "keeps exactly one owner when %s locks the row first",
      async (firstOperation) => {
        // An expired lease remains renewable until another token takes ownership.
        // Both predicates initially match, so the waiting UPDATE must recheck the
        // committed row rather than act on the version it saw before the lock.
        const { gameId, oldToken } = await createExpiredLease(kind);
        const firstClient = await pool.connect();
        const secondClient = await pool.connect();
        let takeoverToken: string | undefined;

        try {
          const firstServer = drizzle(firstClient, {
            logger: {
              logQuery(_query, params) {
                if (firstOperation === "takeover") {
                  takeoverToken = params.find(
                    (value): value is string =>
                      typeof value === "string" && /^[0-9a-f-]{36}$/.test(value),
                  );
                }
              },
            },
          });
          const secondServer = drizzle(secondClient, {
            logger: {
              logQuery(_query, params) {
                // Capture even a rejected claim's freshly generated candidate
                // token from its bound parameters, without mocking the UPDATE.
                if (firstOperation === "renewal") {
                  takeoverToken = params.find(
                    (value): value is string =>
                      typeof value === "string" && /^[0-9a-f-]{36}$/.test(value),
                  );
                }
              },
            },
          });
          await firstClient.query("BEGIN ISOLATION LEVEL READ COMMITTED");
          await secondClient.query("BEGIN ISOLATION LEVEL READ COMMITTED");
          await firstClient.query("SET LOCAL statement_timeout = '5s'");
          await secondClient.query("SET LOCAL statement_timeout = '5s'");
          const { rows: [{ pid: firstPid }] } = await firstClient.query("SELECT pg_backend_pid() AS pid");
          const { rows: [{ pid: secondPid }] } = await secondClient.query("SELECT pg_backend_pid() AS pid");
          expect(firstPid).not.toBe(secondPid);

          const firstResult = firstOperation === "renewal"
            ? await renewReelLease(gameId, kind, oldToken, undefined, firstServer)
            : await claimReelLease(gameId, kind, {}, undefined, firstServer);
          expect(Boolean(firstResult)).toBe(true);

          const secondResultPromise = firstOperation === "renewal"
            ? claimReelLease(gameId, kind, {}, undefined, secondServer)
            : renewReelLease(gameId, kind, oldToken, undefined, secondServer);
          // Observe rejections immediately, but still propagate them on await.
          void secondResultPromise.catch(() => {});

          // Prove real overlap at the database lock, not just Promise scheduling.
          let blocked = false;
          const deadline = Date.now() + 2_000;
          while (Date.now() < deadline) {
            const { rows: [{ blockers }] } = await firstClient.query(
              "SELECT pg_blocking_pids($1) AS blockers", [secondPid],
            );
            if (blockers.includes(firstPid)) {
              blocked = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(blocked, "competing UPDATE must wait for the first worker's row lock").toBe(true);

          await firstClient.query("COMMIT");
          const secondResult = await secondResultPromise;
          await secondClient.query("COMMIT");
          expect([firstResult, secondResult].filter(Boolean)).toHaveLength(1);
          expect(secondResult).toBe(firstOperation === "renewal" ? null : false);
          expect(takeoverToken).toBeDefined();
          expect(takeoverToken).not.toBe(oldToken);

          const winnerToken = firstOperation === "renewal" ? oldToken : takeoverToken!;
          const loserToken = firstOperation === "renewal" ? takeoverToken! : oldToken;
          const expectedStatus = firstOperation === "renewal" ? "processing" : "queued";
          const [owned] = await firstServer.select().from(gamesTable).where(eq(gamesTable.id, gameId));
          expect(owned[`${kind}RunToken`]).toBe(winnerToken);
          expect(owned[`${kind}Status`]).toBe(expectedStatus);
          const { rows: [{ validLease }] } = await firstClient.query(
            `SELECT ${kind}_lease_expires_at > NOW() AS "validLease" FROM games WHERE id = $1`,
            [gameId],
          );
          expect(validLease).toBe(true);

          for (const values of [
            { [`${kind}Status`]: "ready" },
            { [`${kind}Status`]: "failed" },
            { [`${kind}ObjectPath`]: `/losing-${kind}.mp4` },
          ]) {
            expect(await updateReelIfOwner(gameId, kind, loserToken, values, secondServer)).toBe(false);
          }
          const [unchanged] = await firstServer.select().from(gamesTable).where(eq(gamesTable.id, gameId));
          expect(unchanged[`${kind}RunToken`]).toBe(winnerToken);
          expect(unchanged[`${kind}Status`]).toBe(expectedStatus);
          expect(unchanged[`${kind}ObjectPath`]).toBeNull();

          // Positive control: fencing does not block the surviving owner.
          const winnerPath = `/winning-${kind}.mp4`;
          expect(await updateReelIfOwner(gameId, kind, winnerToken, {
            [`${kind}Status`]: "ready",
            [`${kind}ObjectPath`]: winnerPath,
            [`${kind}RunToken`]: null,
            [`${kind}LeaseExpiresAt`]: null,
          }, firstServer)).toBe(true);
          const [published] = await firstServer.select().from(gamesTable).where(eq(gamesTable.id, gameId));
          expect(published[`${kind}Status`]).toBe("ready");
          expect(published[`${kind}ObjectPath`]).toBe(winnerPath);
        } finally {
          // Release locks before returning either connection, including failures.
          try {
            await firstClient.query("ROLLBACK");
          } finally {
            try {
              await secondClient.query("ROLLBACK");
            } finally {
              firstClient.release();
              secondClient.release();
            }
          }
        }
      },
      10_000,
    );
  });

  it.each(["highlight", "lowlight"] as const)(
    "allows exactly one server to take over an expired %s lease and fences the old server",
    async (kind) => {
      const { gameId, oldToken } = await createExpiredLease(kind);
      const clientA = await pool.connect();
      const clientB = await pool.connect();

      try {
        const serverA = drizzle(clientA);
        const serverB = drizzle(clientB);
        const [claimA, claimB] = await Promise.all([
          claimReelLease(gameId, kind, {}, undefined, serverA),
          claimReelLease(gameId, kind, {}, undefined, serverB),
        ]);

        const claims = [claimA, claimB].filter(
          (claim): claim is NonNullable<typeof claim> => claim !== null,
        );
        expect(claims).toHaveLength(1);
        expect(claims[0].token).not.toBe(oldToken);

        expect(
          await updateReelIfOwner(
            gameId,
            kind,
            oldToken,
            { [`${kind}Status`]: "ready" },
            serverA,
          ),
        ).toBe(false);
        expect(
          await updateReelIfOwner(
            gameId,
            kind,
            oldToken,
            { [`${kind}Status`]: "failed" },
            serverB,
          ),
        ).toBe(false);
        expect(
          await updateReelIfOwner(
            gameId,
            kind,
            oldToken,
            { [`${kind}ObjectPath`]: `/stale-${kind}.mp4` },
            serverA,
          ),
        ).toBe(false);

        const [stored] = await db
          .select()
          .from(gamesTable)
          .where(eq(gamesTable.id, gameId));
        expect(stored[`${kind}Status`]).toBe("queued");
        expect(
          kind === "highlight"
            ? stored.highlightRunToken
            : stored.lowlightRunToken,
        ).toBe(claims[0].token);
        expect(stored[`${kind}ObjectPath`]).toBeNull();
      } finally {
        clientA.release();
        clientB.release();
      }
    },
  );
});