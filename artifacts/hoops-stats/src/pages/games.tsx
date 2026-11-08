import RecordingIntegrityNotice from "@/components/recording-integrity-notice";
import { useMemo, useState } from "react";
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
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { PlayerTeamDetails } from "@/pages/dashboard";
import GameVideoLinks from "@/components/game-video-links";
import FullFilmActions from "@/components/full-film-actions";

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

function record(games: Game[]) {
  return {
    wins: games.filter((game) => game.result === "W").length,
    losses: games.filter((game) => game.result === "L").length,
  };
}

type TeamGroup = { id: number; name: string; sport: string; games: Game[] };
type SeasonGroup = { year: number; teams: TeamGroup[]; games: Game[] };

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

function StatItem({ icon: Icon, label, value }: {
  icon: typeof Target;
  label: string;
  value: string | number;
}) {
  return (
    <div className="flex shrink-0 items-center gap-2.5 border-r border-border/60 px-4 py-2 last:border-0 first:pl-0">
      <Icon className="h-4 w-4 text-primary/75" strokeWidth={1.8} aria-hidden="true" />
      <div className="flex flex-col leading-none gap-1">
        <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">{label}</span>
        <span className="font-display text-xl leading-none text-foreground">{value}</span>
      </div>
    </div>
  );
}

function SeasonStatItem({ icon: Icon, label, value, detail, emphasized = false }: {
  icon: typeof Target;
  label: string;
  value: string | number;
  detail?: string;
  emphasized?: boolean;
}) {
  return (
    <div className={`flex min-w-0 items-center gap-2 px-3 py-3 sm:px-4 ${emphasized ? "bg-primary/[0.09]" : "bg-card/70"}`}>
      <Icon className={`h-4 w-4 shrink-0 ${emphasized ? "text-primary" : "text-primary/75"}`} strokeWidth={1.8} aria-hidden="true" />
      <div className="min-w-0">
        <span className={`block font-mono text-[9px] uppercase leading-tight tracking-[0.1em] sm:text-[10px] ${emphasized ? "font-bold text-primary" : "text-muted-foreground"}`}>{label}</span>
        <span className={`block font-display text-xl leading-none tabular-nums ${emphasized ? "font-bold text-primary" : "text-foreground"}`}>{value}</span>
        {detail && <span className={`block font-mono text-[9px] leading-tight ${emphasized ? "text-primary/80" : "text-muted-foreground"}`}>{detail}</span>}
      </div>
    </div>
  );
}

