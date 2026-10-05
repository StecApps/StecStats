import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";

const state = vi.hoisted(() => ({
  job: null as any, generation: "1", source: "/objects/uploads/7/master",
  mode: "ok", encodes: 0, deleted: [] as string[], active: true,
  durationMs: 2000,
}));
vi.mock("@workspace/db", async () => {
  const actual = await vi.importActual<any>("@workspace/db");
  return { ...actual, db: {
    query: {
      brandedFilmExportsTable: { findFirst: async () => state.job ? { ...state.job } : undefined },
      gamesTable: { findFirst: async () => ({ videoDurationMs: state.durationMs }) },
    },
    execute: async (statement: any) => {
      const { sql, params: p } = new PgDialect().sqlToQuery(statement);
      if (sql.includes("INSERT INTO branded_film_exports")) {
        if (!state.job || state.job.status === "failed" || state.job.sourceGeneration !== p[3]) {
          state.job = { gameId: 44, ownerId: 7, sourceObjectPath: p[2], sourceGeneration: p[3],
            status: "queued", runToken: null, attempts: 0, progressSeconds: 0, objectPath: null };
        }
      } else if (sql.includes("attempts = attempts + 1")) {
        if (!state.active || state.job.runToken || !["queued", "processing"].includes(state.job.status)) return { rows: [] };
        state.job.runToken = p[0]; state.job.attempts++;
        return { rows: [{ owner_id: 7 }] };
      } else if (sql.includes("SET status='processing'")) {
        if (state.job.runToken !== p[1]) return { rows: [] };
        state.job.status = "processing";
        return { rows: [{ game_id: 44 }] };
      } else if (sql.includes("SET status='ready'")) {
        if (!state.active || state.job.runToken !== p[3]) return { rows: [] };
        state.job.status = "ready"; state.job.objectPath = p[0]; state.job.progressSeconds = p[1]; state.job.runToken = null;
        return { rows: [{ game_id: 44 }] };
      } else if (sql.includes("SET status='failed'")) {
        if (state.job.runToken === p[2]) { state.job.status = "failed"; state.job.error = p[0]; state.job.runToken = null; }
      }
      return { rows: [] };
    },
  } };
});
vi.mock("./objectStorage", () => ({ ObjectStorageService: class {
  async getObjectEntityFile(uri: string) {
    return { getMetadata: async () => [{ generation: uri === state.source ? state.generation : "3", size: "3000", contentType: "video/mp4" }] };
  }
  async uploadReadableStreamAsObjectEntity(stream: AsyncIterable<Buffer>) {
    for await (const _chunk of stream) { /* consume with normal backpressure */ }
    return "/objects/uploads/7/branded";
  }
  async deleteObjectEntity(uri: string) { state.deleted.push(uri); }
} }));
vi.mock("./highlightGenerator", () => ({
  withObjectRangeServer: async (_uri: string, _signal: any, work: any) => work("http://127.0.0.1/fixture"),
  runFfmpegQueued: async (_args: string[], _timeout: any, _signal: any, options: any) => {
    state.encodes++;
    await options.onStarted();
    options.onStderr("out_time_us=2000000\nprogress=continue\n");
    if (state.mode === "encode-error") throw new Error("Fixture encoder failure");
    if (state.mode === "changed-source") state.generation = "2";
    if (state.mode === "superseded") state.job.runToken = "new-run";
    options.stdoutDestination.end(Buffer.alloc(3000));
    return "";
  },
}));
import { queueBrandedFilm, readBrandedFilm } from "./brandedFilmExports";

async function waitForJob() {
  for (let i = 0; i < 100; i++) {
    await new Promise(resolve => setTimeout(resolve, 5));
    if (["ready", "failed"].includes(state.job?.status) || state.job?.runToken === "new-run") {
      // Let cleanup finish before the next test starts.
      await new Promise(resolve => setTimeout(resolve, 5)); return;
    }
  }
  throw new Error("Fixture export did not finish");
}
beforeEach(() => {
  Object.assign(state, { job: null, generation: "1", mode: "ok", encodes: 0, deleted: [], active: true, durationMs: 2000 });
});
describe("branded film worker safety", () => {
  it("publishes a streamed derivative, keeps the master, and reuses completed exports", async () => {
    await queueBrandedFilm(44, 7, state.source, "1"); await waitForJob();
    expect(await readBrandedFilm(44, 7)).toMatchObject({ status: "ready", objectPath: "/objects/uploads/7/branded", progressSeconds: 2 });
    expect(state.source).toBe("/objects/uploads/7/master");
    await queueBrandedFilm(44, 7, state.source, "1"); await new Promise(resolve => setTimeout(resolve, 10));
    expect(state.encodes).toBe(1);
    expect(state.deleted).toEqual([]);
  });
  it("rejects a changed source and deletes only the generated copy", async () => {
    state.mode = "changed-source";
    await queueBrandedFilm(44, 7, state.source, "1"); await waitForJob();
    expect(state.job.status).toBe("failed");
    expect(state.deleted).toEqual(["/objects/uploads/7/branded"]);
  });
  it("cannot publish or overwrite state after its run token is superseded", async () => {
    state.mode = "superseded";
    await queueBrandedFilm(44, 7, state.source, "1"); await waitForJob();
    expect(state.job.runToken).toBe("new-run");
    expect(state.job.objectPath).toBeNull();
    expect(state.deleted).toEqual(["/objects/uploads/7/branded"]);
  });
  it("surfaces encoder failures and never marks a partial upload ready", async () => {
    state.mode = "encode-error";
    await queueBrandedFilm(44, 7, state.source, "1"); await waitForJob();
    expect(state.job.status).toBe("failed");
    expect(state.job.error).toContain("Fixture encoder failure");
    expect(state.job.objectPath).toBeNull();
    expect(state.deleted).not.toContain(state.source);
  });
  it("does not publish an export that ended materially before the recorded duration", async () => {
    state.durationMs = 60_000;
    await queueBrandedFilm(44, 7, state.source, "1"); await waitForJob();
    expect(state.job.status).toBe("failed");
    expect(state.job.error).toContain("complete recording");
    expect(state.deleted).toEqual(["/objects/uploads/7/branded"]);
  });
});