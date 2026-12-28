import { execFileSync } from "node:child_process";
import { createReadStream, createWriteStream, mkdtempSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { joinedPictureSize, joinFilms } from "../gameFilmJoin";
import { scanVideoPackets } from "../videoPacketScan";

const dir = mkdtempSync(path.join(os.tmpdir(), "film-join-"));
const file = (name: string) => path.join(dir, name);
const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
let server: http.Server;
let dropNext = 0;
let resumed = 0;

beforeAll(async () => {
  // Half one: a browser recording (WebM, no length in the file, with sound), solid red.
  ffmpeg("-f", "lavfi", "-i", "color=red:s=640x360:r=30:d=6", "-f", "lavfi", "-i", "sine=440:d=6",
    "-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8", "-c:a", "libopus", "-live", "1", file("one.webm"));
  // Half two: a phone recording (MP4, taller, no sound), solid blue.
  ffmpeg("-f", "lavfi", "-i", "color=blue:s=720x1280:r=24:d=4", "-c:v", "libx264", "-preset", "ultrafast", file("two.mp4"));
  server = http.createServer((req, res) => {
    const target = file(req.url!.slice(1));
    const size = statSync(target).size;
    const range = /bytes=(\d+)-/.exec(req.headers.range ?? "");
    const start = range ? Number(range[1]) : 0;
    if (start > 0 && start < size) resumed++;
    res.writeHead(range ? 206 : 200, {
      "Accept-Ranges": "bytes", "Content-Length": size - start,
      ...(range ? { "Content-Range": `bytes ${start}-${size - 1}/${size}` } : {}),
    });
    if (dropNext > 0 && req.url === "/one.webm") {
      dropNext--;
      createReadStream(target, { start, end: Math.min(size - 1, start + 4_000) })
        .on("data", (chunk) => res.write(chunk)).on("end", () => setTimeout(() => res.destroy(), 20));
      return;
    }
    createReadStream(target, { start }).pipe(res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
}, 60_000);
afterAll(() => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); });

const url = (name: string) => `http://127.0.0.1:${(server.address() as AddressInfo).port}/${name}`;
/** Average colour of the frame at a moment, to see whose footage it is. */
function colourAt(target: string, seconds: number): "red" | "blue" | "other" {
  const [r, , b] = execFileSync("ffmpeg", ["-v", "error", "-ss", String(seconds), "-i", target, "-frames:v", "1",
    "-vf", "crop=iw/6:ih/2,scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
  return r > 150 && b < 90 ? "red" : b > 150 && r < 90 ? "blue" : "other";
}
const run = (output: string, sources: Array<{ url: string; durationMs: number }>, onProgress?: (n: number) => void) =>
  joinFilms({ sources, output: createWriteStream(output), signal: new AbortController().signal, onProgress });

describe("joining separately recorded films", () => {
  it("joins a browser recording and a phone recording into one film with an exact seam", async () => {
    const seen: number[] = [];
    await run(file("joined.mp4"), [{ url: url("one.webm"), durationMs: 6_000 }, { url: url("two.mp4"), durationMs: 4_000 }], (n) => seen.push(n));
    const packets = await scanVideoPackets(createReadStream(file("joined.mp4")));
    expect(Math.abs(packets!.durationMs - 10_000)).toBeLessThan(100);
    expect(packets!.durationMs - packets!.coveredDurationMs).toBeLessThan(200);
    expect(colourAt(file("joined.mp4"), 5.8)).toBe("red");
    expect(colourAt(file("joined.mp4"), 6.1)).toBe("blue");
    const streams = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name", "-of", "csv=p=0", file("joined.mp4")]).toString();
    expect(streams.trim().split("\n").sort()).toEqual(["aac", "h264"]);
    expect(seen.at(-1)).toBe(99);
  }, 60_000);

  it("holds a short first film to its measured length so later plays still line up", async () => {
    await run(file("held.mp4"), [{ url: url("one.webm"), durationMs: 7_000 }, { url: url("two.mp4"), durationMs: 4_000 }]);
    expect(colourAt(file("held.mp4"), 6.8)).toBe("red");
    expect(colourAt(file("held.mp4"), 7.1)).toBe("blue");
  }, 60_000);

  it("carries on when storage drops the connection part-way", async () => {
    dropNext = 2;
    resumed = 0;
    await run(file("dropped.mp4"), [{ url: url("one.webm"), durationMs: 6_000 }, { url: url("two.mp4"), durationMs: 4_000 }]);
    const packets = await scanVideoPackets(createReadStream(file("dropped.mp4")));
    expect(resumed).toBeGreaterThan(0);
    expect(Math.abs(packets!.durationMs - 10_000)).toBeLessThan(100);
    expect(colourAt(file("dropped.mp4"), 5.8)).toBe("red");
  }, 60_000);

  it("reports a recording it cannot read instead of producing a film", async () => {
    ffmpeg("-f", "lavfi", "-i", "sine=d=1", file("sound-only.mp4"));
    await expect(run(file("bad.mp4"), [{ url: url("one.webm"), durationMs: 6_000 }, { url: url("sound-only.mp4"), durationMs: 1_000 }]))
      .rejects.toThrow("no video");
  }, 60_000);

  it("fits smaller or upright parts into the sharpest part's picture", () => {
    expect(joinedPictureSize([{ width: 1920, height: 1080 }, { width: 720, height: 1280 }])).toEqual({ width: 1920, height: 1080 });
    expect(joinedPictureSize([{ width: 3840, height: 2160 }])).toEqual({ width: 1920, height: 1080 });
  });
});
