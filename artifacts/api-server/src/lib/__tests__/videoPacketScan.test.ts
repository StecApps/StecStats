import { describe, expect, it } from "vitest";
import { PacketCoverage, scanVideoPackets } from "../videoPacketScan";
import { Readable } from "node:stream";
import { execFileSync } from "node:child_process";

describe("packet-based footage evidence", () => {
  it("measures continuous 30fps video without accumulating frame gaps", () => {
    const scan = new PacketCoverage();
    for (let i = 0; i < 300; i++) scan.add(i / 30, 1 / 30);
    expect(scan.result()).toEqual({ durationMs: 10_000, coveredDurationMs: 10_000 });
  });
  it("does not count timestamp jumps as captured frames", () => {
    const scan = new PacketCoverage();
    for (let i = 0; i < 90; i++) scan.add(i / 30, 1 / 30);
    scan.add(3540, 1 / 30);
    expect(scan.result()?.durationMs).toBeGreaterThan(3_540_000);
    expect(scan.result()?.coveredDurationMs).toBeLessThan(4000);
  });
  it("counts legitimate long-duration frames instead of imposing a framerate", () => {
    const scan = new PacketCoverage();
    for (let i = 0; i < 10; i++) scan.add(i, 1);
    expect(scan.result()).toEqual({ durationMs: 10_000, coveredDurationMs: 10_000 });
  });
  it("ignores unavailable packet timestamps", () => {
    const scan = new PacketCoverage();
    scan.add(NaN, NaN);
    expect(scan.result()).toBeNull();
  });
  it("scans actual cueless WebM packets from a stream without a bitrate estimate", async () => {
    const fixture = execFileSync("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", "color=s=32x32:r=30:d=2",
      "-c:v", "libvpx", "-f", "webm", "pipe:1",
    ]);
    const result = await scanVideoPackets(Readable.from([fixture]));
    expect(result?.durationMs).toBeGreaterThan(1900);
    expect(result?.durationMs).toBeLessThan(2100);
    expect(result?.coveredDurationMs).toBeGreaterThan(1900);
  });
  it("does not verify damaged or unreadable media", async () => {
    expect(await scanVideoPackets(Readable.from([Buffer.from("broken video")]))).toBeNull();
  });
});
