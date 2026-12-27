import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ current: { way: null as string | null, computer: true, install: async () => true } }));
vi.mock("@/hooks/use-install", () => ({ useInstall: () => state.current }));
import InstallButton from "./install-button";
import InstallCard from "./install-card";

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

  it("keeps the phone wording, with nothing added to the phone's bar", () => {
    set("button", false);
    expect(renderToStaticMarkup(<InstallButton />)).toBe("");
    expect(renderToStaticMarkup(<InstallCard />)).toContain("Put StecStats on your home screen");
    set("ios", false);
    expect(renderToStaticMarkup(<InstallCard />)).toContain("Add to Home Screen");
  });
});
