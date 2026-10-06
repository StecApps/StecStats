import path from "node:path";
import { existsSync } from "node:fs";

const bundledLogo = path.resolve(import.meta.dirname, "..", "assets", "watermark.png");
export const FILM_WATERMARK_PATH = existsSync(bundledLogo)
  ? bundledLogo : path.resolve(import.meta.dirname, "..", "..", "assets", "watermark.png");

/** A single continuous encode; no full source/output is buffered in tmpfs. */
export function brandedFilmArgs(sourceUrl: string, logoPath = FILM_WATERMARK_PATH): string[] {
  return [
    "-hide_banner", "-loglevel", "warning", "-nostdin",
    "-threads", "1", "-i", sourceUrl,
    "-loop", "1", "-framerate", "1", "-i", logoPath,
    "-filter_complex_threads", "1",
    "-filter_complex",
    "[0:v]scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1,setpts=PTS-STARTPTS[main];" +
    "[1:v][main]scale2ref=w=oh*mdar:h='min(iw,ih)*0.055'[logo][base];" +
    "[logo]format=rgba,colorchannelmixer=aa=0.75[mark];" +
    "[base][mark]overlay=x=W-w-W*0.02:y=H*0.02:shortest=1,format=yuv420p[out]",
    "-map", "[out]", "-map", "0:a?",
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
    // MediaRecorder VFR inputs can advertise a 15360fps timebase. Without an
    // explicit rate x264 declares level 6.2, which phone browsers can reject.
    "-threads", "1", "-r", "30", "-fps_mode", "cfr", "-g", "60",
    "-c:a", "aac", "-b:a", "128k", "-af", "aresample=async=1:first_pts=0",
    "-metadata:s:v:0", "rotate=0", "-metadata", "title=StecStats Full Game",
    "-progress", "pipe:2", "-nostats",
    // Fragmented MP4 can be written incrementally to GCS instead of a multi-GB
    // RAM-backed local file. It retains one continuous H.264/AAC timeline.
    "-movflags", "+frag_keyframe+empty_moov+default_base_moof",
    "-f", "mp4", "pipe:1",
  ];
}