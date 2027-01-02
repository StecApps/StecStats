import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const KEY = "test-only-key-test-only-key-test-only";
const { files, who } = vi.hoisted(() => ({ files: new Map<string, { size: number; contentType?: string }>(), who: { user: null as null | { id: number }, pro: true } }));

// Storage is a list of names and the sign-in is chosen by the test. The database, routes and queries are real.
vi.mock("../objectStorage", () => ({
  ObjectStorageService: class {
    normalizeObjectEntityPath(p: string) { return p.replace(/^https:\/\/storage\.test/, ""); }
    async getObjectEntitySignedURL(p: string) { if (!files.has(p)) throw new Error("missing"); return `https://storage.test${p}?signed`; }
    async getObjectEntityUploadURL(ownerId: number) {
      const p = `/objects/uploads/${ownerId}/${randomUUID()}`;
      files.set(p, { size: 0 });
      return `https://storage.test${p}`;
    }
    async getObjectEntityFile(p: string) {
      return { getMetadata: async () => [files.get(p)!], setMetadata: async (m: object) => { Object.assign(files.get(p)!, m); } };
    }
    async deleteObjectEntity(p: string) { files.delete(p); }
  },
}));
vi.mock("../../middlewares/requireAuth", () => ({
  requireAuth: (req: any, res: any, next: () => void) => { if (!who.user) return res.sendStatus(401); req.appUser = who.user; next(); },
}));
vi.mock("../entitlements", () => ({ getEntitlementsForUser: async () => ({}), isPro: () => who.pro }));

import { db, gameFilmZoomsTable, gamesTable, teamsTable, usersTable } from "@workspace/db";
import { applyFilmZoomSchema, captureFilmZoomForDeletion, claimFilmZoom, parseFilmZoomSettings, wakeFilmZoomQueue } from "../filmZooms";
import { registerFilmZoomRoutes } from "../../routes/film-zoom";

let ownerId = 0, otherId = 0, teamId = 0, gameId = 0, film = "", server: Server, base = "";
const stand = { filmed: "stand", outline: [[0.1, 0.4], [0.9, 0.4], [1, 0.95], [0, 0.95]] };

