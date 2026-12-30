import type { ReactNode } from "react";
import { AlertTriangle, Check, Loader2, Maximize2, MessageCircle, Minimize2, Radio, RotateCw, Share2, X } from "lucide-react";
import type { Rect, WatchLayout } from "@/lib/watchLayout";

export type WatchPlay = { id: string; playerName: string; label: string };

export type WatchNotice = {
  kind: "reconnecting" | "network" | "rotate" | "delay";
  text: string;
  /** For the side column, where a long sentence would push the plays out. */
  shortText?: string;
  onDismiss?: () => void;
};

type Props = {
  layout: WatchLayout;
  teamName: string;
  opponent: string;
  score: { teamScore: number; opponentScore: number } | null;
  /** Oldest first, as the server sends them. */
  plays: WatchPlay[];
  /** The one message worth showing right now, if any. */
  notice: WatchNotice | null;
  shared: boolean;
  onShare: () => void;
  onReport: () => void;
  /** Left out where there is nothing to fill (YouTube). */
  fill?: { on: boolean; onToggle: () => void };
};

/** Under this, a single row has no room for team names or button labels. */
const WIDE = 640;
/** A score area at least this tall gets the big scoreboard. */
const BIG_SCORE = 130;

const box = (r: Rect) => ({ left: r.x, top: r.y, width: r.width, height: r.height });

function LiveBadge() {
  return (
    <span className="flex items-center gap-0.5 rounded-full bg-red-600/90 px-1.5 py-0.5 text-[9px] font-bold text-white shrink-0">
      <Radio className="w-2.5 h-2.5" /> LIVE
    </span>
  );
}

function Logo({ className }: { className: string }) {
  return (
    <a
      href="https://stecstats.com"
      target="_blank"
      rel="noopener noreferrer"
      className="shrink-0 opacity-60 hover:opacity-90 transition-opacity"
    >
      <img src="/logo.png" alt="StecStats" className={`object-contain ${className}`} />
    </a>
  );
}

const NOTICE_ICON: Record<WatchNotice["kind"], ReactNode> = {
  reconnecting: <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />,
  network: <AlertTriangle className="w-3.5 h-3.5 shrink-0" />,
  rotate: <RotateCw className="w-3.5 h-3.5 shrink-0" />,
  delay: null,
};

function Notice({ notice, column = false }: { notice: WatchNotice; column?: boolean }) {
  const warning = notice.kind === "network";
  return (
    <div
      className={`flex min-w-0 gap-2 rounded-lg px-2.5 py-1.5 ${column ? "shrink-0 flex-col items-start" : "items-center"} ${warning ? "bg-amber-500/90 text-amber-950" : "bg-white/10 text-white/90"}`}
    >
      {!column && NOTICE_ICON[notice.kind]}
      <span className={`min-w-0 text-[11px] font-semibold leading-tight ${column ? "" : "flex-1"}`}>
        {column ? notice.shortText ?? notice.text : notice.text}
      </span>
      {notice.onDismiss && (
        <button type="button" onClick={notice.onDismiss} className={column ? "text-[11px] font-bold underline" : "shrink-0 rounded-full p-1"} aria-label="Dismiss">
          {column ? "Hide" : <X className="w-4 h-4" />}
        </button>
      )}
    </div>
  );
}

/**
 * The score, the latest plays and the buttons around a live video. Everything
 * is placed by watchLayout(), which keeps it all off the picture.
 */
