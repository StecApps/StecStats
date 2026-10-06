import { beforeAll, afterAll, beforeEach, describe, it, expect, vi } from "vitest";
import express from "express";
import { Readable } from "node:stream";
import { execFileSync } from "node:child_process";
import type { Server } from "node:http";
import { PgDialect } from "drizzle-orm/pg-core";

const state = vi.hoisted(() => ({
  game: { id: 44, ownerId: 7, teamId: 5, videoObjectPath: "/objects/uploads/7/original",
    filmShareToken: null as string | null, shareToken: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
    opponent: "Test opponents", date: "2026-10-04", result: "W", teamScore: 4, opponentScore: 2 },
  active: true, pro: true, contentType: "video/webm",
  generation: "1", lastSignedPath: null as string | null,
  branded: null as any,
  brandedBytes: null as Buffer | null,
}));
vi.mock("../lib/brandedFilmExports", () => ({
  readBrandedFilm: async () => state.branded,
  queueBrandedFilm: vi.fn(async (_id, _owner, source, generation) => {
    if (state.branded?.status === "ready") return;
    state.branded = { status: "queued", sourceObjectPath: source, sourceGeneration: generation, progressSeconds: 0, error: null };
  }),
}));
vi.mock("../middlewares/requireAuth", () => ({ requireAuth: (req: any, res: any, next: any) => {
  const id = Number(req.headers["x-test-owner"]);
  if (!id) return res.sendStatus(401);
  req.appUser = { id }; next();
} }));
vi.mock("../lib/entitlements", () => ({
  getEntitlementsForUser: async () => state.pro,
  isPro: (value: boolean) => value,
}));
vi.mock("../lib/objectStorage", () => ({
  ObjectStorageService: class {
    async getObjectEntityFile(objectPath: string) { return {
      getMetadata: async () => [{
        contentType: objectPath.endsWith("/branded") ? "video/mp4" : state.contentType,
        size: String(objectPath.endsWith("/branded") && state.brandedBytes ? state.brandedBytes.length : 8), generation: state.generation,
      }],
      createReadStream: ({ start, end }: any) => Readable.from((objectPath.endsWith("/branded") ? state.brandedBytes ?? Buffer.from("BRANDEDD") : Buffer.from("abcdefgh")).subarray(start, end + 1)),
    }; }
    async getObjectEntitySignedURL(objectPath: string) {
      state.lastSignedPath = objectPath;
      return `https://example.test/${objectPath.split("/").at(-1)}`;
    }
  },
}));
vi.mock("@workspace/db", async () => {
  const actual = await vi.importActual<any>("@workspace/db");
  function matches(where: any) {
    const compiled = new PgDialect().sqlToQuery(where);
    if (compiled.sql.includes("film_share_token") && !compiled.sql.includes('"owner_id"')) {
      return state.game.filmShareToken != null && compiled.params.includes(state.game.filmShareToken);
    }
    return compiled.params.includes(state.game.id) && compiled.params.includes(state.game.ownerId);
  }
  return { ...actual, db: {
    query: {
      gamesTable: { findFirst: async ({ where }: any) => matches(where) ? { ...state.game } : undefined },
      usersTable: { findFirst: async () => state.active ? { id: 7, deletionStatus: "active" } : { id: 7, deletionStatus: "deleting" } },
      teamsTable: { findFirst: async () => ({ name: "Test team" }) },
    },
    update: () => ({ set: (values: any) => ({ where: (where: any) => {
      const result = matches(where);
      if (result) Object.assign(state.game, values);
      const promise = Promise.resolve();
      return Object.assign(promise, { returning: async () => result ? [{ id: 44 }] : [] });
    } }) }),
  } };
});
import { registerFilmRoutes } from "./film";
let server: Server;
let base: string;
const mint = vi.fn(() => "/api/games/44/stream/video?t=fixture&proxy=1");
beforeAll(async () => {
  const app = express();
  app.use((req: any, _res, next) => { req.log = { warn: vi.fn() }; next(); });
  registerFilmRoutes(app, (_req, _res, next) => next(), mint);
  await new Promise<void>(resolve => { server = app.listen(0, "127.0.0.1", () => resolve()); });
  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });
