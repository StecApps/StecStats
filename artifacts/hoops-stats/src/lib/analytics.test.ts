import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

let track: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-30T12:00:00Z"));
  track = vi.fn();
  vi.stubGlobal("window", { umami: { track } });
  vi.stubGlobal("localStorage", storage());
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("activation analytics", () => {
  it("tracks a first player once and keeps account identifiers out of event properties", async () => {
    const { trackActivationMilestone } = await import("./analytics");
    const userId = "private-clerk-subject";
    const createdAt = Date.now() - 60_000;

    trackActivationMilestone("first_player_added", userId, createdAt, "onboarding");
    trackActivationMilestone("first_player_added", userId, createdAt, "dashboard");
    await Promise.resolve();
    trackActivationMilestone("first_player_added", userId, createdAt, "dashboard");

    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith("first_player_added", { source: "onboarding" });
    expect(localStorage.getItem(`stec:activation:first_player_added:${userId}`)).toBe("1");
    expect(JSON.stringify(track.mock.calls)).not.toContain(userId);
    expect(JSON.stringify(track.mock.calls)).not.toMatch(/name|email|player.?id/i);
  });

  it("does not count accounts older than the new-account activation window", async () => {
    const { trackActivationMilestone } = await import("./analytics");

    trackActivationMilestone(
      "first_game_created",
      "older-account",
      Date.now() - 31 * 24 * 60 * 60 * 1000,
      "record",
    );

    expect(track).not.toHaveBeenCalled();
  });

  it("retains accepted deduplication across a page reload and supports import activation", async () => {
    let { trackActivationMilestone } = await import("./analytics");
    const userId = "reload-account";
    const createdAt = Date.now() - 60_000;
    trackActivationMilestone("first_game_created", userId, createdAt, "import");
    await Promise.resolve();

    vi.resetModules();
    ({ trackActivationMilestone } = await import("./analytics"));
    trackActivationMilestone("first_game_created", userId, createdAt, "record");

    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith("first_game_created", { source: "import" });
  });

  it("retries a pending milestone when the analytics tracker loads late", async () => {
    window.umami = undefined;
    const { trackActivationMilestone } = await import("./analytics");
    const userId = "late-tracker-account";
    const createdAt = Date.now() - 60_000;
    trackActivationMilestone("first_game_created", userId, createdAt, "record");
    trackActivationMilestone("first_game_created", userId, createdAt, "record");

    window.umami = { track };
    await vi.advanceTimersByTimeAsync(500);
    await Promise.resolve();

    expect(track).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(`stec:activation:first_game_created:${userId}`)).toBe("1");
  });
});
