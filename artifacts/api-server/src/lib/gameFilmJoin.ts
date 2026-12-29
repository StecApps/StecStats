import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { Readable, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { PacketCoverage } from "./videoPacketScan";

export type JoinSource = { url: string; durationMs: number };
type ProbedSource = JoinSource & { width: number; height: number; hasAudio: boolean };

const MAX_LONG_EDGE = 1920;

function probe(url: string, signal?: AbortSignal): Promise<{ width: number; height: number; hasAudio: boolean }> {
  return new Promise((resolve, reject) => {
    execFile("ffprobe", [
      "-v", "error", "-probesize", "20000000", "-analyzeduration", "20000000",
      "-show_entries", "stream=codec_type,width,height:stream_side_data=rotation:stream_tags=rotate",
      "-of", "json", url,
    ], { timeout: 120_000, maxBuffer: 4 * 1024 * 1024, signal }, (error, stdout) => {
      if (error) return reject(new Error("One of the recordings could not be read"));
      const streams = (JSON.parse(stdout).streams ?? []) as Array<{
        codec_type?: string; width?: number; height?: number;
        tags?: { rotate?: string }; side_data_list?: Array<{ rotation?: number }>;
      }>;
      const video = streams.find((s) => s.codec_type === "video");
      if (!video?.width || !video.height) return reject(new Error("One of the recordings has no video"));
      const rotation = Math.abs(Number(video.side_data_list?.find((d) => d.rotation != null)?.rotation ?? video.tags?.rotate ?? 0)) % 180;
      const turned = rotation === 90;
      resolve({
        width: turned ? video.height : video.width,
        height: turned ? video.width : video.height,
        hasAudio: streams.some((s) => s.codec_type === "audio"),
      });
    });
  });
}

type CopyFormat = { container: "mp4" | "webm"; copyAudio: boolean };

function formatOf(url: string, signal?: AbortSignal): Promise<{ key: string; format: CopyFormat } | null> {
  return new Promise((resolve) => {
    execFile("ffprobe", [
      "-v", "error", "-probesize", "20000000", "-analyzeduration", "20000000", "-show_data_hash", "md5",
      "-show_entries", "stream=codec_type,codec_name,profile,level,width,height,pix_fmt,sample_rate,channels,extradata_hash:stream_side_data=rotation:stream_tags=rotate",
      "-of", "json", url,
    ], { timeout: 120_000, maxBuffer: 4 * 1024 * 1024, signal }, (error, stdout) => {
      if (error) return resolve(null);
      const streams = (JSON.parse(stdout).streams ?? []) as Array<Record<string, unknown> & { side_data_list?: Array<{ rotation?: number }>; tags?: { rotate?: string } }>;
      const videos = streams.filter((s) => s.codec_type === "video");
      const audios = streams.filter((s) => s.codec_type === "audio");
      const video = videos[0];
      if (videos.length !== 1 || audios.length > 1) return resolve(null);
      // Turning is a note beside the picture that joining can lose.
      if (Number(video.side_data_list?.find((d) => d.rotation != null)?.rotation ?? video.tags?.rotate ?? 0) !== 0) return resolve(null);
      const codec = String(video.codec_name);
      const container = codec === "h264" || codec === "hevc" ? "mp4" : codec === "vp8" || codec === "vp9" ? "webm" : null;
      if (!container) return resolve(null);
      const audio = audios[0];
      const describe = (s: Record<string, unknown> | undefined, fields: string[]) => s ? fields.map((f) => s[f] ?? "") : [];
      resolve({
        key: JSON.stringify([
          describe(video, ["codec_name", "profile", "level", "width", "height", "pix_fmt", "extradata_hash"]),
          describe(audio, ["codec_name", "profile", "sample_rate", "channels"]),
        ]),
        format: { container, copyAudio: !audio || audio.codec_name === (container === "mp4" ? "aac" : "opus") },
      });
    });
  });
}

/**
 * Parts from the same phone or the same browser share one format, so they can
 * be put end to end as they are: minutes, not hours, on a one-CPU server.
 * Null when anything differs; those have to be re-encoded.
 */
export async function sharedFormat(urls: string[], signal?: AbortSignal): Promise<CopyFormat | null> {
  let first: Awaited<ReturnType<typeof formatOf>> = null;
  for (const url of urls) {
    const found = await formatOf(url, signal);
    if (!found || (first && found.key !== first.key)) return null;
    first ??= found;
  }
  return first?.format ?? null;
}

/** The parts list for ffmpeg. Each later part starts at the measured end of the one before it. */
const copyList = (sources: JoinSource[]) =>
  ["ffconcat version 1.0", ...sources.flatMap((s) => [`file '${s.url}'`, `duration ${(s.durationMs / 1000).toFixed(3)}`])].join("\n") + "\n";

export function copyFilmArgs({ container, copyAudio }: CopyFormat): string[] {
  return [
    "-hide_banner", "-loglevel", "warning", "-nostats", "-progress", "pipe:2",
    "-f", "concat", "-safe", "0", "-protocol_whitelist", "pipe,file,http,https,tcp,tls,crypto", "-i", "pipe:0",
    "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "copy",
    ...(copyAudio ? ["-c:a", "copy"] : container === "mp4" ? ["-c:a", "aac", "-b:a", "128k", "-ac", "2"] : ["-c:a", "libopus", "-b:a", "128k"]),
    ...(container === "mp4" ? FRAGMENTED_MP4 : ["-metadata", "title=StecStats Full Game", "-f", "webm", "pipe:1"]),
    ...PACKET_LIST,
  ];
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** The sharpest part sets the picture size; the others are fitted inside it, never stretched. */
export function joinedPictureSize(sources: Array<{ width: number; height: number }>): { width: number; height: number } {
  const best = sources.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a));
  const scale = Math.min(1, MAX_LONG_EDGE / Math.max(best.width, best.height));
  return { width: even(best.width * scale), height: even(best.height * scale) };
}

