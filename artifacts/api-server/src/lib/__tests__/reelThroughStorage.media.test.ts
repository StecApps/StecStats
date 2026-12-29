import { execFileSync, spawnSync } from "node:child_process";
import { createReadStream, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { renderGameSegments, withObjectRangeServer } from "../highlightGenerator";
import { objectStorageClient } from "../objectStorage";

// The whole way a clip is cut in production: storage library, range server, ffmpeg. Only the storage service is a stand-in.
let dir = "", film = "";
const service = http.createServer((req, res) => {
  const size = statSync(film).size;
  if (!req.url!.includes("alt=media")) return void res.setHeader("content-type", "application/json").end(JSON.stringify({ name: "film", size: String(size), contentType: "video/mp4" }));
  const [, a, b] = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "bytes=0-")!;
  const end = b ? Math.min(Number(b), size - 1) : size - 1;
  res.writeHead(206, { "content-length": end - Number(a) + 1, "x-goog-generation": "1" });
  const stream = createReadStream(film, { start: Number(a), end });
  res.on("close", () => stream.destroy());
  stream.pipe(res);
});

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "reel-storage-"));
  film = path.join(dir, "film.mp4");
  // No index, so ffmpeg opens and closes a read per fragment: what used to hang.
  writeFileSync(film, spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=red:s=320x180:r=30:d=90,drawbox=c=blue:t=fill:enable='gte(t,68)',noise=alls=40:allf=t",
    "-f", "lavfi", "-i", "sine=440:d=90", "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "8M", "-g", "75", "-c:a", "aac", "-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", "pipe:1"], { maxBuffer: 1024 ** 3 }).stdout);
  await new Promise<void>((done) => service.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
  Object.assign(objectStorageClient, { apiEndpoint: url, baseUrl: `${url}/storage/v1` });
  vi.spyOn(objectStorageClient.authClient, "getRequestHeaders").mockResolvedValue({} as never);
  vi.spyOn(objectStorageClient.authClient, "authorizeRequest").mockImplementation(async (opts) => opts as never);
  vi.spyOn(objectStorageClient.authClient, "getProjectId").mockResolvedValue("p" as never);
  vi.stubEnv("PRIVATE_OBJECT_DIR", "/bucket/private");
}, 60_000);
afterAll(() => { service.closeAllConnections(); service.close(); vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

describe("a clip from a film in storage", () => {
  it("is cut at the right moment", async () => {
    const out = path.join(dir, "out");
    mkdirSync(out);
    const { segPaths } = await withObjectRangeServer("/objects/film", new AbortController().signal, (url) =>
      renderGameSegments(url, out, "g", [{ videoTimestampMs: 70_000, playerId: 1, statField: "twoMade" }], new Map([[1, "Jordan Lee"]]), 0, undefined, undefined, 90_000,
        undefined, undefined, undefined, path.resolve(import.meta.dirname, "../../../assets/watermark.png")));
    expect(segPaths).toHaveLength(1);
    const rgb = execFileSync("ffmpeg", ["-v", "error", "-i", segPaths[0], "-vf", "crop=iw/4:ih/4:iw/2:ih/4,scale=1:1", "-r", "30", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
    const frame = Array.from({ length: rgb.length / 3 }, (_, n) => rgb[n * 3 + 2] > rgb[n * 3]).indexOf(true);
    expect(Math.round(frame / 3) / 10).toBe(7);
  }, 40_000);
});
