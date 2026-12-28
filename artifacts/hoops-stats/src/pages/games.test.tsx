import type { Game } from "@workspace/api-client-react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import GameVideoLinks from "@/components/game-video-links";
import Games from "./games";
import { teamDateRange, teamGroupDomId } from "./games";

const pageData = vi.hoisted(() => ({
  games: [] as any[],
  teams: [] as any[],
  players: [] as any[],
  combined: [] as any[],
}));

vi.mock("@/lib/useCombinedGames", () => ({
  useCombinedGames: () => ({ combined: pageData.combined, refresh: vi.fn() }),
}));

vi.mock("@workspace/api-client-react", () => ({
  useListAllGames: () => ({ data: pageData.games, isLoading: false, isError: false, refetch: vi.fn() }),
  useListTeams: () => ({ data: pageData.teams, isLoading: false, isError: false, refetch: vi.fn() }),
  useListPlayers: () => ({ data: pageData.players, isLoading: false, isError: false, refetch: vi.fn() }),
  getListAllGamesQueryKey: () => ["games"],
  getListTeamsQueryKey: () => ["teams"],
  getListPlayersQueryKey: () => ["players"],
}));

vi.mock("wouter", () => ({
  Link: ({ href, children, ...props }: any) => <a href={href} {...props}>{children}</a>,
}));

vi.mock("@/pages/dashboard", () => ({ PlayerTeamDetails: () => null }));
vi.mock("@/components/full-film-actions", () => ({
  default: ({ gameId }: { gameId: number }) => <div data-testid={`full-film-actions-${gameId}`}>Full-film controls</div>,
}));

const game = {
  id: 42,
  teamId: 7,
  teamName: "Northside",
  opponent: "East Ridge",
  date: "2024-11-03T18:00:00.000Z",
  result: "W",
  teamScore: 64,
  opponentScore: 51,
  videoObjectPath: "recordings/game-42.mp4",
  highlightStatus: "ready",
  lowlightStatus: "ready",
  recordingStatus: "uncertain",
  recordingMessage: "Only part of the recording could be verified.",
  stats: [],
  events: [],
  createdAt: "2024-11-03T18:00:00.000Z",
} as Game;

function setPageGames() {
  pageData.teams = [
    { id: 7, name: "Northside", sport: "basketball" },
    { id: 8, name: "Southside", sport: "basketball" },
  ];
  pageData.players = [];
  pageData.games = [
    { ...game, id: 101, teamId: 7, date: "2025-10-12", recordingStatus: "uncertain" },
    { ...game, id: 102, teamId: 8, date: "2025-11-08", videoObjectPath: null, recordingStatus: "none" },
    { ...game, id: 103, teamId: 7, date: "2025-01-19", recordingStatus: "incomplete" },
  ];
}

beforeEach(() => {
  setPageGames();
});

describe("season download button", () => {
  it("shows for a season with stats and not for one without", () => {
    const stats = [{ playerId: 1, playerName: "Jordan Lee", ftMade: 0, ftAttempted: 0, twoMade: 1, twoAttempted: 1, threeMade: 0, threeAttempted: 0, points: 2, assists: 0, rebounds: 0, steals: 0, turnovers: 0, blocks: 0 }];
    pageData.games = [{ ...game, id: 101, date: "2025-10-12", stats }, { ...game, id: 103, date: "2025-01-19" }];
    const html = renderToStaticMarkup(<Games />);
    expect(html).toContain('data-testid="button-download-season-2025"');
    expect(html).not.toContain('data-testid="button-download-season-2024"');
    // One for everything sits above the list, so nobody has to scroll to find it.
    expect(html.indexOf("Download all games for Excel")).toBeGreaterThan(0);
    expect(html.indexOf("Download all games for Excel")).toBeLessThan(html.indexOf('aria-label="Filter games"'));
  });
});

