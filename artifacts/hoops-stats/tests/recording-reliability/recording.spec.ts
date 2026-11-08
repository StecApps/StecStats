import { test, expect, type Page } from "@playwright/test";
import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { installSyntheticCapture } from "./synthetic";
import { ffmpeg, marker, packets } from "../../../api-server/src/lib/__tests__/recordingMedia";

const output = path.resolve(import.meta.dirname, "../../../../generated-artifacts/recording");
const duration = Number(process.env.RECORDING_SECONDS ?? 180);
if (!Number.isFinite(duration) || duration < 45) throw new Error("RECORDING_SECONDS must be at least 45");

async function setup(page: Page) {
  let game: any = null;
  let rejectUpload = true;
  let attachFailed = false;
  let uploadFailures = 0;
  let uploaded = 0;
  const objects = new Map<string, string>();
  const errors: string[] = [];
  page.on("pageerror", e => { errors.push(e.message); console.error("Browser:", e.message); });
  await fs.mkdir(output, { recursive: true });
  await page.addInitScript(installSyntheticCapture);
  await page.route("**/api/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (url.pathname === "/api/players") return json([{ id: 1, name: "Marker Player", sport: "basketball" }]);
    if (url.pathname === "/api/teams") return json([{ id: 1, name: "Synthetic Team", sport: "basketball" }]);
    if (url.pathname === "/api/billing/status") return json({ plan: "premium" });
    if (url.pathname === "/api/youtube/status") return json({ connected: false });
    if (url.pathname === "/api/games" && request.method() === "POST") {
      game = { ...request.postDataJSON(), id: 853001 };
      return json(game);
    }
    if (url.pathname === "/api/games/853001") return json(game);
    if (url.pathname === "/api/storage/uploads/request-url") {
      if (rejectUpload) { uploadFailures++; return json({ error: "injected upload outage" }, 503); }
      const id = ++uploaded;
      return json({ uploadURL: `http://127.0.0.1:5199/api/test-upload/${id}`, objectPath: `/objects/test-${id}` });
    }
    if (url.pathname.startsWith("/api/test-upload/")) {
      const id = url.pathname.split("/").pop()!;
      const file = path.join(output, `stored-${id}.mp4`);
      await fs.writeFile(file, request.postDataBuffer()!);
      objects.set(`/objects/test-${id}`, file);
      return route.fulfill({ status: 200 });
    }
    if (url.pathname === "/api/storage/concat-segments") {
      const paths = request.postDataJSON().segmentPaths.map((p: string) => {
        const file = objects.get(p);
        if (!file) throw new Error(`Unknown upload ${p}`);
        return file;
      });
      const list = path.join(output, "concat.txt");
      await fs.writeFile(list, paths.map((p: string) => `file '${p}'`).join("\n"));
      const master = path.join(output, "master.mp4");
      // Same concat demuxer / stream-copy operation as storage.ts, with local
      // files in place of signed storage URLs. No external objects are written.
      ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-movflags", "+faststart", "-y", master]);
      objects.set("/objects/test-master", master);
      return json({ videoObjectPath: "/objects/test-master" });
    }
    if (url.pathname === "/api/games/853001/video") {
      if (!attachFailed) { attachFailed = true; return json({ error: "injected attach outage" }, 503); }
      game.videoObjectPath = request.postDataJSON().videoObjectPath;
      return json(game);
    }
    // Non-recording UI probes have no effect on this isolated fixture.
    if (url.pathname === "/api/live/ice-servers") return json({ iceServers: [], turnAvailable: false });
    return json({ error: `Unmocked ${request.method()} ${url.pathname}` }, 404);
  });
  // The HTML harness is available at this route via Vite's SPA fallback.
  await page.route("**/record?teamId=1", async route => {
    const response = await route.fetch({ url: "http://127.0.0.1:5199/tests/recording-reliability/index.html" });
    await route.fulfill({ response });
  });
  await page.goto("/record?teamId=1", { waitUntil: "domcontentloaded" });
  await page.getByPlaceholder("Opponent team name").fill("Synthetic Reliability");
  await page.getByRole("button", { name: /Marker Player/ }).first().click();
  await page.getByRole("button", { name: "Start Recording", exact: true }).click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  return {
    errors, getGame: () => game, allowUpload: () => { rejectUpload = false; },
    getUploadFailures: () => uploadFailures, getAttachFailed: () => attachFailed,
  };
}

async function tag(page: Page, kind: "MAKE" | "MISS") {
  const wall = await page.evaluate(() => (performance.now() - (window as any).__capture.startedAt) / 1000);
  // This is a media/state integration fixture, not an overlay hit-target test.
  await page.getByTestId("recording-overlay").getByRole("button", { name: kind, exact: true }).first().dispatchEvent("click");
  return wall;
}

