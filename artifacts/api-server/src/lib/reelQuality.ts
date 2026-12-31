/**
 * How a reel is encoded.
 *
 * STANDARD_REEL is how reels were made until December 2026: 720p, and the picture is encoded
 * again when the clips are joined and again for the streaming copy.
 *
 * The other two encode the picture exactly once, when a clip is cut from the
 * film. Joining, the streaming copy and the single clips all reuse that picture.
 */
export interface ReelQuality {
  name: "standard" | "sharp-1080" | "sharp-720";
  /** Long and short side of the largest picture this reel may have. */
  longSide: number;
  shortSide: number;
  /** Encode once and reuse the picture everywhere after that. */
  encodeOnce: boolean;
}

export const STANDARD_REEL: ReelQuality = { name: "standard", longSide: 1280, shortSide: 720, encodeOnce: false };
export const SHARP_1080_REEL: ReelQuality = { name: "sharp-1080", longSide: 1920, shortSide: 1080, encodeOnce: true };
export const SHARP_720_REEL: ReelQuality = { name: "sharp-720", longSide: 1280, shortSide: 720, encodeOnce: true };

/** What every new game reel is made in. Team reels, which mix films, stay standard. */
export const GAME_REEL_QUALITY: ReelQuality = SHARP_1080_REEL;

export const REEL_FPS = 30;
const AUDIO_RATE = 44_100;

/**
 * The one size every clip of a reel gets, taken from the film's own size. It
 * shrinks to fit and never enlarges: a 720p film stays 720p in a 1080p reel.
 */
export function sharpReelSize(quality: ReelQuality, filmWidth: number, filmHeight: number): { width: number; height: number } {
  const [w, h] = filmWidth >= filmHeight ? [quality.longSide, quality.shortSide] : [quality.shortSide, quality.longSide];
  const scale = Math.min(1, w / filmWidth, h / filmHeight);
  const even = (side: number) => Math.max(2, Math.round((side * scale) / 2) * 2);
  return { width: even(filmWidth), height: even(filmHeight) };
}

/**
 * Clips are joined without encoding again, so they must all be the same size,
 * even when the camera changed size partway through the game.
 */
export function sharpScaleFilter({ width, height }: { width: number; height: number }): string {
  return `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=bicubic:in_range=auto:out_range=tv,`
    + `pad=${width}:${height}:-1:-1,setsar=1`;
}

/** Height that captions and the logo are sized from. Upright reels use their short side. */
export function reelPictureHeight(quality: ReelQuality, filmWidth: number, filmHeight: number): number {
  if (!quality.encodeOnce) return quality.shortSide;
  const { width, height } = sharpReelSize(quality, filmWidth, filmHeight);
  return Math.min(width, height);
}

/** The one time the picture is encoded. A keyframe every 2 s lets the streaming copy be cut without encoding. */
export function sharpClipVideoArgs(quality: ReelQuality): string[] {
  // Scored on a real game against the film (1.0 = identical): 720p today 0.956 at 2.0 Mbit/s; 1080p 0.985 at
  // crf 22 (5.7 Mbit/s), 0.981 at 24 (4.6), 0.975 at 26 (3.6). Phones on slow internet need the smaller file.
  const [crf, rate, buffer] = quality.longSide > 1280 ? ["25", "6000k", "12000k"] : ["22", "4500k", "9000k"];
  return [
    "-r", String(REEL_FPS), "-vsync", "cfr",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", crf, "-maxrate", rate, "-bufsize", buffer,
    "-profile:v", "high", "-pix_fmt", "yuv420p", "-color_range", "tv",
    "-g", String(REEL_FPS * 2), "-video_track_timescale", String(REEL_FPS * 512),
  ];
}

/**
 * The lighter copy the website switches to when a connection can't keep up with
 * the reel. It fits 854x480 (480x854 upright) and stays under about 0.9 Mbit/s with
 * sound: a slow connection measured in December 2026 gave around 1. Same frames
 * at the same times as the reel, so a viewer can switch partway through.
 */
