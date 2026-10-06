import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Readable } from "node:stream";
import os from "node:os";
import path from "node:path";
import { brandedHeaderTransform, legacyBrandedHeaderPatches } from "./brandedFilmPlayback";

async function transform(bytes: Buffer, start: number, patches: ReturnType<typeof legacyBrandedHeaderPatches>) {
  const chunks: Buffer[] = [];
  // Split every byte to exercise patches spanning arbitrary network chunks.
  const stream = Readable.from([...bytes].map(byte => Buffer.from([byte]))).pipe(brandedHeaderTransform(start, patches));
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

describe("legacy branded-film browser headers", () => {
  it("repairs a legacy baseline declaration without changing frames, file length, or byte ranges", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "branded-playback-"));
    try {
      const original = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i",
        "color=black:s=320x180:r=30", "-t", "1", "-c:v", "libx264", "-preset", "ultrafast",
        "-threads", "1", "-level:v", "6.2", "-movflags", "+frag_keyframe+empty_moov+default_base_moof",
        "-f", "mp4", "pipe:1"]);
      const patches = legacyBrandedHeaderPatches(original);
      expect(patches).toHaveLength(2);
      const repaired = await transform(original, 0, patches);
      expect(repaired.length).toBe(original.length);
      const changed = [...original.keys()].filter(index => original[index] !== repaired[index]);
      expect(changed).toEqual(patches.map(patch => patch.offset).sort((a, b) => a - b));
      const offset = patches[1].offset;
      expect(await transform(original.subarray(offset, offset + 10), offset, patches)).toEqual(repaired.subarray(offset, offset + 10));
      expect(await transform(original.subarray(-10), original.length - 10, patches)).toEqual(original.subarray(-10));
      const file = path.join(dir, "repaired.mp4");
      writeFileSync(file, repaired);
      const info = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-count_frames",
        "-select_streams", "v:0", "-show_entries", "stream=codec_name,level,nb_read_frames", "-of", "json", file], { encoding: "utf8" }));
      expect(info.streams[0]).toMatchObject({ codec_name: "h264", level: 42, nb_read_frames: "30" });
      execFileSync("ffmpeg", ["-v", "error", "-i", file, "-f", "null", "-"]);
      expect(legacyBrandedHeaderPatches(repaired)).toEqual([]);
      // Never relabel a frame beyond the level's macroblock limit.
      const oversized = Buffer.from(original);
      const sample = oversized.indexOf(Buffer.from("avc1")) - 4;
      oversized.writeUInt16BE(3840, sample + 32);
      oversized.writeUInt16BE(2160, sample + 34);
      expect(legacyBrandedHeaderPatches(oversized)).toEqual([]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);
  it("does not modify short/non-MP4 or truncated headers", () => {
    expect(legacyBrandedHeaderPatches(Buffer.from("BRANDEDD"))).toEqual([]);
    expect(legacyBrandedHeaderPatches(Buffer.from([0, 0, 0, 40, 109, 111, 111, 118]))).toEqual([]);
  });
});
