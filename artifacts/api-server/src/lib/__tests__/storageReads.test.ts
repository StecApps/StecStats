import { Storage } from "@google-cloud/storage";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveReadsTheirOwnConnection, readStored } from "../storageReads";

// The real storage library against a stand-in for the storage service.
const film = Buffer.alloc(24 * 1024 * 1024, 0).map((_, i) => (i * 31 + (i >> 12)) & 255) as Buffer;
let misbehave: ((n: number, req: http.IncomingMessage, res: http.ServerResponse) => boolean) | null = null;
let seen: string[] = [];
let live = 0;
const service = http.createServer((req, res) => {
  seen.push(String(req.headers.range));
  live++;
  res.on("close", () => { live--; });
  if (misbehave?.(seen.length, req, res)) return;
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
  const a = m ? Number(m[1]) : 0;
  const b = m?.[2] ? Math.min(Number(m[2]), film.length - 1) : film.length - 1;
  res.writeHead(m ? 206 : 200, { "content-length": b - a + 1, "x-goog-generation": "7" });
  res.end(film.subarray(a, b + 1));
});
let storage: Storage;
const file = () => storage.bucket("b").file("a/film");
const quick = { quietMs: 300, retryMs: 5 };
const all = async (s: AsyncIterable<unknown>) => { const out: Buffer[] = []; for await (const c of s) out.push(c as Buffer); return Buffer.concat(out); };

beforeAll(async () => {
  await new Promise<void>((done) => service.listen(0, "127.0.0.1", done));
  storage = new Storage({ apiEndpoint: `http://127.0.0.1:${(service.address() as AddressInfo).port}`, projectId: "p" });
  vi.spyOn(storage.authClient, "getRequestHeaders").mockResolvedValue({ Authorization: "Bearer test" } as never);
  giveReadsTheirOwnConnection();
});
afterAll(() => { service.closeAllConnections(); service.close(); vi.restoreAllMocks(); });
beforeEach(() => { misbehave = null; seen = []; });

describe("reading stored files", () => {
  it("gives the bytes that were asked for", async () => {
    expect((await all(file().createReadStream())).equals(film)).toBe(true);
    expect((await all(file().createReadStream({ start: 1000, end: 1999 }))).equals(film.subarray(1000, 2000))).toBe(true);
    expect((await all(file().createReadStream({ start: film.length - 10 }))).equals(film.subarray(-10))).toBe(true);
    expect((await all(file().createReadStream({ start: film.length - 10, end: film.length + 500 }))).equals(film.subarray(-10))).toBe(true);
    expect((await file().download())[0].equals(film)).toBe(true);
  });

  it("keeps other reads going when one is closed early", async () => {
    const other = file().createReadStream({ start: 0 });
    const got: Buffer[] = [];
    for await (const chunk of other) {
      got.push(chunk as Buffer);
      if (got.length % 20 !== 1) continue;
      const closedEarly = file().createReadStream({ start: 500 });
      await new Promise((done) => closedEarly.once("data", done));
      closedEarly.destroy();
    }
    expect(Buffer.concat(got).equals(film)).toBe(true);
    await vi.waitFor(() => expect(live).toBe(0)); // and leaves no connection open
  });

  it("goes on where it was when storage cuts it off or goes quiet", async () => {
    misbehave = (n, req, res) => {
      if (n > 2) return false;
      const a = Number(/bytes=(\d+)/.exec(req.headers.range ?? "bytes=0")![1]);
      res.writeHead(206, { "content-length": film.length - a, "x-goog-generation": "7" });
      res.write(film.subarray(a, a + 3_000_000), () => { if (n === 1) res.destroy(); });
      return true;
    };
    expect((await all(readStored(file(), { start: 0 }, quick))).equals(film)).toBe(true);
    expect(seen).toHaveLength(3);
    expect(seen[2]).toBe(`bytes=6000000-${film.length - 1}`);
  });

  it("does not cut off a slow reader", async () => {
    const stream = readStored(file(), {}, { quietMs: 100, retryMs: 5 });
    const got: Buffer[] = [];
    for await (const c of stream) { got.push(c as Buffer); if (got.length === 3) await new Promise((done) => setTimeout(done, 400)); }
    expect(Buffer.concat(got).equals(film)).toBe(true);
    expect(seen).toHaveLength(1);
  });

  it("fails out loud when storage stays away or the file isn't there", async () => {
    misbehave = (_n, _req, res) => { res.writeHead(503).end(); return true; };
    await expect(all(readStored(file(), {}, quick))).rejects.toMatchObject({ code: 503 });
    expect(seen).toHaveLength(5);
    seen = [];
    misbehave = () => true; // never answers
    await expect(all(readStored(file(), {}, { quietMs: 40, retryMs: 5 }))).rejects.toThrow("did not answer");
    seen = [];
    misbehave = (_n, _req, res) => { res.writeHead(404).end(); return true; };
    await expect(all(readStored(file(), {}, quick))).rejects.toMatchObject({ code: 404 });
    expect(seen).toHaveLength(1);
    service.closeAllConnections();
  });
});
