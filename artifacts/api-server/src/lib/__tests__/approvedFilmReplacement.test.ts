import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({
  existing: { videoObjectPath: "/objects/uploads/3/old" } as { videoObjectPath: string } | null,
  locked: { videoObjectPath: "/objects/uploads/3/old" } as { videoObjectPath: string } | null,
  ownerStatus: "active",
  writes: [] as Record<string, unknown>[],
  access: true,
  metadata: {
    contentType: "video/mp4", size: "100000",
    metadata: { recoveryDurationMs: "100000", recoveryGameId: "7", recoveryOriginalPath: "/objects/uploads/3/old" },
  },
  retain: vi.fn(), highlight: vi.fn(), lowlight: vi.fn(), launch: vi.fn(), cancel: vi.fn(),
  getFile: vi.fn(), transaction: vi.fn(),
}));
vi.mock("@workspace/db", () => ({
  gamesTable: { id: "gameId", ownerId: "ownerId" },
  usersTable: { id: "userId", deletionStatus: "deletionStatus" },
  db: {
    query: { gamesTable: { findFirst: async () => f.existing } },
    transaction: async (callback: (tx: unknown) => Promise<unknown>) => {
      f.transaction();
      let selectCount = 0;
      return callback({
        select: () => ({
          from: () => ({ where: () => ({
            for: async () => ++selectCount === 1 ? [{ status: f.ownerStatus }] : f.locked ? [f.locked] : [],
          }) }),
        }),
        update: () => ({ set: (values: Record<string, unknown>) => ({
          where: async () => { f.writes.push(values); },
        }) }),
      });
    },
  },
}));
vi.mock("drizzle-orm", () => ({
  eq: (field: unknown, value: unknown) => ({ field, value }),
  and: (...conditions: unknown[]) => conditions,
}));
vi.mock("../objectStorage", () => ({
  ObjectStorageService: class {
    async getObjectEntityFile(path: string) {
      f.getFile(path);
      return { getMetadata: async () => [f.metadata] };
    }
    async canAccessObjectEntity() { return f.access; }
  },
}));
vi.mock("../gameFilmRetention", () => ({ retainGameMasterFilm: f.retain }));
vi.mock("../highlightDerivatives", () => ({
  captureAndInvalidateHighlight: f.highlight, captureAndInvalidateLowlight: f.lowlight,
}));
vi.mock("../highlightGenerator", () => ({
  cancelHighlightGeneration: f.cancel, cancelHighlightRun: vi.fn(), cancelLowlightRun: vi.fn(),
  generateHighlight: vi.fn(), generateLowlight: vi.fn(),
}));
vi.mock("../reelLease", () => ({ launchReelJob: f.launch }));
vi.mock("../logger", () => ({ logger: { info: vi.fn() } }));

import { applyApprovedFilmReplacement } from "../approvedFilmReplacement";
const plan = {
  gameId: 7, ownerId: 3, durationMs: 100000,
  expectedObjectPath: "/objects/uploads/3/old", replacementObjectPath: "/objects/uploads/3/new",
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("APPROVED_FILM_REPLACEMENT", JSON.stringify(plan));
  f.existing = { videoObjectPath: plan.expectedObjectPath };
  f.locked = { videoObjectPath: plan.expectedObjectPath };
  f.ownerStatus = "active";
  f.access = true;
  f.writes = [];
});
afterEach(() => vi.unstubAllEnvs());

describe("approved film attachment", () => {
  it("preserves both masters and changes only film fields before queuing both reels", async () => {
    await applyApprovedFilmReplacement();
    expect(f.retain.mock.calls.map(call => call[3])).toEqual([plan.expectedObjectPath, plan.replacementObjectPath]);
    expect(f.writes).toEqual([{
      videoObjectPath: plan.replacementObjectPath, videoDurationMs: plan.durationMs,
      videoProxyObjectPath: null, videoProxyVersion: null,
    }]);
    expect(f.highlight).toHaveBeenCalledWith(expect.anything(), 7, 3, expect.any(Function), { highlightStatus: "queued" });
    expect(f.lowlight).toHaveBeenCalledWith(expect.anything(), 7, 3, expect.any(Function), { lowlightStatus: "queued" });
    expect(f.launch.mock.calls.map(call => call[1])).toEqual(["highlight", "lowlight"]);
  });
  it("does nothing when already attached or manually changed", async () => {
    f.existing = { videoObjectPath: plan.replacementObjectPath };
    await applyApprovedFilmReplacement();
    expect(f.getFile).not.toHaveBeenCalled();
    expect(f.transaction).not.toHaveBeenCalled();
  });
  it("does nothing if the source changes between the initial check and row lock", async () => {
    f.locked = { videoObjectPath: "/objects/uploads/3/another" };
    await applyApprovedFilmReplacement();
    expect(f.writes).toEqual([]);
    expect(f.retain).not.toHaveBeenCalled();
    expect(f.launch).not.toHaveBeenCalled();
  });
  it("refuses an inaccessible object or deleting owner without touching the game", async () => {
    f.access = false;
    await expect(applyApprovedFilmReplacement()).rejects.toThrow("ownership");
    expect(f.transaction).not.toHaveBeenCalled();
    f.access = true;
    f.ownerStatus = "pending";
    await expect(applyApprovedFilmReplacement()).rejects.toThrow("not active");
    expect(f.writes).toEqual([]);
    expect(f.launch).not.toHaveBeenCalled();
  });
  it("never applies production recovery in development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    await applyApprovedFilmReplacement();
    expect(f.getFile).not.toHaveBeenCalled();
    expect(f.transaction).not.toHaveBeenCalled();
  });
});