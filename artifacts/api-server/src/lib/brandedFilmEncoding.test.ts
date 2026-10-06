import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { brandedFilmArgs, FILM_WATERMARK_PATH } from "./brandedFilmEncoding";

describe("branded full-film encoding", () => {
  it.each(["320x180", "180x320"])("produces a continuous watermarked MP4 with original audio at %s", size => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "film-brand-test-"));
    try {
      const source = path.join(dir, "source.mp4"), result = path.join(dir, "branded.mp4");
      execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `color=black:s=${size}:r=30`,
        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "3",
        "-c:v", "libx264", "-threads", "1", "-c:a", "aac", "-y", source]);
      const video = execFileSync("ffmpeg", brandedFilmArgs(source, FILM_WATERMARK_PATH), { maxBuffer: 8 * 1024 * 1024 });
      writeFileSync(result, video);
      const info = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-count_frames", "-show_streams", "-show_format", "-of", "json", result], { encoding: "utf8" }));
      const v = info.streams.find((s: any) => s.codec_type === "video");
      expect(v.codec_name).toBe("h264");
      expect(v.r_frame_rate).toBe("30/1");
      expect(v.level).toBeLessThanOrEqual(42);
      expect(`${v.width}x${v.height}`).toBe(size);
      expect(Number(v.nb_read_frames)).toBe(90);
      expect(Number(info.format.duration)).toBeGreaterThanOrEqual(3);
      expect(Number(info.format.duration)).toBeLessThan(3.2);
      expect(info.streams.find((s: any) => s.codec_type === "audio").codec_name).toBe("aac");
      const pixels = execFileSync("ffmpeg", ["-v", "error", "-ss", "1", "-i", result,
        "-frames:v", "1", "-vf", "crop=iw/2:ih/5:iw/2:0", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
      // A black source must contain visible orange/white branding in the corner.
      expect([...pixels].filter(value => value > 80).length).toBeGreaterThan(30);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);
});