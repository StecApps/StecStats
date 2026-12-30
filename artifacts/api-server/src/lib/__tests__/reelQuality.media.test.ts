import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { concatSegments, encodeAndValidateNativeClip, reelHlsArgs, renderGameSegments } from "../highlightGenerator";
import { GAME_REEL_QUALITY, reelPictureHeight, SHARP_1080_REEL, STANDARD_REEL } from "../reelQuality";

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

describe("1080p reels", () => {
  it("are not what games get yet", () => expect(GAME_REEL_QUALITY).toBe(STANDARD_REEL));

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
  }, 60_000);
});
