import { Link } from "wouter";
import { Film, Play, Sparkles, BarChart2 } from "lucide-react";
import type { Game } from "@workspace/api-client-react";
import RecordingIntegrityNotice from "./recording-integrity-notice";

type VideoGame = Pick<Game, "id" | "videoObjectPath" | "highlightStatus" | "lowlightStatus" | "recordingStatus" | "recordingMessage">;

export default function GameVideoLinks({
  game,
  playerId,
  inDetails = false,
  showLowlights = true,
  showRecordingNotice = true,
  compact = false,
}: {
  game: VideoGame;
  playerId?: string;
  inDetails?: boolean;
  showLowlights?: boolean;
  showRecordingNotice?: boolean;
  /** Smaller pill buttons for dense lists such as the All Games archive. */
  compact?: boolean;
}) {
  const items = [
    { section: "highlights", label: "Highlights", icon: Sparkles, status: game.highlightStatus },
    ...(showLowlights ? [{ section: "lowlights", label: "Lowlights", icon: BarChart2, status: game.lowlightStatus }] : []),
    { section: "film", label: "Full Game / Film Room", icon: Film, status: "ready" },
  ].filter((item) => inDetails || item.status === "ready");

  return (
    <div>
    {showRecordingNotice && <RecordingIntegrityNotice recordingStatus={game.recordingStatus} recordingMessage={game.recordingMessage} />}
    <nav aria-label="Game videos" className={`flex flex-wrap ${compact ? "gap-1.5" : "gap-2"}`}>
      {items.map(({ section, label, icon: Icon, status }) => {
        const query = new URLSearchParams({ video: section });
        if (playerId && playerId !== "all") query.set("playerId", playerId);
        const href = inDetails ? `#game-${section}` : `/record/${game.id}?${query}`;
        const caption = status === "queued" ? "Queued" : status === "processing" ? "Generating…"
          : status === "failed" ? "Try again" : status === "ready" ? "Watch video" : "Not generated yet";
        const className = compact
          ? "inline-flex min-h-10 items-center gap-1.5 rounded-md border border-primary/30 bg-primary/5 px-3 py-1.5 text-xs font-semibold text-foreground transition-colors hover:border-primary hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          : "inline-flex min-h-11 items-center gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm font-semibold text-foreground transition-colors hover:border-primary hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary";
        // On a phone, the compact film link reads "Full Game"; wider screens keep the full label.
        const labelText = compact && section === "film"
          ? <><span className="sm:hidden">Full Game</span><span className="hidden sm:inline">{label}</span></>
          : label;
        const contents = (
          <>
            <Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <span className="text-left">
              <span className="block">{labelText}</span>
              {inDetails && <span className="block text-xs font-normal text-muted-foreground">{caption}</span>}
            </span>
            {!inDetails && !compact && <Play className="h-3 w-3 text-primary" aria-hidden="true" />}
          </>
        );
        return inDetails ? (
          <a key={section} href={href} className={className} data-testid={`link-game-video-${section}-${game.id}`}>
            {contents}
          </a>
        ) : (
          <Link key={section} href={href} className={className} data-testid={`link-game-video-${section}-${game.id}`} aria-label={`Watch ${label.toLowerCase()} for this game`}>
            {contents}
          </Link>
        );
      })}
    </nav>
    </div>
  );
}