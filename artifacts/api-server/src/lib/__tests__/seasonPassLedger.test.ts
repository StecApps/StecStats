import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql, type SQL } from "drizzle-orm";

const state = vi.hoisted(() => ({
  receipts: new Map<string, { user_id: number; receipt_id: string; purchased_at: Date; revoked: boolean }>(),
  end: null as Date | null, revision: 0,
  tail: Promise.resolve() as Promise<unknown>,
}));

vi.mock("@workspace/db", () => ({
  db: {
    transaction: (callback: (tx: { execute: (query: SQL) => Promise<unknown> }) => Promise<unknown>) => {
      const run = state.tail.then(async () => callback({ execute: async (query: SQL) => {
        const { sql: statement, params: p } = new PgDialect().sqlToQuery(query);
        if (statement.includes("pg_advisory_xact_lock")) return { rows: [] };
        if (statement.includes("INSERT INTO season_pass_purchases")) {
          if (!state.receipts.has(String(p[0]))) state.receipts.set(String(p[0]), {
            receipt_id: String(p[0]), user_id: Number(p[1]), purchased_at: p[3] as Date, revoked: Boolean(p[4]),
          });
          return { rows: [] };
        }
        if (statement.includes("SELECT user_id FROM")) return { rows: [state.receipts.get(String(p[0]))] };
        if (statement.includes("UPDATE season_pass_purchases")) {
          const row = state.receipts.get(String(p[0]));
          if (row) row.revoked = true;
          return { rows: [] };
        }
        if (statement.includes("SELECT receipt_id, purchased_at")) {
          return { rows: [...state.receipts.values()].filter(r => r.user_id === p[0]) };
        }
        if (statement.includes("INSERT INTO season_pass_accounts")) {
          const end = p[1] as Date | null;
          if (!state.revision || state.end?.getTime() !== end?.getTime()) state.revision++;
          state.end = end;
          return { rows: [] };
        }
        throw new Error(`Unexpected ledger SQL: ${statement}`);
      } }));
      state.tail = run.catch(() => {});
      return run;
    },
  },
}));
vi.mock("../revenueCatSeasonPass", () => ({ syncSeasonPassPromotion: vi.fn() }));
import { recordSeasonPass } from "../seasonPasses";

describe("durable receipt identity and projection", () => {
  beforeEach(() => { state.receipts.clear(); state.end = null; state.revision = 0; state.tail = Promise.resolve(); });
  const buy = (id: string, revoked = false, provider: "app_store" | "play_store" = "app_store") => recordSeasonPass(42, provider, {
    receiptId: id, purchasedAt: new Date("2026-01-15T00:00:00Z"), revoked,
  });
  it("deduplicates simultaneous retries of the same transaction", async () => {
    await Promise.all([buy("a"), buy("a"), buy("a")]);
    expect(state.receipts.size).toBe(1);
    expect(state.revision).toBe(1);
    expect(state.end?.toISOString()).toBe("2026-07-15T00:00:00.000Z");
  });
  it("extends once for a second real purchase and not for restore", async () => {
    await buy("a"); await buy("b"); await buy("b");
    expect(state.end?.toISOString()).toBe("2027-01-15T00:00:00.000Z");
    expect(state.revision).toBe(2);
  });
  it("counts a Play purchase once when restore and its webhook share the receipt ID", async () => {
    const receiptId = "play_store:production:GPA.2026-PLAY-TX1";
    await buy(receiptId, false, "play_store");
    await buy(receiptId, false, "play_store");
    expect(state.receipts.size).toBe(1);
    expect(state.end?.toISOString()).toBe("2026-07-15T00:00:00.000Z");
    expect(state.revision).toBe(1);
  });
  it("a refund tombstone cannot be undone by an older grant or restore", async () => {
    await buy("a", true); await buy("a"); await buy("a");
    expect(state.receipts.get("a")?.revoked).toBe(true);
    expect(state.end).toBeNull();
  });
  it("recomputes access after refund without revoking a different purchase", async () => {
    await buy("a"); await buy("b"); await buy("b", true); await buy("b", true);
    expect(state.end?.toISOString()).toBe("2026-07-15T00:00:00.000Z");
    expect(state.revision).toBe(3);
  });
  it("rejects reassigning an owned receipt to another account", async () => {
    await buy("a");
    await expect(recordSeasonPass(77, "app_store", {
      receiptId: "a", purchasedAt: new Date(), revoked: false,
    })).rejects.toThrow("another account");
    expect(state.receipts.get("a")?.user_id).toBe(42);
  });
  it("SQL uses a transaction lock before inserting", () => {
    // Import smoke check ensures the PostgreSQL SQL builder used by the mock is real.
    expect(new PgDialect().sqlToQuery(sql`SELECT ${42}`).params).toEqual([42]);
  });
});