test("real record.tsx: long capture, segments, save, failed upload and reload recovery", async ({ page }) => {
  await fs.mkdir(output, { recursive: true });
  for (const file of ["capture-report.json", "reel-report.json"]) {
    await fs.rm(path.join(output, file), { force: true });
  }
  const fixture = await setup(page);
  const expectedMarkers: number[] = [];
  const part = duration / 3;
  await page.waitForTimeout(part * 1000);
  expectedMarkers.push(await tag(page, "MAKE"));
  await page.getByRole("button", { name: "Start 2nd Half", exact: true }).dispatchEvent("click");
  await tag(page, "MAKE"); // Encoder inactive during finalization: box score only.
  await expect(page.getByRole("button", { name: "Start Half 3", exact: true })).toBeVisible();
  await page.waitForTimeout(part * 1000);
  expectedMarkers.push(await tag(page, "MISS"));
  await page.getByRole("button", { name: "Pause", exact: true }).dispatchEvent("click");
  await tag(page, "MAKE"); // Same guard during the delayed pause flush.
  await expect(page.getByRole("button", { name: "Resume", exact: true })).toBeVisible();
  const beforePause = await page.evaluate(() => (window as any).__capture.stopCount);
  await page.waitForTimeout(2100);
  await tag(page, "MAKE"); // Box score counts this, but there must be no film event.
  await page.getByRole("button", { name: "Resume", exact: true }).dispatchEvent("click");
  await page.waitForTimeout(part * 1000);
  expectedMarkers.push(await tag(page, "MAKE"));
  // Keep the final tag inside represented footage rather than racing the
  // encoder's last frame (the separate packet-span assertion checks the tail).
  await page.waitForTimeout(1200);
  // Save while the encoder is active: awaits the delayed final chunk/onstop.
  // The recording overlay covers Save Game. Dispatch exercises the real
  // active-save handler deliberately; this is NOT a claim of UI reachability.
  await page.getByRole("button", { name: "Save Game", exact: true }).dispatchEvent("click");
  await expect(page.getByText("Stats saved — synthetic dashboard")).toBeVisible();
  const capture = await page.evaluate(() => {
    const s = (window as any).__capture;
    return { starts: s.starts, stops: s.stops, startedAt: s.startedAt, stopCount: s.stopCount };
  });
  expect(capture.stopCount).toBe(beforePause + 1);
  const represented = capture.stops.reduce((sum: number, stop: number, i: number) => sum + stop - capture.starts[i], 0) / 1000;
  const pending = await page.evaluate(() => JSON.parse(localStorage.getItem("stec:pending-video-uploads")!));
  expect(pending[0].sessions).toHaveLength(3);
  const localSizes = await page.evaluate(async sessions => {
    const modulePath = "/src/lib/recordingStore.ts";
    const { getOrderedChunks } = await import(/* @vite-ignore */ modulePath);
    return Promise.all(sessions.map(async ({ sessionId }: { sessionId: string }) =>
      (await getOrderedChunks(sessionId)).reduce((sum: number, blob: Blob) => sum + blob.size, 0)));
  }, pending[0].sessions);
  expect(localSizes.every((size: number) => size > 0)).toBe(true);
  expect(fixture.getGame().events).toHaveLength(3);
  expect(fixture.getGame().stats[0].twoMade).toBe(5);
  await expect.poll(fixture.getUploadFailures).toBeGreaterThan(0);

  fixture.allowUpload();
  // Navigation reload discards in-memory blobs; real App recovery must reopen
  // all 3 IndexedDB sessions. Use the harness URL but retain the dashboard path.
  await page.route("**/dashboard", async route => {
    const response = await route.fetch({ url: "http://127.0.0.1:5199/tests/recording-reliability/index.html" });
    await route.fulfill({ response });
  });
  await page.reload();
  await expect.poll(fixture.getAttachFailed, { timeout: 30_000 }).toBe(true);
  expect(fixture.getGame().videoObjectPath).toBeNull();
  // The first attachment failed. Its retry marker AND all footage must remain.
  await expect.poll(() => page.evaluate(() => localStorage.getItem("stec:pending-video-uploads")), { timeout: 10_000 }).not.toBeNull();
  const failedAttachSizes = await Promise.all([1, 2, 3].map(async id => (await fs.stat(path.join(output, `stored-${id}.mp4`))).size));
  expect(failedAttachSizes).toEqual(localSizes);
  await page.getByRole("button", { name: "Retry upload" }).click();
  await expect.poll(() => fixture.getGame().videoObjectPath, { timeout: 30_000 }).toBe("/objects/test-master");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("stec:pending-video-uploads"))).toBeNull();
  await expect.poll(() => page.evaluate(async sessions => {
    const modulePath = "/src/lib/recordingStore.ts";
    const { getOrderedChunks } = await import(/* @vite-ignore */ modulePath);
    const chunks = await Promise.all(sessions.map(({ sessionId }: { sessionId: string }) => getOrderedChunks(sessionId)));
    return chunks.flat().length;
  }, pending[0].sessions)).toBe(0);
  const stored = packets(path.join(output, "master.mp4"));
  const audio = packets(path.join(output, "master.mp4"), "a:0");
  await fs.writeFile(path.join(output, "capture-observation.json"), JSON.stringify({
    represented, stored, audio, capture, expectedMarkers, game: fixture.getGame(),
  }, null, 2));
  expect(Math.abs(stored.duration - represented)).toBeLessThan(1.25);
  expect(Math.abs(audio.end - stored.end)).toBeLessThan(0.5);
  expect(stored.maxGap).toBeLessThan(1);
  expect(stored.steadyMaxGap).toBeLessThan(0.5);
  const events = fixture.getGame().events;
  const measured = events.map((e: any) => marker(path.join(output, "master.mp4"), Math.max(0, e.videoTimestampMs / 1000 - 0.2)));
  for (let i = 0; i < measured.length; i++) expect(Math.abs(measured[i] - expectedMarkers[i])).toBeLessThan(1.25);
  expect(fixture.errors).toEqual([]);
  await fs.writeFile(path.join(output, "capture-report.json"), JSON.stringify({
    browser: "Chromium synthetic canvas + MediaRecorder; NOT iPhone/Safari hardware",
    createdAt: new Date().toISOString(),
    masterSha256: createHash("sha256").update(await fs.readFile(path.join(output, "master.mp4"))).digest("hex"),
    hardwareValidation: "PENDING", represented, stored, audio, capture, expectedMarkers, measured,
    events, game: fixture.getGame(), configuredCaptureSeconds: duration,
  }, null, 2));
});