function SeasonTotals({ season, selectedPlayerId, playerName, scopeLabel }: {
  season: SeasonGroup;
  selectedPlayerId: string;
  playerName: string;
  scopeLabel: string;
}) {
  const totals = [false, true].map((soccer) => {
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

  return (
    <div className="pt-2">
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
            <div className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-border/60 bg-border/60 min-[390px]:grid-cols-3 md:grid-cols-3 lg:grid-cols-6">
              {seasonStats.map((stat, index) => <SeasonStatItem key={stat.label} {...stat} emphasized={!soccer && index >= 6} />)}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function GameRow({ game, sport, selectedPlayerId }: {
  game: Game;
  sport: string;
  selectedPlayerId: string;
}) {
  const lines = selectedPlayerId === "all"
    ? game.stats ?? []
    : (game.stats ?? []).filter((stat) => stat.playerId === Number(selectedPlayerId));
  const total = (field: keyof PlayerGameStatLine) =>
    lines.reduce((sum, stat) => sum + (Number(stat[field]) || 0), 0);
  const isSoccer = isSoccerGame(sport, lines);
  const statItems = isSoccer
    ? [
        { icon: Goal, label: "Goals", value: total("goals") },
        { icon: Crosshair, label: "Shots", value: total("shots") },
        { icon: Hand, label: "Saves", value: total("saves") },
        { icon: Activity, label: "Assists", value: total("assists") },
      ]
    : [
        { icon: Target, label: "Points", value: total("points") },
        { icon: CircleDot, label: "Rebounds", value: total("rebounds") },
        { icon: Activity, label: "Assists", value: total("assists") },
        { icon: Hand, label: "Steals", value: total("steals") },
        { icon: Shield, label: "Blocks", value: total("blocks") },
        { icon: Crosshair, label: "3PT", value: `${total("threeMade")}/${total("threeAttempted")}` },
      ];
  const hasStats = lines.length > 0;

  return (
    <article
      data-testid={`row-game-${game.id}`}
      className="group relative border-t border-border/50 bg-card/30 transition-colors hover:bg-accent/35 first:border-t-0"
    >
      <div className="flex flex-col gap-3 px-4 py-4 sm:px-5 lg:flex-row lg:items-center lg:gap-5">
        <div className="flex min-w-0 items-center gap-3 sm:gap-4 lg:w-[320px] lg:shrink-0 xl:w-[380px]">
          <div
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-md border font-display text-2xl leading-none ${
              game.result === "W"
                ? "border-primary/35 bg-primary/10 text-primary"
                : "border-border bg-muted/45 text-muted-foreground"
            }`}
            aria-label={game.result === "W" ? "Win" : "Loss"}
          >
            {game.result}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h4 className="truncate font-display text-[1.45rem] leading-none tracking-wide text-foreground">
                vs {game.opponent}
              </h4>
              {game.videoObjectPath && (
                <Film className="h-3.5 w-3.5 shrink-0 text-primary" aria-label="Video available" />
              )}
            </div>
            <p className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
              <CalendarDays className="h-3 w-3" aria-hidden="true" />
              {dateLabel(game.date)}
            </p>
          </div>
          <div className="shrink-0 text-right">
            <div data-testid={`text-score-${game.id}`} className="font-display text-[1.85rem] leading-none tracking-wide tabular-nums text-foreground">
              {game.teamScore}<span className="mx-1 text-muted-foreground/40">:</span>{game.opponentScore}
            </div>
            <span className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">Final</span>
          </div>
        </div>

        <div className="min-w-0 flex-1 border-t border-border/40 pt-2 lg:border-l lg:border-t-0 lg:py-0 lg:pl-5">
          {hasStats ? (
            <div className="-mr-4 overflow-x-auto [scrollbar-width:thin] [scrollbar-color:hsl(var(--border))_transparent] sm:-mr-5" aria-label={selectedPlayerId === "all" ? "Combined player stats" : "Selected player stats"}>
              <div className="flex w-max items-center">
                {statItems.map((item) => <StatItem key={item.label} {...item} />)}
              </div>
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">No player stats recorded</span>
          )}
        </div>

        <Link
          href={`/record/${game.id}${selectedPlayerId === "all" ? "" : `?playerId=${encodeURIComponent(selectedPlayerId)}`}`}
          data-testid={`link-game-${game.id}`}
          aria-label={`View ${game.opponent} game details and reels`}
          className="inline-flex shrink-0 items-center justify-center gap-2 self-start rounded-md border border-border bg-background/50 px-3 py-2 text-xs font-semibold uppercase tracking-wider text-foreground transition-colors hover:border-primary/60 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary lg:self-auto"
        >
           Game Details <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </div>
       <div className="border-t border-border/30 px-4 py-3 sm:px-5">
         {game.videoObjectPath ? (
           <div className="space-y-3">
             <GameVideoLinks game={game} playerId={selectedPlayerId} />
              <FullFilmActions gameId={game.id} downloadTestId={`download-full-film-card-${game.id}`} />
           </div>
         ) : (
           game.recordingStatus === "uncertain" ? <RecordingIntegrityNotice {...game} />
             : <p className="text-xs text-muted-foreground">No video recorded for this game</p>
         )}
       </div>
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
  const filtersActive = teamId !== "all" || playerId !== "all" || search.trim() !== "";
  const resetFilters = () => { setTeamId("all"); setPlayerId("all"); setSearch(""); };

  return (
    <div className="flex w-full min-w-0 flex-col gap-7 pb-20 md:pb-6">
      <header className="relative overflow-hidden rounded-xl border border-primary/20 bg-card px-5 py-6 sm:px-8 sm:py-8">
        <div aria-hidden="true" className="pointer-events-none absolute -right-12 -top-24 h-72 w-72 rounded-full border border-primary/15 sm:h-96 sm:w-96" />
        <div aria-hidden="true" className="pointer-events-none absolute -right-4 -top-16 h-52 w-52 rounded-full border border-primary/10 sm:h-72 sm:w-72" />
        <div className="relative flex flex-col justify-between gap-6 md:flex-row md:items-end">
          <div>
            <p className="mb-2 flex items-center gap-2 font-mono text-[10px] font-bold uppercase tracking-[0.24em] text-primary">
              <span className="h-1.5 w-1.5 rounded-full bg-primary" /> The season archive
            </p>
            <h1 className="font-display text-5xl font-bold uppercase leading-[0.85] tracking-tight text-secondary sm:text-7xl">
              All Games<span className="text-primary">.</span>
            </h1>
            <p className="mt-3 max-w-lg text-sm text-muted-foreground">
              Every matchup, every result. Find a game and get straight to the numbers or the film.
            </p>
          </div>
          <Link
            href="/record"
            data-testid="link-record-new-game"
            className="inline-flex min-h-11 items-center justify-center gap-2 self-start rounded-md bg-primary px-5 py-2 font-display text-xl uppercase leading-none tracking-wide text-primary-foreground transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background md:self-auto"
          >
            <Plus className="h-4 w-4" aria-hidden="true" /> Record new game
          </Link>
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
            <div className="flex flex-wrap items-stretch gap-3">
              <div className="flex min-w-[180px] flex-1 items-center justify-between rounded-lg border border-border/70 bg-card/70 px-5 py-3 sm:flex-none sm:min-w-[220px]">
                <span className="font-mono text-[10px] uppercase tracking-[0.17em] text-muted-foreground">Games</span>
                <strong data-testid="text-game-count" className="font-display text-4xl leading-none text-secondary">{filtered.length}</strong>
              </div>
              <div className="flex min-w-[180px] flex-1 items-center justify-between rounded-lg border border-border/70 bg-card/70 px-5 py-3 sm:flex-none sm:min-w-[220px]">
                <span className="font-mono text-[10px] uppercase tracking-[0.17em] text-muted-foreground">Record</span>
                <strong data-testid="text-games-record" className="font-display text-4xl leading-none text-secondary">
                  <span className="text-primary">{tally.wins}</span><span className="mx-1 text-muted-foreground/40">–</span>{tally.losses}
                </strong>
              </div>
              <div className="hidden flex-1 items-center justify-end gap-2 pr-2 text-xs text-muted-foreground lg:flex">
                <Trophy className="h-4 w-4 text-primary" aria-hidden="true" />
                {filtersActive ? "Record for the current selection" : "Your complete game history"}
              </div>
            </div>

            <section aria-label="Filter games" className="grid gap-3 rounded-lg border border-border/70 bg-card/50 p-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1.5fr_auto] lg:items-end">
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
              <label className="flex min-w-0 flex-col gap-1.5 sm:col-span-2 lg:col-span-1">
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
              {filtersActive && <Button data-testid="button-clear-games-filters" type="button" variant="ghost" onClick={resetFilters} className="h-10 gap-1.5 text-muted-foreground"><X className="h-4 w-4" /> Clear</Button>}
            </section>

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
              <div className="space-y-9">
                {grouped.map((season) => {
                  const seasonRecord = record(season.games);
                  return (
                    <section key={season.year} aria-label={`${seasonLabel(season.year)} season`} data-testid={`section-season-${season.year}`}>
                      <details className="group">
                        <summary
                          data-testid={`toggle-season-${season.year}`}
                          className="cursor-pointer list-none border-b border-primary/30 pb-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary [&::-webkit-details-marker]:hidden"
                        >
                          <div className="flex flex-wrap items-end justify-between gap-2">
                            <div className="flex items-baseline gap-3">
                              <span className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-primary">Season</span>
                              <h2 className="font-display text-4xl uppercase leading-none text-secondary">{seasonLabel(season.year)}</h2>
                              <ChevronRight className="h-4 w-4 self-center text-primary transition-transform group-open:rotate-90" aria-hidden="true" />
                            </div>
                            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                              {season.games.length} {season.games.length === 1 ? "game" : "games"} <span className="mx-1 text-primary/60">/</span> {seasonRecord.wins}W–{seasonRecord.losses}L
                            </span>
                          </div>
                          <SeasonTotals
                            season={season}
                            selectedPlayerId={playerId}
                            playerName={playerId === "all" ? "All players combined" : playerOptions.find(([id]) => id === Number(playerId))?.[1] ?? "Selected player"}
                            scopeLabel={search.trim() ? "Matching games" : teamId !== "all" ? "Team season totals" : "Season totals"}
                          />
                          <span className="mt-2 block font-mono text-[10px] uppercase tracking-widest text-primary group-open:hidden">View games ↓</span>
                          <span className="mt-2 hidden font-mono text-[10px] uppercase tracking-widest text-primary group-open:block">Hide games ↑</span>
                        </summary>
                        <div className="space-y-5 pt-4">
                          {season.teams.map((team) => {
                            const teamRecord = record(team.games);
                            return (
                              <div key={team.id} className="overflow-hidden rounded-lg border border-border/70 bg-card/25">
                                <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/25 px-4 py-3 sm:px-5">
                                  <div className="flex min-w-0 items-center gap-2.5">
                                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-primary/30 bg-primary/10 text-primary">
                                      {team.sport.toLowerCase() === "soccer" ? <Goal className="h-4 w-4" /> : <CircleDot className="h-4 w-4" />}
                                    </span>
                                    <h3 className="truncate font-display text-2xl uppercase leading-none tracking-wide text-foreground" data-testid={`text-season-team-${season.year}-${team.id}`}>{team.name}</h3>
                                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-primary/60" aria-hidden="true" />
                                  </div>
                                  <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                                    {team.games.length} {team.games.length === 1 ? "game" : "games"} · {teamRecord.wins}W–{teamRecord.losses}L
                                  </span>
                                </div>
                                <div>
                                  {team.games.map((game) => (
                                    <GameRow key={game.id} game={game} sport={team.sport} selectedPlayerId={playerId} />
                                  ))}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </details>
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