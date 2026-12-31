// @vitest-environment jsdom
// The real game page with a saved recording: asking for a zoomed copy, and switching between the two films.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Route } from "wouter";

vi.mock("@clerk/react", () => ({
  useAuth: () => ({ getToken: async () => "test", isLoaded: true, isSignedIn: true }),
  useUser: () => ({ user: { id: "test", createdAt: new Date(0) }, isLoaded: true }),
}));
vi.mock("@/lib/playerTracking", () => ({
  getObjectDetector: () => new Promise(() => {}), getPoseLandmarker: () => new Promise(() => {}),
  createTrackerState: vi.fn(), updateTracker: vi.fn(), detectPersonNear: vi.fn(), detectShotPose: vi.fn(),
}));

import RecordGame from "./record";

const game = {
  id: 7, teamId: 1, teamName: "Riverside", opponent: "Test Rival", date: "2026-11-01", result: "W", teamScore: 40, opponentScore: 30,
  videoObjectPath: "/objects/uploads/1/film", videoDurationMs: 600_000, recordingStatus: "verified", createdAt: "2026-11-01T12:00:00Z", stats: [],
  events: [{ id: 1, playerId: 1, statField: "twoMade", delta: 1, videoTimestampMs: 60_000 }],
};
const none = { status: "none", progress: 0, settings: null, note: null, error: null, url: null };
let zoom: { status: number; body: object };
let posted: unknown[];
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.clear(); localStorage.clear();
  zoom = { status: 200, body: none }; posted = [];
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never;
  Element.prototype.scrollIntoView = () => {};
  HTMLMediaElement.prototype.play = vi.fn(async () => {});
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.load = vi.fn();
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input instanceof Request ? input.url : input);
    const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (path.endsWith("/film-zoom")) {
      if (init?.method === "POST") { posted.push(JSON.parse(String(init.body))); zoom.body = { ...none, status: "queued" }; }
      return answer(zoom.body, zoom.status);
    }
    if (path.includes("/stream-token/video")) return answer({ token: "wide", proxyReady: true });
    if (path.includes("/branded-film")) return answer({ status: "not_started", progressSeconds: 0, totalSeconds: null });
    if (/\/games\/7$/.test(path)) return answer(game);
    if (path.includes("/players")) return answer([{ id: 1, name: "Jordan Lee", sport: "basketball" }]);
    if (path.includes("/teams")) return answer([{ id: 1, name: "Riverside", sport: "basketball" }]);
    if (path.includes("/billing")) return answer({ plan: "premium" });
    if (path.includes("/youtube")) return answer([]);
    if (path.includes("/games/combines")) return answer({ combines: [] });
    return answer({});
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const settle = (ms = 60) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = (id: string) => act(async () => find(id)!.click());
const video = () => document.querySelector<HTMLVideoElement>("#game-film video")!;

async function open() {
  window.history.replaceState(null, "", "/record/7?video=film");
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(Route, { path: "/record/:id", component: RecordGame }))));
  await settle(150);
}
async function tap(x: number, y: number) {
  const overlay = find("court-outline")!;
  overlay.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 500 }) as DOMRect;
  await act(async () => { overlay.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, clientX: x, clientY: y })); });
}

describe("the zoomed copy on the real game page", () => {
  it("is nowhere on the page while the feature is off, and the film plays as before", async () => {
    zoom = { status: 404, body: { error: "Not found" } };
    await open();
    expect(video().getAttribute("src")).toContain("/api/games/7/stream/video?t=wide");
    expect(find("zoomed-film")).toBeNull();
  });

  it("outlines the court on the paused film and asks for the copy", async () => {
    await open();
    await press("zoom-start");
    await press("filmed-stand");
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    expect((find("zoom-make") as HTMLButtonElement).disabled).toBe(true);
    for (const [x, y] of [[100, 200], [900, 200], [700, 100], [1000, 480], [0, 480]]) {
      await tap(x, y);
      if (x === 700) await press("outline-undo");
    }
    await press("zoom-make");
    await settle();
    expect(posted).toHaveLength(1);
    expect((posted[0] as { filmed: string }).filmed).toBe("stand");
    expect([...(posted[0] as { outline: number[][] }).outline].sort()).toEqual([[0, 0.96], [0.1, 0.4], [0.9, 0.4], [1, 0.96]]);
    expect(find("court-outline")).toBeNull();
    expect(find("zoomed-film")!.textContent).toContain("Waiting for its turn");
  });

  it("asks with jersey colors for a hand-held phone", async () => {
    await open();
    await press("zoom-start");
    await press("filmed-hand");
    await press("team-red");
    await press("team-white");
    await press("zoom-make");
    await settle();
    expect(posted).toEqual([{ filmed: "hand", teams: ["red", "white"] }]);
  });

  it("switches films at the same moment, and goes back to the wide one if the copy won't play", async () => {
    zoom.body = { ...none, status: "ready", progress: 1, url: "https://storage.test/copy.mp4" };
    await open();
    expect(video().getAttribute("src")).toContain("t=wide");
    video().currentTime = 83;
    await press("watch-zoomed");
    expect(video().getAttribute("src")).toBe("https://storage.test/copy.mp4");
    video().currentTime = 0; // what a browser does when the film changes
    await act(async () => { video().dispatchEvent(new Event("loadedmetadata")); });
    expect(video().currentTime).toBe(83);
    await act(async () => { video().dispatchEvent(new Event("error")); });
    expect(video().getAttribute("src")).toContain("t=wide");
    await act(async () => { video().dispatchEvent(new Event("loadedmetadata")); });
    expect(video().currentTime).toBe(83);
  });
});
