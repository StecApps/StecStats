import { useEffect, useMemo, useState } from "react";
import {
  useListAllGames,
  useListTeams,
  useListPlayers,
  getListAllGamesQueryKey,
  getListTeamsQueryKey,
  getListPlayersQueryKey,
  type Game,
  type Team,
  type PlayerGameStatLine,
} from "@workspace/api-client-react";
import { Link } from "wouter";
import {
  Activity,
  ArrowRight,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Crosshair,
  Film,
  Goal,
  Hand,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Target,
  Trophy,
  Users,
  X,
  AlertTriangle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { PlayerTeamDetails } from "@/pages/dashboard";
import GameVideoLinks from "@/components/game-video-links";
import FullFilmActions from "@/components/full-film-actions";
import SeasonDownload from "@/components/season-download";
import { CombineBanner, CombineDialog, CombinedGameParts } from "@/components/combine-recordings";
import type { CombinedGame } from "@/lib/combineGames";
import { useCombinedGames } from "@/lib/useCombinedGames";

/** Basketball seasons run August 1 through July 31. Parse the date, not local midnight. */
export function seasonYearStart(date: string): number {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  return month >= 8 ? year : year - 1;
}

function seasonLabel(start: number): string {
  return `${String(start).slice(-2)}′–${String(start + 1).slice(-2)}′`;
}

function dateLabel(date: string): string {
  const [year, month, day] = date.slice(0, 10).split("-").map(Number);
  const parsed = new Date(year, (month || 1) - 1, day || 1);
  return Number.isNaN(parsed.getTime())
    ? date
    : new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(parsed);
}

/** Inclusive game-date span, presented chronologically regardless of row order. */
export function teamDateRange(games: Game[]): { startDate: string; endDate: string; label: string } {
  const dates = games.map((game) => game.date.slice(0, 10)).sort();
  if (dates.length === 0) return { startDate: "", endDate: "", label: "No dates" };
  const startDate = dates[0];
  const endDate = dates[dates.length - 1];
  const startLabel = dateLabel(startDate);
  const endLabel = dateLabel(endDate);
  return { startDate, endDate, label: startDate === endDate ? startLabel : `${startLabel} – ${endLabel}` };
}

function record(games: Game[]) {
  return {
    wins: games.filter((game) => game.result === "W").length,
    losses: games.filter((game) => game.result === "L").length,
  };
}

type TeamGroup = { id: number; name: string; sport: string; games: Game[] };
type SeasonGroup = { year: number; teams: TeamGroup[]; games: Game[] };

export function teamGroupDomId(seasonYear: number, teamId: number): string {
  return `games-season-${seasonYear}-team-${teamId}`;
}

function isSoccerGame(sport: string, lines: PlayerGameStatLine[]): boolean {
  return sport.toLowerCase() === "soccer" ||
    (sport === "basketball" && lines.some((stat) => (stat.goals ?? 0) > 0 || (stat.saves ?? 0) > 0));
}

function groupGames(games: Game[], teams: Team[]): SeasonGroup[] {
  const knownTeams = new Map(teams.map((team) => [team.id, team]));
  const seasons = new Map<number, Map<number, TeamGroup>>();

  for (const game of [...games].sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)) {
    const year = seasonYearStart(game.date);
    if (!seasons.has(year)) seasons.set(year, new Map());
    const seasonTeams = seasons.get(year)!;
    if (!seasonTeams.has(game.teamId)) {
      const team = knownTeams.get(game.teamId);
      seasonTeams.set(game.teamId, {
        id: game.teamId,
        name: team?.name || game.teamName || "Former team",
        sport: team?.sport || "basketball",
        games: [],
      });
    }
    seasonTeams.get(game.teamId)!.games.push(game);
  }

  return [...seasons.entries()]
    .sort(([a], [b]) => b - a)
    .map(([year, groups]) => {
      const sortedTeams = [...groups.values()].sort(
        (a, b) => b.games[0].date.localeCompare(a.games[0].date) || a.name.localeCompare(b.name),
      );
      return { year, teams: sortedTeams, games: sortedTeams.flatMap((team) => team.games) };
    });
}

/** One box-score cell: big number over a short label, so a row reads like a stat line. */
function StatCell({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="flex min-w-0 flex-col items-center gap-0.5 px-1 py-1.5 text-center lg:items-start lg:px-3 lg:text-left">
      <span className="font-display text-lg leading-none tabular-nums text-foreground sm:text-xl">{value}</span>
      <span className="font-mono text-[9px] uppercase leading-none tracking-[0.12em] text-muted-foreground">{label}</span>
    </div>
  );
}

/** Row date: weekday and day; the team header already carries the year range. */
function shortDateLabel(date: string): string {
  const [year, month, day] = date.slice(0, 10).split("-").map(Number);
  const parsed = new Date(year, (month || 1) - 1, day || 1);
  return Number.isNaN(parsed.getTime())
    ? date
    : new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" }).format(parsed);
}

