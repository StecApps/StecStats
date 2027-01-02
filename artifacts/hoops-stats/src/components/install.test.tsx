import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ current: { way: null as string | null, computer: true, install: async () => true } }));
vi.mock("@/hooks/use-install", () => ({ useInstall: () => state.current }));
import InstallButton from "./install-button";
import InstallCard from "./install-card";
import InstallSteps from "./install-steps";

const set = (way: string | null, computer: boolean) => { state.current = { ...state.current, way, computer }; };
const both = () => renderToStaticMarkup(<InstallButton />) + renderToStaticMarkup(<InstallCard />);

describe("install offers", () => {
  beforeEach(() => set(null, true));

  it("offers nothing once installed or where it cannot be", () => {
    expect(both()).toBe("");
  });

  it("gives a computer one button in the bar and one on the card", () => {
    set("button", true);
    expect(renderToStaticMarkup(<InstallButton />)).toContain("Install on this computer");
    const card = renderToStaticMarkup(<InstallCard />);
    expect(card).toContain("Put StecStats on your computer");
    expect(card).toContain("Install it");
    expect(card).not.toContain("home screen");
  });

  it("gives Safari on a Mac the File menu steps and no dead button", () => {
    set("mac-safari", true);
    const card = renderToStaticMarkup(<InstallCard />);
    expect(card).toContain("Add to Dock");
    expect(card).not.toContain("Install it");
  });

  it("still shows a computer the button when the browser has not offered an install, but no card", () => {
    set("menu", true);
    expect(renderToStaticMarkup(<InstallButton />)).toContain("Install on this computer");
    expect(renderToStaticMarkup(<InstallCard />)).toBe("");
  });

  it.each(["button", "ios", "ios-chrome", "ios-menu", "android-chrome", "android-menu", "other-app"])("keeps a button in the phone's bar for %s", (way) => {
    set(way, false);
    const bar = renderToStaticMarkup(<InstallButton />);
    expect(bar).toContain("Add app to your home screen");
    expect(bar).not.toContain("hidden md:");
    expect(bar).not.toContain("computer");
  });

  it("keeps the phone wording on the card, with the steps behind a button", () => {
    set("button", false);
    expect(renderToStaticMarkup(<InstallCard />)).toContain("Add it");
    set("ios-chrome", false);
    const card = renderToStaticMarkup(<InstallCard />);
    expect(card).toContain("Put StecStats on your home screen");
    expect(card).toContain("Show me how");
    set("android-chrome", false); // often installed already
    expect(renderToStaticMarkup(<InstallCard />)).toBe("");
  });

  it("gives each browser its own steps", () => {
    const steps = (way: Parameters<typeof InstallSteps>[0]["way"], safari?: number) => renderToStaticMarkup(<InstallSteps way={way} safari={safari} />);
    expect(steps("ios-chrome")).toContain("Chrome&#x27;s address bar");
    expect(steps("ios", 18)).not.toContain("beside the address");
    expect(steps("ios", 26)).toContain("lucide-ellipsis");
    expect(steps("ios", 27)).toContain("lucide-text-align-start");
    for (const way of ["ios", "ios-chrome", "ios-menu"] as const) expect(steps(way, 27)).toContain("Add to Home Screen");
    expect(steps("android-chrome")).toContain("Install and create shortcut");
    expect(steps("other-app")).toContain("stecstats.com");
  });
});
