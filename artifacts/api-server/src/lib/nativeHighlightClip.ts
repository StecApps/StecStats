/** Shared by standalone highlight encoding and its real-media regression tests. */
export function nativeHighlightClipArgs(segmentPath: string, clipPath: string, hasAudio: boolean): string[] {
  const args = ["-y", "-i", segmentPath];
  if (!hasAudio) {
    args.push("-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100");
  }
  return args.concat(
    "-map", "0:v:0",
    "-map", hasAudio ? "0:a:0?" : "1:a:0",
    // format/pix_fmt alone do not clear inherited full-range H.264 metadata.
    // Convert sample values AND mark the encoded stream as limited-range.
    "-vf", "fps=30,scale=in_range=auto:out_range=tv,format=yuv420p",
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-profile:v", "main",
    "-pix_fmt", "yuv420p",
    "-color_range", "tv",
    "-r", "30",
    "-vsync", "cfr",
    "-c:a", "aac",
    "-ar", "44100",
    "-ac", "2",
    "-b:a", "128k",
    "-shortest",
    "-movflags", "+faststart",
    clipPath,
  );
}

export const NATIVE_HIGHLIGHT_PROBE_ENTRIES =
  "format=duration:stream=codec_type,codec_name,profile,pix_fmt,color_range,avg_frame_rate";

export type NativeHighlightProbe = {
  format?: { duration?: string };
  streams?: Array<{
    codec_type?: string;
    codec_name?: string;
    profile?: string;
    pix_fmt?: string;
    color_range?: string;
    avg_frame_rate?: string;
  }>;
};

/** Fail closed, reporting every rejected property rather than a generic error. */
export function validateNativeHighlightClip(probe: NativeHighlightProbe): number {
  const video = probe.streams?.find((stream) => stream.codec_type === "video");
  const audio = probe.streams?.find((stream) => stream.codec_type === "audio");
  const durationMs = Math.round(Number(probe.format?.duration) * 1000);
  const [numerator, denominator] = String(video?.avg_frame_rate ?? "").split("/").map(Number);
  const frameRate = denominator ? numerator / denominator : numerator;
  const failures: string[] = [];
  const actual = (value: unknown) => value == null ? "missing" : String(value);
  if (video?.codec_name !== "h264") failures.push(`video codec=${actual(video?.codec_name)} (expected h264)`);
  if (video?.pix_fmt !== "yuv420p") failures.push(`pixel format=${actual(video?.pix_fmt)} (expected yuv420p)`);
  // H.264 may omit the optional range description for its default limited
  // range. Reject an explicit full-range signal, not a valid default.
  if (video?.color_range === "pc") failures.push("color range=pc (expected tv/limited)");
  if (!["Main", "High", "Constrained Baseline", "Baseline"].includes(video?.profile ?? "")) {
    failures.push(`video profile=${actual(video?.profile)} (expected Main, High or Baseline)`);
  }
  if (!Number.isFinite(frameRate) || Math.abs(frameRate - 30) > 0.01) {
    failures.push(`frame rate=${actual(video?.avg_frame_rate)} (expected 30 fps)`);
  }
  if (audio?.codec_name !== "aac") failures.push(`audio codec=${actual(audio?.codec_name)} (expected aac)`);
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    failures.push(`duration=${actual(probe.format?.duration)} (expected positive seconds)`);
  }
  if (failures.length) {
    throw new Error(`Standalone highlight clip failed Apple playback validation: ${failures.join("; ")}`);
  }
  return durationMs;
}
