import { execFileSync, spawnSync } from "node:child_process";
import { createReadStream, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildFilmIndex } from "../filmIndex";

const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
let dir = "", plain = "", indexed = "";
const index = (file: string, durationMs = 60_000) => {
  const data = readFileSync(file);
  return buildFilmIndex(data.length, durationMs, async (start, end) => data.subarray(start, end + 1));
};

/** Requests a player needs to show the picture at `seconds`, and the picture. */
async function seek(file: string, seconds: number) {
  let requests = 0;
  const server: Server = createServer((req, res) => {
    requests++;
    const size = statSync(file).size;
    const [, a, b] = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "bytes=0-")!;
    const end = b ? Number(b) : size - 1;
    res.writeHead(206, { "accept-ranges": "bytes", "content-range": `bytes ${a}-${end}/${size}`, "content-length": end - Number(a) + 1 });
    createReadStream(file, { start: Number(a), end }).on("error", () => {}).pipe(res);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { spawn } = await import("node:child_process");
  const child = spawn("ffmpeg", ["-v", "error", "-ss", String(seconds), "-i", `http://127.0.0.1:${(server.address() as AddressInfo).port}/f.mp4`, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"]);
  const out: Buffer[] = [];
  child.stdout.on("data", (c: Buffer) => out.push(c));
  await new Promise((done) => child.on("close", done));
  server.closeAllConnections();
  server.close();
  return { requests, picture: Buffer.concat(out) };
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "index-"));
  plain = path.join(dir, "plain.mp4");
  indexed = path.join(dir, "indexed.mp4");
  // Noise, so every fragment is far bigger than a player reads ahead.
  const made = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=60,noise=alls=60:allf=t", "-f", "lavfi", "-i", "sine=440:d=60",
    "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "12M", "-g", "30", "-c:a", "aac", "-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", "pipe:1"], { maxBuffer: 1024 ** 3 });
  writeFileSync(plain, made.stdout);
  const { head, tail } = (await index(plain))!;
  writeFileSync(indexed, Buffer.concat([head, readFileSync(plain), tail]));
}, 60_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("an index for joined films", () => {
  it("shows the same picture at any moment with a handful of requests", async () => {
    for (const at of [0, 31.5, 58]) {
      const [before, after] = [await seek(plain, at), await seek(indexed, at)];
      expect(after.picture.length).toBe(640 * 360);
      expect(after.picture.equals(before.picture)).toBe(true);
      expect(after.requests).toBeLessThan(10);
      expect(before.requests).toBeGreaterThan(50);
    }
  }, 60_000);

  it("keeps every frame and sound, and the length", () => {
    const packets = (file: string) => ffmpeg("-i", file, "-map", "0", "-c", "copy", "-f", "framemd5", "pipe:1").toString();
    expect(packets(indexed)).toBe(packets(plain));
    const seconds = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", indexed]));
    expect(Math.abs(seconds - 60)).toBeLessThan(0.1);
  });

  it("points the old table at the fragments' new places", async () => {
    const seconds = execFileSync("ffprobe", ["-v", "error", "-use_mfra_for", "pts", "-show_entries", "format=duration", "-of", "csv=p=0", indexed]);
    expect(Math.abs(Number(seconds) - 60)).toBeLessThan(0.1);
  });

  it("leaves everything else alone", async () => {
    expect(await index(indexed)).toBeNull(); // the next server start changes nothing
    const ordinary = path.join(dir, "ordinary.mp4"), webm = path.join(dir, "film.webm"), cut = path.join(dir, "cut.mp4");
    ffmpeg("-i", plain, "-t", "2", "-c", "copy", "-movflags", "+faststart", ordinary);
    ffmpeg("-i", plain, "-t", "1", "-c:v", "libvpx", "-deadline", "realtime", "-an", webm);
    writeFileSync(cut, readFileSync(plain).subarray(0, 9_000_000));
    for (const file of [ordinary, webm, cut]) expect(await index(file)).toBeNull();
  }, 60_000);
});
