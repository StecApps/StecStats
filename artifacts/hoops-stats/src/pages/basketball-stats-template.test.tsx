import type { AnchorHTMLAttributes } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import BasketballStatsTemplate from "./basketball-stats-template";

const tracking = vi.hoisted(() => ({
  signup: vi.fn(),
  links: [] as AnchorHTMLAttributes<HTMLAnchorElement>[],
}));

vi.mock("@clerk/react", () => ({
  Show: ({ children }: { children: React.ReactNode }) => children,
  useAuth: () => ({ isLoaded: true, isSignedIn: false }),
}));
vi.mock("wouter", () => ({
  Link: (props: AnchorHTMLAttributes<HTMLAnchorElement>) => {
    tracking.links.push(props);
    return <a {...props} />;
  },
}));
vi.mock("@/lib/marketingFunnel", () => ({
  rememberTemplateVisit: vi.fn(),
  trackTemplateDownloadClick: vi.fn(),
  trackTemplateSignupClick: tracking.signup,
}));

beforeEach(() => {
  tracking.links.length = 0;
  tracking.signup.mockClear();
});

describe("basketball template next step", () => {
  it("keeps Excel and CSV as direct, account-free downloads", () => {
    const html = renderToStaticMarkup(<BasketballStatsTemplate />);
    expect(html).toContain('href="/basketball-stats-template.xlsx" download="basketball-stats-template.xlsx"');
    expect(html).toContain('href="/basketball-stats-template.csv" download="basketball-stats-template.csv"');
    expect(html).toContain("Both downloads are free, with no account or card needed.");
    expect(html.indexOf('data-testid="template-free-account-benefit"'))
      .toBeGreaterThan(html.indexOf('download="basketball-stats-template.csv"'));
  });

  it("keeps the header and existing page signup tracked, along with the new import signup", () => {
    renderToStaticMarkup(<BasketballStatsTemplate />);
    const signupLinks = tracking.links.filter((link) => link.href === "/sign-up");
    expect(signupLinks).toHaveLength(3);
    for (const link of signupLinks) {
      expect(link.onClick).toEqual(expect.any(Function));
      link.onClick?.({} as React.MouseEvent<HTMLAnchorElement>);
    }
    expect(tracking.signup).toHaveBeenCalledTimes(3);
  });

  it("labels the example honestly and separates free stats from Pro features", () => {
    const html = renderToStaticMarkup(<BasketballStatsTemplate />);
    expect(html).toContain("Illustrative example · not customer data or an app screenshot");
    expect(html).toContain("3 free-throw points + 10 two-point points + 6 three-point points = 19 points.");
    expect(html).toContain("Start with one player and current-season stats on Free.");
    expect(html).toContain("full career stats, video, and highlights are Pro features.");
    expect(html).toContain("Video and highlights require Pro.");
    expect(html).toContain("Create free account to import");
  });
});