for (const reason of ["data", "frames"] as const) {
  test(`${reason} stall warns without automatically stopping; delayed/empty data survives`, async ({ page }) => {
    await setup(page);
    await page.waitForTimeout(3500);
    await page.evaluate(reason => {
      const s = (window as any).__capture;
      if (reason === "data") s.dataStall = true;
      else s.frameStall = true;
    }, reason);
    await expect(page.getByText(reason === "data"
      ? /No recorded media data has arrived for 15 seconds/
      : /The camera has not delivered a new frame for 15 seconds/).first()).toBeVisible({ timeout: 22_000 });
    expect(await page.evaluate(() => (window as any).__capture.stopCount)).toBe(0);
    await page.evaluate(() => {
      const s = (window as any).__capture;
      s.dataStall = false;
      s.frameStall = false;
    });
    await page.waitForTimeout(3500);
    // Stop → Save immediately exercises the real asynchronous stop/save race.
    await page.getByRole("button", { name: "Stop", exact: true }).dispatchEvent("click");
    await page.getByRole("button", { name: "Save Game", exact: true }).dispatchEvent("click");
    await expect(page.getByText("Stats saved — synthetic dashboard")).toBeVisible();
    const evidence = await page.evaluate(() => {
      const s = (window as any).__capture;
      return { empty: s.emptyCount, delayed: s.delayedCount, starts: s.starts, stops: s.stops };
    });
    if (reason === "data") { expect(evidence.empty).toBeGreaterThan(0); expect(evidence.delayed).toBeGreaterThan(0); }
    const bytes = await page.evaluate(async () => {
      const modulePath = "/src/lib/recordingStore.ts";
      const { getOrderedChunks } = await import(/* @vite-ignore */ modulePath);
      const pending = JSON.parse(localStorage.getItem("stec:pending-video-uploads")!)[0];
      const blobs = await getOrderedChunks(pending.sessionId);
      return [...new Uint8Array(await new Blob(blobs).arrayBuffer())];
    });
    const file = path.join(output, `${reason}-stall.mp4`);
    await fs.writeFile(file, Buffer.from(bytes));
    const stored = packets(file);
    const represented = (evidence.stops[0] - evidence.starts[0]) / 1000;
    expect(Math.abs(stored.duration - represented)).toBeLessThan(1);
    await fs.writeFile(path.join(output, `${reason}-stall.json`), JSON.stringify({ evidence, stored, represented }, null, 2));
  });
}
