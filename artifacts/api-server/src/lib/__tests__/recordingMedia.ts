import { execFileSync } from "node:child_process";

export function ffmpeg(args: string[]) {
  return execFileSync("ffmpeg", ["-v", "error", "-threads", "2", ...args], {
    maxBuffer: 32 * 1024 * 1024, timeout: 120_000,
  });
}

/** Packet endpoints, NOT the often absent/inaccurate container duration. */
export function packets(file: string, stream = "v:0") {
  const parsed = JSON.parse(execFileSync("ffprobe", [
    "-v", "error", "-select_streams", stream, "-show_packets", "-show_streams",
    "-show_entries", "packet=pts_time,duration_time:stream=codec_name,codec_type", "-of", "json", file,
  ], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
  const values = parsed.packets.map((p: { pts_time: string; duration_time?: string }) =>
    ({ start: Number(p.pts_time), duration: Number(p.duration_time ?? 0) }));
  if (!values.length || values.some((p: { start: number }) => !Number.isFinite(p.start))) {
    throw new Error(`No valid ${stream} packets: ${file}`);
  }
  const start = values.reduce((min: number, p: { start: number }) => Math.min(min, p.start), Infinity);
  const end = values.reduce((max: number, p: { start: number; duration: number }) => Math.max(max, p.start + p.duration), -Infinity);
  let maxGap = 0;
  let steadyMaxGap = 0;
  const ordered = values.map((p: { start: number }) => p.start).sort((a: number, b: number) => a - b);
  for (let i = 1; i < ordered.length; i++) {
    const gap = ordered[i] - ordered[i - 1];
    maxGap = Math.max(maxGap, gap);
    // Native encoder/JIT startup in headless Chromium is bursty. Preserve its
    // raw measurement, but apply the tighter cadence gate after startup.
    if (ordered[i - 1] - start >= 3) steadyMaxGap = Math.max(steadyMaxGap, gap);
  }
  return { codec: parsed.streams[0].codec_name as string, start, end, duration: end - start, count: values.length, maxGap, steadyMaxGap };
}

/** Decode the generated clock from pixels after the default 1.3x page zoom. */
export function marker(file: string, seconds: number): number {
  const pixels = ffmpeg([
    "-ss", seconds.toFixed(3), "-i", file, "-frames:v", "1",
    "-vf", "scale=640:360", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
  ]);
  if (pixels.length !== 640 * 360 * 3) throw new Error(`Missing frame at ${seconds}s in ${file}`);
  let tick = 0;
  for (let bit = 0; bit < 16; bit++) {
    const x = Math.round(320 + (132.5 + bit * 25 - 320) * 1.3);
    const offset = (180 * 640 + x) * 3;
    if ((pixels[offset] + pixels[offset + 1] + pixels[offset + 2]) / 3 > 128) tick |= 1 << bit;
  }
  return tick / 10;
}
