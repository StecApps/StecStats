import { useState, type ReactNode } from "react";
import { Loader2, Undo2, ZoomIn } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  aroundTheCourt, cornerFromTap, MAX_CORNERS, MIN_CORNERS, TEAM_COLORS, toggleTeam,
  type Corner, type FilmZoom, type FilmZoomSettings,
} from "@/lib/filmZoom";

/** Sits on top of the paused video while the parent taps the corners of the court. */
export function CourtOutline({ corners, onChange }: { corners: Corner[]; onChange: (corners: Corner[]) => void }) {
  const shape = aroundTheCourt(corners).map(([x, y]) => `${x * 100},${y * 100}`).join(" ");
  return (
    <div
      role="application"
      aria-label="Tap the corners of the court"
      data-testid="court-outline"
      className="absolute inset-0 z-10 cursor-crosshair touch-none rounded-lg bg-black/25 ring-2 ring-primary"
      onPointerDown={(e) => {
        e.preventDefault();
        if (corners.length < MAX_CORNERS) onChange([...corners, cornerFromTap(e, e.currentTarget.getBoundingClientRect())]);
      }}
    >
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
        {corners.length > 1 && (
          <polygon points={shape} fill="rgba(249,115,22,0.22)" stroke="#f97316" strokeWidth={2} vectorEffect="non-scaling-stroke" />
        )}
      </svg>
      {corners.map(([x, y], i) => (
        <span key={i} aria-hidden="true" className="pointer-events-none absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-primary shadow"
          style={{ left: `${x * 100}%`, top: `${y * 100}%` }} />
      ))}
    </div>
  );
}

function Choice({ picked, onClick, children, testId }: { picked: boolean; onClick: () => void; children: ReactNode; testId: string }) {
  return (
    <button type="button" aria-pressed={picked} onClick={onClick} data-testid={testId}
      className={`min-h-11 rounded-md border px-3 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
        picked ? "border-primary bg-primary/15 text-foreground" : "border-border/70 text-muted-foreground hover:text-foreground"
      }`}>
      {children}
    </button>
  );
}

export type ZoomedFilmProps = {
  zoom: FilmZoom;
  watchingZoom: boolean;
  onWatchZoom: (zoomed: boolean) => void;
  /** Corners tapped on the video, or null while the parent is not outlining. */
  corners: Corner[] | null;
  onCorners: (corners: Corner[] | null) => void;
  onRequest: (settings: FilmZoomSettings) => Promise<void>;
};

export default function ZoomedFilm({ zoom, watchingZoom, onWatchZoom, corners, onCorners, onRequest }: ZoomedFilmProps) {
  const [open, setOpen] = useState(false);
  const [filmed, setFilmed] = useState<"stand" | "hand" | null>(null);
  const [teams, setTeams] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const making = zoom.status === "queued" || zoom.status === "processing";
  const enough = filmed === "hand" || (filmed === "stand" && (corners?.length ?? 0) >= MIN_CORNERS);

  function pick(how: "stand" | "hand") {
    setFilmed(how);
    setProblem(null);
    onCorners(how === "stand" ? [] : null);
  }
  function close() {
    setOpen(false);
    setFilmed(null);
    setProblem(null);
    onCorners(null);
  }
  async function make() {
    if (!enough) return;
    setBusy(true);
    setProblem(null);
    try {
      await onRequest(filmed === "stand" ? { filmed, outline: aroundTheCourt(corners!) } : { filmed: "hand", teams });
      close();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Zoomed copy" data-testid="zoomed-film" className="space-y-3 rounded-lg border border-border/60 bg-card/40 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <ZoomIn className="h-4 w-4 text-primary" aria-hidden="true" />
        <h3 className="text-sm font-semibold">Zoomed copy that follows the play</h3>
        {zoom.status === "ready" && (
          <div role="group" aria-label="Which film to watch" className="ml-auto flex overflow-hidden rounded-md border border-border">
            {([["Wide", false], ["Zoomed", true]] as const).map(([label, zoomed]) => (
              <button key={label} type="button" aria-pressed={watchingZoom === zoomed} onClick={() => onWatchZoom(zoomed)}
                data-testid={`watch-${label.toLowerCase()}`}
                className={`min-h-9 px-3 text-xs font-semibold ${watchingZoom === zoomed ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>
                {label}
              </button>
            ))}
          </div>
        )}
      </div>

      {zoom.status === "none" && !open && (
        <p className="text-xs text-muted-foreground">A second copy of this film, closer in on the play. Your full recording stays as it is.</p>
      )}
      {making && (
        <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          {zoom.status === "queued" ? "Waiting for its turn." : `Making the zoomed copy, ${Math.floor(zoom.progress * 100)}% done.`} You can leave this page.
        </p>
      )}
      {zoom.status === "ready" && zoom.note && <p className="text-xs text-muted-foreground">{zoom.note}</p>}
      {zoom.status === "failed" && <p role="alert" className="text-xs text-destructive">{zoom.error || "The zoomed copy could not be made."} Your full recording is safe.</p>}

      {!making && !open && (
        <Button type="button" size="sm" variant={zoom.status === "ready" ? "ghost" : "outline"} onClick={() => setOpen(true)} data-testid="zoom-start">
          {zoom.status === "none" ? "Make a zoomed copy" : zoom.status === "ready" ? "Make it again" : "Try again"}
        </Button>
      )}

      {!making && open && (
        <div className="space-y-3">
          <p className="text-sm font-medium">How was this game filmed?</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <Choice picked={filmed === "stand"} onClick={() => pick("stand")} testId="filmed-stand">Phone stayed still on a stand</Choice>
            <Choice picked={filmed === "hand"} onClick={() => pick("hand")} testId="filmed-hand">Someone held the phone and turned it</Choice>
          </div>
          {filmed === "stand" && corners && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <p className="basis-full">
                Tap each corner of the court on the video below. If a corner is out of the picture, tap where the lines leave it.
                {corners.length > 0 && ` ${corners.length} tapped.`}
              </p>
              <Button type="button" size="sm" variant="ghost" disabled={corners.length === 0} onClick={() => onCorners(corners.slice(0, -1))} data-testid="outline-undo">
                <Undo2 className="mr-1.5 h-3.5 w-3.5" /> Undo last tap
              </Button>
            </div>
          )}
          {filmed === "hand" && (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">
                Pick both teams' jersey colors. {teams.length === 0 && "Not sure? Leave them blank and they'll be picked from the film."}
              </p>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Jersey colors">
                {TEAM_COLORS.map(({ name, swatch }) => (
                  <button key={name} type="button" aria-pressed={teams.includes(name)} onClick={() => setTeams((t) => toggleTeam(t, name))} data-testid={`team-${name.replace(" ", "-")}`}
                    className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-2.5 text-xs capitalize ${
                      teams.includes(name) ? "border-primary bg-primary/15 text-foreground" : "border-border/70 text-muted-foreground hover:text-foreground"
                    }`}>
                    <span aria-hidden="true" className="h-3.5 w-3.5 rounded-full border border-white/30" style={{ background: swatch }} /> {name}
                  </button>
                ))}
              </div>
            </div>
          )}
          {problem && <p role="alert" className="text-xs text-destructive">{problem}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={!enough || busy} onClick={() => void make()} data-testid="zoom-make">
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Make the zoomed copy
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={close}>Cancel</Button>
          </div>
        </div>
      )}
    </section>
  );
}