async function call(path: string, body?: unknown, key?: string) {
  const res = await fetch(`${base}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: text.startsWith("{") ? JSON.parse(text) : null };
}
const step = (name: string, runToken: string, body: object = {}) => call(`/film-zoom/${gameId}/${name}`, { runToken, ...body }, KEY);
const row = async () => (await db.select().from(gameFilmZoomsTable).where(eq(gameFilmZoomsTable.gameId, gameId)))[0];

beforeAll(async () => {
  vi.stubEnv("FILM_ZOOM_WORKER_KEY", KEY);
  await applyFilmZoomSchema();
  await applyFilmZoomSchema(); // safe on every start
  for (const n of [1, 2]) {
    const [u] = await db.insert(usersTable).values({ clerkUserId: `zoom-${randomUUID()}`, email: `zoom-${n}-${randomUUID()}@test.invalid` } as never).returning();
    if (n === 1) ownerId = u.id; else otherId = u.id;
  }
  teamId = (await db.insert(teamsTable).values({ name: "Zoom Test", ownerId } as never).returning())[0].id;
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { info() {}, warn() {}, error() {} }; next(); });
  const router = express.Router();
  registerFilmZoomRoutes(router);
  app.use(router);
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { server?.close(); vi.unstubAllEnvs(); });

beforeEach(async () => {
  vi.stubEnv("FILM_ZOOM_WORKER_KEY", KEY);
  await db.execute(sql`DELETE FROM game_film_zooms`);
  wakeFilmZoomQueue(); // as after a restart
  files.clear();
  film = `/objects/uploads/${ownerId}/film-${randomUUID()}`;
  files.set(film, { size: 1000, contentType: "video/webm" });
  gameId = (await db.insert(gamesTable).values({
    teamId, ownerId, opponent: "Test Rival", date: "2026-11-01", result: "W", teamScore: 1, opponentScore: 0, videoObjectPath: film,
  }).returning())[0].id;
  who.user = { id: ownerId }; who.pro = true;
});

describe("zoomed copies", () => {
  it("does nothing at all until the worker key is set", async () => {
    vi.stubEnv("FILM_ZOOM_WORKER_KEY", "");
    expect((await call(`/games/${gameId}/film-zoom`)).status).toBe(404);
    expect((await call("/film-zoom/claim", {}, "")).status).toBe(404);
    vi.stubEnv("FILM_ZOOM_WORKER_KEY", "short");
    expect((await call("/film-zoom/claim", {}, "short")).status).toBe(404);
  });

  it("goes from asked to watchable, and leaves the wide recording alone", async () => {
    expect((await call(`/games/${gameId}/film-zoom`)).body.status).toBe("none");
    expect((await call(`/games/${gameId}/film-zoom`, stand)).body).toMatchObject({ status: "queued", url: null });
    expect((await call(`/games/${gameId}/film-zoom`, stand)).status).toBe(409);
    const job = (await call("/film-zoom/claim", {}, KEY)).body;
    expect(job).toMatchObject({ gameId, settings: stand, filmUrl: `https://storage.test${film}?signed` });
    expect((await call("/film-zoom/claim", {}, KEY)).status).toBe(204);
    expect((await step("progress", job.runToken, { progress: 0.4 })).status).toBe(200);
    expect((await call(`/games/${gameId}/film-zoom`)).body).toMatchObject({ status: "processing", progress: 0.4 });
    expect((await step("done", job.runToken)).status).toBe(409); // nothing uploaded yet
    const { uploadUrl } = (await step("upload", job.runToken)).body;
    const saved = uploadUrl.replace("https://storage.test", "");
    expect(saved).toMatch(new RegExp(`^/objects/uploads/${ownerId}/`));
    expect((await step("done", job.runToken)).status).toBe(409); // still empty
    files.set(saved, { size: 500 });
    expect((await step("done", job.runToken, { note: "The phone moved." })).status).toBe(200);
    expect((await call(`/games/${gameId}/film-zoom`)).body).toMatchObject({ status: "ready", note: "The phone moved.", url: `https://storage.test${saved}?signed` });
    expect(files.get(saved)!.contentType).toBe("video/mp4");
    expect(files.has(film)).toBe(true);
    const [game] = await db.select().from(gamesTable).where(eq(gamesTable.id, gameId));
    expect(game.videoObjectPath).toBe(film);
    // Making it again replaces only the zoomed copy.
    expect((await call(`/games/${gameId}/film-zoom`, { filmed: "hand", teams: ["blue", "white"] })).body.status).toBe("queued");
    expect(files.has(saved)).toBe(false);
    expect(files.has(film)).toBe(true);
  });

  it("keeps each family's film to themselves", async () => {
    await call(`/games/${gameId}/film-zoom`, stand);
    who.user = { id: otherId };
    expect((await call(`/games/${gameId}/film-zoom`)).status).toBe(404);
    expect((await call(`/games/${gameId}/film-zoom`, stand)).status).toBe(404);
    who.user = null;
    expect((await call(`/games/${gameId}/film-zoom`)).status).toBe(401);
    expect((await call("/film-zoom/claim", {})).status).toBe(401);
    expect((await call("/film-zoom/claim", {}, `${KEY}x`)).status).toBe(401);
    who.user = { id: ownerId }; who.pro = false;
    expect((await call(`/games/${gameId}/film-zoom`, stand)).status).toBe(403);
  });

  it("gives a job out again when its worker goes quiet, then stops after three tries", async () => {
    await call(`/games/${gameId}/film-zoom`, stand);
    const tokens: string[] = [];
    for (let i = 0; i < 3; i++) {
      tokens.push((await claimFilmZoom())!.runToken);
      await db.execute(sql`UPDATE game_film_zooms SET lease_expires_at = NOW() - INTERVAL '1 minute'`);
    }
    expect(new Set(tokens).size).toBe(3);
    expect((await step("progress", tokens[0])).status).toBe(409); // the first worker woke up again
    expect(await claimFilmZoom()).toBeNull();
    expect((await row()).status).toBe("failed");
    expect((await call(`/games/${gameId}/film-zoom`, stand)).body.status).toBe("queued"); // the parent can try again
  });

  it("lets the database rest while the worker waits, and still hands out new work at once", async () => {
    const asked = vi.spyOn(db, "execute");
    vi.useFakeTimers({ toFake: ["Date"] });
    const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);
    try {
      expect(await claimFilmZoom()).toBeNull();
      asked.mockClear();
      for (let i = 0; i < 55; i++) { later(1); expect(await claimFilmZoom()).toBeNull(); }
      expect(asked).not.toHaveBeenCalled();
      later(6); // the hourly back-up look
      expect(await claimFilmZoom()).toBeNull();
      expect(asked).toHaveBeenCalled();

      await call(`/games/${gameId}/film-zoom`, stand);
      expect(await claimFilmZoom()).toMatchObject({ gameId });
      // The worker restarts while its job is still held: it looks again when the hold ends, not an hour later.
      expect(await claimFilmZoom()).toBeNull();
      await db.execute(sql`UPDATE game_film_zooms SET lease_expires_at = NOW() - INTERVAL '1 minute'`);
      asked.mockClear();
      later(5);
      expect(await claimFilmZoom()).toBeNull();
      expect(asked).not.toHaveBeenCalled();
      later(6);
      const again = (await claimFilmZoom())!;
      expect(again).toMatchObject({ gameId });
      // A passing problem puts the job back, and the next ask gets it.
      await step("failed", again.runToken, { error: "Connection lost." });
      expect(await claimFilmZoom()).toMatchObject({ gameId });
    } finally {
      vi.useRealTimers();
      asked.mockRestore();
    }
  });

  it("retries a passing problem and gives the reason for a lasting one", async () => {
    await call(`/games/${gameId}/film-zoom`, stand);
    let job = (await claimFilmZoom())!;
    await step("failed", job.runToken, { error: "Connection lost." });
    expect((await row()).status).toBe("queued");
    job = (await claimFilmZoom())!;
    const { uploadUrl } = (await step("upload", job.runToken)).body;
    await step("failed", job.runToken, { error: "No players were found.", final: true });
    expect((await call(`/games/${gameId}/film-zoom`)).body).toMatchObject({ status: "failed", error: "No players were found." });
    expect(files.has(uploadUrl.replace("https://storage.test", ""))).toBe(false);
  });

  it("stops when the recording is replaced, and never shows the old copy with the new film", async () => {
    await call(`/games/${gameId}/film-zoom`, stand);
    const job = (await claimFilmZoom())!;
    await db.update(gamesTable).set({ videoObjectPath: `${film}-new` }).where(eq(gamesTable.id, gameId));
    expect((await step("progress", job.runToken)).status).toBe(409);
    expect((await call(`/games/${gameId}/film-zoom`)).body.status).toBe("none");
  });

  it("deletes the copy with the game", async () => {
    const saved = `/objects/uploads/${ownerId}/zoomed`;
    files.set(saved, { size: 5 });
    await db.insert(gameFilmZoomsTable).values({ gameId, ownerId, sourceObjectPath: film, settings: { filmed: "hand", teams: [] }, status: "ready", objectPath: saved });
    const remove = await captureFilmZoomForDeletion(gameId, ownerId);
    await db.delete(gamesTable).where(eq(gamesTable.id, gameId));
    await remove();
    expect(files.has(saved)).toBe(false);
    expect(files.has(film)).toBe(true);
    expect(await row()).toBeUndefined();
  });
});

describe("what a parent can pick", () => {
  it.each([
    [{}, "stand or held"], [{ filmed: "stand" }, "three corners"], [{ filmed: "stand", outline: [[0, 0], [1, 1]] }, "three corners"],
    [{ filmed: "stand", outline: [[0, 0], [2, 0], [1, 1]] }, "three corners"], [{ filmed: "stand", outline: [[0.5, 0.5], [0.6, 0.5], [0.55, 0.6]] }, "too small"],
    [{ filmed: "hand", teams: ["blue", "blue"] }, "two jersey"], [{ filmed: "hand", teams: ["plaid"] }, "two jersey"], [{ filmed: "hand", teams: ["red", "blue", "white"] }, "two jersey"],
  ])("turns down %j", (body, reason) => { expect(parseFilmZoomSettings(body)).toContain(reason); });
  it("accepts no colors, meaning pick them for me", () => { expect(parseFilmZoomSettings({ filmed: "hand" })).toEqual({ filmed: "hand", teams: [] }); });
});
