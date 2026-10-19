import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../highlightGenerator", () => ({
  countEligibleMoments: vi.fn(),
  countLowlightMoments: vi.fn(),
  generateHighlight: vi.fn(),
  generateLowlight: vi.fn(),
}));
vi.mock("../reelLease", () => ({ launchReelJob: vi.fn() }));
import { countEligibleMoments, countLowlightMoments } from "../highlightGenerator";
import { launchReelJob } from "../reelLease";
import { queueUploadedGameReels } from "../autoGameReels";

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(countEligibleMoments).mockResolvedValue(2);
  vi.mocked(countLowlightMoments).mockResolvedValue(1);
  vi.mocked(launchReelJob).mockResolvedValue(null);
});

describe("server-side post-upload reels", () => {
  it("queues both eligible reels with atomic idle-only claims", async () => {
    await queueUploadedGameReels(42);
    expect(launchReelJob).toHaveBeenCalledTimes(2);
    expect(launchReelJob).toHaveBeenNthCalledWith(1, 42, "highlight", expect.any(Object), undefined, expect.any(Object), true);
    expect(launchReelJob).toHaveBeenNthCalledWith(2, 42, "lowlight", expect.any(Object), undefined, expect.any(Object), true);
  });
  it("skips reels with no matching plays", async () => {
    vi.mocked(countEligibleMoments).mockResolvedValue(0);
    vi.mocked(countLowlightMoments).mockResolvedValue(0);
    await queueUploadedGameReels(42);
    expect(launchReelJob).not.toHaveBeenCalled();
  });
  it("still queues lowlights without highlight plays", async () => {
    vi.mocked(countEligibleMoments).mockResolvedValue(0);
    await queueUploadedGameReels(42);
    expect(launchReelJob).toHaveBeenCalledTimes(1);
    expect(launchReelJob).toHaveBeenCalledWith(42, "lowlight", expect.any(Object), undefined, expect.any(Object), true);
  });
  it("propagates queue failures so attachment is not acknowledged as complete", async () => {
    vi.mocked(launchReelJob).mockRejectedValueOnce(new Error("database unavailable"));
    await expect(queueUploadedGameReels(42)).rejects.toThrow("database unavailable");
  });
});
