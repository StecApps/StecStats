import { existsSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { afterEach, describe, expect, it, vi } from "vitest";
import Home, { tallyShots } from "./home";

vi.mock("@/lib/marketingFunnel", () => ({ trackSignupCtaClick: vi.fn() }));

const page = () => renderToStaticMarkup(<Router ssrPath="/"><Home /></Router>);

describe("home page", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("leads with live viewing and says plainly that stats are tapped by hand", () => {
    const html = page();
    expect(html).toContain("Family watches live");
    expect(html).toContain("Does it track stats by itself from the video?");
    expect(html).toContain("No. You tap each play");
    expect(html).toContain("Already have the film? Score it at home.");
    expect(html).toContain("from your taps");
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain('href="/sign-up"');
  });

  it("shows an app screen beside each thing a family gets", () => {
    const html = page();
    expect(html.match(/class="sh-phone"/g)).toHaveLength(3);
    for (const name of ["home-reel.webp", "home-season.webp"]) {
      expect(html).toContain(`/images/${name}`);
      expect(existsSync(new URL(`../../public/images/${name}`, import.meta.url))).toBe(true);
    }
  });

  it("no longer offers the Season Pass", () => {
    const html = page();
    expect(html).not.toContain("Season Pass");
    expect(html).not.toContain("plan=season_pass");
    expect(html).toContain("Pro Annual is one payment for the whole year");
  });

  it("keeps the Google Play badge off until it is switched on", () => {
    expect(page()).not.toContain("play.google.com");
  });
});

describe("tallyShots", () => {
  it("adds points and keeps free throws out of field goals", () => {
    expect(tallyShots([])).toEqual({ points: 0, fieldMade: 0, fieldTried: 0 });
    expect(tallyShots([
      { type: "three", made: true },
      { type: "two", made: false },
      { type: "free", made: true },
      { type: "free", made: false },
    ])).toEqual({ points: 4, fieldMade: 1, fieldTried: 2 });
  });
});
