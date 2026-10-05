import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import FullFilmActions from "../full-film-actions";

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@workspace/api-client-react", () => ({
  getFullFilmDownload: vi.fn(),
  shareFullFilm: vi.fn(),
  disableFullFilmSharing: vi.fn(),
  useGetBrandedFilm: () => ({ data: { status: "not_started", progressSeconds: 0, totalSeconds: null }, refetch: vi.fn() }),
  getGetBrandedFilmQueryKey: (gameId: number) => ["branded-film", gameId],
  prepareBrandedFilm: vi.fn(),
  getBrandedFilm: vi.fn(),
}));

describe("full-film download shortcuts", () => {
  it("renders a standalone download button without unrelated share controls", () => {
    const html = renderToStaticMarkup(
      <FullFilmActions gameId={44} downloadOnly downloadTestId="download-full-film-card-44" />,
    );
    expect(html).toContain("Download Full Video");
    expect(html).toContain("Prepare Branded Full Video");
    expect(html).toContain('data-testid="download-full-film-card-44"');
    expect(html).not.toContain("Create Film Share Link");
    expect(html).not.toContain("Stop Sharing");
    expect(html).not.toContain("disabled=");
  });

  it("keeps the existing complete film-action controls", () => {
    const html = renderToStaticMarkup(<FullFilmActions gameId={44} />);
    expect(html).toContain('data-testid="download-full-film"');
    expect(html).toContain("Download Full Video");
    expect(html).toContain("Create Film Share Link");
    expect(html).toContain("Stop Sharing");
  });
});