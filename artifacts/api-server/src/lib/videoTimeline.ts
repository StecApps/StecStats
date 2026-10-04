/**
 * A successful ffmpeg exit is not sufficient: a frame-count reset can create
 * a playable MP4 whose video ends far before its audio and recorded events.
 */
export function assertContinuousVideoDurations(
  streams: Array<{ codec_type?: string; duration?: string | number }>,
  expectedDurationSeconds?: number,
): void {
  const video = Number(streams.find(stream => stream.codec_type === "video")?.duration);
  if (!Number.isFinite(video) || video <= 0) {
    throw new Error("Merged video has no valid video duration");
  }
  // Matching audio/video alone can still accept an equally truncated pair.
  // The master must cover the full measured timeline of every input recording.
  if (expectedDurationSeconds !== undefined && (
    !Number.isFinite(expectedDurationSeconds) || expectedDurationSeconds <= 0
    || Math.abs(video - expectedDurationSeconds) > 2
  )) {
    throw new Error("Merged video does not cover the original recordings; original recordings were preserved");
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
    // The demuxer already supplies the continuous source offsets. Do not
    // subtract STARTPTS: a resolution change reinitializes the filter and
    // rebases the second recording to zero, so its frames are all dropped.
    // Likewise, N/(30*TB) would compress low-frame-rate recordings.
    "-vf", "fps=30",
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

export function buildContinuousConcatList(
  sources: Array<{ path: string; durationSeconds: number }>,
): string {
  return sources.map(source => {
    if (!Number.isFinite(source.durationSeconds) || source.durationSeconds <= 0) {
      throw new Error("Concat source requires its actual recorded duration");
    }
    const escapedPath = source.path.replace(/'/g, "'\\''");
    return `file '${escapedPath}'\nduration ${source.durationSeconds.toFixed(6)}`;
  }).join("\n");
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