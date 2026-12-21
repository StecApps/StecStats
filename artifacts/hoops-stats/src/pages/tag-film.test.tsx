import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import TagFilm from "./tag-film";

const billing = vi.hoisted(() => ({ plan: "free" as string }));

vi.mock("@workspace/api-client-react", () => ({
  useGetBillingStatus: () => ({ data: { plan: billing.plan } }),
  useListTeams: () => ({ data: [{ id: 7, name: "Riverside 14U", sport: "basketball" }] }),
  useListPlayers: () => ({ data: [{ id: 1, name: "Jordan Lee" }, { id: 2, name: "Riley Park" }] }),
  useCreateTeam: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCreatePlayer: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCreateGame: () => ({ mutateAsync: vi.fn(), isPending: false }),
  getGetGameQueryKey: () => ["game"],
  getGetPlayerSummaryQueryKey: () => ["summary"],
  getListPlayerTeamGroupsQueryKey: () => ["groups"],
  getListPlayersQueryKey: () => ["players"],
  getListTeamGamesQueryKey: () => ["team-games"],
  getListTeamsQueryKey: () => ["teams"],
}));
vi.mock("wouter", () => ({ useLocation: () => ["/tag-film", vi.fn()] }));
vi.mock("@clerk/react", () => ({ useUser: () => ({ user: null }) }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

describe("upload-and-tag setup", () => {
  it("asks for the film, game details and player, and explains Free vs Pro", () => {
    const markup = renderToStaticMarkup(<TagFilm />);
    expect(markup).toContain("Upload game film");
    expect(markup).toContain('data-testid="input-film-file"');
    expect(markup).toContain("Riverside 14U");
    expect(markup).toContain("Jordan Lee");
    expect(markup).toContain("the film, a clip of every play, and a highlight reel");
    // Nothing to tag until a film, opponent and player are picked.
    expect(markup).toMatch(/data-testid="button-start-tagging"[^>]*disabled=""|disabled=""[^>]*data-testid="button-start-tagging"/);
  });
});
