import { execFileSync, spawnSync } from "node:child_process";
import { createReadStream, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildFilmIndex, hasMp4Index } from "../filmIndex";
import { renderGameSegments } from "../highlightGenerator";

let dir = "";
const names = new Map([[1, "Jordan Lee"]]);
const plays = [30_000, 100_000].map((videoTimestampMs) => ({ videoTimestampMs, playerId: 1, statField: "twoMade" }));

/** Cuts the clips as production does, over HTTP, and counts what was read. */
async function cut(film: string) {
  let bytes = 0;
  const size = statSync(film).size;
  const server = createServer((req, res) => {
    const [, a, b] = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "bytes=0-")!;
    const end = b ? Math.min(Number(b), size - 1) : size - 1;
    res.writeHead(206, { "accept-ranges": "bytes", "content-range": `bytes ${a}-${end}/${size}`, "content-length": end - Number(a) + 1 });
    const stream = createReadStream(film, { start: Number(a), end });
    res.on("close", () => stream.destroy());
    stream.on("data", (c) => { bytes += c.length; }).pipe(res);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const out = path.join(dir, `out-${path.basename(film)}`);
  mkdirSync(out);
  try {
    const { segPaths, hasAudio } = await renderGameSegments(`http://127.0.0.1:${(server.address() as AddressInfo).port}/f`, out, "g", plays, names, 0, undefined, undefined, 120_000,
      undefined, undefined, undefined, path.resolve(import.meta.dirname, "../../../assets/watermark.png"));
    const clips = segPaths.map((p) => {
      const seconds = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", p]));
      // The film turns from red to blue two seconds before each play, so the change shows whether a clip is cut at the right moment.
      const rgb = execFileSync("ffmpeg", ["-v", "error", "-i", p, "-vf", "crop=iw/4:ih/4:iw/2:ih/4,scale=1:1", "-r", "30", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
      const frame = Array.from({ length: rgb.length / 3 }, (_, n) => rgb[n * 3 + 2] > rgb[n * 3]).indexOf(true);
      return { seconds: Math.round(seconds), turnsBlueAt: Math.round(frame / 3) / 10 };
    });
    return { bytes, size, clips, hasAudio };
  } finally { server.closeAllConnections(); server.close(); }
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "reel-index-"));
  const made = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=red:s=320x180:r=30:d=120,drawbox=c=blue:t=fill:enable='between(t,28,60)+gte(t,98)',noise=alls=40:allf=t",
    "-f", "lavfi", "-i", "sine=440:d=120", "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "8M", "-g", "75", "-c:a", "aac",
    "-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", "pipe:1"], { maxBuffer: 1024 ** 3 }).stdout;
  const { head, tail } = (await buildFilmIndex(made.length, 120_000, async (a, b) => made.subarray(a, b + 1)))!;
  writeFileSync(path.join(dir, "plain.mp4"), made);
  writeFileSync(path.join(dir, "indexed.mp4"), Buffer.concat([head, made, tail]));
  execFileSync("ffmpeg", ["-v", "error", "-i", path.join(dir, "plain.mp4"), "-c", "copy", "-movflags", "+faststart", path.join(dir, "ordinary.mp4")]);
}, 60_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("clips from a long film in storage", () => {
  it("are the same from an indexed film, reading only what they need", async () => {
    const plain = await cut(path.join(dir, "plain.mp4"));
    const indexed = await cut(path.join(dir, "indexed.mp4"));
    const ordinary = await cut(path.join(dir, "ordinary.mp4"));
    expect(plain.clips).toEqual([{ seconds: 11, turnsBlueAt: 7 }, { seconds: 11, turnsBlueAt: 7 }]);
    for (const film of [indexed, ordinary]) {
      expect(film.clips).toEqual(plain.clips);
      expect(film.hasAudio).toBe(true);
    }
    expect(plain.bytes).toBeGreaterThan(plain.size * 0.8);
    expect(indexed.bytes).toBeLessThan(indexed.size * 0.8);
  }, 120_000);

  it("only counts on an index that is there", () => {
    const start = (name: string) => readFileSync(path.join(dir, name)).subarray(0, 65_536);
    expect([start("plain.mp4"), start("indexed.mp4"), start("ordinary.mp4"), Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0])].map(hasMp4Index)).toEqual([false, true, true, false]);
  });
});
