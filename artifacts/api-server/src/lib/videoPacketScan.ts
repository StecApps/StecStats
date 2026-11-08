import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";

/** Streaming packet evidence, never a file-size/bitrate duration estimate. */
export class PacketCoverage {
  private first = Infinity;
  private last = -Infinity;
  private covered = 0;
  private end = -Infinity;
  private packets = 0;
  add(timestamp: number, duration: number) {
    if (!Number.isFinite(timestamp)) return;
    this.packets++;
    this.first = Math.min(this.first, timestamp);
    // A sparse timestamp jump must not count as captured video. With missing
    // packet durations, conservatively allow at most 250ms per frame.
    const frame = Number.isFinite(duration) && duration > 0 ? duration : 1 / 30;
    if (timestamp > this.last && Number.isFinite(this.last)) {
      this.covered += Math.max(0, Math.min(timestamp - this.end, 0.25 - (this.end - this.last)));
    }
    this.covered += Math.max(0, timestamp + frame - Math.max(timestamp, this.end));
    this.end = Math.max(this.end, timestamp + frame);
    this.last = Math.max(this.last, timestamp);
  }
  result() {
    if (this.packets < 2 || !Number.isFinite(this.end)) return null;
    return {
      durationMs: Math.round((this.end - Math.min(0, this.first)) * 1000),
      coveredDurationMs: Math.round(this.covered * 1000),
    };
  }
}

export async function scanVideoPackets(source: Readable) {
  const child = spawn("ffprobe", [
    "-v", "error", "-probesize", "10000000", "-analyzeduration", "10000000",
    "-select_streams", "v:0", "-show_packets",
    "-show_entries", "packet=pts_time,duration_time", "-of", "compact=p=0:nk=0", "pipe:0",
  ], { stdio: ["pipe", "pipe", "pipe"] });
  const coverage = new PacketCoverage();
  let failed = false;
  const lines = createInterface({ input: child.stdout });
  lines.on("line", line => {
    const fields = Object.fromEntries(line.split("|").map(part => part.split("=")));
    coverage.add(Number(fields.pts_time), Number(fields.duration_time));
  });
  // Invalid/truncated input can exit 0 while emitting errors. It is not proof
  // that the packet scan reached the true end of the source.
  child.stderr.on("data", () => { failed = true; });
  return new Promise<ReturnType<PacketCoverage["result"]>>(resolve => {
    const timer = setTimeout(() => { failed = true; child.kill("SIGKILL"); source.destroy(); }, 5 * 60_000);
    source.on("error", () => { failed = true; child.kill("SIGKILL"); });
    child.stdin.on("error", () => { failed = true; });
    child.on("error", () => { failed = true; });
    child.on("close", code => {
      clearTimeout(timer);
      source.destroy();
      lines.close();
      resolve(code === 0 && !failed ? coverage.result() : null);
    });
    source.pipe(child.stdin);
  });
}
