import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildContinuous720pEncodeArgs,
  buildContinuousConcatArgs,
  buildContinuousConcatList,
  assertContinuousVideoDurations,
} from "../videoTimeline";
import { recordedFileDurationSeconds } from "../recordedFileDuration";

const exec = promisify(execFile);

describe("continuous video timeline ffmpeg arguments", () => {
  it("rejects a merged master whose video ends long before its audio", () => {
    expect(() => assertContinuousVideoDurations([
      { codec_type: "video", duration: "1094.8" },
      { codec_type: "audio", duration: "3201.64" },
    ])).toThrow("timelines do not match");
    expect(() => assertContinuousVideoDurations([
      { codec_type: "video", duration: "3201.60" },
      { codec_type: "audio", duration: "3201.64" },
    ])).not.toThrow();
    expect(() => assertContinuousVideoDurations([])).toThrow("no valid video duration");
    expect(() => assertContinuousVideoDurations([
      { codec_type: "video", duration: "30" },
    ])).not.toThrow();
  });
  it("rejects matching audio/video that both lost part of the original recordings", () => {
    const streams = [
      { codec_type: "video", duration: "60" },
      { codec_type: "audio", duration: "60.03" },
    ];
    expect(() => assertContinuousVideoDurations(streams, 90))
      .toThrow("does not cover the original recordings");
    expect(() => assertContinuousVideoDurations(streams, 60.05)).not.toThrow();
    expect(() => assertContinuousVideoDurations(streams, NaN)).toThrow();
  });

  it("re-encodes merged games instead of preserving clip discontinuities", () => {
    const args = buildContinuousConcatArgs("/tmp/list.txt", "/tmp/merged.mp4");

    expect(args).not.toContain("copy");
    expect(args).toContain("fps=30");
    expect(args[args.indexOf("-vf") + 1]).not.toContain("setpts=N/");
    expect(args[args.indexOf("-vf") + 1]).not.toContain("STARTPTS");
    expect(args).toContain("aresample=async=1:first_pts=0,asetpts=N/SR/TB");
    expect(args).toContain("libx264");
    expect(args).toContain("aac");
    expect(args.at(-1)).toBe("/tmp/merged.mp4");
  });

  it("forces a continuous 720p repair timeline", () => {
    const args = buildContinuous720pEncodeArgs();

    expect(args).not.toContain("copy");
    expect(args).toContain("scale=-2:720,setpts=PTS-STARTPTS,fps=30");
    expect(args[args.indexOf("-vf") + 1]).not.toContain("setpts=N/");
    expect(args).toContain("aresample=async=1:first_pts=0,asetpts=N/SR/TB");
    expect(args).toContain("yuv420p");
  });

  it("preserves elapsed time when durationless live WebM changes frame rate and resolution", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "merge-fps-test-"));
    try {
      const sources: string[] = [];
      for (const [i, rate] of [10, 24].entries()) {
        const source = path.join(dir, `source-${i}.webm`);
        await exec("ffmpeg", [
          "-v", "error", "-y",
          "-f", "lavfi", "-i", `testsrc2=size=${i === 0 ? "160x90" : "320x180"}:rate=${rate}:duration=2`,
          "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=2",
          "-c:v", "libvpx", "-deadline", "realtime", "-c:a", "libopus", "-live", "1", source,
        ]);
        sources.push(source);
      }
      const list = path.join(dir, "list.txt");
      const output = path.join(dir, "merged.mp4");
      const recordedSources = [];
      for (const source of sources) {
        const durationSeconds = await recordedFileDurationSeconds(source);
        expect(durationSeconds).toBeGreaterThan(1.9);
        expect(durationSeconds).toBeLessThan(2.2);
        recordedSources.push({ path: source, durationSeconds });
      }
      await fs.writeFile(list, buildContinuousConcatList(recordedSources));
      await exec("ffmpeg", buildContinuousConcatArgs(list, output));
      const { stdout } = await exec("ffprobe", [
        "-v", "error", "-show_entries", "stream=codec_type,duration",
        "-of", "json", output,
      ]);
      const streams = JSON.parse(stdout).streams as { codec_type: string; duration: string }[];
      assertContinuousVideoDurations(
        streams, recordedSources.reduce((sum, source) => sum + source.durationSeconds, 0),
      );
      const video = Number(streams.find(stream => stream.codec_type === "video")?.duration);
      const audio = Number(streams.find(stream => stream.codec_type === "audio")?.duration);
      expect(video).toBeGreaterThan(3.8);
      expect(video).toBeLessThan(4.3);
      expect(Math.abs(video - audio)).toBeLessThan(0.2);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
  it("refuses to concatenate a source with a missing or invalid duration", () => {
    for (const durationSeconds of [NaN, 0, -1]) {
      expect(() => buildContinuousConcatList([{ path: "/tmp/source.webm", durationSeconds }])).toThrow();
    }
    expect(buildContinuousConcatList([{ path: "/tmp/source.webm", durationSeconds: 12.5 }]))
      .toContain("duration 12.500000");
  });
});