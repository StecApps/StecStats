import { execFileSync } from "node:child_process";
import { copyFileSync, createReadStream, createWriteStream, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assembleFilm, copyFilms, encodeFilms, joinedPictureSize, sharedFormat, type SegmentStore } from "../gameFilmJoin";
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
const signal = new AbortController().signal;
function folderStore(before?: (index: number) => void): SegmentStore & { saves: number[] } {
  const folder = mkdtempSync(path.join(dir, "pieces-"));
  const at = (i: number) => path.join(folder, `${i}.ts`);
  const saves: number[] = [];
  return {
    saves,
    saved: async () => { let n = 0; while (existsSync(at(n))) n++; return n; },
    put: async (i, local) => { before?.(i); copyFileSync(local, at(i)); saves.push(i); },
    read: async (i) => createReadStream(at(i)),
  };
}
async function run(output: string, sources: Array<{ url: string; durationMs: number }>, onProgress?: (n: number) => void, store = folderStore()) {
  const { segments } = await encodeFilms({ sources, store, signal, onProgress });
  const length = await assembleFilm({ store, segments, output: createWriteStream(output), signal });
  // Measured on the way out; has to agree with reading the finished file back.
  const read = await scanVideoPackets(createReadStream(output));
  expect(Math.abs(length.durationMs - read!.durationMs)).toBeLessThan(50);
  expect(Math.abs(length.coveredDurationMs - read!.coveredDurationMs)).toBeLessThan(100);
  return length;
}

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

  describe("a long join", () => {
    beforeAll(() => {
      // 41 s and 58 s: the seam falls inside a piece, and there are four pieces. The number of seconds is in the brightness.
      ffmpeg("-f", "lavfi", "-i", "color=black:s=320x180:r=30:d=41,geq=lum='16+2*floor(T)':cb=90:cr=240", "-f", "lavfi", "-i", "sine=440:d=41",
        "-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8", "-b:v", "2M", "-c:a", "libopus", "-live", "1", file("long1.webm"));
      ffmpeg("-f", "lavfi", "-i", "color=black:s=320x180:r=30:d=58,geq=lum='16+2*floor(T)':cb=240:cr=110", "-f", "lavfi", "-i", "sine=880:d=58",
        "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", file("long2.mp4"));
    }, 120_000);
    const sources = () => [{ url: url("long1.webm"), durationMs: 41_000 }, { url: url("long2.mp4"), durationMs: 58_000 }];
    /** Which second of its own part a frame shows. */
    const secondAt = (f: string, seconds: number) => Math.round((execFileSync("ffmpeg", ["-v", "error", "-ss", String(seconds), "-i", f, "-frames:v", "1",
      "-vf", "scale=2:2", "-f", "rawvideo", "-pix_fmt", "yuv420p", "pipe:1"])[0] - 16) / 2);
    async function check(f: string) {
      const packets = await scanVideoPackets(createReadStream(f));
      expect(Math.abs(packets!.durationMs - 99_000)).toBeLessThan(150);
      expect(packets!.durationMs - packets!.coveredDurationMs).toBeLessThan(300);
      for (const [t, want] of [[5.5, 5], [29.5, 29], [30.5, 30], [40.5, 40], [41.5, 0], [59.5, 18], [60.5, 19], [98.5, 57]]) {
        expect(Math.abs(secondAt(f, t) - want), `at ${t}s`).toBeLessThanOrEqual(0.5);
      }
      const audio = execFileSync("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "packet=pts_time", "-of", "csv=p=0", f]).toString().split("\n").filter(Boolean).map(parseFloat);
      const gaps = audio.slice(1).map((t, i) => t - audio[i]);
      expect(Math.max(...gaps)).toBeLessThan(0.1);
      expect(Math.min(...gaps)).toBeGreaterThan(0);
    }

    it("is one unbroken film", async () => {
      const store = folderStore();
      await run(file("long.mp4"), sources(), undefined, store);
      expect(store.saves).toEqual([0, 1, 2, 3]);
      await check(file("long.mp4"));
    }, 120_000);

    it("carries on after the pieces it has when the server restarts, without redoing them", async () => {
      for (const stopAt of [1, 2]) { // once inside the first part, once inside the second
        let broken = true;
        const stopper = new AbortController();
        const store = folderStore((i) => { if (broken && i === stopAt) { stopper.abort(); throw new Error("server stopped"); } });
        await expect(encodeFilms({ sources: sources(), store, signal: stopper.signal })).rejects.toThrow();
        expect(await store.saved()).toBe(stopAt);
        broken = false;
        const seen: number[] = [];
        await run(file(`resumed${stopAt}.mp4`), sources(), (n) => seen.push(n), store);
        expect(store.saves).toEqual([0, 1, 2, 3]);
        expect(seen[0]).toBeGreaterThanOrEqual(stopAt * 30);
        await check(file(`resumed${stopAt}.mp4`));
      }
    }, 120_000);

    it("tries a piece again when the connection drops while saving it", async () => {
      let drops = 2;
      const store = folderStore((i) => { if (i === 1 && drops-- > 0) throw new Error("socket hang up"); });
      await run(file("retried.mp4"), sources(), undefined, store);
      expect(store.saves).toEqual([0, 1, 2, 3]);
      await check(file("retried.mp4"));
    }, 120_000);
  });

  it("reports a recording it cannot read instead of producing a film", async () => {
    ffmpeg("-f", "lavfi", "-i", "sine=d=1", file("sound-only.mp4"));
    await expect(run(file("bad.mp4"), [{ url: url("one.webm"), durationMs: 6_000 }, { url: url("sound-only.mp4"), durationMs: 1_000 }]))
      .rejects.toThrow("no video");
  }, 60_000);

  describe("parts in the same format", () => {
    const make = (name: string, colour: string, seconds: number, ...encode: string[]) => ffmpeg(
      "-f", "lavfi", "-i", `color=${colour}:s=640x360:r=30:d=${seconds}`, "-f", "lavfi", "-i", `sine=440:d=${seconds}`, ...encode, file(name));
    const h264 = ["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "44100"];
    const vp8 = ["-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8", "-c:a", "libopus", "-live", "1"];
    beforeAll(() => {
      make("p1.mp4", "red", 6, ...h264); make("p2.mp4", "blue", 4, ...h264);
      make("w1.webm", "red", 6, ...vp8); make("w2.webm", "blue", 4, ...vp8);
      make("h1.webm", "red", 6, ...h264.slice(0, 6), "-c:a", "libopus", "-f", "matroska"); make("h2.webm", "blue", 4, ...h264.slice(0, 6), "-c:a", "libopus", "-f", "matroska");
      make("small.mp4", "blue", 4, "-s", "320x180", ...h264);
      ffmpeg("-display_rotation", "90", "-i", file("p1.mp4"), "-c", "copy", file("turned.mp4"));
    }, 60_000);

    it.each([["phone", "p1.mp4", "p2.mp4", "mp4"], ["browser", "w1.webm", "w2.webm", "webm"], ["browser H.264", "h1.webm", "h2.webm", "mp4"]])(
      "puts two %s recordings end to end without re-encoding", async (_, a, b, container) => {
        const copy = await sharedFormat([url(a), url(b)]);
        expect(copy?.container).toBe(container);
        const out = file(`copied-${a}.${container}`);
        const length = await copyFilms({ format: copy!, sources: [{ url: url(a), durationMs: 6_000 }, { url: url(b), durationMs: 4_000 }], output: createWriteStream(out), signal });
        const packets = await scanVideoPackets(createReadStream(out));
        expect(Math.abs(packets!.durationMs - 10_000)).toBeLessThan(150);
        expect(Math.abs(length.durationMs - packets!.durationMs)).toBeLessThan(100);
        expect(colourAt(out, 5.7)).toBe("red");
        expect(colourAt(out, 6.2)).toBe("blue");
        expect(colourAt(out, 9.5)).toBe("blue");
        // Same picture data in as out: nothing was re-encoded.
        const sizes = (f: string) => execFileSync("ffprobe", ["-v", "error", "-select_streams", "v", "-show_entries", "packet=size", "-of", "csv=p=0", f]).toString().split("\n").filter(Boolean).length;
        expect(sizes(out)).toBe(sizes(file(a)) + sizes(file(b)));
      }, 60_000);

    it("does not copy when size, codec or turning differ", async () => {
      expect(await sharedFormat([url("p1.mp4"), url("small.mp4")])).toBeNull();
      expect(await sharedFormat([url("p1.mp4"), url("w2.webm")])).toBeNull();
      expect(await sharedFormat([url("turned.mp4"), url("turned.mp4")])).toBeNull();
    });
  });

  it("fits smaller or upright parts into the sharpest part's picture", () => {
    expect(joinedPictureSize([{ width: 1920, height: 1080 }, { width: 720, height: 1280 }])).toEqual({ width: 1920, height: 1080 });
    expect(joinedPictureSize([{ width: 3840, height: 2160 }])).toEqual({ width: 1920, height: 1080 });
  });
});