export function lightReelArgs(reelPath: string, outPath: string): string[] {
  return [
    "-y", "-i", reelPath, "-map", "0:v:0", "-map", "0:a:0?",
    "-vf", "scale=w='if(gte(iw,ih),min(854,iw),-2)':h='if(gte(iw,ih),-2,min(854,ih))':flags=bicubic,setsar=1",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-maxrate", "750k", "-bufsize", "1500k",
    "-profile:v", "high", "-pix_fmt", "yuv420p", "-g", String(REEL_FPS * 2),
    "-c:a", "aac", "-ar", String(AUDIO_RATE), "-b:a", "96k", "-ac", "2",
    "-movflags", "+faststart", outPath,
  ];
}

/** Uncompressed until the reel is joined, so the sound is also encoded once. */
export function sharpClipAudioArgs(hasAudio: boolean): string[] {
  return hasAudio
    ? ["-map", "0:a:0?", "-af", "aresample=async=1:first_pts=0,apad", "-c:a", "pcm_s16le", "-ar", String(AUDIO_RATE), "-ac", "2"]
    : ["-an"];
}

/** Whole frames only, so clips meet without a gap or an overlap. */
export function wholeFrames(seconds: number): number {
  return Math.max(1, Math.round(seconds * REEL_FPS)) / REEL_FPS;
}

/** The concat list: each clip lasts exactly as long as its own frames. */
export function sharpConcatList(clips: { path: string; frames: number }[]): string {
  return ["ffconcat version 1.0", ...clips.flatMap(({ path, frames }) => [`file '${path}'`, `duration ${(frames / REEL_FPS).toFixed(6)}`])].join("\n");
}

/**
 * Joins the clips without touching the picture. The sound is one continuous
 * track, each clip's part cut to the length of its frames, so it can't drift.
 */
export function sharpJoinArgs(
  listPath: string,
  clips: { path: string; frames: number }[],
  hasAudio: boolean,
  musicTrackPath: string | undefined,
  outPath: string,
): string[] {
  const args = ["-y", "-f", "concat", "-safe", "0", "-i", listPath];
  const filters: string[] = [];
  let sound: string | null = null;
  if (hasAudio) {
    for (const clip of clips) args.push("-i", clip.path);
    clips.forEach(({ frames }, i) => {
      filters.push(`[${i + 1}:a]apad,atrim=end_sample=${Math.round((frames / REEL_FPS) * AUDIO_RATE)},asetpts=N/SR/TB[a${i}]`);
    });
    filters.push(`${clips.map((_, i) => `[a${i}]`).join("")}concat=n=${clips.length}:v=0:a=1[game]`);
    sound = "[game]";
  }
  if (musicTrackPath) {
    const music = hasAudio ? clips.length + 1 : 1;
    const seconds = clips.reduce((sum, clip) => sum + clip.frames, 0) / REEL_FPS;
    args.push("-stream_loop", "-1", "-i", musicTrackPath);
    filters.push(hasAudio
      ? `[${music}:a]asetpts=N/SR/TB[music];[game][music]amix=inputs=2:duration=first:weights=1 0.2[mixed]`
      : `[${music}:a]asetpts=N/SR/TB,volume=0.3,atrim=end=${seconds.toFixed(6)}[mixed]`);
    sound = "[mixed]";
  }
  args.push(...(filters.length ? ["-filter_complex", filters.join(";")] : []), "-map", "0:v:0", "-c:v", "copy");
  args.push(...(sound ? ["-map", sound, "-c:a", "aac", "-ar", String(AUDIO_RATE), "-b:a", "128k", "-ac", "2"] : ["-an"]));
  return [...args, "-movflags", "+faststart", outPath];
}

/** A clip on its own: same picture, sound packed as AAC (silent when the film has none). */
export function sharpNativeClipArgs(clip: { path: string; frames: number }, outPath: string, hasAudio: boolean): string[] {
  return [
    "-y", "-i", clip.path,
    ...(hasAudio ? [] : ["-f", "lavfi", "-i", `anullsrc=channel_layout=stereo:sample_rate=${AUDIO_RATE}`]),
    "-map", "0:v:0", "-map", hasAudio ? "0:a:0" : "1:a:0",
    "-c:v", "copy", "-c:a", "aac", "-ar", String(AUDIO_RATE), "-ac", "2", "-b:a", "128k",
    "-t", (clip.frames / REEL_FPS).toFixed(6), "-movflags", "+faststart", outPath,
  ];
}
