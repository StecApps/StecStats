import { afterEach, describe, expect, it, vi } from "vitest";
import { shareReelLink } from "./reelSharing";
afterEach(() => vi.unstubAllGlobals());
describe("lowlight and highlight browser share parity", () => {
  it.each(["lowlight", "highlight"])("opens the %s native share sheet synchronously without downloading", async type => {
    const share = vi.fn().mockResolvedValue(undefined);
    const fetch = vi.fn();
    vi.stubGlobal("navigator", { share });
    vi.stubGlobal("fetch", fetch);
    const pending = shareReelLink(`https://example.test/${type}/token`, "Game reel");
    expect(share).toHaveBeenCalledWith({ title: "Game reel", url: `https://example.test/${type}/token` });
    await pending;
    expect(fetch).not.toHaveBeenCalled();
  });
  it("copies the public link when native sharing is unavailable", async () => {
    const writeText = vi.fn();
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    expect(await shareReelLink("https://example.test/lowlight/token", "Lowlights")).toBe("copied");
    expect(writeText).toHaveBeenCalledWith("https://example.test/lowlight/token");
  });
  it("does not copy or download when the user cancels", async () => {
    const writeText = vi.fn();
    vi.stubGlobal("navigator", { share: vi.fn().mockRejectedValue(Object.assign(new Error(), { name: "AbortError" })), clipboard: { writeText } });
    expect(await shareReelLink("https://example.test/lowlight/token", "Lowlights")).toBe("cancelled");
    expect(writeText).not.toHaveBeenCalled();
  });
});