function SeasonStatItem({ icon: Icon, label, value, detail, emphasized = false }: {
  icon: typeof Target;
  label: string;
  value: string | number;
  detail?: string;
  emphasized?: boolean;
}) {
  return (
    <div className={`flex min-w-0 items-center gap-2 px-2 py-2 sm:px-4 sm:py-3 ${emphasized ? "bg-primary/[0.09]" : "bg-card/70"}`}>
      <Icon className={`hidden h-4 w-4 shrink-0 sm:block ${emphasized ? "text-primary" : "text-primary/75"}`} strokeWidth={1.8} aria-hidden="true" />
      <div className="min-w-0">
        <span className={`block font-mono text-[9px] uppercase leading-tight tracking-[0.1em] sm:text-[10px] ${emphasized ? "font-bold text-primary" : "text-muted-foreground"}`}>{label}</span>
        <span className={`block font-display text-lg leading-none tabular-nums sm:text-xl ${emphasized ? "font-bold text-primary" : "text-foreground"}`}>{value}</span>
        {detail && <span className={`block font-mono text-[9px] leading-tight ${emphasized ? "text-primary/80" : "text-muted-foreground"}`}>{detail}</span>}
      </div>
    </div>
  );
}

type SeasonTotalSet = { soccer: boolean; games: number; sum: (field: keyof PlayerGameStatLine) => number };

function seasonTotalSets(season: SeasonGroup, selectedPlayerId: string): SeasonTotalSet[] {
  return [false, true].map((soccer) => {
    const linesByGame = season.teams
      .flatMap((team) => team.games.map((game) => {
        const lines = selectedPlayerId === "all"
          ? game.stats ?? []
          : (game.stats ?? []).filter((stat) => stat.playerId === Number(selectedPlayerId));
        return { lines, soccer: isSoccerGame(team.sport, lines) };
      }))
      .filter((entry) => entry.soccer === soccer && entry.lines.length > 0);
    const sum = (field: keyof PlayerGameStatLine) =>
      linesByGame.reduce((value, entry) =>
        value + entry.lines.reduce((gameTotal, line) => gameTotal + (Number(line[field]) || 0), 0), 0);
    return { soccer, games: linesByGame.length, sum };
  }).filter((item) => item.games > 0);
}

function fieldGoalPct(sum: SeasonTotalSet["sum"]): string {
  const made = sum("twoMade") + sum("threeMade");
  const attempted = sum("twoAttempted") + sum("threeAttempted");
  return attempted > 0 ? `${Math.round((made / attempted) * 100)}%` : "—";
}

/** The four numbers a parent looks for first, shown on the season header. */
function seasonKeyAverages(totals: SeasonTotalSet[]): { label: string; value: string }[] {
  const set = totals.find((item) => !item.soccer) ?? totals[0];
  if (!set) return [];
  const per = (field: keyof PlayerGameStatLine) => (set.sum(field) / set.games).toFixed(1);
  return set.soccer
    ? [
        { label: "Goals/g", value: per("goals") },
        { label: "Shots/g", value: per("shots") },
        { label: "Saves/g", value: per("saves") },
        { label: "Ast/g", value: per("assists") },
      ]
    : [
        { label: "Pts/g", value: per("points") },
        { label: "Reb/g", value: per("rebounds") },
        { label: "Ast/g", value: per("assists") },
        { label: "FG%", value: fieldGoalPct(set.sum) },
      ];
}