const SEGMENT_MS = 30_000;
/** Encoded pieces waiting in /tmp, which is RAM in production, before the encoder is paused. */
const MAX_WAITING_SEGMENTS = 4;

/** Where finished pieces are kept, so a dropped connection or a restart costs one piece, not the whole film. */
export type SegmentStore = {
  /** How many pieces, from the first on without a gap, are already saved. */
  saved: () => Promise<number>;
  put: (index: number, localPath: string) => Promise<void>;
  read: (index: number) => Promise<Readable>;
};

/**
 * One continuous H.264/AAC film, cut into 30-second pieces. Every part is held
 * to exactly its measured length (last frame held, silence added), so a play
 * tagged in a later part lands on the right frame.
 */
export function encodeFilmArgs(sources: ProbedSource[], firstSegment: number, dir: string): string[] {
  const { width, height } = joinedPictureSize(sources);
  const startMs = firstSegment * SEGMENT_MS;
  let before = 0;
  const left = sources.flatMap((source) => {
    const skipMs = Math.max(0, startMs - before);
    before += source.durationMs;
    return skipMs < source.durationMs ? [{ ...source, skipMs }] : [];
  });
  const inputs = left.flatMap((source) => [
    // A later part waits, connected, while the earlier one encodes. If storage
    // drops that idle connection, continue from the same byte.
    "-reconnect", "1", "-reconnect_on_network_error", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "30",
    "-threads", "1", "-fflags", "+genpts", "-i", source.url,
  ]);
  const chains = left.map((source, i) => {
    const whole = (source.durationMs / 1000).toFixed(3);
    const cut = `start=${(source.skipMs / 1000).toFixed(3)}:duration=${((source.durationMs - source.skipMs) / 1000).toFixed(3)}`;
    const video = `[${i}:v:0]fps=30:start_time=0,tpad=stop_mode=clone:stop_duration=${whole},trim=${cut},setpts=PTS-STARTPTS,`
      + `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,`
      + `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p[v${i}]`;
    const audio = source.hasAudio
      ? `[${i}:a:0]aresample=44100:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo,`
        + `apad=whole_dur=${whole},atrim=${cut},asetpts=PTS-STARTPTS[a${i}]`
      : `anullsrc=r=44100:cl=stereo,aformat=sample_fmts=fltp,atrim=duration=${((source.durationMs - source.skipMs) / 1000).toFixed(3)},asetpts=PTS-STARTPTS[a${i}]`;
    return `${video};${audio}`;
  });
  const joined = left.map((_, i) => `[v${i}][a${i}]`).join("") + `concat=n=${left.length}:v=1:a=1[v][a]`;
  return [
    "-hide_banner", "-loglevel", "warning", "-nostdin",
    ...inputs,
    "-filter_complex_threads", "1", "-filter_complex", [...chains, joined].join(";"),
    "-map", "[v]", "-map", "[a]",
    // The cap matters: gym footage on this preset otherwise runs past 20 Mbit/s,
    // three times what the phones and browsers recorded, and stutters on a phone.
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "22", "-maxrate", "8M", "-bufsize", "16M", "-threads", "1",
    "-r", "30", "-fps_mode", "cfr", "-g", "60",
    "-c:a", "aac", "-b:a", "128k", "-ac", "2",
    "-progress", "pipe:2", "-nostats",
    "-output_ts_offset", (startMs / 1000).toFixed(3),
    "-f", "segment", "-segment_time", String(SEGMENT_MS / 1000), "-segment_format", "mpegts",
    "-segment_format_options", "mpegts_copyts=1", "-segment_start_number", String(firstSegment),
    "-segment_list", "pipe:1", "-segment_list_type", "flat", path.join(dir, "%06d.ts"),
  ];
}

