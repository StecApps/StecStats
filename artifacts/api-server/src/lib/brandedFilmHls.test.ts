import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { Readable } from "node:stream";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildBrandedHls } from "./brandedFilmHls";

describe("branded movie virtual HLS", () => {
  it.each([true, false])("indexes complete video fragments with audio=%s without changing the file", async audio => {
    const args = ["-v", "error", "-f", "lavfi", "-i", "color=black:s=320x180:r=30"];
    if (audio) args.push("-f", "lavfi", "-i", "sine=sample_rate=44100");
    args.push("-t", "4.3", "-c:v", "libx264", "-preset", "ultrafast", "-threads", "1",
      "-g", "60", "-level:v", "6.2", "-c:a", "aac",
      "-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", "pipe:1");
    const bytes = execFileSync("ffmpeg", args);
    const reads: [number, number][] = [];
    const playlist = await buildBrandedHls(bytes.length, (start, end) => {
      reads.push([start, end]); return Readable.from([bytes.subarray(start, end + 1)]);
    });
    expect(playlist).toContain('#EXT-X-MAP:URI="film-init.mp4"');
    expect(playlist).toContain("#EXT-X-ENDLIST");
    expect(playlist).not.toContain("/objects/");
    expect(playlist).not.toContain("original");
    const segments = [...playlist.matchAll(/#EXTINF:([\d.]+),\n#EXT-X-BYTERANGE:(\d+)@(\d+)\nfilm-stream.mp4/g)];
    expect(segments).toHaveLength(3);
    let offset = Number(segments[0][3]);
    for (const segment of segments) {
      expect(Number(segment[3])).toBe(offset);
      expect(bytes.toString("ascii", offset + 4, offset + 8)).toBe("moof");
      expect(Number(segment[1])).toBeGreaterThan(0);
      offset += Number(segment[2]);
    }
    expect(bytes.toString("ascii", offset + 4, offset + 8)).toBe("mfra");
    expect(Math.max(...reads.map(([start, end]) => end - start + 1))).toBeLessThanOrEqual(65_536);
    const dir = mkdtempSync(path.join(os.tmpdir(), "hls-index-test-"));
    try {
      const file = path.join(dir, "source.mp4"); writeFileSync(file, bytes);
      const info = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "json", file], { encoding: "utf8" }));
      expect(Math.abs(segments.reduce((sum, segment) => sum + Number(segment[1]), 0) - Number(info.format.duration))).toBeLessThan(0.001);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);
  it("rejects invalid or incomplete media instead of fabricating a playlist", async () => {
    await expect(buildBrandedHls(8, () => Readable.from([Buffer.from("BRANDEDD")]))).rejects.toThrow();
    await expect(buildBrandedHls(100, () => Readable.from([Buffer.alloc(16)]))).rejects.toThrow("index not found");
    await expect(buildBrandedHls(100, () => Readable.from([Buffer.alloc(2)]))).rejects.toThrow("Incomplete");
  });
});
