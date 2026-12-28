import { execFile, spawn } from "node:child_process";
import type { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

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
    "-metadata", "title=StecStats Full Game",
    ...(container === "mp4"
      ? ["-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-f", "mp4"]
      : ["-f", "webm"]),
    "pipe:1",
  ];
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** The sharpest part sets the picture size; the others are fitted inside it, never stretched. */
export function joinedPictureSize(sources: Array<{ width: number; height: number }>): { width: number; height: number } {
  const best = sources.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a));
  const scale = Math.min(1, MAX_LONG_EDGE / Math.max(best.width, best.height));
  return { width: even(best.width * scale), height: even(best.height * scale) };
}

/**
 * One continuous H.264/AAC film. Every part is held to exactly its measured
 * length (last frame held, silence added), so a play tagged in a later part
 * lands on the right frame. Written as fragmented MP4 straight to storage:
 * production /tmp is RAM, and two game halves do not fit in it.
 */
export function joinFilmArgs(sources: ProbedSource[]): string[] {
  const { width, height } = joinedPictureSize(sources);
  const inputs = sources.flatMap((source) => [
    // A later part waits, connected, while the earlier one encodes. If storage
    // drops that idle connection, continue from the same byte.
    "-reconnect", "1", "-reconnect_on_network_error", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "30",
    "-threads", "1", "-fflags", "+genpts", "-i", source.url,
  ]);
  const chains = sources.map((source, i) => {
    const seconds = (source.durationMs / 1000).toFixed(3);
    const video = `[${i}:v:0]scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,`
      + `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30:start_time=0,format=yuv420p,`
      + `tpad=stop_mode=clone:stop_duration=${seconds},trim=duration=${seconds},setpts=PTS-STARTPTS[v${i}]`;
    const audio = source.hasAudio
      ? `[${i}:a:0]aresample=44100:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo,`
        + `apad=whole_dur=${seconds},atrim=duration=${seconds},asetpts=PTS-STARTPTS[a${i}]`
      : `anullsrc=r=44100:cl=stereo,aformat=sample_fmts=fltp,atrim=duration=${seconds},asetpts=PTS-STARTPTS[a${i}]`;
    return `${video};${audio}`;
  });
  const joined = sources.map((_, i) => `[v${i}][a${i}]`).join("") + `concat=n=${sources.length}:v=1:a=1[v][a]`;
  return [
    "-hide_banner", "-loglevel", "warning", "-nostdin",
    ...inputs,
    "-filter_complex_threads", "1", "-filter_complex", [...chains, joined].join(";"),
    "-map", "[v]", "-map", "[a]",
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "21", "-threads", "1",
    "-r", "30", "-fps_mode", "cfr", "-g", "60",
    "-c:a", "aac", "-b:a", "128k", "-ac", "2",
    "-metadata", "title=StecStats Full Game",
    "-progress", "pipe:2", "-nostats",
    "-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", "pipe:1",
  ];
}

export async function joinFilms(input: {
  sources: JoinSource[];
  output: Writable;
  signal: AbortSignal;
  onProgress?: (percent: number) => void;
  /** Kill a join that has produced no new footage for this long. */
  stallTimeoutMs?: number;
  /** From sharedFormat: put the parts end to end without re-encoding. */
  copy?: CopyFormat | null;
}): Promise<void> {
  const { sources, output, signal, onProgress, copy, stallTimeoutMs = 10 * 60_000 } = input;
  const probed: ProbedSource[] = [];
  if (!copy) for (const source of sources) probed.push({ ...source, ...(await probe(source.url, signal)) });
  signal.throwIfAborted();
  const totalMs = sources.reduce((sum, source) => sum + source.durationMs, 0);

  await new Promise<void>((resolve, reject) => {
    // Lowest priority: live games and playback come first on a one-CPU server.
    const child = spawn("nice", ["-n", "15", "ffmpeg", ...(copy ? copyFilmArgs(copy) : joinFilmArgs(probed))], { stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.on("error", () => { /* it stopped early; its exit says why */ });
    child.stdin.end(copy ? copyList(sources) : "");
    let errorTail = "";
    let pending = "";
    let doneMs = 0;
    let movedAt = Date.now();
    let failure: Error | null = null;
    const stop = (error: Error) => { failure ??= error; child.kill("SIGKILL"); };
    const abort = () => stop(new Error("Join cancelled"));
    signal.addEventListener("abort", abort, { once: true });
    const watchdog = setInterval(() => {
      if (Date.now() - movedAt > stallTimeoutMs) stop(new Error("Joining stopped making progress"));
    }, 15_000);
    const transfer = pipeline(child.stdout, output);
    transfer.catch((error) => stop(error instanceof Error ? error : new Error(String(error))));
    child.stderr.on("data", (chunk: Buffer) => {
      pending += chunk.toString();
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const match = /^out_time_us=(\d+)$/.exec(line);
        if (match) {
          const ms = Number(match[1]) / 1000;
          if (ms > doneMs) {
            doneMs = ms;
            movedAt = Date.now();
            onProgress?.(Math.min(99, Math.floor((ms / totalMs) * 100)));
          }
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
    child.on("error", (error) => { output.destroy(error); settle(error); });
    child.on("close", (code) => {
      if (code === 0 && !failure) transfer.then(() => settle(), settle);
      else {
        const error = failure ?? new Error(`Joining the film failed (${code}): ${errorTail.slice(-600)}`);
        output.destroy(error);
        settle(error);
      }
    });
  });
}
