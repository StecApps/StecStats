import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { concatSegments, encodeAndValidateNativeClip, reelHlsArgs, renderGameSegments } from "../highlightGenerator";
import { GAME_REEL_QUALITY, lightReelArgs, reelPictureHeight, SHARP_1080_REEL, sharpReelSize } from "../reelQuality";

let dir = "";
const probe = (file: string, entries: string) =>
  execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", entries, "-of", "csv=p=0", file]).toString().trim().split("\n");
/** A checksum of the encoded picture itself, so a second encode would show. */
const picture = (file: string) =>
  execFileSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:v:0", "-f", "md5", "-"]).toString();

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "reel-quality-"));
  for (const [name, size] of [["film", "1920x1080"], ["small", "1280x720"]]) {
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `testsrc2=s=${size}:r=30:d=30`, "-f", "lavfi", "-i", "sine=440:d=30",
      "-c:v", "libx264", "-preset", "ultrafast", "-g", "60", "-c:a", "aac", path.join(dir, `${name}.mp4`)]);
  }
}, 60_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const plays = [10_033, 25_000].map((videoTimestampMs) => ({ videoTimestampMs, playerId: 1, statField: "twoMade" }));
const cut = (film: string, out: string) => {
  mkdirSync(out, { recursive: true });
  return renderGameSegments(path.join(dir, `${film}.mp4`), out, "g", plays, new Map([[1, "Jordan Lee"]]), 0, undefined, undefined, 30_000,
    undefined, undefined, undefined, path.resolve(import.meta.dirname, "../../../assets/watermark.png"), SHARP_1080_REEL);
};

describe("the lighter copy", () => {
  it("has the reel's own frames and times, fits a slow connection, and is never enlarged", () => {
    for (const [name, filter, size] of [["wide", "null", "854,480"], ["upright", "transpose", "480,854"], ["tiny", "scale=640:360", "640,360"]] as const) {
      const reel = path.join(dir, `${name}-reel.mp4`);
      const light = path.join(dir, `${name}-light.mp4`);
      // Noise is the hardest picture to shrink, so this checks the ceiling and not a lucky easy film.
      execFileSync("ffmpeg", ["-v", "error", "-i", path.join(dir, "film.mp4"), "-t", "20", "-vf", `${filter},noise=alls=40:allf=t`,
        "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "copy", reel]);
      execFileSync("ffmpeg", ["-v", "error", ...lightReelArgs(reel, light)]);
      expect(probe(light, "stream=width,height")).toEqual([size]);
      const times = (file: string) => probe(file, "packet=pts_time").map((t) => parseFloat(t).toFixed(2)).sort();
      expect(times(light)).toEqual(times(reel));
      expect((statSync(light).size * 8) / 20).toBeLessThan(950_000);
    }
  }, 120_000);
});

describe("1080p reels", () => {
  it("are what new game reels get", () => expect(GAME_REEL_QUALITY).toBe(SHARP_1080_REEL));

  it("give every clip the film's size, also when the camera changes size partway", async () => {
    const out = path.join(dir, "mixed-out");
    mkdirSync(out);
    // MPEG-TS files can simply follow each other, which leaves one film with two picture sizes.
    const parts = ["film", "small"].map((name) => execFileSync("ffmpeg", ["-v", "error", "-i", path.join(dir, `${name}.mp4`), "-c", "copy",
      "-output_ts_offset", name === "film" ? "0" : "30", "-f", "mpegts", "-"], { maxBuffer: 1024 ** 3 }));
    const film = path.join(dir, "mixed.ts");
    writeFileSync(film, Buffer.concat(parts));
    const { segPaths, hasAudio } = await renderGameSegments(film, out, "g", [plays[0]!, { ...plays[0]!, videoTimestampMs: 50_000 }], new Map([[1, "Jordan Lee"]]), 0,
      undefined, undefined, 60_000, undefined, undefined, undefined, path.resolve(import.meta.dirname, "../../../assets/watermark.png"), SHARP_1080_REEL);
    expect(segPaths.map((p) => probe(p, "stream=width,height")[0])).toEqual(["1920,1080", "1920,1080"]);
    const reel = path.join(out, "reel.mp4");
    await concatSegments(segPaths, out, reel, hasAudio, undefined, undefined, SHARP_1080_REEL);
    expect(probe(reel, "stream=nb_frames")).toEqual(["660"]);
    // Every frame of the joined reel can be read.
    expect(execFileSync("ffmpeg", ["-v", "error", "-i", reel, "-f", "null", "-"], { stdio: ["ignore", "pipe", "pipe"] }).toString()).toBe("");
  }, 120_000);

  it("keep one even timeline and encode the picture once", async () => {
    const out = path.join(dir, "out");
    const { segPaths, hasAudio } = await cut("film", out);
    const reel = path.join(out, "reel.mp4");
    await concatSegments(segPaths, out, reel, hasAudio, undefined, undefined, SHARP_1080_REEL);
    expect(probe(reel, "stream=width,height")).toEqual(["1920,1080"]);
    const times = probe(reel, "packet=pts_time").map((t) => parseFloat(t)).sort((a, b) => a - b);
    expect(times).toHaveLength(660);
    expect(Math.max(...times.slice(1).map((t, i) => t - times[i]!))).toBeLessThan(0.035);

    const hls = path.join(out, "hls");
    mkdirSync(hls);
    execFileSync("ffmpeg", ["-v", "error", ...reelHlsArgs(reel, hls, SHARP_1080_REEL)]);
    expect(picture(path.join(hls, "index.m3u8"))).toBe(picture(reel));
    const lengths = [...readFileSync(path.join(hls, "index.m3u8"), "utf8").matchAll(/EXTINF:([\d.]+)/g)].map((m) => Number(m[1]));
    expect(Math.max(...lengths)).toBeLessThanOrEqual(6);

    const clip = path.join(out, "clip.mp4");
    expect(await encodeAndValidateNativeClip(segPaths[0]!, clip, hasAudio, new AbortController().signal, SHARP_1080_REEL)).toBe(11_000);
    expect(picture(clip)).toBe(picture(segPaths[0]!));
  }, 120_000);

  it("never enlarge a 720p film", async () => {
    const { segPaths } = await cut("small", path.join(dir, "small-out"));
    expect(probe(segPaths[0]!, "stream=width,height")).toEqual(["1280,720"]);
    expect(reelPictureHeight(SHARP_1080_REEL, 1280, 720)).toBe(720);
    expect(reelPictureHeight(SHARP_1080_REEL, 3840, 2160)).toBe(1080);
    expect(sharpReelSize(SHARP_1080_REEL, 3840, 2160)).toEqual({ width: 1920, height: 1080 });
    expect(sharpReelSize(SHARP_1080_REEL, 1080, 1920)).toEqual({ width: 1080, height: 1920 });
  }, 60_000);
});
