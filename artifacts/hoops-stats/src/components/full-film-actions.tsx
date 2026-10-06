import { useState } from "react";
import { getFullFilmDownload, shareFullFilm, disableFullFilmSharing, getBrandedFilm, useGetBrandedFilm, getGetBrandedFilmQueryKey, prepareBrandedFilm } from "@workspace/api-client-react";
import { Copy, Download, Share2, Loader2 } from "lucide-react";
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
  const linkInputId = `${downloadTestId}-share-link-input`;
  const shareTestId = downloadTestId === "download-full-film" ? "share-full-film" : `${downloadTestId}-share`;
  const brandedQuery = useGetBrandedFilm(gameId, { query: {
    queryKey: getGetBrandedFilmQueryKey(gameId),
    staleTime: 10_000, retry: false,
    refetchInterval: query => ["queued", "processing"].includes(query.state.data?.status ?? "") ? 4_000 : false,
  } });
  const branded = brandedQuery.data;
  const preparingBrand = branded?.status === "queued" || branded?.status === "processing";
  async function brandedDownload() {
    setBusy(true);
    try {
      if (branded?.status === "ready" && branded.url && branded.fileName) {
        // Mint a fresh capability at the tap, not a possibly hours-old cached URL.
        const latest = await getBrandedFilm(gameId);
        if (latest.status !== "ready" || !latest.url || !latest.fileName) {
          await brandedQuery.refetch();
          throw new Error("Branded copy is no longer available");
        }
        const anchor = document.createElement("a");
        anchor.href = `${latest.url}&download=${encodeURIComponent(latest.fileName)}`;
        anchor.download = latest.fileName;
        document.body.appendChild(anchor); anchor.click(); anchor.remove();
        toast({ title: "Branded video download started" });
      } else {
        await prepareBrandedFilm(gameId);
        await brandedQuery.refetch();
        toast({ title: "Branded copy requested", description: "Your original is unchanged. Long games can take tens of minutes or longer; you can leave this page and return later." });
      }
    } catch (error: any) {
      toast({ title: "Could not prepare branded video", description: error?.status === 403 ? "Full-film exports require Pro or Premium." : "Please try again.", variant: "destructive" });
    } finally { setBusy(false); }
  }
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
    const canShareBranded = branded?.status === "ready" && !!branded.url && !!branded.fileName;
    if (!canShareBranded) {
      setBusy(true);
      try {
        await prepareBrandedFilm(gameId);
        await brandedQuery.refetch();
        toast({ title: "Preparing branded video to share", description: "The share link will contain only the StecStats-branded copy. Your original will not be shared." });
      } catch (error: any) {
        toast({ title: "Could not prepare branded video", description: error?.status === 403 ? "Full-film exports require Pro or Premium." : "Please try again.", variant: "destructive" });
      } finally { setBusy(false); }
      return;
    }
    if (!window.confirm("Anyone with this link can view and download only the StecStats-branded copy. Your original recording will not be shared. Create the link?")) return;
    setBusy(true);
    try {
      const result = await shareFullFilm(gameId);
      setLink(`${window.location.origin}/film/${result.shareToken}`);
    } catch { toast({ title: "Could not create branded film link", description: "Confirm the branded copy is ready and try again.", variant: "destructive" }); }
    finally { setBusy(false); }
  }
  async function copyLink() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      toast({ title: "Share link copied", description: "Paste this page link into your email—not the downloaded video file." });
    } catch {
      const input = document.getElementById(linkInputId) as HTMLInputElement | null;
      input?.focus();
      input?.select();
      toast({ title: "Copy the selected link", description: "Automatic copying is unavailable here. Copy the address shown below and paste it into your email." });
    }
  }
  async function share() {
    if (!link) return;
    try {
      if (navigator.share) await navigator.share({ title: "Full Game Film — StecStats", url: link });
      else await copyLink();
    } catch (error: any) {
      if (error?.name !== "AbortError") toast({ title: "Use Copy Link instead", description: "The share menu is unavailable here. You can still copy the page link below into your email." });
    }
  }
  return <div className="space-y-2">
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" disabled={busy} onClick={download} data-testid={downloadTestId}>
        {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />} Download Full Video
      </Button>
      <Button type="button" variant="outline" disabled={busy || preparingBrand} onClick={brandedDownload}
        data-testid={`${downloadTestId}-branded`}>
        {preparingBrand ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
        {branded?.status === "ready" ? "Download Branded Full Video" : preparingBrand ? "Preparing branded video…" :
          branded?.status === "failed" ? "Retry branded video" : "Prepare Branded Full Video"}
      </Button>
      {!downloadOnly && <Button variant="outline" disabled={busy || preparingBrand} onClick={link ? share : prepareShare} data-testid={shareTestId}>
        <Share2 className="mr-2 h-4 w-4" /> {link ? "Share Branded Film Link" :
          preparingBrand ? "Preparing branded video…" : branded?.status === "ready" ? "Create Branded Film Share Link" : "Prepare Branded Video to Share"}
      </Button>}
      {!downloadOnly && <Button variant="ghost" disabled={busy} onClick={async () => {
        setBusy(true);
        try { await disableFullFilmSharing(gameId); setLink(null); toast({ title: "Sharing stopped", description: "The shared page is disabled. Already-open video URLs may work for up to one hour." }); }
        catch { toast({ title: "Could not stop sharing", variant: "destructive" }); }
        finally { setBusy(false); }
      }}>Stop Sharing</Button>}
    </div>
    {preparingBrand && <p className="text-xs text-muted-foreground" role="status">
      {branded.status === "queued" ? "Queued for video processing." :
        branded.totalSeconds ? `Branding ${Math.min(99, Math.floor(branded.progressSeconds / branded.totalSeconds * 100))}% of the recording.` : "Adding the StecStats corner watermark."}
      {" "}Your original download is still available. You can return later.
    </p>}
    {branded?.status === "ready" && <p className="text-xs text-muted-foreground" role="status">
      Branded MP4 ready — StecStats stays in the upper-right corner when shared.
      {!downloadOnly && " To email it, create a branded film share link. No download is needed."}
    </p>}
    {branded?.status === "failed" && <p className="text-xs text-destructive" role="alert">{branded.error || "Preparation failed. Tap Retry branded video."}</p>}
    {!downloadOnly && link && <div className="space-y-2 rounded-md border border-primary/30 bg-primary/5 p-3" data-testid={`${downloadTestId}-share-link`}>
      <label htmlFor={linkInputId} className="block text-sm font-semibold">Email this page link—not the video file</label>
      <input id={linkInputId} aria-label="Full-film share link" className="w-full rounded border border-border bg-background p-2 text-sm" readOnly value={link} onFocus={e => e.currentTarget.select()} />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" onClick={copyLink} data-testid={`${downloadTestId}-copy-link`}>
          <Copy className="mr-2 h-4 w-4" /> Copy Link
        </Button>
        <a href={link} target="_blank" rel="noopener noreferrer" className="text-sm font-semibold text-primary underline" data-testid={`${downloadTestId}-open-share-page`}>Open share page</a>
      </div>
      <p className="text-xs text-muted-foreground">Recipients can watch the branded video on this page. Downloading is optional.</p>
    </div>}
    {!downloadOnly && <p className="text-xs text-muted-foreground">Download saves a video file to your device. Create Branded Film Share Link gives you a page link for email without downloading again. Your original is unchanged.</p>}
  </div>;
}