function SeasonTotals({ totals, playerName, scopeLabel }: {
  totals: SeasonTotalSet[];
  playerName: string;
  scopeLabel: string;
}) {
  return (
    <div className="pt-1">
      <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
        {scopeLabel} · {playerName}
      </p>
      {totals.length === 0 ? (
        <p className="mt-2 text-xs text-muted-foreground">No player stats recorded for these games.</p>
      ) : totals.map(({ soccer, games, sum }) => {
        const fieldGoalsMade = sum("twoMade") + sum("threeMade");
        const fieldGoalsAttempted = sum("twoAttempted") + sum("threeAttempted");
        const seasonStats = soccer
          ? [
              { icon: Goal, label: "Goals", value: sum("goals") },
              { icon: Crosshair, label: "Shots", value: sum("shots") },
              { icon: Hand, label: "Saves", value: sum("saves") },
              { icon: Activity, label: "Assists", value: sum("assists") },
              { icon: Target, label: "Goals/game", value: (sum("goals") / games).toFixed(1) },
            ]
          : [
              { icon: Target, label: "Points", value: sum("points") },
              { icon: CircleDot, label: "Rebounds", value: sum("rebounds") },
              { icon: Activity, label: "Assists", value: sum("assists") },
              { icon: Hand, label: "Steals", value: sum("steals") },
              { icon: Shield, label: "Blocks", value: sum("blocks") },
              { icon: Crosshair, label: "3PT", value: `${sum("threeMade")}/${sum("threeAttempted")}` },
              { icon: Trophy, label: "Pts/game", value: (sum("points") / games).toFixed(1) },
              { icon: CircleDot, label: "Reb/game", value: (sum("rebounds") / games).toFixed(1) },
              { icon: Activity, label: "Ast/game", value: (sum("assists") / games).toFixed(1) },
              { icon: Hand, label: "Stl/game", value: (sum("steals") / games).toFixed(1) },
              { icon: Shield, label: "Blk/game", value: (sum("blocks") / games).toFixed(1) },
              { icon: Crosshair, label: "Season FG%", value: fieldGoalsAttempted > 0 ? `${((fieldGoalsMade / fieldGoalsAttempted) * 100).toFixed(1)}%` : "—", detail: `${fieldGoalsMade}/${fieldGoalsAttempted} FG` },
            ];
        return (
          <div key={soccer ? "soccer" : "basketball"} className="mt-2">
            {totals.length > 1 && (
              <p className="mb-2 font-mono text-[10px] uppercase tracking-widest text-primary">{soccer ? "Soccer" : "Basketball"}</p>
            )}
            <div className="grid grid-cols-3 gap-px overflow-hidden rounded-md border border-border/60 bg-border/60 min-[370px]:grid-cols-4 md:grid-cols-4 lg:grid-cols-6">
              {seasonStats.map((stat, index) => <SeasonStatItem key={stat.label} {...stat} emphasized={!soccer && index >= 6} />)}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function seasonDomId(seasonYear: number): string {
  return `games-season-${seasonYear}`;
}

function GameRow({ game, sport, selectedPlayerId, combinedInfo, onCombineChanged }: {
  game: Game;
  sport: string;
  selectedPlayerId: string;
  combinedInfo?: CombinedGame;
  onCombineChanged: () => void;
}) {
  const [warningOpen, setWarningOpen] = useState(false);
  const lines = selectedPlayerId === "all"
    ? game.stats ?? []
    : (game.stats ?? []).filter((stat) => stat.playerId === Number(selectedPlayerId));
  const total = (field: keyof PlayerGameStatLine) =>
    lines.reduce((sum, stat) => sum + (Number(stat[field]) || 0), 0);
  const isSoccer = isSoccerGame(sport, lines);
  const statItems = isSoccer
    ? [
        { label: "Goals", value: total("goals") },
        { label: "Shots", value: total("shots") },
        { label: "Saves", value: total("saves") },
        { label: "Ast", value: total("assists") },
      ]
    : [
        { label: "Pts", value: total("points") },
        { label: "Reb", value: total("rebounds") },
        { label: "Ast", value: total("assists") },
        { label: "Stl", value: total("steals") },
        { label: "Blk", value: total("blocks") },
        { label: "3PT", value: `${total("threeMade")}/${total("threeAttempted")}` },
      ];
  const hasStats = lines.length > 0;
  const hasVideo = Boolean(game.videoObjectPath);
  const isWin = game.result === "W";
  const hasRecordingWarning = game.recordingStatus !== "verified" && game.recordingStatus !== "none";
  const recordingWarning = game.recordingMessage || (game.recordingStatus === "incomplete"
    ? "Incomplete recording — some full-game footage may be missing. Source footage and stats are retained."
    : "Recording unverified — full-game footage and reels may be incomplete. Source footage and stats are retained.");

  return (
    <article
      data-testid={`row-game-${game.id}`}
      className={`group relative border-l-[3px] border-t border-t-border/50 bg-card/25 first:border-t-0 ${
        isWin ? "border-l-primary" : "border-l-border"
      }`}
    >
      <div className="lg:flex lg:items-stretch">
        {/* Result, opponent, date and score: the whole line opens the game. */}
        <Link
          href={`/record/${game.id}${selectedPlayerId === "all" ? "" : `?playerId=${encodeURIComponent(selectedPlayerId)}`}`}
          data-testid={`link-game-${game.id}`}
          aria-label={`View ${game.opponent} game details and reels`}
          className="flex min-h-14 min-w-0 items-center gap-3 px-3 py-2.5 transition-colors hover:bg-accent/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary sm:px-4 lg:w-[360px] lg:shrink-0 xl:w-[400px]"
        >
          <span
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded font-display text-lg leading-none ${
              isWin
                ? "bg-primary text-primary-foreground"
                : "border border-border bg-muted/45 text-muted-foreground"
            }`}
            aria-label={isWin ? "Win" : "Loss"}
          >
            {game.result}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-display text-lg leading-tight tracking-wide text-foreground sm:text-xl">
              {game.opponent}
            </span>
            <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <span>{shortDateLabel(game.date)}</span>
              {hasVideo ? (
                <span className="inline-flex items-center gap-1 text-primary"><Film className="h-3 w-3" aria-hidden="true" /> Film</span>
              ) : (
                <span className="text-muted-foreground/70">· No video</span>
              )}
            </span>
          </span>
          <span className="shrink-0 text-right">
            <span data-testid={`text-score-${game.id}`} className={`block font-display text-2xl leading-none tracking-wide tabular-nums ${isWin ? "text-foreground" : "text-foreground/80"}`}>
              {game.teamScore}<span className="mx-0.5 text-muted-foreground/50">–</span>{game.opponentScore}
            </span>
            <span className="mt-0.5 hidden font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground lg:block">Game details</span>
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover:text-primary" aria-hidden="true" />
        </Link>

        <div className="min-w-0 flex-1 border-t border-border/30 px-2 sm:px-3 lg:flex lg:items-center lg:border-l lg:border-t-0">
          {hasStats ? (
            <div
              className={`grid w-full ${isSoccer ? "grid-cols-4" : "grid-cols-6"} lg:max-w-xl`}
              aria-label={selectedPlayerId === "all" ? "Combined player stats" : "Selected player stats"}
              data-testid={`stats-game-${game.id}`}
            >
              {statItems.map((item) => <StatCell key={item.label} {...item} />)}
            </div>
          ) : (
            <p className="px-1 py-2 text-xs text-muted-foreground">No player stats recorded</p>
          )}
        </div>
      </div>

      {(hasVideo || hasRecordingWarning || combinedInfo) && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-2 border-t border-border/30 px-3 py-2 sm:px-4">
          {hasVideo && (
            <div className="min-w-0">
              <GameVideoLinks game={game} playerId={selectedPlayerId} showRecordingNotice={false} compact />
            </div>
          )}
          {combinedInfo && <CombinedGameParts info={combinedInfo} onChanged={onCombineChanged} />}
          {hasRecordingWarning && (
            <div className="relative min-w-0">
              <button
                type="button"
                aria-expanded={warningOpen}
                aria-label={warningOpen ? "Hide recording warning" : "Show recording warning"}
                title={recordingWarning}
                onClick={() => setWarningOpen((open) => !open)}
                className="inline-flex min-h-8 max-w-full items-center gap-1 rounded border border-amber-500/35 bg-amber-500/10 px-2 py-1 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                data-testid={`button-recording-warning-${game.id}`}
              >
                <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span className="truncate">Recording {game.recordingStatus === "incomplete" ? "incomplete" : "unverified"}</span>
                <ChevronDown className={`h-3 w-3 shrink-0 transition-transform ${warningOpen ? "rotate-180" : ""}`} aria-hidden="true" />
              </button>
              {warningOpen && (
                <p role="status" className="absolute left-0 top-full z-20 mt-1 w-[min(18rem,calc(100vw-2rem))] rounded border border-amber-500/40 bg-background p-2.5 text-xs leading-relaxed text-amber-100 shadow-xl sm:left-auto sm:right-0" data-testid={`text-recording-warning-${game.id}`}>
                  {recordingWarning}
                </p>
              )}
            </div>
          )}
          {hasVideo && (
            <details className="group/film ml-auto shrink-0 open:ml-0 open:w-full" data-testid={`panel-film-options-${game.id}`}>
              <summary
                className="ml-auto flex min-h-8 w-fit cursor-pointer list-none items-center gap-1 rounded border border-border/70 px-2 py-1 font-mono text-[9px] uppercase tracking-wider text-muted-foreground hover:border-primary/50 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary [&::-webkit-details-marker]:hidden"
                data-testid={`toggle-film-options-${game.id}`}
                aria-label="Film options: download or share the full game"
              >
                <ChevronDown className="h-3 w-3 transition-transform group-open/film:rotate-180" aria-hidden="true" />
                Film options
              </summary>
              <div className="mt-2 rounded-md border border-border/60 bg-background/70 p-3">
                <FullFilmActions gameId={game.id} downloadTestId={`download-full-film-card-${game.id}`} />
              </div>
            </details>
          )}
        </div>
      )}
    </article>
  );
}

function LoadingGames() {
  return (
    <div className="space-y-7" role="status" aria-label="Loading games">
      <div className="h-28 animate-pulse rounded-lg border border-border bg-card/50" />
      {[0, 1].map((section) => (
        <div key={section} className="space-y-3">
          <div className="h-8 w-48 animate-pulse rounded bg-muted" />
          <div className="overflow-hidden rounded-lg border border-border bg-card/40">
            {[0, 1, 2].map((row) => <div key={row} className="h-24 animate-pulse border-b border-border/50 bg-muted/20 last:border-0" />)}
          </div>
        </div>
      ))}
      <span className="sr-only">Loading games…</span>
    </div>
  );
}

export default function Games() {
  const gamesQuery = useListAllGames({ query: { queryKey: getListAllGamesQueryKey(), refetchOnMount: "always" } });
  const teamsQuery = useListTeams({ query: { queryKey: getListTeamsQueryKey(), refetchOnMount: "always" } });
  const playersQuery = useListPlayers({ query: { queryKey: getListPlayersQueryKey(), refetchOnMount: "always" } });
  const [teamId, setTeamId] = useState("all");
  const [playerId, setPlayerId] = useState("all");
  const [search, setSearch] = useState("");
  const [teamOpenOverrides, setTeamOpenOverrides] = useState<Record<string, boolean>>({});
  const [activeSeason, setActiveSeason] = useState<number | null>(null);
  const { combined, refresh: refreshCombined } = useCombinedGames();
  const [combining, setCombining] = useState<{ open: boolean; parts?: Game[] }>({ open: false });

  const games = gamesQuery.data ?? [];
  const teams = teamsQuery.data ?? [];
  const players = playersQuery.data ?? [];
  const teamOptions = useMemo(() => {
    const options = new Map<number, string>(teams.map((team) => [team.id, team.name]));
    for (const game of games) if (!options.has(game.teamId)) options.set(game.teamId, game.teamName || "Former team");
    return [...options.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [games, teams]);
  const playerOptions = useMemo(() => {
    const options = new Map<number, string>(players.map((player) => [player.id, player.name]));
    for (const game of games) for (const stat of game.stats ?? []) {
      if (!options.has(stat.playerId)) options.set(stat.playerId, stat.playerName);
    }
    return [...options.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [games, players]);
  const filtered = useMemo(
    () => games.filter((game) =>
      (teamId === "all" || game.teamId === Number(teamId)) &&
      (playerId === "all" || (game.stats ?? []).some((stat) => stat.playerId === Number(playerId))) &&
      game.opponent.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
    ),
    [games, teamId, playerId, search],
  );
  const grouped = useMemo(() => groupGames(filtered, teams), [filtered, teams]);
  const tally = record(filtered);
  const selectedPlayer = playerId === "all" ? undefined : { id: Number(playerId), name: playerOptions.find(([id]) => id === Number(playerId))?.[1] ?? "" };
  const basketballGames = grouped.flatMap((season) => season.teams.flatMap((team) => team.games.filter((game) => !isSoccerGame(team.sport, game.stats ?? []))));
  const filtersActive = teamId !== "all" || playerId !== "all" || search.trim() !== "";
  const resetFilters = () => { setTeamId("all"); setPlayerId("all"); setSearch(""); };
  const teamKey = (seasonYear: number, id: number) => `${seasonYear}-${id}`;
  // Newest season's most recent team starts open; a filter opens every matching team.
  const isTeamOpen = (seasonYear: number, id: number, seasonIndex: number, teamIndex: number) =>
    teamOpenOverrides[teamKey(seasonYear, id)] ?? (filtersActive || (seasonIndex === 0 && teamIndex === 0));
  const shownSeason = grouped.find((season) => season.year === activeSeason) ?? grouped[0];
  const scrollToId = (id: string) => {
    window.setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
  };
  const jumpToSeason = (seasonYear: number) => {
    setActiveSeason(seasonYear);
    scrollToId(seasonDomId(seasonYear));
  };
  const jumpToTeam = (seasonYear: number, targetTeamId: number) => {
    setActiveSeason(seasonYear);
    setTeamOpenOverrides((current) => ({ ...current, [teamKey(seasonYear, targetTeamId)]: true }));
    scrollToId(teamGroupDomId(seasonYear, targetTeamId));
  };
  // Follow the season being read, so the team row under the season picker always matches it.
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const sections = grouped
      .map((season) => document.getElementById(seasonDomId(season.year)))
      .filter((node): node is HTMLElement => Boolean(node));
    if (sections.length < 2) return;
    const seasonObserver = new IntersectionObserver((entries) => {
      const visible = entries.filter((entry) => entry.isIntersecting)
        .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      const year = Number(visible?.target.getAttribute("data-season-year"));
      if (year) setActiveSeason(year);
    }, { rootMargin: "-45% 0px -50% 0px" });
    sections.forEach((node) => seasonObserver.observe(node));
    return () => seasonObserver.disconnect();
  }, [grouped]);

  return (
    <div className="flex w-full min-w-0 flex-col gap-4 pb-20 sm:gap-7 md:pb-6">
      <header className="relative overflow-hidden rounded-xl border border-primary/20 bg-card px-4 py-4 sm:px-8 sm:py-8">
        <div aria-hidden="true" className="pointer-events-none absolute -right-12 -top-24 h-72 w-72 rounded-full border border-primary/15 sm:h-96 sm:w-96" />
        <div aria-hidden="true" className="pointer-events-none absolute -right-4 -top-16 h-52 w-52 rounded-full border border-primary/10 sm:h-72 sm:w-72" />
        <div className="relative flex items-end justify-between gap-4 sm:gap-6">
          <div>
            <p className="mb-2 hidden items-center gap-2 font-mono text-[10px] font-bold uppercase tracking-[0.24em] text-primary sm:flex">
              <span className="h-1.5 w-1.5 rounded-full bg-primary" /> The season archive
            </p>
            <h1 className="font-display text-4xl font-bold uppercase leading-[0.85] tracking-tight text-secondary sm:text-7xl">
              All Games<span className="text-primary">.</span>
            </h1>
            <p className="mt-3 hidden max-w-lg text-sm text-muted-foreground sm:block">
              Every matchup, every result. Find a game and get straight to the numbers or the film.
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-stretch gap-2 sm:flex-row sm:items-center">
          <Link
            href="/tag-film"
            data-testid="link-upload-film"
            className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-md border border-primary/40 px-4 py-2 font-display text-lg uppercase leading-none tracking-wide text-foreground transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:px-5 sm:text-xl"
          >
            <Film className="h-4 w-4" aria-hidden="true" /> Upload film
          </Link>
          <Link
            href="/record"
            data-testid="link-record-new-game"
            className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-md bg-primary px-4 py-2 font-display text-lg uppercase leading-none tracking-wide text-primary-foreground transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:px-5 sm:text-xl"
          >
            <Plus className="h-4 w-4" aria-hidden="true" /> <span className="sm:hidden">New game</span><span className="hidden sm:inline">Record new game</span>
          </Link>
          </div>
        </div>
      </header>

      {gamesQuery.isLoading || teamsQuery.isLoading || playersQuery.isLoading ? <LoadingGames /> :
        gamesQuery.isError || teamsQuery.isError || playersQuery.isError ? (
          <div className="rounded-xl border border-destructive/30 bg-card p-8 text-center" role="alert" data-testid="status-games-error">
            <Trophy className="mx-auto mb-3 h-8 w-8 text-destructive" aria-hidden="true" />
            <h2 className="font-display text-3xl uppercase">Couldn&apos;t load the schedule</h2>
            <p className="mt-1 text-sm text-muted-foreground">Check your connection and try again.</p>
            <Button
              className="mt-5"
              onClick={() => { void gamesQuery.refetch(); void teamsQuery.refetch(); void playersQuery.refetch(); }}
              data-testid="button-retry-games"
            >
              <RefreshCw className="mr-2 h-4 w-4" /> Retry
            </Button>
          </div>
        ) : (
          <>
            <CombineBanner games={games} combined={combined} onOpen={(parts) => setCombining({ open: true, parts })} onChanged={refreshCombined} />
            <CombineDialog
              open={combining.open}
              onOpenChange={(open) => setCombining((current) => ({ ...current, open }))}
              games={games}
              combined={combined}
              initial={combining.parts}
              onCombined={refreshCombined}
            />
            <div className="grid grid-cols-2 items-stretch gap-3 sm:flex">
              <div className="flex min-w-0 items-center justify-between rounded-lg border border-border/70 bg-card/70 px-4 py-2.5 sm:min-w-[220px] sm:px-5 sm:py-3">
                <span className="font-mono text-[10px] uppercase tracking-[0.17em] text-muted-foreground">Games</span>
                <strong data-testid="text-game-count" className="font-display text-3xl leading-none text-secondary sm:text-4xl">{filtered.length}</strong>
              </div>
              <div className="flex min-w-0 items-center justify-between rounded-lg border border-border/70 bg-card/70 px-4 py-2.5 sm:min-w-[220px] sm:px-5 sm:py-3">
                <span className="font-mono text-[10px] uppercase tracking-[0.17em] text-muted-foreground">Record</span>
                <strong data-testid="text-games-record" className="font-display text-3xl leading-none text-secondary sm:text-4xl">
                  <span className="text-primary">{tally.wins}</span><span className="mx-1 text-muted-foreground/40">–</span>{tally.losses}
                </strong>
              </div>
              <SeasonDownload
                year={null}
                games={basketballGames}
                player={selectedPlayer}
                label={filtersActive ? "Download these games for Excel" : "Download all games for Excel"}
                className="col-span-2 sm:ml-auto sm:self-center"
              />
            </div>

            <section aria-label="Filter games" className="grid grid-cols-2 gap-2.5 rounded-lg border border-border/70 bg-card/50 p-3 sm:gap-3 lg:grid-cols-[1fr_1fr_1.5fr_auto] lg:items-end">
              <label className="flex min-w-0 flex-col gap-1.5">
                <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.15em] text-muted-foreground"><Users className="h-3 w-3" /> Team</span>
                <select
                  data-testid="select-games-team"
                  value={teamId}
                  onChange={(event) => setTeamId(event.target.value)}
                  className="h-10 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <option value="all">All teams</option>
                  {teamOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </select>
              </label>
              <label className="flex min-w-0 flex-col gap-1.5">
                <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.15em] text-muted-foreground"><CircleDot className="h-3 w-3" /> Player</span>
                <select
                  data-testid="select-games-player"
                  value={playerId}
                  onChange={(event) => setPlayerId(event.target.value)}
                  className="h-10 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <option value="all">All players</option>
                  {playerOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </select>
              </label>
              <label className="col-span-2 flex min-w-0 flex-col gap-1.5 lg:col-span-1">
                <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.15em] text-muted-foreground"><Search className="h-3 w-3" /> Opponent</span>
                <input
                  data-testid="input-games-opponent"
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search opponents"
                  className="h-10 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/70 outline-none focus-visible:ring-2 focus-visible:ring-primary"
                />
              </label>
              {filtersActive && <Button data-testid="button-clear-games-filters" type="button" variant="ghost" onClick={resetFilters} className="col-span-2 h-10 gap-1.5 text-muted-foreground lg:col-span-1"><X className="h-4 w-4" /> Clear</Button>}
            </section>

            {filtered.length > 0 && shownSeason && (
              <nav
                aria-label="Browse by season and team"
                data-testid="row-jump-to"
                className="sticky top-14 z-30 -mx-4 border-b border-border/60 bg-background/95 px-4 py-2 backdrop-blur supports-[backdrop-filter]:bg-background/80 md:top-[6.25rem] md:-mx-8 md:px-8 xl:top-24"
              >
                <div className="flex min-w-0 items-center gap-2 overflow-x-auto pb-0.5 [scrollbar-width:none]" role="group" aria-label="Seasons">
                  {grouped.map((season) => {
                    const seasonRecord = record(season.games);
                    const active = season.year === shownSeason.year;
                    return (
                      <button
                        key={season.year}
                        type="button"
                        onClick={() => jumpToSeason(season.year)}
                        aria-pressed={active}
                        data-testid={`button-season-${season.year}`}
                        className={`inline-flex min-h-10 shrink-0 items-baseline gap-2 rounded-md px-3 py-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                          active ? "bg-primary text-primary-foreground" : "border border-border bg-card/60 text-foreground hover:border-primary/50"
                        }`}
                        aria-label={`${seasonLabel(season.year)} season, ${seasonRecord.wins} wins, ${seasonRecord.losses} losses`}
                      >
                        <span className="font-display text-xl leading-none">{seasonLabel(season.year)}</span>
                        <span className={`font-mono text-[10px] ${active ? "text-primary-foreground/85" : "text-muted-foreground"}`}>{seasonRecord.wins}–{seasonRecord.losses}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="mt-2 flex min-w-0 items-center gap-1.5 overflow-x-auto [scrollbar-width:none]" role="group" aria-label={`Teams in ${seasonLabel(shownSeason.year)}`}>
                  {shownSeason.teams.map((team) => (
                    <button
                      key={`${shownSeason.year}-${team.id}`}
                      type="button"
                      onClick={() => jumpToTeam(shownSeason.year, team.id)}
                      data-testid={`button-jump-team-${shownSeason.year}-${team.id}`}
                      className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border border-border bg-card/50 px-3 py-1 text-xs text-foreground transition-colors hover:border-primary/40 focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      aria-label={`${team.name}, ${seasonLabel(shownSeason.year)}, ${team.games.length} ${team.games.length === 1 ? "game" : "games"}`}
                    >
                      <span className="h-2 w-2 shrink-0 rounded-full bg-primary" aria-hidden="true" />
                      <span className="max-w-40 truncate font-medium">{team.name}</span>
                      <span className="font-mono text-[10px] text-muted-foreground">{team.games.length}</span>
                    </button>
                  ))}
                </div>
              </nav>
            )}

            {games.length === 0 ? (
              <div data-testid="status-games-empty" className="relative overflow-hidden rounded-xl border border-dashed border-primary/30 bg-card/40 px-6 py-14 text-center">
                <Trophy className="mx-auto mb-4 h-10 w-10 text-primary/70" strokeWidth={1.3} aria-hidden="true" />
                <h2 className="font-display text-4xl uppercase text-secondary">The season starts here</h2>
                <p className="mx-auto mt-2 max-w-sm text-sm text-muted-foreground">Record your first game and this archive will keep every result in one place.</p>
                <Link href="/record" data-testid="link-record-first-game" className="mt-5 inline-flex items-center gap-2 font-semibold text-primary hover:underline">
                  Record a game <ArrowRight className="h-4 w-4" />
                </Link>
              </div>
            ) : filtered.length === 0 ? (
              <div data-testid="status-games-no-results" className="rounded-xl border border-dashed border-border bg-card/40 px-6 py-12 text-center">
                <Search className="mx-auto mb-3 h-8 w-8 text-primary/70" aria-hidden="true" />
                <h2 className="font-display text-3xl uppercase text-secondary">No games on this slate</h2>
                <p className="mt-1 text-sm text-muted-foreground">Try another team, player, or opponent.</p>
                <Button data-testid="button-reset-games-filters" variant="outline" onClick={resetFilters} className="mt-5">Show all games</Button>
              </div>
            ) : (
              <div className="space-y-10">
                {grouped.map((season, seasonIndex) => {
                  const seasonRecord = record(season.games);
                  const totals = seasonTotalSets(season, playerId);
                  const keyAverages = seasonKeyAverages(totals);
                  return (
                    <section
                      key={season.year}
                      id={seasonDomId(season.year)}
                      data-season-year={season.year}
                      aria-label={`${seasonLabel(season.year)} season`}
                      data-testid={`section-season-${season.year}`}
                      className="scroll-mt-40 md:scroll-mt-52"
                    >
                      <div className="flex items-end justify-between gap-3 border-b-2 border-primary pb-2">
                        <div className="min-w-0">
                          <span className="block font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-primary">Season</span>
                          <h2 className="font-display text-5xl uppercase leading-[0.85] tracking-wide text-secondary sm:text-6xl">{seasonLabel(season.year)}</h2>
                        </div>
                        <div className="shrink-0 text-right">
                          <strong className="block font-display text-3xl leading-none text-secondary sm:text-4xl">
                            <span className="text-primary">{seasonRecord.wins}</span><span className="mx-0.5 text-muted-foreground/50">–</span>{seasonRecord.losses}
                          </strong>
                          <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                            {season.games.length} {season.games.length === 1 ? "game" : "games"} · {season.teams.length} {season.teams.length === 1 ? "team" : "teams"}
                          </span>
                        </div>
                      </div>

                      <details className="group/totals mt-2 rounded-md border border-border/60 bg-card/40" data-testid={`details-season-totals-${season.year}`}>
                        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary [&::-webkit-details-marker]:hidden">
                          {keyAverages.length > 0 ? (
                            <span className="grid flex-1 grid-cols-4 gap-1">
                              {keyAverages.map((item) => (
                                <span key={item.label} className="min-w-0">
                                  <span className="block font-display text-lg leading-none tabular-nums text-foreground">{item.value}</span>
                                  <span className="block font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">{item.label}</span>
                                </span>
                              ))}
                            </span>
                          ) : (
                            <span className="flex-1 text-xs text-muted-foreground">No player stats recorded</span>
                          )}
                          <span className="shrink-0 font-mono text-[9px] uppercase tracking-[0.12em] text-primary">Totals</span>
                          <ChevronDown className="h-4 w-4 shrink-0 text-primary transition-transform group-open/totals:rotate-180" aria-hidden="true" />
                        </summary>
                        <div className="border-t border-border/50 px-3 pb-3 pt-2">
                          <SeasonTotals
                            totals={totals}
                            playerName={playerId === "all" ? "All players combined" : playerOptions.find(([id]) => id === Number(playerId))?.[1] ?? "Selected player"}
                            scopeLabel={search.trim() ? "Matching games" : teamId !== "all" ? "Team season totals" : "Season totals"}
                          />
                        </div>
                      </details>
                      <SeasonDownload
                        year={season.year}
                        games={season.teams.flatMap((team) => team.games.filter((game) => !isSoccerGame(team.sport, game.stats ?? [])))}
                        player={selectedPlayer}
                        className="mt-2"
                      />

                      <div className="mt-4 space-y-3">
                        {season.teams.map((team, teamIndex) => {
                          const teamRecord = record(team.games);
                          const dateRange = teamDateRange(team.games);
                          const open = isTeamOpen(season.year, team.id, seasonIndex, teamIndex);
                          return (
                            <details
                              key={team.id}
                              id={teamGroupDomId(season.year, team.id)}
                              data-testid={`group-season-team-${season.year}-${team.id}`}
                              open={open}
                              onToggle={(event) => {
                                const nowOpen = event.currentTarget.open;
                                const key = teamKey(season.year, team.id);
                                setTeamOpenOverrides((current) => current[key] === nowOpen ? current : { ...current, [key]: nowOpen });
                              }}
                              className="group/team scroll-mt-40 overflow-hidden rounded-lg border border-border/70 border-l-4 border-l-primary bg-card/25 md:scroll-mt-52"
                            >
                              <summary
                                data-testid={`header-season-team-${season.year}-${team.id}`}
                                className="flex min-h-16 cursor-pointer list-none items-center gap-3 bg-card px-3 py-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary group-open/team:border-b group-open/team:border-primary/35 sm:px-4 [&::-webkit-details-marker]:hidden"
                              >
                                <span className="hidden h-9 w-9 shrink-0 items-center justify-center rounded border border-primary/35 bg-primary/10 text-primary sm:flex">
                                  {team.sport.toLowerCase() === "soccer" ? <Goal className="h-4 w-4" /> : <CircleDot className="h-4 w-4" />}
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span className="flex min-w-0 items-center gap-2">
                                    <span data-testid={`dot-season-team-${season.year}-${team.id}`} className="h-2.5 w-2.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />
                                    <h3 className="truncate font-display text-2xl uppercase leading-none tracking-wide text-foreground sm:text-3xl" data-testid={`text-season-team-${season.year}-${team.id}`}>{team.name}</h3>
                                  </span>
                                  <span className="mt-1 block truncate font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">{dateRange.label}</span>
                                </span>
                                <span className="shrink-0 text-right">
                                  <strong className="block font-display text-2xl leading-none text-foreground">{teamRecord.wins}–{teamRecord.losses}</strong>
                                  <span className="font-mono text-[10px] text-muted-foreground">{team.games.length} {team.games.length === 1 ? "game" : "games"}</span>
                                </span>
                                <ChevronDown className="h-5 w-5 shrink-0 text-primary transition-transform group-open/team:rotate-180" aria-hidden="true" />
                              </summary>
                              <div>
                                {team.games.map((game) => (
                                  <GameRow
                                    key={game.id}
                                    game={game}
                                    sport={team.sport}
                                    selectedPlayerId={playerId}
                                    combinedInfo={combined.find((c) => c.gameId === game.id)}
                                    onCombineChanged={refreshCombined}
                                  />
                                ))}
                              </div>
                            </details>
                          );
                        })}
                      </div>
                    </section>
                  );
                })}
              </div>
            )}
          </>
        )}
      <details className="group rounded-xl border border-border/70 bg-card/30">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-4 font-display text-xl uppercase text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary [&::-webkit-details-marker]:hidden">
          Detailed player stats & season reels
          <ChevronRight className="h-5 w-5 shrink-0 text-primary transition-transform group-open:rotate-90" aria-hidden="true" />
        </summary>
        <div className="border-t border-border/70 p-4 sm:p-6">
          <PlayerTeamDetails />
        </div>
      </details>
    </div>
  );
}