const FRAGMENTED_MP4 = ["-metadata", "title=StecStats Full Game", "-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", "pipe:1"];
/** One line per video packet, exactly as it goes into the film. */
const PACKET_LIST = ["-map", "0:v:0", "-c", "copy", "-f", "framecrc", "pipe:3"];

export type FilmLength = { durationMs: number; coveredDurationMs: number };

/**
 * Measures the film while it is written. Reading a finished full game back
 * from storage takes longer than any sensible time limit on this server.
 */
async function measurePackets(list: Readable): Promise<FilmLength> {
  const coverage = new PacketCoverage();
  let tick = 0;
  for await (const line of createInterface({ input: list })) {
    const base = /^#tb 0: (\d+)\/(\d+)/.exec(line);
    if (base) { tick = Number(base[1]) / Number(base[2]); continue; }
    if (line.startsWith("#") || !tick) continue;
    const [, , pts, duration] = line.split(",");
    coverage.add(Number(pts) * tick, Number(duration) * tick);
  }
  const length = coverage.result();
  if (!length) throw new Error("The joined film has no video");
  return length;
}

/** Runs ffmpeg at the lowest priority: live games and playback come first on a one-CPU server. */
function runFfmpeg(args: string[], input: {
  signal: AbortSignal;
  stallTimeoutMs?: number;
  onTimeMs?: (ms: number) => void;
  /** Attach to stdin and stdout. A rejected promise stops ffmpeg. */
  work: (child: ChildProcessWithoutNullStreams) => Promise<unknown>;
  isPaused?: () => boolean;
}): Promise<void> {
  const { signal, stallTimeoutMs = 10 * 60_000, onTimeMs, work, isPaused } = input;
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const child = spawn("nice", ["-n", "15", "ffmpeg", ...args], { stdio: ["pipe", "pipe", "pipe", "pipe"] }) as ChildProcessWithoutNullStreams;
    let errorTail = "";
    let pending = "";
    let doneMs = -1;
    let movedAt = Date.now();
    let failure: Error | null = null;
    const stop = (error: Error) => { failure ??= error; child.kill("SIGKILL"); };
    const abort = () => stop(new Error("Join cancelled"));
    signal.addEventListener("abort", abort, { once: true });
    const watchdog = setInterval(() => {
      if (isPaused?.()) movedAt = Date.now();
      if (Date.now() - movedAt > stallTimeoutMs) stop(new Error("Joining stopped making progress"));
    }, 15_000);
    child.stdin.on("error", () => { /* it stopped early; its exit says why */ });
    const working = work(child);
    working.catch((error) => stop(error instanceof Error ? error : new Error(String(error))));
    child.stderr.on("data", (chunk: Buffer) => {
      pending += chunk.toString();
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const match = /^out_time_us=(\d+)$/.exec(line);
        if (match) {
          const ms = Number(match[1]) / 1000;
          if (ms > doneMs) { doneMs = ms; movedAt = Date.now(); onTimeMs?.(ms); }
        } else if (!/^\w+=/.test(line)) {
          errorTail = `${errorTail}\n${line}`.slice(-2000);
        }
      }
    });
    const settle = (error?: Error) => {
      clearInterval(watchdog);
      signal.removeEventListener("abort", abort);
      if (error) reject(error); else resolve();
    };
    child.on("error", (error) => settle(error));
    child.on("close", (code) => {
      if (code === 0 && !failure) working.then(() => settle(), settle);
      else settle(failure ?? new Error(`Joining the film failed (${code}): ${errorTail.slice(-600)}`));
    });
  });
}

