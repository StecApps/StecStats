import { spawn } from "node:child_process";
import type { Readable } from "node:stream";
import { legacyBrandedHeaderPatches } from "./brandedFilmPlayback";

/** Rewrite only the tiny HLS initialization movie, never frames or the stored movie.
 * Legacy VFR copies advertise a 15360fps SPS clock. Normalize that declaration
 * to 30fps while keeping the ORIGINAL track timescales used by every fragment. */
export async function normalizeBrandedInit(header: Buffer): Promise<Buffer> {
  const moov = header.indexOf(Buffer.from("moov")) - 4;
  if (moov < 0 || moov + 8 > header.length) throw new Error("Movie initialization missing");
  const moovEnd = moov + header.readUInt32BE(moov);
  if (moovEnd > header.length) throw new Error("Movie initialization truncated");
  const mdhd = header.indexOf(Buffer.from("mdhd"), moov) - 4;
  if (mdhd < moov || mdhd + 32 > moovEnd) throw new Error("Video timescale missing");
  const scale = header.readUInt32BE(mdhd + (header[mdhd + 8] === 1 ? 28 : 20));
  if (!scale) throw new Error("Invalid video timescale");
  const eligibleLegacy = legacyBrandedHeaderPatches(header).length > 0;
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-i", "pipe:0",
      "-map", "0:v:0", "-map", "0:a?", "-c", "copy",
      "-bsf:v", `h264_metadata=tick_rate=60${eligibleLegacy ? ":level=4.2" : ""}`,
      "-video_track_timescale", String(scale), "-t", "0",
      "-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", "pipe:1"]);
    const chunks: Buffer[] = [];
    let length = 0, error = "", settled = false;
    function fail(err: Error) {
      if (settled) return;
      settled = true; clearTimeout(timer); child.kill("SIGKILL"); reject(err);
    }
    const timer = setTimeout(() => fail(new Error("Movie initialization timed out")), 5000);
    child.on("error", fail);
    child.stdin.on("error", fail);
    child.stdout.on("data", (chunk: Buffer) => {
      length += chunk.length;
      if (length > 65_536) return fail(new Error("Movie initialization exceeded its bound"));
      chunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => { if (error.length < 2000) error += chunk.toString(); });
    child.on("close", code => {
      if (settled) return;
      if (code !== 0) return fail(new Error(`Movie initialization failed: ${error}`));
      const output = Buffer.concat(chunks);
      const box = output.indexOf(Buffer.from("moov")) - 4;
      if (box < 0 || box + 8 > output.length) return fail(new Error("Normalized initialization missing"));
      const end = box + output.readUInt32BE(box);
      if (end > output.length) return fail(new Error("Normalized initialization truncated"));
      settled = true; clearTimeout(timer);
      resolve(output.subarray(0, end));
    });
    child.stdin.end(header.subarray(0, moovEnd));
  });
}

const cache = new Map<string, { expires: number; init: Promise<Buffer> }>();
export async function getBrandedInit(key: string, size: number, read: (start: number, end: number) => Readable): Promise<Buffer> {
  const prior = cache.get(key);
  if (prior && prior.expires > Date.now()) return prior.init;
  const init = (async () => {
    const chunks: Buffer[] = []; let length = 0;
    for await (const chunk of read(0, Math.min(size - 1, 65_535))) {
      length += chunk.length;
      if (length > 65_536) throw new Error("Initialization read exceeded its bound");
      chunks.push(Buffer.from(chunk));
    }
    return normalizeBrandedInit(Buffer.concat(chunks));
  })();
  if (cache.size >= 64) cache.delete(cache.keys().next().value!);
  const entry = { expires: Date.now() + 300_000, init };
  cache.set(key, entry);
  try { return await init; }
  catch (err) { if (cache.get(key) === entry) cache.delete(key); throw err; }
}
