/**
 * Makes one game's reel in several qualities so they can be compared.
 * It never changes a game or its saved reels.
 *
 *   tsx scripts/reel-quality-test.ts <job.json> <output folder> [page | sharp-1080 | sharp-720]
 *
 * "page" only saves the comparison page again; a name makes just that reel again.
 *
 * job.json: { "film": "/objects/uploads/...", "durationMs": 1, "offsetMs": 0,
 *   "names": { "1": "Jordan Lee" }, "plays": [[videoTimestampMs, playerId, statField]],
 *   "upload": "/objects/uploads/<owner>/reel-test-<name>" }
 *
 * Run it under `taskset -c 0` for times that resemble the one-CPU live server.
 * With "upload", the reels and a comparison page are saved to private storage,
 * where only the owner of that folder can open them.
 */
import { execFile } from "node:child_process";
import { createReadStream, createWriteStream, promises as fs } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { SHARP_1080_REEL, SHARP_720_REEL, STANDARD_REEL, type ReelQuality } from "../src/lib/reelQuality";
import { reelComparePage } from "./reel-compare-page";

interface Job {
  film: string; durationMs: number; offsetMs?: number; names: Record<string, string>;
  plays: [number, number, string][]; upload?: string;
}

// The build gives the server a __dirname; run directly, it needs one before its files load.
(globalThis as { __dirname?: string }).__dirname = path.resolve(import.meta.dirname, "../src");
const { concatSegments, encodeAndValidateNativeClip, reelHlsArgs, renderGameSegments, runFfmpegQueued } = await import("../src/lib/highlightGenerator");
const { ObjectStorageService } = await import("../src/lib/objectStorage");

const exec = promisify(execFile);
const [jobPath, outDir, only] = process.argv.slice(2);
if (!jobPath || !outDir) throw new Error("Usage: reel-quality-test.ts <job.json> <output folder>");
const job = JSON.parse(await fs.readFile(jobPath, "utf8")) as Job;
const root = path.resolve(import.meta.dirname, "..");
const signal = new AbortController().signal;
await fs.mkdir(outDir, { recursive: true });

const stored = await new ObjectStorageService().getObjectEntityFile(job.film);
const film = path.join(outDir, "film");
const filmBytes = Number((await stored.getMetadata())[0].size);
let readMs = 0;
if (await fs.stat(film).then((s) => s.size !== filmBytes, () => true)) {
  const start = Date.now();
  await pipeline(stored.createReadStream(), createWriteStream(film));
  readMs = Date.now() - start;
}
console.log("film", (filmBytes / 1e9).toFixed(2), "GB, read in", Math.round(readMs / 1000), "s");

const server = createServer((req, res) => {
  const [, a, b] = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "bytes=0-")!;
  const end = b ? Math.min(Number(b), filmBytes - 1) : filmBytes - 1;
  res.writeHead(206, { "accept-ranges": "bytes", "content-range": `bytes ${a}-${end}/${filmBytes}`, "content-length": end - Number(a) + 1 });
  const stream = createReadStream(film, { start: Number(a), end });
  res.on("close", () => stream.destroy());
  stream.pipe(res);
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));

const plays = job.plays.map(([videoTimestampMs, playerId, statField]) => ({ videoTimestampMs, playerId, statField }));
const names = new Map(Object.entries(job.names).map(([id, name]) => [Number(id), name]));

/** Frames in each clip as cut, which is where the next clip starts in the joined reel. */
async function clipFrames(name: string): Promise<number[]> {
  const files = (await fs.readdir(path.join(outDir, name))).filter((f) => /^seg_g_\d+\./.test(f));
  files.sort((a, b) => parseInt(a.slice(6), 10) - parseInt(b.slice(6), 10));
  return Promise.all(files.map(async (f) => {
    const { stdout } = await exec("ffprobe", ["-v", "error", "-count_packets", "-select_streams", "v:0", "-show_entries", "stream=nb_read_packets", "-of", "default=nw=1:nk=1", path.join(outDir, name, f)]);
    return parseInt(stdout, 10);
  }));
}

