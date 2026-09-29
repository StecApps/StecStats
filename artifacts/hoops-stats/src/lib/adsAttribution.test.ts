import { afterEach, describe, expect, it, vi } from "vitest";
import {
  captureAdsAttributionFromUrl,
  getPendingAdsAttribution,
  submitPendingAdsAttribution,
} from "./adsAttribution";

const STORAGE_KEY = "stec:ads-attribution";

function useMemoryStorage() {
  const values = new Map<string, string>();
  const store = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, String(value)); },
    removeItem: (key: string) => { values.delete(key); },
    clear: () => values.clear(),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() { return values.size; },
  };
  vi.stubGlobal("localStorage", store as unknown as Storage);
  return values;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Google Ads click attribution", () => {
  it("captures only the first valid click identifier and preserves the original click", () => {
    useMemoryStorage();
    const clickedAt = Date.now();
    captureAdsAttributionFromUrl("https://stecstats.com/?gclid=abc_123&gbraid=second", clickedAt);
    captureAdsAttributionFromUrl("https://stecstats.com/?wbraid=later", clickedAt + 1000);

    expect(getPendingAdsAttribution()).toEqual({
      gclid: "abc_123",
      clickedAt: new Date(clickedAt).toISOString(),
    });
  });

  it("ignores invalid identifiers and safely removes malformed or expired storage", () => {
    const values = useMemoryStorage();
    captureAdsAttributionFromUrl("https://stecstats.com/?gclid=bad%20id");
    expect(values.has(STORAGE_KEY)).toBe(false);

    values.set(STORAGE_KEY, "{not json");
    expect(getPendingAdsAttribution()).toBeNull();
    expect(values.has(STORAGE_KEY)).toBe(false);

    vi.useFakeTimers();
    const capturedAt = Date.now();
    vi.setSystemTime(capturedAt);
    captureAdsAttributionFromUrl("https://stecstats.com/?gbraid=valid-1", capturedAt);
    vi.setSystemTime(capturedAt + 90 * 24 * 60 * 60 * 1000 + 1);
    expect(getPendingAdsAttribution()).toBeNull();
  });

  it("submits the authenticated contract and clears only after an ok response", async () => {
    useMemoryStorage();
    const clickedAt = Date.now();
    captureAdsAttributionFromUrl("https://stecstats.com/?wbraid=valid-2", clickedAt);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(submitPendingAdsAttribution("user-one", async () => "session-token")).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledWith("/api/ads/attribution", expect.objectContaining({
      method: "POST",
      headers: {
        Authorization: "Bearer session-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ wbraid: "valid-2", clickedAt: new Date(clickedAt).toISOString() }),
    }));
    expect(getPendingAdsAttribution()).toBeNull();
  });

  it("keeps transient failures pending and never submits another account's attribution", async () => {
    useMemoryStorage();
    captureAdsAttributionFromUrl("https://stecstats.com/?gclid=valid-3");
    const fetchMock = vi.fn().mockResolvedValue({ ok: false });
    vi.stubGlobal("fetch", fetchMock);

    await expect(submitPendingAdsAttribution("user-one", async () => "session-token")).resolves.toBe(false);
    expect(getPendingAdsAttribution()?.ownerId).toBe("user-one");
    await expect(submitPendingAdsAttribution("user-two", async () => "other-token")).resolves.toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});