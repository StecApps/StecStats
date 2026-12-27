import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { buildSeasonWorkbook } from "@workspace/season-export";
import { PgDialect } from "drizzle-orm/pg-core";

const OWNER = 101;
const state = vi.hoisted(() => ({ wheres: [] as { sql: string; params: unknown[] }[], active: true }));

vi.mock("../../middlewares/requireAuth", () => ({ requireAuth: (req: any, res: any, next: any) => {
  const id = Number(req.headers["x-test-owner"]);
  if (!id) return res.sendStatus(401);
  req.appUser = { id }; next();
} }));
vi.mock("@workspace/db", async () => {
  const actual = await vi.importActual<any>("@workspace/db");
  const note = (where: any) => { const query = new PgDialect().sqlToQuery(where); state.wheres.push(query); return query; };
  const line = { playerId: 9, ftMade: 1, ftAttempted: 2, twoMade: 3, twoAttempted: 5, threeMade: 1, threeAttempted: 2, assists: 4, rebounds: 6, steals: 0, turnovers: 1, blocks: 0, goals: 0, saves: 0 };
  const rowsFor = (table: any, where: any) => {
    const mine = note(where).params.includes(101);
    if (!mine) return [];
    if (table === actual.teamsTable) return [{ id: 5, name: "Westside", sport: "basketball" }, { id: 6, name: "Kickers", sport: "soccer" }];
    return [{ id: 44, teamId: 5, opponent: "Riverside", date: "2026-11-02", result: "W", teamScore: 40, opponentScore: 31 }];
  };
  return { ...actual, db: {
    query: {
      playersTable: { findFirst: async ({ where }: any) => { const { params } = note(where); return params.includes(9) && params.includes(101) ? { id: 9, name: "Jordan Lee" } : undefined; } },
      usersTable: { findFirst: async () => ({ id: 101, deletionStatus: state.active ? "active" : "deleting" }) },
    },
    select: () => ({ from: (table: any) => ({
      where: async (where: any) => rowsFor(table, where),
      innerJoin: (_players: any, on: any) => { note(on); return { where: async () => [{ stat: { gameId: 44, ...line }, playerName: "Jordan Lee" }] }; },
    }) }),
  } };
});

import router from "../season-export";
import { createSeasonExportToken, readSeasonExportToken } from "../../lib/seasonExportToken";

let server: Server; let base = "";
beforeAll(async () => {
  vi.stubEnv("SESSION_SECRET", "test-secret");
  const app = express(); app.use(express.json()); app.use("/api", router);
  app.use((_error: any, _req: any, res: any, _next: any) => res.sendStatus(400));
  await new Promise<void>((done) => { server = app.listen(0, () => done()); });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(() => { server.close(); vi.unstubAllEnvs(); });
beforeEach(() => { state.wheres = []; state.active = true; });

const ask = (body: object, owner = OWNER) => fetch(`${base}/api/exports/season`, {
  method: "POST", headers: { "content-type": "application/json", ...(owner ? { "x-test-owner": String(owner) } : {}) }, body: JSON.stringify(body),
});

describe("season download link", () => {
  it("needs a sign-in, and only offers the caller's own player", async () => {
    expect((await ask({}, 0)).status).toBe(401);
    expect((await ask({ playerId: 9 }, 202)).status).toBe(404);
  });

  it("opens without a sign-in and gives the owner's season as an Excel file", async () => {
    const link = await (await ask({ seasonYear: 2026, playerId: 9 })).json() as { path: string; fileName: string };
    expect(link.fileName).toBe("StecStats Jordan Lee 2026-27.xlsx");
    const file = await fetch(base + link.path);
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toContain("spreadsheetml.sheet");
    expect(file.headers.get("content-disposition")).toContain('filename="StecStats Jordan Lee 2026-27.xlsx"');
    expect(file.headers.get("cache-control")).toBe("private, no-store");
    const workbook = await buildSeasonWorkbook([]);
    workbook.worksheets.forEach((sheet) => workbook.removeWorksheet(sheet.id));
    await workbook.xlsx.load(await file.arrayBuffer());
    expect(workbook.worksheets.map((sheet) => sheet.rowCount)).toEqual([2, 2]);
    expect(workbook.worksheets[0].getCell("H2").value).toBe(10);
    // Teams, games and players are each limited to the owner; soccer is left out.
    expect(state.wheres.filter((where) => where.params.includes(OWNER)).length).toBeGreaterThanOrEqual(4);
    const games = state.wheres.find((where) => where.sql.includes("merged_into_game_id"))!;
    expect(games.params).toEqual([OWNER, 5, "2026-08-01", "2027-08-01"]);
  });

  it("refuses a changed, foreign or expired link", async () => {
    const token = createSeasonExportToken({ ownerId: OWNER });
    const [payload, signature] = token.split(".");
    const other = Buffer.from(JSON.stringify({ ownerId: 202, exp: Date.now() + 60_000 })).toString("base64url");
    for (const bad of [`${other}.${signature}`, payload, `${payload}.${signature}x`, "a.b.c"]) {
      expect((await fetch(`${base}/api/exports/season/${bad}`)).status).toBe(410);
    }
    expect(readSeasonExportToken(token)).toEqual({ ownerId: OWNER });
    expect(readSeasonExportToken(token, Date.now() + 11 * 60_000)).toBeNull();
  });

  it("stops working once the account is being deleted", async () => {
    state.active = false;
    expect((await fetch(`${base}/api/exports/season/${createSeasonExportToken({ ownerId: OWNER })}`)).status).toBe(404);
  });
});
