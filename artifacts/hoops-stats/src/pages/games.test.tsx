import type { Game } from "@workspace/api-client-react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import GameVideoLinks from "@/components/game-video-links";
import Games from "./games";
import { teamAccentForId, teamDateRange, teamGroupDomId } from "./games";

const pageData = vi.hoisted(() => ({
  games: [] as any[],
  teams: [] as any[],
  players: [] as any[],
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

describe("All Games archive helpers", () => {
  it("assigns one stable accent to each team ID from a fixed six-color set", () => {
    const accents = Array.from({ length: 6 }, (_, offset) => teamAccentForId(offset));
    expect(accents).toEqual([
      { color: "hsl(205 80% 62%)", label: "sky" },
      { color: "hsl(265 65% 70%)", label: "violet" },
      { color: "hsl(34 95% 58%)", label: "honey amber" },
      { color: "hsl(345 70% 65%)", label: "rose" },
      { color: "hsl(230 70% 70%)", label: "indigo" },
      { color: "hsl(220 12% 74%)", label: "silver" },
    ]);
    expect(new Set(accents.map((accent) => accent.color)).size).toBe(6);
    expect(teamAccentForId(37)).toEqual(teamAccentForId(37));
    expect(teamAccentForId(37)).toEqual(teamAccentForId(1));
  });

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

  it("opens the newest season and renders one jump chip per visible team-season group", () => {
    const markup = renderToStaticMarkup(<Games />);
    const latestSeason = markup.match(/<details\b[^>]*data-testid="details-season-2025"[^>]*>/)?.[0] ?? "";
    const olderSeason = markup.match(/<details\b[^>]*data-testid="details-season-2024"[^>]*>/)?.[0] ?? "";

    expect(latestSeason).toMatch(/\sopen(?:="")?(?:\s|>)/);
    expect(olderSeason).not.toMatch(/\sopen(?:="")?(?:\s|>)/);
    expect(markup).toContain('aria-label="Jump to team groups"');
    expect(markup).toContain('data-testid="button-jump-team-2025-7"');
    expect(markup).toContain('data-testid="button-jump-team-2025-8"');
    expect(markup).toContain('data-testid="button-jump-team-2024-7"');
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

  it("hides Jump to when filters leave a single group", () => {
    pageData.games = [pageData.games[0]];
    const markup = renderToStaticMarkup(<Games />);
    expect(markup).not.toContain('data-testid="row-jump-to"');
  });
});
