import { useState } from "react";
import { getFullFilmDownload, shareFullFilm, disableFullFilmSharing } from "@workspace/api-client-react";
import { Download, Share2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";

export default function FullFilmActions({
  gameId,
  downloadOnly = false,
  downloadTestId = "download-full-film",
}: { gameId: number; downloadOnly?: boolean; downloadTestId?: string }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  async function download() {
    setBusy(true);
    try {
      const info = await getFullFilmDownload(gameId);
      // Stream directly to Downloads/Files rather than buffering a multi-GB Blob.
      const anchor = document.createElement("a");
      anchor.href = `${info.url}&download=${encodeURIComponent(info.fileName)}`;
      anchor.download = info.fileName;
      document.body.appendChild(anchor); anchor.click(); anchor.remove();
      toast({ title: "Full video download started", description: "The complete original recording is saved through your browser's Downloads or Files." });
    } catch { toast({ title: "Could not download full video", variant: "destructive" }); }
    finally { setBusy(false); }
  }
  async function prepareShare() {
    if (!window.confirm("Anyone with this separate film link can watch the full recording. Create a share link?")) return;
    setBusy(true);
    try {
      const result = await shareFullFilm(gameId);
      setLink(`${window.location.origin}/film/${result.shareToken}`);
    } catch { toast({ title: "Could not create film link", variant: "destructive" }); }
    finally { setBusy(false); }
  }
  async function share() {
    if (!link) return;
    try {
      if (navigator.share) await navigator.share({ title: "Full Game Film — StecStats", url: link });
      else { await navigator.clipboard.writeText(link); toast({ title: "Full-film link copied" }); }
    } catch (error: any) { if (error?.name !== "AbortError") toast({ title: "Could not share film link", variant: "destructive" }); }
  }
  return <div className="space-y-2">
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" disabled={busy} onClick={download} data-testid={downloadTestId}>
        {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />} Download Full Video
      </Button>
      {!downloadOnly && <Button variant="outline" disabled={busy} onClick={link ? share : prepareShare} data-testid="share-full-film">
        <Share2 className="mr-2 h-4 w-4" /> {link ? "Share Film Link" : "Create Film Share Link"}
      </Button>}
      {!downloadOnly && <Button variant="ghost" disabled={busy} onClick={async () => {
        setBusy(true);
        try { await disableFullFilmSharing(gameId); setLink(null); toast({ title: "Sharing stopped", description: "The shared page is disabled. Already-open video URLs may work for up to one hour." }); }
        catch { toast({ title: "Could not stop sharing", variant: "destructive" }); }
        finally { setBusy(false); }
      }}>Stop Sharing</Button>}
    </div>
    {!downloadOnly && link && <input aria-label="Full-film share link" className="w-full rounded border border-border bg-background p-2 text-sm" readOnly value={link} onFocus={e => e.currentTarget.select()} />}
    {!downloadOnly && <p className="text-xs text-muted-foreground">Downloads keep the original full recording and format, not just a reel or streaming playlist.</p>}
  </div>;
}