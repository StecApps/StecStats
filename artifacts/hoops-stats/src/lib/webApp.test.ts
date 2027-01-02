import { readFileSync, statSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isUpdateAvailable } from "./appUpdate";
import { FAILED_CHECKOUT_KEY, PENDING_CHECKOUT_KEY, decodeCheckoutIntent, encodeCheckoutIntent } from "./checkout-intent";
import { hasSessionHint, installPrompt, isComputer, isMacSafari, phoneInstallWay, safariVersion, watchForInstallPrompt } from "./installedApp";

const upload = vi.hoisted(() => ({ state: null as null | { status: string } }));
vi.mock("@/lib/backgroundUpload", () => ({ backgroundUpload: { getSnapshot: () => upload.state, subscribe: () => () => {} } }));
const { loadPage, PageLoadError } = await import("./lazyPage");

const file = (name: string) => new URL(`../../${name}`, import.meta.url);

function memoryStorage() {
  const map = new Map<string, string>();
  return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value), removeItem: (key: string) => void map.delete(key) };
}

describe("loadPage", () => {
  beforeEach(() => {
    upload.state = null;
    vi.stubGlobal("sessionStorage", memoryStorage());
    vi.stubGlobal("navigator", { onLine: true });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("retries once before giving up on a weak signal", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("dropped")).mockResolvedValue("page");
    const reload = vi.fn();
    await expect(loadPage(load, reload, 0)).resolves.toBe("page");
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads once after a publish, then shows Try again instead of looping", async () => {
    const load = vi.fn().mockRejectedValue(new Error("gone"));
    const reload = vi.fn();
    void loadPage(load, reload, 0);
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    await expect(loadPage(load, reload, 0)).rejects.toBeInstanceOf(PageLoadError);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each(["waiting", "uploading", "retrying", "attaching"])("never reloads over a video that is %s", async (status) => {
    upload.state = { status };
    const reload = vi.fn();
    await expect(loadPage(() => Promise.reject(new Error("gone")), reload, 0)).rejects.toBeInstanceOf(PageLoadError);
    expect(reload).not.toHaveBeenCalled();
  });

  it("does not reload while offline", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    const reload = vi.fn();
    await expect(loadPage(() => Promise.reject(new Error("gone")), reload, 0)).rejects.toBeInstanceOf(PageLoadError);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("installed app", () => {
  it("reads the sign-in hint without trusting a signed-out cookie", () => {
    expect(hasSessionHint("a=1; __client_uat=1766772000")).toBe(true);
    expect(hasSessionHint("__client_uat_AbC-12=1766772000; b=2")).toBe(true);
    expect(hasSessionHint("__client_uat=0; __client_uat_AbC=0")).toBe(false);
    expect(hasSessionHint("not__client_uat=5")).toBe(false);
    expect(hasSessionHint("")).toBe(false);
  });

  it("knows which menu adds it on each phone and tablet", () => {
    const safari = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
    expect(phoneInstallWay(safari, 5)).toBe("ios");
    expect(phoneInstallWay(safari.replace("Version/18.0", "CriOS/143.0.0.0"), 5)).toBe("ios-chrome");
    expect(phoneInstallWay(safari.replace("Version/18.0", "FxiOS/140.0"), 5)).toBe("ios-menu");
    expect(phoneInstallWay(safari.replace("Version/18.0", "EdgiOS/143.0"), 5)).toBe("ios-menu");
    expect(phoneInstallWay(safari.replace("Version/18.0", "GSA/380.0"), 5)).toBe("other-app");
    expect(phoneInstallWay(safari.replace(" Version/18.0", "").replace(" Safari/604.1", " Instagram 350.0"), 5)).toBe("other-app");
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
    expect(phoneInstallWay(mac, 0)).toBeNull();
    expect(phoneInstallWay(mac, 5)).toBe("ios"); // an iPad
    expect(phoneInstallWay(mac.replace("Version/18.0", "CriOS/143.0.0.0"), 0)).toBe("ios-chrome"); // asking for the desktop site
    const android = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
    expect(phoneInstallWay(android, 5)).toBe("android-chrome");
    expect(phoneInstallWay(android.replace("Chrome/", "SamsungBrowser/29.0 Chrome/"), 5)).toBe("android-menu");
    expect(phoneInstallWay("Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0", 5)).toBe("android-menu");
    expect(phoneInstallWay(android.replace("; K)", "; Pixel 9; wv)"), 5)).toBe("other-app");
    expect(phoneInstallWay("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/143.0.0.0 Safari/537.36", 10)).toBeNull();
    expect(safariVersion(safari)).toBe(18);
  });

  it("knows a computer, and which Mac Safari can add to the Dock", () => {
    const safari = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
    const chromeMac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
    const edge = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";
    const android = "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/143.0.0.0 Mobile Safari/537.36";
    expect([safari, chromeMac, edge, android].map((ua) => isComputer(ua, 0))).toEqual([true, true, true, false]);
    expect(isComputer(safari, 5)).toBe(false); // an iPad
    expect([safari, chromeMac, edge, android].map((ua) => isMacSafari(ua, 0))).toEqual([true, false, false, false]);
    expect(isMacSafari(safari.replace("18.1", "16.6"), 0)).toBe(false);
    expect(isMacSafari(safari, 5)).toBe(false);
  });

  it("keeps Chrome's one install prompt until it is used", () => {
    const target = new EventTarget();
    watchForInstallPrompt(target as unknown as Window);
    const event = new Event("beforeinstallprompt", { cancelable: true });
    target.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(installPrompt.getSnapshot()).toBe(event);
    installPrompt.answered(false);
    expect([installPrompt.getSnapshot(), installPrompt.wasInstalled()]).toEqual([null, false]);
    target.dispatchEvent(new Event("appinstalled"));
    expect(installPrompt.wasInstalled()).toBe(true);
  });
});

describe("isUpdateAvailable", () => {
  const reply = (body: string, type = "application/json", status = 200) =>
    (async () => new Response(body, { status, headers: { "content-type": type } })) as typeof fetch;

  it("offers an update only for a different published version", async () => {
    expect(await isUpdateAvailable("a", reply('{"build":"b"}'))).toBe(true);
    expect(await isUpdateAvailable("a", reply('{"build":"a"}'))).toBe(false);
  });

  it("ignores the home page, errors and no signal", async () => {
    expect(await isUpdateAvailable("a", reply("<!doctype html>", "text/html"))).toBe(false);
    expect(await isUpdateAvailable("a", reply('{"build":"b"}', "application/json", 500))).toBe(false);
    expect(await isUpdateAvailable("a", (async () => { throw new Error("offline"); }) as typeof fetch)).toBe(false);
    expect(await isUpdateAvailable("dev", reply('{"build":"b"}'))).toBe(false);
  });
});

describe("checkout intent", () => {
  it("survives the trip through sign-up", () => {
    const intent = { tier: "pro", interval: "year" } as Parameters<typeof encodeCheckoutIntent>[0];
    expect(decodeCheckoutIntent(encodeCheckoutIntent(intent))).toEqual(intent);
    expect(decodeCheckoutIntent(null)).toBeNull();
    expect(PENDING_CHECKOUT_KEY).not.toBe(FAILED_CHECKOUT_KEY);
  });
});

describe("home-screen files", () => {
  const manifest = JSON.parse(readFileSync(file("public/site.webmanifest"), "utf8"));
  const html = readFileSync(file("index.html"), "utf8");
  const worker = readFileSync(file("public/sw.js"), "utf8");

  it("can turn sideways to film and has every icon it names", () => {
    expect(manifest.orientation).toBe("any");
    expect(manifest.icons.some((icon: { purpose: string }) => icon.purpose === "maskable")).toBe(true);
    for (const icon of manifest.icons) expect(statSync(file(`public${icon.src}`)).size).toBeLessThan(200_000);
  });

  it("lets people zoom and gives shared links a picture", () => {
    expect(html).not.toMatch(/maximum-scale|user-scalable/);
    expect(html).toContain('property="og:image"');
    expect(statSync(file("public/opengraph.jpg")).size).toBeLessThan(300_000);
  });

  it("keeps text fields big enough that iOS does not zoom in on them", () => {
    const css = readFileSync(file("src/index.css"), "utf8");
    expect(css).toMatch(/@media \(pointer: coarse\) \{\s*input, textarea, select \{\s*font-size: max\(16px, 1em\);/);
  });

  it("checks with the server before reusing a saved page, and still opens with no signal", async () => {
    const listeners: Record<string, (event: unknown) => void> = {};
    const fetcher = vi.fn().mockResolvedValueOnce({ ok: true, type: "basic", clone: () => "copy" }).mockRejectedValueOnce(new Error("offline"));
    const caches = { open: async () => ({ put: async () => {} }), match: async () => "saved page" };
    const self = { location: { origin: "https://stecstats.com" }, addEventListener: (name: string, run: (event: unknown) => void) => { listeners[name] = run; } };
    new Function("self", "fetch", "caches", worker)(self, fetcher, caches);
    const open = () => new Promise((resolve) => listeners.fetch({
      request: { method: "GET", mode: "navigate", url: "https://stecstats.com/dashboard", headers: new Headers() },
      respondWith: resolve,
    }));
    expect(await open()).toMatchObject({ ok: true });
    expect(fetcher).toHaveBeenCalledWith("https://stecstats.com/dashboard", expect.objectContaining({ cache: "no-cache" }));
    expect(await open()).toBe("saved page");
  });

  it("never saves account data or the version check", () => {
    expect(worker).toContain('url.pathname.startsWith("/api/")');
    expect(worker).toContain('url.pathname === "/version.json"');
  });
});
