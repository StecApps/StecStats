import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, Check, ChevronDown, Combine, Film, Loader2, RefreshCw, Split } from "lucide-react";
import type { Game } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { useCombinedGames } from "@/lib/useCombinedGames";
import {
  combineProblem, filmLength, inPlayingOrder, requestCombine, requestRetryJoin, requestSeparate, scoreChoices, suggestionKey, suggestParts,
  type CombinedGame, type FinalScore,
} from "@/lib/combineGames";

const DISMISSED_KEY = "stecstats:not-the-same-game";
const readDismissed = (): string[] => {
  try { return JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? "[]"); } catch { return []; }
};
const day = (date: string) => {
  const [y, m, d] = date.slice(0, 10).split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(new Date(y, m - 1, d));
};
const clock = (value: string | Date) => new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(new Date(value));

/** Two strips of film becoming one. Shows what the button does before anyone reads a word. */
function PartsToOne({ count = 2, joining = false }: { count?: number; joining?: boolean }) {
  const strip = "h-7 rounded-[3px] border border-primary/50 bg-primary/15 bg-[repeating-linear-gradient(90deg,hsl(var(--primary)/0.55)_0_4px,transparent_4px_10px)] bg-[length:100%_4px] bg-no-repeat [background-position:0_3px]";
  return (
    <span aria-hidden="true" className="hidden shrink-0 items-center gap-2 sm:flex">
      <span className="flex gap-1">
        {Array.from({ length: Math.min(count, 4) }, (_, i) => <span key={i} className={`${strip} w-7`} />)}
      </span>
      <span className="text-primary">→</span>
      <span className={`${strip} w-16 border-primary bg-primary/30 ${joining ? "animate-pulse" : ""}`} />
    </span>
  );
}

/**
 * Always on the Games page, because a dropped recording can't be planned for.
 * In order: a video being joined or stuck, two saved games that look like one,
 * then the plain invitation.
 */
export function CombineBanner({ games, combined, onOpen, onChanged }: {
  games: Game[];
  combined: CombinedGame[];
  onOpen: (parts?: Game[]) => void;
  onChanged: () => void;
}) {
  const [dismissed, setDismissed] = useState<string[]>(readDismissed);
  const [retrying, setRetrying] = useState(false);
  const { toast } = useToast();
  const suggestion = useMemo(() => suggestParts(games, combined, dismissed), [games, combined, dismissed]);
  const nameOf = (gameId: number) => games.find((g) => g.id === gameId)?.opponent;
  const failed = combined.find((c) => c.status === "failed" && nameOf(c.gameId));
  const joining = combined.find((c) => c.status === "joining" && nameOf(c.gameId));
  if (games.length < 2 && !failed && !joining) return null;

  const frame = "flex flex-col gap-3 rounded-lg border px-4 py-3 sm:flex-row sm:items-center sm:gap-5 sm:px-5";
  if (failed) {
    const retry = async () => {
      setRetrying(true);
      try { await requestRetryJoin(failed.gameId); onChanged(); }
      catch (error) { toast({ title: "Couldn't start again", description: (error as Error).message, variant: "destructive" }); }
      finally { setRetrying(false); }
    };
    return (
      <section role="alert" data-testid="combine-failed" className={`${frame} border-amber-500/40 bg-amber-500/10`}>
        <AlertTriangle className="h-5 w-5 shrink-0 text-amber-300" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold text-foreground">The video for {nameOf(failed.gameId)} couldn&apos;t be joined</h2>
          <p className="text-sm text-muted-foreground">Your stats are together, and every part&apos;s video is safe.</p>
        </div>
        <Button onClick={retry} disabled={retrying} data-testid="button-retry-join">
          {retrying ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />} Try again
        </Button>
      </section>
    );
  }
  if (joining) {
    return (
      <section role="status" data-testid="combine-joining" className={`${frame} border-primary/40 bg-primary/[0.07]`}>
        <PartsToOne count={joining.parts.filter((p) => p.hasFilm).length} joining />
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold text-foreground">Joining the video for {nameOf(joining.gameId)}</h2>
          <p className="text-sm text-muted-foreground">Stats are ready now. You can close this page, and highlights follow once the video is whole.</p>
          <JoinBar progress={joining.progress} className="mt-2" />
        </div>
      </section>
    );
  }
  if (suggestion) {
    const dismiss = () => {
      const next = [...dismissed, suggestionKey(suggestion)].slice(-50);
      setDismissed(next);
      try { localStorage.setItem(DISMISSED_KEY, JSON.stringify(next)); } catch { /* private browsing: hidden for this visit */ }
    };
    return (
      <section data-testid="combine-suggestion" className={`${frame} border-primary/50 bg-primary/[0.09]`}>
        <PartsToOne count={suggestion.length} />
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold text-foreground">{suggestion[0].opponent} looks like one game in {suggestion.length} parts</h2>
          <p className="text-sm text-muted-foreground">Saved {day(suggestion[0].date)} at {suggestion.map((g) => clock(g.createdAt)).join(" and ")}. Put them together as one full game.</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button onClick={() => onOpen(suggestion)} data-testid="button-combine-suggestion"><Combine className="mr-2 h-4 w-4" /> Combine</Button>
          <Button variant="ghost" onClick={dismiss} data-testid="button-dismiss-suggestion">Different games</Button>
        </div>
      </section>
    );
  }
  return (
    <section data-testid="combine-invite" className={`${frame} border-border/70 bg-card/60`}>
      <PartsToOne />
      <div className="min-w-0 flex-1">
        <h2 className="font-semibold text-foreground">Recording got cut off?</h2>
        <p className="text-sm text-muted-foreground">Save what you have, start again, then combine the parts into one full game.</p>
      </div>
      <Button variant="outline" onClick={() => onOpen()} data-testid="button-open-combine"><Combine className="mr-2 h-4 w-4" /> Combine recordings</Button>
    </section>
  );
}

