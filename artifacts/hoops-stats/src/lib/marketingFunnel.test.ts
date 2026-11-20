import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}
const START = "stec:signup-started-at";
let track: ReturnType<typeof vi.fn>;
let gtag: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-12T14:00:00Z"));
  track = vi.fn();
  gtag = vi.fn();
  vi.stubGlobal("window", { umami: { track }, gtag });
  vi.stubGlobal("sessionStorage", storage());
  vi.stubGlobal("localStorage", storage());
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("marketing tracking", () => {
  it("retains template entry context even when signup happens without a download", async () => {
    const m = await import("./marketingFunnel");
    m.rememberTemplateVisit();
    m.trackSignupStarted();
    expect(track).toHaveBeenCalledWith("signup_started", { entry_path: "/sign-up", entry_source: "template" });
  });
  it("tracks both download formats as clicks, without recording a sale", async () => {
    const m = await import("./marketingFunnel");
    m.trackTemplateDownloadClick("xlsx");
    m.trackTemplateDownloadClick("csv");
    expect(track.mock.calls.map(([name, data]) => [name, data.format])).toEqual([
      ["template_download_clicked", "xlsx"], ["template_download_clicked", "csv"],
    ]);
    expect(gtag).not.toHaveBeenCalled();
  });
  it("tracks signup button placement without sending identity data", async () => {
    const m = await import("./marketingFunnel");
    m.trackSignupCtaClick("home_hero");
    expect(track).toHaveBeenCalledWith("signup_cta_clicked", {
      location: "home_hero",
      entry_source: "website",
    });
    expect(JSON.stringify(track.mock.calls)).not.toMatch(/email|user.?id/i);
  });
  it("preserves template intent and counts one signup start across rerenders", async () => {
    const m = await import("./marketingFunnel");
    m.trackTemplateSignupClick();
    m.trackSignupStarted();
    const start = sessionStorage.getItem(START);
    vi.advanceTimersByTime(5000);
    m.trackSignupStarted();
    expect(sessionStorage.getItem(START)).toBe(start);
    expect(track.mock.calls.filter(([name]) => name === "signup_started")).toHaveLength(1);
    expect(track).toHaveBeenCalledWith("signup_started", { entry_path: "/sign-up", entry_source: "template" });
  });
  it("does not count returning accounts or accounts without signup intent", async () => {
    const m = await import("./marketingFunnel");
    m.trackSignupCompleted("existing", Date.now());
    m.trackSignupStarted();
    m.trackSignupCompleted("existing", Date.now() - 3600_000);
    expect(track.mock.calls.filter(([name]) => name === "signup_completed")).toHaveLength(0);
    expect(gtag).not.toHaveBeenCalled();
  });
  it("counts a new signup once at each destination and sends no identity", async () => {
    const m = await import("./marketingFunnel");
    m.trackSignupStarted();
    m.trackSignupCompleted("private-clerk-subject", Date.now());
    m.trackSignupCompleted("private-clerk-subject", Date.now());
    await Promise.resolve();
    m.trackSignupCompleted("private-clerk-subject", Date.now());
    expect(gtag).toHaveBeenCalledTimes(1);
    expect(track.mock.calls.filter(([name]) => name === "signup_completed")).toHaveLength(1);
    expect(JSON.stringify([...track.mock.calls, ...gtag.mock.calls])).not.toContain("private-clerk-subject");
    expect(gtag.mock.calls[0][2].transaction_id).toBeTruthy();
    expect(sessionStorage.getItem(START)).toBeNull();
  });
  it("waits for a late tracker without duplicating Google conversions or clearing signup intent", async () => {
    window.umami = undefined;
    const m = await import("./marketingFunnel");
    m.trackSignupStarted();
    m.trackSignupCompleted("new-user", Date.now());
    m.trackSignupCompleted("new-user", Date.now());
    expect(sessionStorage.getItem(START)).not.toBeNull();
    expect(localStorage.getItem("stec:signup-completed:new-user:analytics")).toBeNull();
    window.umami = { track };
    await vi.advanceTimersByTimeAsync(500);
    expect(track.mock.calls.map(([name]) => name)).toEqual(["signup_started", "signup_completed"]);
    expect(gtag).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(START)).toBeNull();
  });
  it("preserves per-destination deduplication across a page reload", async () => {
    let m = await import("./marketingFunnel");
    m.trackSignupStarted();
    m.trackSignupCompleted("reload-user", Date.now());
    await Promise.resolve();
    expect(gtag).toHaveBeenCalledTimes(1);
    expect(track.mock.calls.filter(([name]) => name === "signup_completed")).toHaveLength(1);

    vi.resetModules();
    m = await import("./marketingFunnel");
    m.trackSignupCompleted("reload-user", Date.now());
    await Promise.resolve();
    expect(gtag).toHaveBeenCalledTimes(1);
    expect(track.mock.calls.filter(([name]) => name === "signup_completed")).toHaveLength(1);
  });
  it("never recounts a signup recorded by the previous implementation", async () => {
    const m = await import("./marketingFunnel");
    m.trackSignupStarted();
    localStorage.setItem("stec:signup-completed:legacy", "1");
    m.trackSignupCompleted("legacy", Date.now());
    expect(gtag).not.toHaveBeenCalled();
    expect(track.mock.calls.filter(([name]) => name === "signup_completed")).toHaveLength(0);
  });
  it("does not break signup when storage throws or providers fail", async () => {
    const broken = { getItem: () => { throw Error("blocked"); }, setItem: () => { throw Error("blocked"); },
      removeItem: () => { throw Error("blocked"); } };
    vi.stubGlobal("localStorage", broken);
    vi.stubGlobal("sessionStorage", broken);
    gtag.mockImplementation(() => { throw Error("blocked"); });
    track.mockImplementation(() => Promise.reject(Error("offline")));
    const m = await import("./marketingFunnel");
    expect(() => { m.trackSignupStarted(); m.trackSignupCompleted("new-user", Date.now()); }).not.toThrow();
    await Promise.resolve();
  });
  it("expires queued events instead of sending them long after the interaction", async () => {
    window.umami = undefined;
    const { trackEvent } = await import("./analytics");
    trackEvent("template_download_clicked", { format: "csv" });
    await vi.advanceTimersByTimeAsync(30_500);
    window.umami = { track };
    await vi.advanceTimersByTimeAsync(1000);
    expect(track).not.toHaveBeenCalled();
  });
  it("records a Pro trial once when billing activates in trialing status", async () => {
    vi.stubEnv("VITE_GOOGLE_ADS_TRIAL_CONVERSION", "");
    const { trackProTrialStarted } = await import("./marketingFunnel");
    expect(trackProTrialStarted({
      userId: "private-account-id",
      plan: "pro",
      billingStatus: "trialing",
      interval: "month",
    })).toBe(true);
    await vi.advanceTimersByTimeAsync(0);

    expect(track).toHaveBeenCalledWith("trial_started", { tier: "pro", interval: "month" });
    expect(gtag).toHaveBeenCalledWith("event", "conversion", {
      send_to: "AW-11081270024/nySpCMPyjrwdEIiG-6Mp",
      transaction_id: expect.any(String),
    });
    expect(JSON.stringify(track.mock.calls)).not.toContain("private-account-id");
  });
  it("uses the website environment target when it overrides the default", async () => {
    vi.stubEnv("VITE_GOOGLE_ADS_TRIAL_CONVERSION", "AW-123/trial-start");
    const { trackProTrialStarted } = await import("./marketingFunnel");
    trackProTrialStarted({
      userId: "override-account",
      plan: "pro",
      billingStatus: "trialing",
      interval: "year",
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(gtag).toHaveBeenCalledWith("event", "conversion", {
      send_to: "AW-123/trial-start",
      transaction_id: expect.any(String),
    });
  });
  it("does not count Season Pass or paid plans without a trial", async () => {
    const { trackProTrialStarted } = await import("./marketingFunnel");
    expect(trackProTrialStarted({
      userId: "season-pass-account",
      plan: "pro",
      billingStatus: "season_pass",
      interval: "season_pass",
      googleAdsTarget: "AW-123/trial-start",
    })).toBe(false);
    expect(trackProTrialStarted({
      userId: "paid-account",
      plan: "pro",
      billingStatus: "active",
      interval: "year",
      googleAdsTarget: "AW-123/trial-start",
    })).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(track).not.toHaveBeenCalled();
    expect(gtag).not.toHaveBeenCalled();
  });
  it("deduplicates a trial across repeated billing-page visits with one stable Ads transaction id", async () => {
    const { trackProTrialStarted } = await import("./marketingFunnel");
    const options = {
      userId: "trial-account",
      plan: "pro",
      billingStatus: "trialing",
      interval: "year" as const,
      googleAdsTarget: "AW-123/trial-start",
    };
    expect(trackProTrialStarted(options)).toBe(true);
    expect(trackProTrialStarted(options)).toBe(false);
    await vi.advanceTimersByTimeAsync(0);

    expect(track.mock.calls.filter(([name]) => name === "trial_started")).toHaveLength(1);
    expect(gtag).toHaveBeenCalledTimes(1);
    expect(gtag.mock.calls[0][2].transaction_id).toBeTruthy();
  });
  it("still records analytics when the optional Google Ads target is empty", async () => {
    const { trackProTrialStarted } = await import("./marketingFunnel");
    trackProTrialStarted({
      userId: "no-ads-account",
      plan: "pro",
      billingStatus: "trialing",
      googleAdsTarget: "",
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(track).toHaveBeenCalledWith("trial_started", { tier: "pro" });
    expect(gtag).not.toHaveBeenCalled();
  });
  it("limits pending events when no tracker is injected", async () => {
    window.umami = undefined;
    const { trackEvent } = await import("./analytics");
    for (let i = 0; i < 100; i++) trackEvent("test_event", { index: i });
    window.umami = { track };
    await vi.advanceTimersByTimeAsync(500);
    expect(track).toHaveBeenCalledTimes(64);
    expect(track.mock.calls[0][1]).toEqual({ index: 36 });
  });
});
