import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import FullFilmActions from "../full-film-actions";
const state = vi.hoisted(() => ({ branded: { status: "not_started", progressSeconds: 0, totalSeconds: null } as any }));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@workspace/api-client-react", () => ({
  getFullFilmDownload: vi.fn(),
  shareFullFilm: vi.fn(),
  disableFullFilmSharing: vi.fn(),
  useGetBrandedFilm: () => ({ data: state.branded, refetch: vi.fn() }),
  getGetBrandedFilmQueryKey: (gameId: number) => ["branded-film", gameId],
  prepareBrandedFilm: vi.fn(),
  getBrandedFilm: vi.fn(),
}));
beforeEach(() => { state.branded = { status: "not_started", progressSeconds: 0, totalSeconds: null }; });

describe("full-film download shortcuts", () => {
  it("renders a standalone download button without unrelated share controls", () => {
    const html = renderToStaticMarkup(
      <FullFilmActions gameId={44} downloadOnly downloadTestId="download-full-film-card-44" />,
    );
    expect(html).toContain("Download Full Video");
    expect(html).toContain("Prepare Branded Full Video");
    expect(html).toContain('data-testid="download-full-film-card-44"');
    expect(html).not.toContain('data-testid="share-full-film"');
    expect(html).not.toContain("Stop Sharing");
    expect(html).not.toContain("disabled=");
  });

  it("keeps the existing complete film-action controls", () => {
    const html = renderToStaticMarkup(<FullFilmActions gameId={44} />);
    expect(html).toContain('data-testid="download-full-film"');
    expect(html).toContain("Download Full Video");
    expect(html).toContain("Prepare Branded Video to Share");
    expect(html).toContain("Stop Sharing");
  });
  it("offers creation of a branded-only share link when the copy is ready", () => {
    state.branded = { status: "ready", progressSeconds: 4, totalSeconds: 4, url: "/branded-video", fileName: "branded.mp4" };
    const html = renderToStaticMarkup(<FullFilmActions gameId={44} />);
    expect(html).toContain("Create Branded Film Share Link");
    expect(html).toContain("Download Full Video");
    expect(html).not.toContain("Create Film Share Link");
    expect(html).toContain("No download is needed.");
    expect(html).toContain("page link for email without downloading again");
  });
  it("exposes share controls alongside the games-card and top-details downloads", () => {
    state.branded = { status: "ready", progressSeconds: 4, totalSeconds: 4, url: "/branded-video", fileName: "branded.mp4" };
    for (const downloadTestId of ["download-full-film-card-44", "download-full-film-shortcut"]) {
      const html = renderToStaticMarkup(<FullFilmActions gameId={44} downloadTestId={downloadTestId} />);
      expect(html).toContain(`data-testid="${downloadTestId}"`);
      expect(html).toContain(`data-testid="${downloadTestId}-share"`);
      expect(html).toContain("Create Branded Film Share Link");
      expect(html).toContain("No download is needed.");
    }
  });
  it("disables sharing during preparation without disabling the original download", () => {
    state.branded = { status: "processing", progressSeconds: 1, totalSeconds: 4 };
    const html = renderToStaticMarkup(<FullFilmActions gameId={44} />);
    expect(html.match(/<button[^>]*data-testid="share-full-film"[^>]*>/)?.[0]).toContain('disabled=""');
    expect(html.match(/<button[^>]*data-testid="download-full-film"[^>]*>/)?.[0]).not.toContain('disabled=""');
  });
});