/** Puts parts that share a format end to end as they are. */
export async function copyFilms(input: {
  sources: JoinSource[]; format: CopyFormat; output: Writable; signal: AbortSignal; onProgress?: (percent: number) => void;
}): Promise<FilmLength> {
  const { sources, format, output, signal, onProgress } = input;
  const totalMs = sources.reduce((sum, source) => sum + source.durationMs, 0);
  let length: FilmLength | undefined;
  try {
    await runFfmpeg(copyFilmArgs(format), {
      signal,
      onTimeMs: (ms) => onProgress?.(Math.min(99, Math.floor((ms / totalMs) * 100))),
      work: async (child) => {
        child.stdin.end(copyList(sources));
        [length] = await Promise.all([measurePackets(child.stdio[3] as unknown as Readable), pipeline(child.stdout, output)]);
      },
    });
  } catch (error) { output.destroy(error as Error); throw error; }
  return length!;
}

/** Re-encodes parts that differ into saved pieces, carrying on after the pieces that are already there. */
export async function encodeFilms(input: {
  sources: JoinSource[]; store: SegmentStore; signal: AbortSignal; onProgress?: (percent: number) => void;
}): Promise<{ segments: number }> {
  const { sources, store, signal, onProgress } = input;
  const totalMs = sources.reduce((sum, source) => sum + source.durationMs, 0);
  const expected = Math.max(1, Math.ceil((totalMs - 100) / SEGMENT_MS));
  const first = await store.saved();
  if (first >= expected) return { segments: first };
  const probed: ProbedSource[] = [];
  for (const source of sources) probed.push({ ...source, ...(await probe(source.url, signal)) });
  const dir = await mkdtemp(path.join(os.tmpdir(), "join-"));
  let segments = first;
  let waiting = 0;
  let paused = false;
  try {
    await runFfmpeg(encodeFilmArgs(probed, first, dir), {
      signal,
      isPaused: () => paused,
      onTimeMs: (ms) => onProgress?.(Math.min(99, Math.floor(((first * SEGMENT_MS + ms) / totalMs) * 100))),
      work: async (child) => {
        child.stdin.end();
        let saving: Promise<void> = Promise.resolve();
        // ffmpeg names each piece on stdout once it is complete.
        for await (const name of createInterface({ input: child.stdout })) {
          if (!name.trim()) continue;
          const file = path.join(dir, path.basename(name.trim()));
          const index = segments++;
          waiting++;
          saving = saving.then(async () => {
            for (let attempt = 1; ; attempt++) {
              signal.throwIfAborted();
              try { await store.put(index, file); break; }
              catch (error) {
                if (attempt >= 6) throw error;
                await new Promise((r) => setTimeout(r, Math.min(30_000, 500 * 2 ** attempt)));
              }
            }
            await rm(file, { force: true });
            waiting--;
            if (paused && waiting < MAX_WAITING_SEGMENTS) { paused = false; child.kill("SIGCONT"); }
          });
          saving.catch(() => child.kill("SIGKILL"));
          if (waiting >= MAX_WAITING_SEGMENTS && !paused) { paused = true; child.kill("SIGSTOP"); }
        }
        await saving;
      },
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
  return { segments };
}

/** Turns the saved pieces into one MP4. No re-encoding, so this takes minutes even for a full game. */
export async function assembleFilm(input: { store: SegmentStore; segments: number; output: Writable; signal: AbortSignal }): Promise<FilmLength> {
  const { store, segments, output, signal } = input;
  let length: FilmLength | undefined;
  async function* pieces() {
    for (let i = 0; i < segments; i++) yield* await store.read(i);
  }
  try {
    await runFfmpeg([
      "-hide_banner", "-loglevel", "warning", "-nostats", "-progress", "pipe:2", "-f", "mpegts", "-i", "pipe:0",
      "-map", "0:v:0", "-map", "0:a:0", "-c", "copy", "-bsf:a", "aac_adtstoasc", ...FRAGMENTED_MP4,
      ...PACKET_LIST,
    ], {
      signal,
      work: async (child) => {
        [length] = await Promise.all([
          measurePackets(child.stdio[3] as unknown as Readable),
          pipeline(Readable.from(pieces()), child.stdin),
          pipeline(child.stdout, output),
        ]);
      },
    });
  } catch (error) { output.destroy(error as Error); throw error; }
  return length!;
}