describe("All Games archive helpers", () => {
  it("reports team dates in chronological order and formats a single-date range once", () => {
    const earlier = { ...game, id: 11, date: "2023-10-14T18:00:00.000Z" };
    const later = { ...game, id: 12, date: "2024-02-02T18:00:00.000Z" };
    expect(teamDateRange([later, earlier])).toMatchObject({
      startDate: "2023-10-14",
      endDate: "2024-02-02",
    });
    expect(teamDateRange([game])).toMatchObject({
      startDate: "2024-11-03",
      endDate: "2024-11-03",
      label: expect.not.stringContaining(" – "),
    });
  });

  it("builds distinct stable jump targets for each season/team pair", () => {
    expect(teamGroupDomId(2023, 14)).toBe("games-season-2023-team-14");
    expect(teamGroupDomId(2024, 14)).not.toBe(teamGroupDomId(2023, 14));
    expect(teamGroupDomId(2023, 15)).not.toBe(teamGroupDomId(2023, 14));
  });

  it("keeps video destinations visible when the archive opts out of full integrity notices", () => {
    const markup = renderToStaticMarkup(
      <GameVideoLinks game={game} playerId="all" showLowlights={false} showRecordingNotice={false} />,
    );
    expect(markup).toContain("Highlights");
    expect(markup).toContain("Full Game / Film Room");
    expect(markup).not.toContain("Only part of the recording could be verified.");

    const detailsMarkup = renderToStaticMarkup(<GameVideoLinks game={game} showLowlights={false} />);
    expect(detailsMarkup).toContain("Only part of the recording could be verified.");
  });

  it("lists every season with its teams, opening only the newest season's latest team", () => {
    const markup = renderToStaticMarkup(<Games />);
    const newestTeam = markup.match(/<details\b[^>]*data-testid="group-season-team-2025-8"[^>]*>/)?.[0] ?? "";
    const otherTeam = markup.match(/<details\b[^>]*data-testid="group-season-team-2025-7"[^>]*>/)?.[0] ?? "";
    const olderSeasonTeam = markup.match(/<details\b[^>]*data-testid="group-season-team-2024-7"[^>]*>/)?.[0] ?? "";

    expect(markup).toContain('data-testid="section-season-2025"');
    expect(markup).toContain('data-testid="section-season-2024"');
    expect(markup.indexOf('data-testid="section-season-2025"')).toBeLessThan(markup.indexOf('data-testid="section-season-2024"'));
    expect(newestTeam).toMatch(/\sopen(?:="")?(?:\s|>)/);
    expect(otherTeam).not.toMatch(/\sopen(?:="")?(?:\s|>)/);
    expect(olderSeasonTeam).not.toMatch(/\sopen(?:="")?(?:\s|>)/);
  });

  it("offers a season picker and the shown season's teams", () => {
    const markup = renderToStaticMarkup(<Games />);
    expect(markup).toContain('aria-label="Browse by season and team"');
    expect(markup).toContain('data-testid="button-season-2025"');
    expect(markup).toContain('data-testid="button-season-2024"');
    expect(markup).toContain('data-testid="button-jump-team-2025-7"');
    expect(markup).toContain('data-testid="button-jump-team-2025-8"');
    // Teams of other seasons appear once that season is picked or scrolled to.
    expect(markup).not.toContain('data-testid="button-jump-team-2024-7"');
  });

  it("shows season averages with the full totals one tap away", () => {
    const markup = renderToStaticMarkup(<Games />);
    expect(markup).toContain('data-testid="details-season-totals-2025"');
  });

  it("uses only the StecStats primary orange for team groups and the season picker", () => {
    const markup = renderToStaticMarkup(<Games />);
    const teamGroup = markup.match(/<details\b[^>]*data-testid="group-season-team-2025-7"[^>]*>/)?.[0] ?? "";
    const teamHeader = markup.match(/<summary\b[^>]*data-testid="header-season-team-2025-7"[^>]*>/)?.[0] ?? "";
    const teamDot = markup.match(/<span\b[^>]*data-testid="dot-season-team-2025-7"[^>]*>/)?.[0] ?? "";
    const jumpChip = markup.match(/<button\b[^>]*data-testid="button-jump-team-2025-7"[^>]*>/)?.[0] ?? "";
    const seasonPill = markup.match(/<button\b[^>]*data-testid="button-season-2025"[^>]*>/)?.[0] ?? "";

    expect(teamGroup).toContain("border-l-4");
    expect(teamGroup).toContain("border-l-primary");
    expect(teamGroup).not.toContain("style=");
    expect(teamHeader).toContain("bg-card");
    expect(teamHeader).not.toContain("style=");
    expect(teamDot).toContain("bg-primary");
    expect(jumpChip).toContain("border-border");
    expect(jumpChip).toContain("hover:border-primary/40");
    expect(jumpChip).not.toContain("style=");
    expect(seasonPill).toContain("bg-primary");
    expect(seasonPill).not.toContain("style=");
  });

  it("keeps the list row compact while preserving its game links and warning detail", () => {
    const markup = renderToStaticMarkup(<Games />);
    const filmOptions = markup.match(/<details\b[^>]*data-testid="panel-film-options-101"[^>]*>/)?.[0] ?? "";

    expect(markup).toContain('data-testid="row-game-101"');
    expect(markup).toContain('data-testid="link-game-101"');
    expect(markup).toContain("Highlights");
    expect(markup).toContain("Full Game / Film Room");
    expect(markup).toContain('data-testid="toggle-film-options-101"');
    expect(filmOptions).not.toMatch(/\sopen(?:="")?(?:\s|>)/);
    expect(markup).toContain("Recording unverified");
    expect(markup).toContain('title="Only part of the recording could be verified."');
    expect(markup).not.toContain('<p role="status" class="my-2 rounded-md border border-amber-500');
  });

  it("still shows the season picker for a single game", () => {
    pageData.games = [pageData.games[0]];
    const markup = renderToStaticMarkup(<Games />);
    expect(markup).toContain('data-testid="row-jump-to"');
    expect(markup).toContain('data-testid="button-season-2025"');
  });
});

