import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
const mocks = vi.hoisted(() => ({
  execute: vi.fn(), user: vi.fn(), game: vi.fn(), upload: vi.fn(), set: vi.fn(),
}));
vi.mock("@workspace/db", () => ({
  db: {
    execute: mocks.execute,
    query: { usersTable: { findFirst: mocks.user }, gamesTable: { findFirst: mocks.game } },
    update: () => ({ set: mocks.set }),
    transaction: async (fn: any) => fn({ execute: mocks.execute, update: () => ({ set: mocks.set }) }),
  },
  gamesTable: { id: "id", ownerId: "ownerId", highlightObjectPath: "highlightObjectPath" },
  usersTable: { id: "id", youtubeRefreshToken: "youtubeRefreshToken" },
}));
vi.mock("../youtubeResumable", async original => ({ ...await original<any>(), uploadResumable: mocks.upload }));
vi.mock("../objectStorage", () => ({
  ObjectStorageService: class {
    async getObjectEntityFile() { return { getMetadata: async () => [{ size: 100, contentType: "video/mp4" }] }; }
  },
}));
vi.mock("../tokenEncryption", () => ({ encryptToken: (s: string) => `encrypted:${s}`, decryptToken: (s: string) => s.replace(/^encrypted:/, "") }));
vi.mock("../youtubeClient", async original => ({ ...await original<any>(), createYoutubeRequest: () => vi.fn() }));
import { runYoutubeUploadWorkerOnce, publicYoutubeJob, enqueueYoutubeUpload } from "../youtubeUploadJobs";
import { YouTubeAuthError } from "../youtubeClient";
import { YouTubeUploadError } from "../youtubeResumable";
const dialect = new PgDialect();
const job = { game_id: 1, owner_id: 2, kind: "lowlight", object_path: "/lowlight.mp4", status: "uploading", attempts: 1, session: "encrypted:https://www.googleapis.com/upload/test", progress: 40 };
const statements = () => mocks.execute.mock.calls.map(([query]) => dialect.sqlToQuery(query));
describe("durable per-game YouTube jobs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.set.mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) });
    mocks.execute.mockImplementation(async query => {
      const text = dialect.sqlToQuery(query).sql;
      return { rows: /FOR UPDATE SKIP LOCKED/.test(text) ? [{ ...job }] : [{ game_id: 1 }] };
    });
    mocks.user.mockResolvedValue({ youtubeRefreshToken: "encrypted:token", deletionStatus: "active" });
    mocks.game.mockResolvedValue({ lowlightObjectPath: "/lowlight.mp4", videoObjectPath: "/film.mp4" });
    mocks.upload.mockResolvedValue("https://www.youtube.com/watch?v=done");
  });
  it("claims with a database lease and publishes a lowlight link under its run token", async () => {
    await runYoutubeUploadWorkerOnce();
    expect(mocks.upload.mock.calls[0][0].sessionUrl).toContain("googleapis.com");
    const complete = statements().find(s => /status='complete'/.test(s.sql))!;
    expect(complete.params).toContain("https://www.youtube.com/watch?v=done");
    expect(complete.sql).toContain("run_token=");
    expect(mocks.set).not.toHaveBeenCalled();
  });
  it("keeps the resumable session and queues a retry after a transient error", async () => {
    mocks.upload.mockRejectedValue(new Error("network disconnected"));
    await runYoutubeUploadWorkerOnce();
    const retry = statements().find(s => /next_attempt_at=now/.test(s.sql))!;
    expect(retry.params).toContain("queued");
    expect(retry.sql).toContain("run_token=");
    expect(mocks.set).not.toHaveBeenCalled();
  });
  it.each(["quotaExceeded", "uploadLimitExceeded", "videoTooLong", "youtubeSignupRequired"])("keeps the connection for %s and saves Google's explanation", async reason => {
    mocks.upload.mockRejectedValue(new YouTubeUploadError(`YouTube explanation (${reason})`, reason));
    await runYoutubeUploadWorkerOnce();
    expect(mocks.set).not.toHaveBeenCalled();
    expect(statements().some(s => s.params.includes(`YouTube explanation (${reason})`) && s.params.includes("failed"))).toBe(true);
  });
  it("clears only the exact revoked credential under the current lease", async () => {
    mocks.upload.mockRejectedValue(new YouTubeAuthError("invalid token"));
    await runYoutubeUploadWorkerOnce();
    expect(mocks.set).toHaveBeenCalledWith({ youtubeRefreshToken: null });
    expect(statements().some(s => s.params.includes("failed"))).toBe(true);
  });
  it("does not publish a stale worker's link after losing its lease", async () => {
    mocks.upload.mockImplementation(async (input: any) => {
      mocks.execute.mockResolvedValue({ rows: [] });
      await input.progress(50);
    });
    await runYoutubeUploadWorkerOnce();
    expect(statements().some(s => /status='complete'/.test(s.sql))).toBe(false);
    expect(mocks.set).not.toHaveBeenCalled();
  });
  it("never exposes the session credential in app status", () => {
    const safe = publicYoutubeJob({ ...job, youtube_url: null, error: null } as any);
    expect(safe).not.toHaveProperty("session");
    expect(safe).not.toHaveProperty("object_path");
  });
  it("keeps duplicate clicks from resetting active jobs or uploading a completed source twice", async () => {
    await enqueueYoutubeUpload({ gameId: 1, ownerId: 2, kind: "film", objectPath: "/film.mp4", title: "Game", description: "", privacyStatus: "unlisted" });
    const query = statements()[0];
    expect(query.sql).toContain("ON CONFLICT");
    expect(query.sql).toContain("status='failed'");
    expect(query.sql).toContain("status='complete'");
    expect(query.sql).toContain("object_path<>excluded.object_path");
  });
});