export function WatchInfo({ layout, teamName, opponent, score, plays, notice, shared, onShare, onReport, fill }: Props) {
  const { mode, score: scoreBox, info, playsAsList, maxPlays } = layout;
  const narrowRow = !playsAsList && info.width < WIDE;
  const iconsOnly = narrowRow || mode === "rail";
  // Score, play and buttons all share one narrow bar.
  const tightStrip = mode === "strip" && narrowRow;
  const newestFirst = [...plays].reverse();

  const buttonClass = `flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-white/10 text-white text-sm font-semibold hover:bg-white/20 transition-colors ${iconsOnly ? "h-10 w-10" : "h-10 px-4"}`;
  // Where space is short it is drawn smaller, but still takes a full-size tap.
  const smallReport = mode === "rail" || tightStrip;
  const reportButton = (
    <button
      type="button"
      onClick={onReport}
      aria-label="Report an issue"
      title="Report an issue"
      className={`relative flex shrink-0 items-center justify-center rounded-full bg-white/10 text-white/70 hover:bg-white/20 hover:text-white transition-colors ${smallReport ? "h-7 w-7 before:absolute before:-inset-1.5" : "h-10 w-10"}`}
    >
      <MessageCircle className="w-3.5 h-3.5" />
    </button>
  );
  const buttons = (
    <div className={`flex shrink-0 items-center ${tightStrip ? "gap-1.5" : "gap-2"}`}>
      <button type="button" onClick={onShare} className={buttonClass} aria-label="Share">
        {shared ? <Check className="w-4 h-4 text-green-400" /> : <Share2 className="w-4 h-4" />}
        {!iconsOnly && (shared ? "Copied!" : "Share")}
      </button>
      {fill && (
        <button
          type="button"
          onClick={fill.onToggle}
          className={buttonClass}
          aria-label={fill.on ? "Fit" : "Fill"}
          title={fill.on ? "Show full frame" : "Fill screen"}
        >
          {fill.on ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          {!iconsOnly && (fill.on ? "Fit" : "Fill")}
        </button>
      )}
      {mode !== "rail" && reportButton}
    </div>
  );

  // One line: names, score, LIVE. Used in bars.
  const scoreLine = score && (
    <div className="flex min-w-0 shrink-0 items-center gap-2">
      {!tightStrip && (
        <span className="font-display font-bold uppercase tracking-wide text-white/90 text-base truncate max-w-[28vw] leading-none">
          {teamName}
        </span>
      )}
      <span className="font-display font-bold text-2xl tabular-nums shrink-0 text-primary leading-none">
        {score.teamScore}<span className="mx-1 text-white/35 text-lg">-</span><span className="text-white">{score.opponentScore}</span>
      </span>
      {!tightStrip && (
        <span className="font-display font-bold uppercase tracking-wide text-white/90 text-base truncate max-w-[28vw] leading-none">
          {opponent}
        </span>
      )}
      {tightStrip
        ? <span className="h-2 w-2 shrink-0 rounded-full bg-red-600" role="img" aria-label="Live" />
        : <LiveBadge />}
    </div>
  );

  // A single row of plays, newest on the left. A notice takes its place.
  const playRow = notice ? (
    <div className="flex min-w-0 flex-1"><Notice notice={notice} /></div>
  ) : (
    <div
      className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden"
      style={narrowRow ? undefined : { maskImage: "linear-gradient(to right, black 88%, transparent)" }}
    >
      {newestFirst.slice(0, narrowRow ? 1 : maxPlays).map((play) => (
        <div
          key={play.id}
          className={`flex bg-white/10 px-2.5 py-1 text-white font-semibold animate-in fade-in slide-in-from-left-2 ${tightStrip ? "min-w-0 flex-col rounded-lg text-[11px] leading-tight" : `items-center gap-1.5 rounded-full text-xs ${narrowRow ? "min-w-0" : "shrink-0"}`}`}
        >
          <span className="shrink-0 text-primary font-bold">{play.label}</span>
          <span className="truncate">{play.playerName}</span>
        </div>
      ))}
    </div>
  );

  if (mode === "strip") {
    return (
      <div className="absolute flex items-center gap-3 overflow-hidden px-3" style={box(info)}>
        {scoreLine}
        {playRow}
        {buttons}
        {!narrowRow && <Logo className="h-5 w-auto" />}
      </div>
    );
  }

  if (mode === "rail") {
    // A notice runs to several short lines in a column this narrow.
    const shown = Math.max(0, notice ? maxPlays - 3 : maxPlays);
    return (
      <div className="absolute flex flex-col items-center gap-2 overflow-hidden px-2 py-2" style={box(info)}>
        <div className="flex w-full max-w-40 shrink-0 items-center justify-between">
          <LiveBadge />
          {reportButton}
        </div>
        {score && (
          <div className="flex w-full max-w-40 shrink-0 flex-col gap-1">
            {[
              { name: teamName, points: score.teamScore, color: "text-primary" },
              { name: opponent, points: score.opponentScore, color: "text-white" },
            ].map((side, i) => (
              <div key={i} className="flex h-8 items-center justify-between gap-1">
                <span className="min-w-0 flex-1 line-clamp-2 break-words text-[10px] font-semibold uppercase leading-tight text-white/70">
                  {side.name}
                </span>
                <span className={`shrink-0 font-display font-bold text-4xl tabular-nums leading-none ${side.color}`}>{side.points}</span>
              </div>
            ))}
          </div>
        )}
        <div className="flex min-h-0 w-full flex-1 flex-col gap-1.5 overflow-hidden">
          {notice && <Notice notice={notice} column />}
          {newestFirst.slice(0, shown).map((play) => (
            <div key={play.id} className="shrink-0 rounded-md bg-white/10 px-2 py-1 text-xs font-semibold leading-tight animate-in fade-in">
              <div className="truncate text-primary font-bold">{play.label}</div>
              <div className="truncate text-white">{play.playerName}</div>
            </div>
          ))}
        </div>
        {buttons}
        <Logo className="h-4 w-auto max-w-full" />
      </div>
    );
  }

  return (
    <>
      {score && (
        <div className="absolute flex items-center justify-center overflow-hidden px-3 pointer-events-none" style={box(scoreBox)}>
          {scoreBox.height >= BIG_SCORE ? (
            <div className="flex flex-col items-center gap-3">
              <LiveBadge />
              <div className="flex items-start gap-6">
                <div className="flex w-[34vw] max-w-60 flex-col items-center gap-1">
                  <span className="w-full truncate text-center text-xs font-semibold uppercase tracking-wide text-white/70">{teamName}</span>
                  <span className="font-display font-bold text-6xl tabular-nums text-primary leading-none">{score.teamScore}</span>
                </div>
                <div className="flex w-[34vw] max-w-60 flex-col items-center gap-1">
                  <span className="w-full truncate text-center text-xs font-semibold uppercase tracking-wide text-white/70">{opponent}</span>
                  <span className="font-display font-bold text-6xl tabular-nums text-white leading-none">{score.opponentScore}</span>
                </div>
              </div>
            </div>
          ) : scoreLine}
        </div>
      )}
      {playsAsList ? (
        <div className="absolute flex flex-col overflow-hidden px-3 pt-2" style={box(info)}>
          <div className="mx-auto flex min-h-0 w-full max-w-xl flex-1 flex-col gap-1.5 overflow-hidden">
            {notice && <Notice notice={notice} />}
            {newestFirst.slice(0, maxPlays - (!notice ? 0 : notice.kind === "network" ? 2 : 1)).map((play) => (
              <div
                key={play.id}
                className="flex h-[30px] shrink-0 items-center gap-2 rounded-lg bg-white/10 px-3 text-white text-sm font-semibold animate-in fade-in"
              >
                <span className="shrink-0 text-primary font-bold">{play.label}</span>
                <span className="truncate">{play.playerName}</span>
              </div>
            ))}
          </div>
          <div className="flex h-12 shrink-0 items-center justify-between gap-2">
            {buttons}
            {info.width >= 370 && <Logo className="h-5 w-auto" />}
          </div>
        </div>
      ) : (
        <div className="absolute flex items-center gap-3 overflow-hidden px-3" style={box(info)}>
          {playRow}
          {buttons}
          {!narrowRow && <Logo className="h-5 w-auto" />}
        </div>
      )}
    </>
  );
}
