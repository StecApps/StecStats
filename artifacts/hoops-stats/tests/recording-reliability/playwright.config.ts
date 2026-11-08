import { defineConfig } from "@playwright/test";
import { execSync } from "node:child_process";
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
  (() => { try { return execSync("which chromium", { encoding: "utf8" }).trim(); } catch { return undefined; } })();
export default defineConfig({
  testDir: ".",
  testMatch: "recording.spec.ts",
  timeout: (Number(process.env.RECORDING_SECONDS ?? 180) + 180) * 1000,
  workers: 1,
  retries: 0,
  outputDir: "../../../../generated-artifacts/recording/playwright",
  reporter: "list",
  use: {
    actionTimeout: 12_000,
    navigationTimeout: 20_000,
    baseURL: "http://127.0.0.1:5199",
    viewport: { width: 844, height: 390 },
    launchOptions: { executablePath, args: ["--autoplay-policy=no-user-gesture-required"] },
  },
  webServer: {
    command: "pnpm exec vite --config tests/recording-reliability/vite.config.ts",
    url: "http://127.0.0.1:5199/tests/recording-reliability/index.html",
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
