import { spawn } from "node:child_process";

/**
 * Live WebM often has no Duration element. The concat demuxer then guesses the
 * next file's offset incorrectly. Scan packet timestamps without decoding and
 * provide an explicit duration for each source.
 */
export async function recordedFileDurationSeconds(filePath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffprobe", [
      "-v", "error", "-show_entries", "packet=pts_time,duration_time",
      "-of", "csv=p=0", filePath,
    ]);
    let pending = "";
    let maximum = 0;
    let errorTail = "";
    const consume = (line: string) => {
      const [ptsText, durationText] = line.trim().split(",");
      const pts = Number(ptsText);
      const duration = Number(durationText);
      if (ptsText && Number.isFinite(pts)) {
        maximum = Math.max(maximum, pts + (Number.isFinite(duration) ? duration : 0));
      }
    };
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Recorded source duration scan timed out"));
    }, 180_000);
    child.stdout.on("data", data => {
      pending += data.toString();
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) consume(line);
    });
    child.stderr.on("data", data => { errorTail = (errorTail + data).slice(-2000); });
    child.on("error", error => { clearTimeout(timeout); reject(error); });
    child.on("close", code => {
      clearTimeout(timeout);
      consume(pending);
      if (code !== 0 || !Number.isFinite(maximum) || maximum <= 0) {
        reject(new Error(`Recorded source has no valid packet timeline: ${errorTail}`));
      } else resolve(maximum);
    });
  });
}