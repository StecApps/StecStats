// How close each test reel is to the film itself, after reel-quality-test.ts has run: node scripts/reel-quality-score.mjs <output folder>
// Compares the middle of the picture (no logo or caption) at the film's own size. 1.0 would be identical.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, rmSync, statSync } from "node:fs";

const dir = process.argv[2];
const { results } = JSON.parse(readFileSync(`${dir}/results.json`, "utf8"));
const picks = [1, 9, 14].filter((i) => i < results[0].clipFrames.length);
const big = "scale=1920:1080:flags=bicubic,crop=1500:760:80:120,format=yuv420p,setpts=N/(30*TB)";
const average = (list) => (list.reduce((a, b) => a + b, 0) / list.length).toFixed(4);
const compare = (seek, file, reference) => {
  const { stderr } = spawnSync("ffmpeg", ["-hide_banner", ...(seek ? ["-ss", seek.toFixed(4)] : []), "-t", "6", "-i", file, "-t", "6", "-i", reference,
    "-lavfi", `[0:v]${big}[a];[1:v]${big}[b];[a][b]ssim=shortest=1`, "-an", "-f", "null", "-"], { encoding: "utf8" });
  return Number(/SSIM Y:([\d.]+)/.exec(stderr)?.[1] ?? 0);
};
const reference = (i) => `${dir}/reference_${i}.mkv`;
for (const i of picks) {
  // The film's own frames, timed exactly as the clips are, with nothing lost.
  execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", "6", "-i", `${dir}/standard/win_g_${i}.mkv`, "-t", "7", "-an", "-vf", "scale=out_range=tv,format=yuv420p",
    "-r", "30", "-vsync", "cfr", "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", reference(i)]);
}
for (const reel of results) {
  const scores = picks.map((i) => {
    const start = reel.clipFrames.slice(0, i).reduce((a, b) => a + b, 0);
    // Reels made today can start a frame late; the best match is the true one.
    return Math.max(...[-1, 0, 1, 2].map((n) => compare((start + n - 0.4) / 30 + (reel.startTime ?? 0), `${dir}/${reel.name}.mp4`, reference(i))));
  });
  console.log(reel.name, average(scores), scores.join(" "), `${reel.mbps.toFixed(1)} Mbit/s`);
}
for (const crf of [22, 24, 26, 28]) {
  const made = picks.map((i) => {
    const out = `${dir}/try.mp4`;
    execFileSync("ffmpeg", ["-v", "error", "-y", "-i", reference(i), "-c:v", "libx264", "-preset", "veryfast", "-crf", String(crf), "-maxrate", "8000k", "-bufsize", "16000k",
      "-profile:v", "high", "-pix_fmt", "yuv420p", "-g", "60", out]);
    return { score: compare(0, out, reference(i)), mbps: (statSync(out).size * 8) / 7e6 };
  });
  console.log(`1080p crf ${crf}`, average(made.map((m) => m.score)), made.map((m) => m.score).join(" "), `${average(made.map((m) => m.mbps))} Mbit/s`);
}
for (const file of [...picks.map(reference), `${dir}/try.mp4`]) rmSync(file, { force: true });
