// How close each test reel is to the film itself, after reel-quality-test.ts has run: node scripts/reel-quality-score.mjs <output folder>
// Compares the middle of the picture (no logo or caption) at the film's own size. 1.0 would be identical.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const dir = process.argv[2];
const { results } = JSON.parse(readFileSync(`${dir}/results.json`, "utf8"));
const picks = [1, 4, 9, 14, 17].filter((i) => i < results[0].clipMs.length);
const fit = "fps=30,scale=1920:1080:flags=bicubic,crop=1500:760:80:120,format=yuv420p,setpts=N/(30*TB)";
for (const reel of results) {
  let start = 0;
  const scores = [];
  for (const [i, ms] of reel.clipMs.entries()) {
    if (picks.includes(i)) {
      // The two pictures can start a frame apart, so the best of three starts is the true match.
      const tries = [-1, 0, 1].map((n) => {
        const { stderr } = spawnSync("ffmpeg", ["-hide_banner", "-ss", String(start + 1), "-t", "4", "-i", `${dir}/${reel.name}.mp4`,
          "-ss", String(7 + n / 30), "-t", "4", "-i", `${dir}/${reel.name}/win_g_${i}.mkv`,
          "-lavfi", `[0:v]${fit}[a];[1:v]${fit}[b];[a][b]ssim=shortest=1`, "-an", "-f", "null", "-"], { encoding: "utf8" });
        return Number(/SSIM Y:([\d.]+)/.exec(stderr)?.[1] ?? 0);
      });
      scores.push(Math.max(...tries));
    }
    start += Math.round((ms / 1000) * 30) / 30;
  }
  console.log(reel.name, (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(4), scores.map((s) => s.toFixed(3)).join(" "));
}
