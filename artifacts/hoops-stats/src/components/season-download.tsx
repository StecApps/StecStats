import { useState } from "react";
import { Download, Loader2 } from "lucide-react";
import type { Game } from "@workspace/api-client-react";
import { useToast } from "@/hooks/use-toast";
import { trackEvent } from "@/lib/analytics";
import { seasonFileName, seasonRows } from "@workspace/season-export";
import { downloadSeason } from "@/lib/downloadSeason";
import { cn } from "@/lib/utils";

/** Saves the games shown, for one season or (year null) for all of them, as an Excel file. */
export default function SeasonDownload({ year, games, player, label = "Download for Excel", className }: {
  year: number | null;
  games: Game[];
  player?: { id: number; name: string };
  label?: string;
  className?: string;
}) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const rows = seasonRows(games, player?.id);
  if (rows.length === 0) return null;

  const save = async () => {
    setBusy(true);
    try {
      await downloadSeason(rows, seasonFileName(year, player?.name));
      trackEvent("season_stats_downloaded", { rows: rows.length });
    } catch {
      toast({ title: "Couldn't make the file", description: "Check your connection and try again.", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      onClick={() => { void save(); }}
      disabled={busy}
      data-testid={`button-download-season-${year ?? "all"}`}
      className={cn("inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-border/60 px-4 py-2 text-sm font-semibold text-foreground transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60", className)}
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Download className="h-4 w-4 text-primary" aria-hidden="true" />}
      {busy ? "Making the file…" : label}
    </button>
  );
}
