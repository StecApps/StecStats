import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  nativeHighlightClipArgs,
  NATIVE_HIGHLIGHT_PROBE_ENTRIES,
  validateNativeHighlightClip,
  type NativeHighlightProbe,
} from "../nativeHighlightClip";

const exec = promisify(execFile);
const valid = (): NativeHighlightProbe => ({
  format: { duration: "20" },
  streams: [
    { codec_type: "video", codec_name: "h264", profile: "Main", pix_fmt: "yuv420p", color_range: "tv", avg_frame_rate: "30/1" },
    { codec_type: "audio", codec_name: "aac" },
  ],
});

describe("standalone highlight playback validation", () => {
  it("keeps the positive-duration H264/AAC 30fps validation", () => {
    expect(validateNativeHighlightClip(valid())).toBe(20_000);
  });

  it.each([
    ["codec_name", "hevc", "video codec=hevc"],
    ["pix_fmt", "yuvj420p", "pixel format=yuvj420p"],
    ["color_range", "pc", "color range=pc"],
    ["profile", "Main 10", "video profile=Main 10"],
    ["avg_frame_rate", "24/1", "frame rate=24/1"],
  ])("names the failing video property %s", (property, value, message) => {
    const probe = valid();
    Object.assign(probe.streams![0]!, { [property]: value });
    expect(() => validateNativeHighlightClip(probe)).toThrow(message);
  });

  it("names missing audio and invalid duration together", () => {
    const probe = valid();
    probe.streams!.pop();
    probe.format!.duration = "NaN";
    expect(() => validateNativeHighlightClip(probe)).toThrow(/audio codec=missing.*duration=NaN/);
  });

  it("rejects missing streams and zero duration", () => {
    expect(() => validateNativeHighlightClip({ format: { duration: "0" } }))
      .toThrow(/video codec=missing.*duration=0/);
  });

  it.each([
    { range: "pc", hasAudio: true },
    { range: "pc", hasAudio: false },
    { range: "tv", hasAudio: true },
  ])("encodes real $range-range media (audio=$hasAudio) to validated limited-range video", async ({ range, hasAudio }) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "native-highlight-test-"));
    const source = path.join(dir, "source.ts");
    const output = path.join(dir, "clip.mp4");
    const probe = async (file: string): Promise<NativeHighlightProbe> => {
      const { stdout } = await exec("ffprobe", [
        "-v", "error", "-show_entries", NATIVE_HIGHLIGHT_PROBE_ENTRIES, "-of", "json", file,
      ]);
      return JSON.parse(stdout);
    };
    try {
      // A tiny TS fixture matches the generator's intermediate, including
      // the full-range metadata that used to survive format=yuv420p alone.
      await exec("ffmpeg", [
        "-v", "error", "-y",
        "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=30",
        ...(hasAudio ? ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100"] : []),
        "-t", "1", "-vf", `scale=out_range=${range},format=yuv420p`,
        "-c:v", "libx264", "-threads", "1", "-profile:v", "main",
        "-color_range", range,
        ...(hasAudio ? ["-c:a", "aac"] : ["-an"]),
        "-f", "mpegts", source,
      ], { timeout: 30_000 });
      const inputProbe = await probe(source);
      const inputVideo = inputProbe.streams!.find(s => s.codec_type === "video")!;
      if (range === "pc") {
        expect(inputVideo.color_range).toBe("pc");
        expect(inputVideo.pix_fmt).toBe("yuvj420p");
        expect(() => validateNativeHighlightClip(inputProbe)).toThrow("pixel format=yuvj420p");
      }
      await exec("ffmpeg", ["-v", "error", ...nativeHighlightClipArgs(source, output, hasAudio)], { timeout: 30_000 });
      const result = await probe(output);
      const outputVideo = result.streams!.find(s => s.codec_type === "video")!;
      expect(outputVideo.pix_fmt).toBe("yuv420p");
      expect(outputVideo.color_range).not.toBe("pc");
      expect(validateNativeHighlightClip(result)).toBeGreaterThan(0);
      await exec("ffmpeg", ["-v", "error", "-i", output, "-f", "null", "-"], { timeout: 30_000 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