describe("Combining recordings on the Games page", () => {
  const soon = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const half = (id: number, minutesAgo: number, extra: object = {}) =>
    ({ ...game, id, opponent: "East Ridge", date: soon(0).slice(0, 10), createdAt: soon(minutesAgo), ...extra }) as Game;
  beforeEach(() => {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
    setPageGames();
    pageData.combined = [];
  });
  const page = () => renderToStaticMarkup(<Games />);

  it("invites people to combine even when nothing needs it", () => {
    expect(page()).toContain('data-testid="button-open-combine"');
  });
  it("points out two saved halves that look like one game", () => {
    pageData.games = [half(201, 60), half(202, 5)];
    const html = page();
    expect(html).toContain("East Ridge looks like one game in 2 parts");
    expect(html).toContain('data-testid="button-combine-suggestion"');
  });
  it("shows how far the video is, and what a combined game is made of", () => {
    pageData.games = [half(201, 60), half(300, 9_000)];
    const parts = [{ gameId: 201, hasFilm: false, durationMs: null, teamScore: 0, opponentScore: 0 }, { gameId: 202, hasFilm: true, durationMs: 2_900_000, teamScore: 57, opponentScore: 48 }];
    pageData.combined = [{ gameId: 201, status: "joining", progress: 34, error: null, parts }];
    expect(page()).toContain('aria-valuenow="34"');
    pageData.combined = [{ gameId: 201, status: "ready", progress: 100, error: null, parts }];
    expect(page()).toContain("video missing");
    pageData.combined = [{ gameId: 201, status: "failed", progress: 0, error: "x", parts }];
    expect(page()).toContain('data-testid="button-retry-join"');
  });
});
