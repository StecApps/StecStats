import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import ZoomedFilm, { CourtOutline } from "../zoomed-film";
import { aroundTheCourt, cornerFromTap, fetchFilmZoom, requestFilmZoom, TEAM_COLORS, toggleTeam, type FilmZoom } from "@/lib/filmZoom";

const none: FilmZoom = { status: "none", progress: 0, settings: null, note: null, error: null, url: null };
const show = (zoom: Partial<FilmZoom>, watchingZoom = false) => renderToStaticMarkup(
  <ZoomedFilm zoom={{ ...none, ...zoom }} watchingZoom={watchingZoom} onWatchZoom={() => {}} corners={null} onCorners={() => {}} onRequest={async () => {}} />);

describe("the zoomed copy on a game page", () => {
  it("offers to make one, and says the recording stays", () => {
    const html = show({});
    expect(html).toContain("Make a zoomed copy");
    expect(html).toContain("Your full recording stays as it is");
    expect(html).not.toContain("watch-zoomed");
  });
  it("shows how far along it is and offers nothing to press", () => {
    expect(show({ status: "processing", progress: 0.426 })).toContain("42% done");
    expect(show({ status: "queued" })).not.toContain("<button");
  });
  it("switches between wide and zoomed once it is ready", () => {
    const html = show({ status: "ready", url: "/copy.mp4", note: "The phone moved at 12:05." }, true);
    expect(html).toMatch(/aria-pressed="true"[^>]*data-testid="watch-zoomed"/);
    expect(html).toMatch(/aria-pressed="false"[^>]*data-testid="watch-wide"/);
    expect(html).toContain("The phone moved at 12:05.");
  });
  it("gives the reason when it fails", () => {
    const html = show({ status: "failed", error: "No players were found." });
    expect(html).toContain("No players were found. Your full recording is safe.");
    expect(html).toContain("Try again");
  });
});

describe("outlining the court", () => {
  it("turns a tap into a share of the picture, never outside it", () => {
    const box = { left: 100, top: 50, width: 800, height: 450 };
    expect(cornerFromTap({ clientX: 300, clientY: 275 }, box)).toEqual([0.25, 0.5]);
    expect(cornerFromTap({ clientX: 20, clientY: 900 }, box)).toEqual([0, 1]);
  });
  it("draws the same court whatever order the corners are tapped in", () => {
    const court = [[0.1, 0.3], [0.9, 0.3], [1, 1], [0, 1]] as Array<[number, number]>;
    expect(aroundTheCourt([court[0], court[2], court[1], court[3]])).toEqual(aroundTheCourt(court));
    expect(renderToStaticMarkup(<CourtOutline corners={court} onChange={() => {}} />)).toContain("<polygon");
  });
});

describe("jersey colors", () => {
  it("keeps the last two picked", () => {
    expect(toggleTeam(["red", "blue"], "white")).toEqual(["blue", "white"]);
    expect(toggleTeam(["red", "blue"], "red")).toEqual(["blue"]);
  });
  it("offers exactly the colors the server knows", async () => {
    const server = (await import("node:fs")).readFileSync(new URL("../../../../api-server/src/lib/filmZooms.ts", import.meta.url), "utf8");
    const names = JSON.parse(`[${/TEAM_COLORS = \[(.*?)\]/s.exec(server)![1]}]`);
    expect(TEAM_COLORS.map((c) => c.name)).toEqual(names);
  });
});

describe("talking to the server", () => {
  it("shows nothing when zoomed copies are switched off or not in the plan", async () => {
    for (const status of [404, 403]) {
      vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status })));
      expect(await fetchFilmZoom(5)).toBeNull();
    }
    vi.unstubAllGlobals();
  });
  it("passes on the server's reason", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "That outline is too small." }), { status: 400 })));
    await expect(requestFilmZoom(5, { filmed: "hand", teams: [] })).rejects.toThrow("That outline is too small.");
    vi.unstubAllGlobals();
  });
});