beforeEach(() => { state.game.filmShareToken = null; state.active = true; state.pro = true; state.generation = "1"; state.lastSignedPath = null; state.branded = null; state.brandedBytes = null; mint.mockClear(); });
const owned = { headers: { "x-test-owner": "7" } };
describe("full-film capabilities", () => {
  it("advertises HLS and serves its initialization successfully for a ready legacy movie", async () => {
    state.brandedBytes = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=black:s=320x180:r=30",
      "-t", "2.3", "-c:v", "libx264", "-preset", "ultrafast", "-threads", "1", "-level:v", "6.2",
      "-g", "60", "-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", "pipe:1"]);
    state.generation = "hls-fixture";
    state.game.filmShareToken = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
    state.branded = { status: "ready", sourceObjectPath: state.game.videoObjectPath,
      sourceGeneration: state.generation, objectPath: "/objects/uploads/7/branded" };
    const root = `${base}/games/public/${state.game.filmShareToken}`;
    const metadata = await (await fetch(root + "/film")).json() as { hlsUrl?: string };
    expect(metadata.hlsUrl).toBe(`/api/games/public/${state.game.filmShareToken}/film-hls.m3u8`);
    const manifest = await fetch(root + "/film-hls.m3u8");
    expect(manifest.status).toBe(200);
    expect(await manifest.text()).toContain('#EXT-X-MAP:URI="film-init.mp4"');
    const response = await fetch(root + "/film-init.mp4");
    expect(response.status).toBe(200);
    const init = Buffer.from(await response.arrayBuffer());
    expect(init[init.indexOf(Buffer.from("avcC")) + 7]).toBe(42);
  });
  it("requires ownership and Pro for branded preparation and status", async () => {
    for (const method of ["GET", "POST"]) {
      expect((await fetch(`${base}/games/44/branded-film`, { method })).status).toBe(401);
      expect((await fetch(`${base}/games/44/branded-film`, { method, headers: { "x-test-owner": "8" } })).status).toBe(404);
      state.pro = false;
      expect((await fetch(`${base}/games/44/branded-film`, { method, ...owned })).status).toBe(403);
      state.pro = true;
    }
  });
  it("queues an optional branded copy while leaving the original downloadable", async () => {
    expect(await (await fetch(`${base}/games/44/branded-film`, owned)).json()).toMatchObject({ status: "not_started" });
    expect(await (await fetch(`${base}/games/44/branded-film`, { ...owned, method: "POST" })).json()).toMatchObject({ status: "queued" });
    expect((await fetch(`${base}/games/44/film-download`, owned)).status).toBe(200);
    expect(mint).toHaveBeenLastCalledWith({ id: 44, ownerId: 7, videoObjectPath: "/objects/uploads/7/original" });
  });
  it("downloads only a completed copy of the current source, not stale branding", async () => {
    state.branded = { status: "ready", sourceObjectPath: state.game.videoObjectPath, sourceGeneration: "1", objectPath: "/objects/uploads/7/branded", progressSeconds: 12 };
    expect(await (await fetch(`${base}/games/44/branded-film`, owned)).json()).toMatchObject({ status: "ready", fileName: "StecStats-branded-full-game-44.mp4" });
    expect(mint).toHaveBeenLastCalledWith({ id: 44, ownerId: 7, videoObjectPath: "/objects/uploads/7/branded" });
    state.branded.sourceGeneration = "old";
    mint.mockClear();
    expect(await (await fetch(`${base}/games/44/branded-film`, owned)).json()).toMatchObject({ status: "not_started" });
    expect(mint).not.toHaveBeenCalled();
  });
  it("uses the same opt-in share boundary for branded downloads and revocation", async () => {
    state.game.filmShareToken = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
    state.branded = { status: "ready", sourceObjectPath: state.game.videoObjectPath, sourceGeneration: "1", objectPath: "/objects/uploads/7/branded", progressSeconds: 12 };
    const metadata = await (await fetch(`${base}/games/public/${state.game.filmShareToken}/film`)).json();
    expect(metadata).toMatchObject({ brandedAvailable: true, videoUrl: `/api/games/public/${state.game.filmShareToken}/film-file` });
    expect(state.lastSignedPath).toBeNull();
    const url = `${base}/games/public/${state.game.filmShareToken}/film-file`;
    expect(await (await fetch(url)).text()).toBe("BRANDEDD");
    const brandedUrl = `${base}/games/public/${state.game.filmShareToken}/film-branded-file`;
    expect(await (await fetch(brandedUrl)).text()).toBe("BRANDEDD");
    state.active = false;
    expect((await fetch(brandedUrl)).status).toBe(404);
    state.active = true;
    await fetch(`${base}/games/44/film-share`, { ...owned, method: "DELETE" });
    expect((await fetch(brandedUrl)).status).toBe(404);
  });
  it("rejects unsigned downloads and other owners", async () => {
    expect((await fetch(`${base}/games/44/film-download`)).status).toBe(401);
    expect((await fetch(`${base}/games/44/film-download`, { headers: { "x-test-owner": "8" } })).status).toBe(404);
    expect(mint).not.toHaveBeenCalled();
  });
  it("uses the complete original and preserves its real file extension", async () => {
    const res = await fetch(`${base}/games/44/film-download`, owned);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ objectPath: state.game.videoObjectPath, fileName: "StecStats-full-game-44.webm", url: expect.stringContaining("proxy=1") });
    expect(mint).toHaveBeenCalledWith({ id: 44, ownerId: 7, videoObjectPath: state.game.videoObjectPath });
  });
  it("gates download and link creation on Pro", async () => {
    state.pro = false;
    expect((await fetch(`${base}/games/44/film-download`, owned)).status).toBe(403);
    expect((await fetch(`${base}/games/44/film-share`, { ...owned, method: "POST" })).status).toBe(403);
  });
  it("does not grant full film to box-score share tokens", async () => {
    expect((await fetch(`${base}/games/public/${state.game.shareToken}/film`)).status).toBe(404);
    expect((await fetch(`${base}/games/public/${state.game.shareToken}/film-file`)).status).toBe(404);
  });
  it("issues a stable, separate public link and permits revocation", async () => {
    state.branded = { status: "ready", sourceObjectPath: state.game.videoObjectPath, sourceGeneration: "1", objectPath: "/objects/uploads/7/branded", progressSeconds: 12 };
    const first = await (await fetch(`${base}/games/44/film-share`, { ...owned, method: "POST" })).json() as { shareToken: string };
    const second = await (await fetch(`${base}/games/44/film-share`, { ...owned, method: "POST" })).json() as { shareToken: string };
    expect(first.shareToken).toEqual(second.shareToken);
    expect(first.shareToken).not.toBe(state.game.shareToken);
    expect((await fetch(`${base}/games/public/${first.shareToken}/film`)).status).toBe(200);
    expect((await fetch(`${base}/games/44/film-share`, { ...owned, method: "DELETE" })).status).toBe(204);
    expect((await fetch(`${base}/games/public/${first.shareToken}/film`)).status).toBe(404);
  });
  it("refuses to share the unbranded master or a branded copy of an older source", async () => {
    const first = await fetch(`${base}/games/44/film-share`, { ...owned, method: "POST" });
    expect(first.status).toBe(409);
    expect(state.game.filmShareToken).toBeNull();
    state.branded = { status: "ready", sourceObjectPath: state.game.videoObjectPath, sourceGeneration: "old", objectPath: "/objects/uploads/7/stale-branded", progressSeconds: 12 };
    const stale = await fetch(`${base}/games/44/film-share`, { ...owned, method: "POST" });
    expect(stale.status).toBe(409);
    expect(state.game.filmShareToken).toBeNull();
    expect((await fetch(`${base}/games/public/${state.game.shareToken}/film-file`)).status).toBe(404);
  });
  it("never falls back to the original on an existing share link when branding is unavailable or stale", async () => {
    state.game.filmShareToken = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
    for (const status of [null, "queued", "processing", "failed"]) {
      state.branded = status ? { status, sourceObjectPath: state.game.videoObjectPath, objectPath: null } : null;
      for (const suffix of ["film", "film-file", "film-branded-file"]) {
        expect((await fetch(`${base}/games/public/${state.game.filmShareToken}/${suffix}`)).status).toBe(404);
      }
    }
    state.branded = { status: "ready", sourceObjectPath: state.game.videoObjectPath, sourceGeneration: "1", objectPath: "/objects/uploads/7/branded" };
    state.generation = "2";
    for (const suffix of ["film", "film-file", "film-branded-file", "film-hls.m3u8", "film-stream.mp4", "film-init.mp4"]) {
      expect((await fetch(`${base}/games/public/${state.game.filmShareToken}/${suffix}`)).status).toBe(404);
    }
    expect(state.lastSignedPath).toBeNull();
    expect((await fetch(`${base}/games/44/film-download`, owned)).status).toBe(200);
    expect(mint).toHaveBeenLastCalledWith({ id: 44, ownerId: 7, videoObjectPath: state.game.videoObjectPath });
  });
  it("blocks sharing/revocation by a different owner", async () => {
    for (const method of ["POST", "DELETE"]) {
      expect((await fetch(`${base}/games/44/film-share`, { method, headers: { "x-test-owner": "8" } })).status).toBe(404);
    }
    expect(state.game.filmShareToken).toBeNull();
  });
  it("blocks metadata and bytes after account deletion begins", async () => {
    state.game.filmShareToken = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
    state.active = false;
    for (const suffix of ["film", "film-file", "film-hls.m3u8", "film-stream.mp4", "film-init.mp4"]) expect((await fetch(`${base}/games/public/${state.game.filmShareToken}/${suffix}`)).status).toBe(404);
  });
  it("serves bounded/suffix ranges and rejects malformed ranges", async () => {
    state.game.filmShareToken = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
    state.branded = { status: "ready", sourceObjectPath: state.game.videoObjectPath, sourceGeneration: "1", objectPath: "/objects/uploads/7/branded", progressSeconds: 12 };
    const url = `${base}/games/public/${state.game.filmShareToken}/film-file`;
    const partial = await fetch(url, { headers: { Range: "bytes=2-4" } });
    expect(partial.status).toBe(206); expect(partial.headers.get("content-range")).toBe("bytes 2-4/8"); expect(await partial.text()).toBe("AND");
    const suffix = await fetch(url, { headers: { Range: "bytes=-3" } });
    expect(await suffix.text()).toBe("EDD");
    for (const range of ["bytes=-0", "bytes=-", "bytes=8-", "bytes=4-2", "bytes=0-1,3-4"]) expect((await fetch(url, { headers: { Range: range } })).status).toBe(416);
    const head = await fetch(url + "?download=1", { method: "HEAD" });
    expect(head.headers.get("content-disposition")).toBe('attachment; filename="StecStats-branded-full-game-44.mp4"');
    expect(await head.text()).toBe("");
  });
  it("serves the HLS byte alias as branded-only MP4 and refuses invalid streaming indexes", async () => {
    state.game.filmShareToken = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
    state.branded = { status: "ready", sourceObjectPath: state.game.videoObjectPath, sourceGeneration: "1", objectPath: "/objects/uploads/7/branded" };
    const root = `${base}/games/public/${state.game.filmShareToken}`;
    const segment = await fetch(root + "/film-stream.mp4", { headers: { Range: "bytes=0-7" } });
    expect(segment.status).toBe(206);
    expect(segment.headers.get("content-disposition")).toBeNull();
    expect(await segment.text()).toBe("BRANDEDD");
    expect((await fetch(root + "/film-hls.m3u8")).status).toBe(503);
    await fetch(`${base}/games/44/film-share`, { ...owned, method: "DELETE" });
    expect((await fetch(root + "/film-stream.mp4")).status).toBe(404);
    expect((await fetch(root + "/film-hls.m3u8")).status).toBe(404);
  });
});