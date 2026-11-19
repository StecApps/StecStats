import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { trackEvent } from "@/lib/analytics";
import {
  GOOGLE_PLAY_LISTING_URL,
  GooglePlayBadge,
  GooglePlayTrademark,
} from "./google-play-badge";

vi.mock("@/lib/analytics", () => ({ trackEvent: vi.fn() }));

beforeEach(() => {
  vi.stubEnv("VITE_SHOW_GOOGLE_PLAY_BADGE", "false");
  vi.mocked(trackEvent).mockClear();
});

describe("Google Play home badge", () => {
  it("renders neither the badge nor trademark line unless explicitly enabled", () => {
    for (const setting of [undefined, "false", "1", "TRUE", ""]) {
      if (setting === undefined) vi.stubEnv("VITE_SHOW_GOOGLE_PLAY_BADGE", "");
      else vi.stubEnv("VITE_SHOW_GOOGLE_PLAY_BADGE", setting);
      expect(renderToStaticMarkup(<GooglePlayBadge />)).toBe("");
      expect(renderToStaticMarkup(<GooglePlayTrademark />)).toBe("");
    }
  });

  it("shows the official badge artwork linked to the StecStats Play listing", () => {
    vi.stubEnv("VITE_SHOW_GOOGLE_PLAY_BADGE", "true");
    const html = renderToStaticMarkup(
      <>
        <GooglePlayBadge />
        <GooglePlayTrademark />
      </>,
    );

    expect(html).toContain(`href="${GOOGLE_PLAY_LISTING_URL}"`);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('src="/images/google-play-badge-en.png"');
    expect(html).toContain("Google Play is a trademark of Google LLC.");
  });

  it("tracks badge clicks with the home hero location", () => {
    vi.stubEnv("VITE_SHOW_GOOGLE_PLAY_BADGE", "true");
    const badge = GooglePlayBadge();
    expect(badge).not.toBeNull();
    if (!badge) return;
    const link = badge.props.children as React.ReactElement<{
      onClick: () => void;
    }>;
    link.props.onClick();

    expect(trackEvent).toHaveBeenCalledWith("store_badge_clicked", {
      store: "google_play",
      location: "home_hero",
    });
  });
});
