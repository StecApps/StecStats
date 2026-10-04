/**
 * A successful ffmpeg exit is not sufficient: a frame-count reset can create
 * a playable MP4 whose video ends far before its audio and recorded events.
 */
export function assertContinuousVideoDurations(
  streams: Array<{ codec_type?: string; duration?: string | number }>,
): void {
  const video = Number(streams.find(stream => stream.codec_type === "video")?.duration);
  if (!Number.isFinite(video) || video <= 0) {
    throw new Error("Merged video has no valid video duration");
  }
  const audioStream = streams.find(stream => stream.codec_type === "audio");
  if (!audioStream) return;
  const audio = Number(audioStream.duration);
  if (!Number.isFinite(audio) || audio <= 0 || Math.abs(video - audio) > 2) {
    throw new Error("Merged video and audio timelines do not match; original recordings were preserved");
  }
}

export function buildContinuousConcatArgs(
  concatListPath: string,
  outPath: string,
): string[] {
  return [
    "-y",
    "-fflags", "+genpts",
    "-f", "concat",
    "-safe", "0",
    "-i", concatListPath,
    // Preserve elapsed capture time, then duplicate/drop frames to reach CFR.
    // N/(30*TB) compresses a 10-fps recording to one third of its duration.
    "-vf", "setpts=PTS-STARTPTS,fps=30",
    "-af", "aresample=async=1:first_pts=0,asetpts=N/SR/TB",
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-crf", "23",
    "-profile:v", "main",
    "-pix_fmt", "yuv420p",
    "-r", "30",
    "-c:a", "aac",
    "-ar", "44100",
    "-b:a", "128k",
    "-ac", "2",
    "-avoid_negative_ts", "make_zero",
    "-movflags", "+faststart",
    outPath,
  ];
}

export function buildContinuous720pEncodeArgs(): string[] {
  return [
    "-vf", "scale=-2:720,setpts=PTS-STARTPTS,fps=30",
    "-af", "aresample=async=1:first_pts=0,asetpts=N/SR/TB",
    "-c:v", "libx264",
    "-crf", "23",
    "-preset", "veryfast",
    "-profile:v", "main",
    "-pix_fmt", "yuv420p",
    "-r", "30",
    "-c:a", "aac",
    "-ar", "44100",
    "-b:a", "128k",
    "-ac", "2",
    "-avoid_negative_ts", "make_zero",
    "-movflags", "+faststart",
  ];
}