import { describe, expect, it, vi } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeBrandedInit } from "./brandedFilmInit";

vi.mock("node:child_process", async () => ({
  ...await vi.importActual<typeof import("node:child_process")>("node:child_process"),
  spawn: vi.fn(() => { throw new Error("Film startup must not launch an external processor"); }),
}));

describe("branded HLS initialization", () => {
  it("normalizes legacy decoder level and SPS clock without changing fragment timescales or frames", async () => {
    const source = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=black:s=320x180:r=30",
      "-f", "lavfi", "-i", "sine=sample_rate=44100", "-t", "2.3", "-c:v", "libx264",
      "-preset", "ultrafast", "-threads", "1", "-video_track_timescale", "15360",
      "-level:v", "6.2", "-c:a", "aac",
      "-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", "pipe:1"]);
    const original = execFileSync("ffmpeg", ["-v", "error", "-i", "pipe:0", "-c", "copy",
      "-bsf:v", "h264_metadata=tick_rate=30720", "-video_track_timescale", "15360",
      "-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", "pipe:1"], { input: source });
    const before = Buffer.from(original), init = await normalizeBrandedInit(original);
    expect(original).toEqual(before);
    const moov = original.indexOf(Buffer.from("moov")) - 4;
    const end = moov + original.readUInt32BE(moov);
    const combined = Buffer.concat([init, original.subarray(end)]);
    const dir = mkdtempSync(path.join(os.tmpdir(), "normalized-init-"));
    try {
      const file = path.join(dir, "test.mp4"); writeFileSync(file, combined);
      const info = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-count_frames", "-show_streams",
        "-of", "json", file], { encoding: "utf8" }));
      expect(info.streams[0]).toMatchObject({ level: 42, width: 320, height: 180, nb_read_frames: "69" });
      expect(info.streams[0].time_base).toBe("1/15360");
      expect(info.streams[1].time_base).toBe("1/44100");
      const trace = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "info", "-i", file,
        "-map", "0:v:0", "-c", "copy", "-bsf:v", "trace_headers", "-f", "null", "-"],
        { encoding: "utf8", maxBuffer: 4_000_000 });
      // A complete fragment stream remains decodable with the separate init.
      execFileSync("ffmpeg", ["-v", "error", "-i", file, "-f", "null", "-"]);
      expect(trace.status).toBe(0);
      expect(trace.stderr).toMatch(/time_scale[^\n]*= 60\b/);
      const config = init.indexOf(Buffer.from("avcC")) + 4;
      expect(init[config + 3]).toBe(42);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);
});