async function make(quality: ReelQuality) {
  const dir = path.join(outDir, quality.name);
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(path.join(dir, "hls"), { recursive: true });
  const reel = path.join(outDir, `${quality.name}.mp4`);
  const times: Record<string, number> = {};
  const timed = async <T>(name: string, work: () => Promise<T>) => {
    const start = Date.now();
    const value = await work();
    times[name] = Math.round((Date.now() - start) / 100) / 10;
    return value;
  };
  const { segPaths, hasAudio } = await timed("clips", () => renderGameSegments(
    `http://127.0.0.1:${(server.address() as AddressInfo).port}/film`, dir, "g", plays, names, job.offsetMs ?? 0,
    undefined, undefined, job.durationMs, undefined, undefined, signal, path.join(root, "assets/watermark.png"), quality,
  ));
  const workMb = (await Promise.all(segPaths.map((p) => fs.stat(p)))).reduce((sum, s) => sum + s.size, 0) / 1e6;
  await timed("join", () => concatSegments(segPaths, dir, reel, hasAudio, undefined, signal, quality));
  const clipMs: number[] = [];
  await timed("singleClips", async () => {
    for (const [i, segment] of segPaths.entries()) {
      clipMs.push(await encodeAndValidateNativeClip(segment, path.join(dir, `clip_${i}.mp4`), hasAudio, signal, quality));
    }
  });
  await timed("streamingCopy", () => runFfmpegQueued(reelHlsArgs(reel, path.join(dir, "hls"), quality), undefined, signal));
  const { stdout } = await exec("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration,size", "-of", "json", reel]);
  const probe = JSON.parse(stdout) as { streams: { width: number; height: number }[]; format: { duration: string; size: string } };
  const seconds = Number(probe.format.duration);
  const sizeMb = Number(probe.format.size) / 1e6;
  return {
    name: quality.name, width: probe.streams[0]!.width, height: probe.streams[0]!.height, seconds, sizeMb,
    mbps: (sizeMb * 8) / seconds, times, total: Object.values(times).reduce((a, b) => a + b, 0), workMb, clipMs, clipFrames: [] as number[],
  };
}

type Result = Awaited<ReturnType<typeof make>>;
const results: Result[] = only ? JSON.parse(await fs.readFile(path.join(outDir, "results.json"), "utf8")).results : [];
for (const quality of [STANDARD_REEL, SHARP_1080_REEL, SHARP_720_REEL].filter((q) => !only || q.name === only)) {
  const result = await make(quality);
  const last = results.findIndex((r) => r.name === quality.name);
  if (last < 0) results.push(result); else results[last] = result;
  console.log(JSON.stringify({ ...result, clipMs: result.clipMs.length, clipFrames: undefined }));
}
for (const result of results) result.clipFrames = await clipFrames(result.name);
await fs.writeFile(path.join(outDir, "results.json"), JSON.stringify({ readMs, results }, null, 1));
server.closeAllConnections();
server.close();

if (job.upload) {
  if (!/^\/objects\/uploads\/\d+\/reel-test-[\w-]+$/.test(job.upload)) throw new Error("Test files only go in a reel-test- folder");
  const page = path.join(outDir, "compare.html");
  await fs.writeFile(page, reelComparePage(results));
  const prefix = job.upload.slice("/objects/".length);
  const base = stored.name.slice(0, stored.name.length - job.film.slice("/objects/".length).length);
  for (const [name, contentType] of [...results.filter((r) => !only || r.name === only).map((r) => [`${r.name}.mp4`, "video/mp4"]), ["compare.html", "text/html; charset=utf-8"]] as [string, string][]) {
    await pipeline(createReadStream(path.join(outDir, name)), stored.bucket.file(`${base}${prefix}/${name}`).createWriteStream({ metadata: { contentType }, resumable: false }));
  }
  console.log("open", `/api/storage/objects/${prefix}/compare.html`);
}
console.log("DONE");
process.exit(0);