function JoinBar({ progress, className = "" }: { progress: number; className?: string }) {
  return (
    <div className={`flex items-center gap-2 ${className}`}>
      <div role="progressbar" aria-label="Joining video" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} className="h-1.5 flex-1 overflow-hidden rounded-full bg-border">
        <div className="h-full rounded-full bg-primary transition-[width] duration-700" style={{ width: `${Math.max(progress, 2)}%` }} />
      </div>
      <span className="w-14 text-right font-mono text-xs tabular-nums text-muted-foreground">{progress > 0 ? `${progress}%` : "Starting"}</span>
    </div>
  );
}

/** Pick the parts, check the order and the score, combine. */
export function CombineDialog({ open, onOpenChange, games, combined, initial, onCombined }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  games: Game[];
  combined: CombinedGame[];
  initial?: Game[];
  onCombined: () => void;
}) {
  const [order, setOrder] = useState<number[]>([]);
  const [scoreMode, setScoreMode] = useState<"added" | "last" | "typed">("added");
  const [typed, setTyped] = useState({ team: "", opponent: "" });
  const [shown, setShown] = useState(8);
  const [busy, setBusy] = useState(false);
  const { toast } = useToast();
  useEffect(() => {
    if (!open) return;
    setOrder(initial ? inPlayingOrder(initial).map((g) => g.id) : []);
    setScoreMode("added"); setTyped({ team: "", opponent: "" }); setShown(8);
  }, [open, initial]);

  const selected = order.map((id) => games.find((g) => g.id === id)).filter((g): g is Game => !!g);
  const taken = new Set(combined.map((c) => c.gameId));
  const teamId = selected[0]?.teamId;
  const recent = [...games].sort((a, b) => b.date.localeCompare(a.date) || +new Date(b.createdAt) - +new Date(a.createdAt))
    .filter((g) => !taken.has(g.id) && (teamId == null || g.teamId === teamId));
  const problem = combineProblem(selected, combined);
  const { added, last } = scoreChoices(selected);
  const typedScore = /^\d{1,3}$/.test(typed.team) && /^\d{1,3}$/.test(typed.opponent) ? { teamScore: Number(typed.team), opponentScore: Number(typed.opponent) } : null;
  const score: FinalScore | null = scoreMode === "typed" ? typedScore : scoreMode === "last" ? last ?? added : added;
  const films = selected.filter((g) => g.videoObjectPath).length;
  const missing = selected.length - films;

  const toggle = (game: Game) => setOrder((current) => current.includes(game.id)
    ? current.filter((id) => id !== game.id)
    : inPlayingOrder([...selected, game]).map((g) => g.id));
  const move = (index: number, by: number) => setOrder((current) => {
    const next = [...current];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    return next;
  });
  const combine = async () => {
    if (problem || !score) return;
    setBusy(true);
    try {
      await requestCombine(selected, score);
      onCombined();
      onOpenChange(false);
      toast({
        title: "One full game",
        description: films > 1 ? "Stats are together now. The video is being joined." : "Stats are together now.",
      });
    } catch (error) {
      toast({ title: "Not combined", description: (error as Error).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };
  const scoreButton = (mode: "added" | "last" | "typed", label: string, value?: FinalScore) => (
    <button
      type="button" role="radio" aria-checked={scoreMode === mode} onClick={() => setScoreMode(mode)} data-testid={`score-${mode}`}
      className={`min-h-11 rounded-md border px-3 py-1.5 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${scoreMode === mode ? "border-primary bg-primary/15 text-foreground" : "border-border text-muted-foreground hover:border-primary/50"}`}
    >
      {value && <span className="block font-display text-xl leading-none text-foreground">{value.teamScore}–{value.opponentScore}</span>}
      {label}
    </button>
  );

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next); }}>
      <DialogContent className="flex max-h-[90dvh] flex-col gap-4 overflow-hidden sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Combine className="h-5 w-5 text-primary" aria-hidden="true" /> Combine recordings</DialogTitle>
          <DialogDescription>Put the parts of one game together: stats, video and highlights.</DialogDescription>
        </DialogHeader>
        <div className="-mx-1 min-h-0 flex-1 space-y-4 overflow-y-auto px-1">
          {selected.length > 0 && (
            <ol className="divide-y divide-border/60 rounded-lg border border-primary/40 bg-primary/[0.05]" aria-label="Parts, in playing order" data-testid="combine-order">
              {selected.map((game, i) => (
                <li key={game.id} className="flex items-center gap-3 px-3 py-2">
                  <span className="w-12 shrink-0 font-mono text-[11px] font-bold uppercase text-primary">Part {i + 1}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{game.opponent} <span className="text-muted-foreground">{game.teamScore}–{game.opponentScore}</span></span>
                    <span className="block text-xs text-muted-foreground">{day(game.date)}, saved {clock(game.createdAt)}{game.videoObjectPath ? "" : " · no video yet"}</span>
                  </span>
                  <span className="flex shrink-0">
                    <Button type="button" size="icon" variant="ghost" className="h-9 w-9" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move part ${i + 1} earlier`}><ArrowUp className="h-4 w-4" /></Button>
                    <Button type="button" size="icon" variant="ghost" className="h-9 w-9" disabled={i === selected.length - 1} onClick={() => move(i, 1)} aria-label={`Move part ${i + 1} later`}><ArrowDown className="h-4 w-4" /></Button>
                  </span>
                </li>
              ))}
            </ol>
          )}
          {selected.length >= 2 && !problem && (
            <fieldset>
              <legend className="mb-1.5 text-sm font-medium">Final score</legend>
              <div role="radiogroup" aria-label="Final score" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {scoreButton("added", last ? "Parts added together" : "Added together", added)}
                {last && scoreButton("last", "From the last part", last)}
                {scoreButton("typed", "Type the score")}
              </div>
              {scoreMode === "typed" && (
                <div className="mt-2 flex items-center gap-2 text-sm">
                  {(["team", "opponent"] as const).map((side) => (
                    <label key={side} className="flex items-center gap-2">
                      <span className="text-muted-foreground">{side === "team" ? "Us" : "Them"}</span>
                      <input inputMode="numeric" maxLength={3} value={typed[side]} onChange={(e) => setTyped((t) => ({ ...t, [side]: e.target.value.replace(/\D/g, "") }))}
                        data-testid={`input-score-${side}`} className="h-10 w-16 rounded-md border border-border bg-background px-2 text-center text-base outline-none focus-visible:ring-2 focus-visible:ring-primary" />
                    </label>
                  ))}
                </div>
              )}
            </fieldset>
          )}
          {selected.length >= 2 && !problem && missing > 0 && (
            <p className="flex gap-2 rounded-md border border-border/70 bg-card px-3 py-2 text-sm text-muted-foreground" data-testid="combine-missing-film">
              <Film className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              {missing === 1 ? "One part has" : `${missing} parts have`} no video yet. If it&apos;s still uploading, combine now and it will slot into place when it arrives.
            </p>
          )}
          <div>
            <h3 className="mb-1.5 text-sm font-medium">{selected.length ? "Add or remove parts" : "Which recordings are parts of the same game?"}</h3>
            <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
              {recent.slice(0, shown).map((game) => {
                const on = order.includes(game.id);
                return (
                  <li key={game.id}>
                    <button type="button" aria-pressed={on} onClick={() => toggle(game)} data-testid={`pick-game-${game.id}`}
                      className="flex min-h-12 w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-accent/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary">
                      <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border ${on ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/50"}`}>{on && <Check className="h-3.5 w-3.5" />}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{game.opponent}</span>
                        <span className="block truncate text-xs text-muted-foreground">{game.teamName} · {day(game.date)}, {clock(game.createdAt)}{game.videoObjectPath ? " · Film" : ""}</span>
                      </span>
                      <span className="font-mono text-xs text-muted-foreground">{game.teamScore}–{game.opponentScore}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {recent.length > shown && <Button type="button" variant="ghost" size="sm" className="mt-1" onClick={() => setShown((n) => n + 20)}><ChevronDown className="mr-1 h-4 w-4" /> Show older games</Button>}
          </div>
        </div>
        <DialogFooter className="items-center gap-2 sm:justify-between">
          <p className="text-xs text-muted-foreground">{selected.length >= 2 && problem ? problem : "Nothing is deleted. You can separate them again later."}</p>
          <Button onClick={combine} disabled={busy || !!problem || !score} data-testid="button-combine-confirm">
            {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Combine className="mr-2 h-4 w-4" />}
            {selected.length >= 2 ? `Combine ${selected.length} parts` : "Combine"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** On a combined game: what it is made of, how the video is doing, and the way back. */
export function CombinedGameParts({ info, onChanged }: { info: CombinedGame; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const { toast } = useToast();
  const waiting = info.parts.some((p) => !p.hasFilm) && info.parts.some((p) => p.hasFilm);
  const separate = async () => {
    setBusy(true);
    try {
      await requestSeparate(info.gameId);
      setAsking(false);
      onChanged();
      toast({ title: "Separated", description: "The parts are back as their own games." });
    } catch (error) {
      toast({ title: "Not separated", description: (error as Error).message, variant: "destructive" });
    } finally { setBusy(false); }
  };
  const label = info.status === "joining" ? `Joining video ${info.progress > 0 ? `${info.progress}%` : ""}`.trim()
    : info.status === "failed" ? "Video not joined" : `Full game · ${info.parts.length} parts`;
  return (
    <div className="min-w-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid={`combined-parts-${info.gameId}`}
        className={`inline-flex min-h-8 items-center gap-1.5 rounded border px-2 py-1 text-[11px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${info.status === "failed" ? "border-amber-500/40 bg-amber-500/10 text-amber-200" : "border-primary/40 bg-primary/10 text-foreground hover:bg-primary/20"}`}>
        {info.status === "joining" ? <Loader2 className="h-3 w-3 animate-spin text-primary" aria-hidden="true" /> : <Combine className="h-3 w-3 text-primary" aria-hidden="true" />}
        {label}{waiting && info.status === "ready" && <span className="text-amber-200"> · video missing</span>}
        <ChevronDown className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
      </button>
      {open && (
        <div className="mt-2 w-full rounded-md border border-border/60 bg-background/70 p-3 text-sm sm:min-w-80">
          <ol className="space-y-1.5">
            {info.parts.map((part, i) => (
              <li key={part.gameId} className="flex items-baseline gap-2">
                <span className="font-mono text-[11px] font-bold uppercase text-primary">Part {i + 1}</span>
                <span className="text-muted-foreground">{part.teamScore}–{part.opponentScore}</span>
                <span className={part.hasFilm ? "text-muted-foreground" : "text-amber-200"}>
                  {part.hasFilm ? `Film${filmLength(part.durationMs) ? `, ${filmLength(part.durationMs)}` : ""}` : "No video yet"}
                </span>
              </li>
            ))}
          </ol>
          {waiting && <p className="mt-2 text-xs text-muted-foreground">If that part was recorded in the app, open the app on that phone on Wi-Fi and keep it open. The video is added here in the right place when it finishes uploading.</p>}
          <Button size="sm" variant="ghost" className="mt-2 -ml-2 text-muted-foreground" onClick={() => setAsking(true)} data-testid={`button-separate-${info.gameId}`}><Split className="mr-2 h-4 w-4" /> Separate the parts</Button>
        </div>
      )}
      <Dialog open={asking} onOpenChange={(next) => { if (!busy) setAsking(next); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Separate into {info.parts.length} games?</DialogTitle>
            <DialogDescription>Each part goes back to how it was saved, with its own stats and video. Changes made since combining are lost, and highlights are made again.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAsking(false)} disabled={busy}>Keep as one game</Button>
            <Button onClick={separate} disabled={busy} data-testid="button-separate-confirm">{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Separate</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** On the game page: why the film is shorter than the game right now. Never reloads the page under someone's edits. */
export function CombinedFilmNotice({ gameId }: { gameId: number }) {
  const { combined } = useCombinedGames({ refreshWhenJoined: false });
  const info = combined.find((c) => c.gameId === gameId);
  const [wasJoining, setWasJoining] = useState(false);
  useEffect(() => { if (info?.status === "joining") setWasJoining(true); }, [info?.status]);
  if (!info) return null;
  const box = "mt-3 rounded-md border px-3 py-2 text-sm";
  if (info.status === "joining") {
    return (
      <div role="status" className={`${box} border-primary/40 bg-primary/[0.07]`} data-testid="combined-film-joining">
        <p>Joining the parts into one video. Until then you can watch part of the game here, and highlights come after.</p>
        <JoinBar progress={info.progress} className="mt-1.5" />
      </div>
    );
  }
  if (info.status === "failed") return <p role="alert" className={`${box} border-amber-500/40 bg-amber-500/10`}>The parts&apos; videos couldn&apos;t be joined. Every part is safe. Try again from the Games page.</p>;
  if (wasJoining) {
    return (
      <div role="status" className={`${box} flex items-center justify-between gap-3 border-primary/40 bg-primary/[0.07]`}>
        <span>The full game video is ready.</span>
        <Button size="sm" onClick={() => window.location.reload()}>Show it</Button>
      </div>
    );
  }
  const missing = info.parts.findIndex((p) => !p.hasFilm);
  if (missing < 0 || !info.parts.some((p) => p.hasFilm)) return null;
  return <p className={`${box} border-amber-500/30 text-muted-foreground`} data-testid="combined-film-missing">Part {missing + 1} has no video yet, so its plays aren&apos;t on this film. If it&apos;s still on a phone, it will be added in the right place when it uploads.</p>;
}
