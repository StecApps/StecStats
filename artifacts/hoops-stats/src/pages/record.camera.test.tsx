// @vitest-environment jsdom
// Runs the real recording page against a stand-in camera and canvas, and checks
// what reaches the recorder: the film's size and how far each frame is turned.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@clerk/react", () => ({
  useAuth: () => ({ getToken: async () => "test", isLoaded: true, isSignedIn: true }),
  useUser: () => ({ user: { id: "test", createdAt: new Date(0) }, isLoaded: true }),
}));
vi.mock("@/lib/playerTracking", () => ({
  getObjectDetector: () => new Promise(() => {}),
  getPoseLandmarker: () => new Promise(() => {}),
  createTrackerState: vi.fn(), updateTracker: vi.fn(), detectPersonNear: vi.fn(), detectShotPose: vi.fn(),
}));
vi.mock("@/lib/recordingStore", () => ({
  createRecordingSessionId: () => "session", saveChunk: async () => {}, getOrderedChunks: async () => [], deleteSession: async () => {},
}));

import RecordGame from "./record";

const camera = { width: 0, height: 0 };
let films: { width: number; height: number }[] = [];
let turns: number[] = [];
let frames: FrameRequestCallback[] = [];
let sources: HTMLVideoElement[] = [];
let asked: MediaTrackConstraints[] = [];
let root: Root;

function device(width: number, height: number, type: string, angle: number) {
  const set = (target: object, values: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(values)) Object.defineProperty(target, key, { value, configurable: true, writable: true });
  };
  set(window, { innerWidth: width, innerHeight: height });
  const orientation = Object.assign(new EventTarget(), { type, angle });
  set(window.screen, { width: Math.min(width, height), height: Math.max(width, height), orientation });
  set(navigator, { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)", maxTouchPoints: 5 });
}

const drawFrame = () => {
  turns = [];
  const due = frames;
  frames = [];
  due.forEach(frame => frame(performance.now() + 1e6 * ++clock));
  return turns.length ? turns.map(turn => Math.round((turn * 180) / Math.PI)) : [0];
};
let clock = 0;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  films = []; frames = []; sources = []; asked = []; clock = 0;
  sessionStorage.clear(); localStorage.clear();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never;
  const track = (kind: string) => ({ kind, enabled: true, readyState: "live", stop() {}, addEventListener() {}, getSettings: () => ({ deviceId: "back" }) });
  class Stream {
    constructor(private tracks: ReturnType<typeof track>[] = []) {}
    addTrack(t: ReturnType<typeof track>) { this.tracks.push(t); }
    getTracks() { return this.tracks; }
    getVideoTracks() { return this.tracks.filter(t => t.kind === "video"); }
    getAudioTracks() { return this.tracks.filter(t => t.kind === "audio"); }
  }
  vi.stubGlobal("MediaStream", Stream);
  vi.stubGlobal("MediaRecorder", class {
    static isTypeSupported = (type: string) => type === "video/mp4";
    state = "inactive"; mimeType = "video/mp4"; onstop: null | (() => void) = null; ondataavailable = null;
    addEventListener() {} removeEventListener() {}
    start() { this.state = "recording"; } stop() { this.state = "inactive"; }
  });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
    getUserMedia: async (constraints: { video: MediaTrackConstraints }) => { asked.push(constraints.video); return new Stream([track("video"), track("audio")]); },
    enumerateDevices: async () => [],
  } });
  const video = HTMLVideoElement.prototype;
  Object.defineProperty(video, "videoWidth", { configurable: true, get: () => camera.width });
  Object.defineProperty(video, "videoHeight", { configurable: true, get: () => camera.height });
  Object.defineProperty(HTMLMediaElement.prototype, "srcObject", { configurable: true, writable: true, value: null });
  HTMLMediaElement.prototype.play = function (this: HTMLVideoElement) { if (!sources.includes(this)) sources.push(this); return Promise.resolve(); };
  HTMLMediaElement.prototype.pause = () => {};
  const canvas = HTMLCanvasElement.prototype as unknown as Record<string, unknown>;
  canvas.captureStream = function (this: HTMLCanvasElement) { films.push(this); return new Stream([track("video")]); };
  canvas.getContext = () => ({ save() {}, restore() {}, fillRect() {}, translate() {}, scale() {}, drawImage() {}, rotate: (turn: number) => turns.push(turn) });
  vi.stubGlobal("fetch", async (url: string | URL | Request) => {
    const path = String(url instanceof Request ? url.url : url);
    const body = path.includes("/players") ? [{ id: 1, name: "Jordan Lee", sport: "basketball" }]
      : path.includes("/teams") ? [{ id: 1, name: "Riverside", sport: "basketball" }]
      : path.includes("/billing") ? { plan: "premium" } : {};
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const settle = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });

async function record() {
  window.history.replaceState(null, "", "/record?teamId=1");
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(RecordGame))));
  await settle(50);
  const button = [...document.querySelectorAll("button")].find(b => b.textContent?.trim() === "Start Recording");
  await act(async () => button!.click());
  await settle(50);
  expect(films).toHaveLength(1);
  return { width: films[0]!.width, height: films[0]!.height };
}

describe("recording page camera", () => {
  it("Duo open and wide, frames arriving sideways: turns them back and films 16:9", async () => {
    device(951, 669, "landscape-secondary", 270);
    Object.assign(camera, { width: 1920, height: 1080 });
    expect(await record()).toEqual({ width: 1080, height: 608 });
    expect(asked[0]).toMatchObject({ width: { ideal: 1920 } });
    expect(drawFrame()).toEqual([-90]);
  });

  it("Duo open and wide, frames arriving upright: leaves them alone and films 16:9", async () => {
    device(951, 669, "landscape-secondary", 270);
    Object.assign(camera, { width: 1080, height: 1920 });
    expect(await record()).toEqual({ width: 1080, height: 608 });
    expect(drawFrame()).toEqual([0]);
  });

  it("Duo opened mid-game: re-reads the camera with no orientationchange, film size unchanged", async () => {
    device(678, 466, "landscape-secondary", 270);
    Object.assign(camera, { width: 1280, height: 720 });
    expect(await record()).toEqual({ width: 1280, height: 720 });
    expect(asked[0]).toMatchObject({ width: { ideal: 1280 } });
    expect(drawFrame()).toEqual([0]);
    device(951, 669, "landscape-secondary", 270);
    window.dispatchEvent(new Event("resize"));
    await settle(450);
    expect(drawFrame()).toEqual([-90]);
    expect(films[0]).toMatchObject({ width: 1280, height: 720 });
  });

  it("holds the page at normal zoom while recording, and only then", async () => {
    document.head.innerHTML = '<meta name="viewport" content="width=device-width, initial-scale=1.0" />';
    const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')!;
    device(867, 669, "landscape-secondary", 270);
    Object.assign(camera, { width: 1920, height: 1080 });
    await record();
    expect(viewport.content).toContain("maximum-scale=1");
    const stop = [...document.querySelectorAll("button")].find(b => b.textContent?.trim() === "Stop");
    await act(async () => stop!.click());
    expect(viewport.content).toBe("width=device-width, initial-scale=1.0");
  });

  it("ordinary iPhone, both ways: films the frame as it comes", async () => {
    device(844, 390, "landscape-primary", 90);
    Object.assign(camera, { width: 1280, height: 720 });
    expect(await record()).toEqual({ width: 1280, height: 720 });
    expect(drawFrame()).toEqual([0]);
    await act(async () => root.unmount());
    films = [];
    device(390, 844, "portrait-primary", 0);
    Object.assign(camera, { width: 720, height: 1280 });
    expect(await record()).toEqual({ width: 720, height: 1280 });
    expect(drawFrame()).toEqual([0]);
  });
});
