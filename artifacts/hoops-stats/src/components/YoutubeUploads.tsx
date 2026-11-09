import { useState } from "react";
import { useGetGameYoutubeUploads, useQueueGameYoutubeUpload, getGetGameYoutubeUploadsQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function YoutubeUploads({ gameId, available }: {
  gameId: number;
  available: { highlight: boolean; lowlight: boolean; film: boolean };
}) {
  const client = useQueryClient();
  const jobs = useGetGameYoutubeUploads(gameId, { query: { queryKey: getGetGameYoutubeUploadsQueryKey(gameId), refetchInterval: 3000 } });
  const queue = useQueueGameYoutubeUpload();
  const [kind, setKind] = useState<"highlight" | "lowlight" | "film" | null>(null);
  const [title, setTitle] = useState("");
  const [privacy, setPrivacy] = useState<"public" | "unlisted" | "private">("unlisted");
  const [error, setError] = useState<string | null>(null);
  const [needsConnection, setNeedsConnection] = useState(false);
  const connectUrl = `/api/auth/youtube/connect?returnTo=${encodeURIComponent(`/record/${gameId}`)}`;
  const labels = { highlight: "Highlights", lowlight: "Lowlights", film: "Full game" };
  async function submit() {
    if (!kind || !title.trim() || queue.isPending) return;
    setError(null);
    setNeedsConnection(false);
    try {
      await queue.mutateAsync({ gameId, mediaKind: kind, data: { title: title.trim(), privacyStatus: privacy } });
      await client.invalidateQueries({ queryKey: getGetGameYoutubeUploadsQueryKey(gameId) });
      setKind(null);
    } catch (err: any) {
      setError(err?.data?.message ?? err?.data?.error ?? err?.message ?? "Could not queue the upload.");
      setNeedsConnection(err?.data?.error === "YOUTUBE_NOT_CONNECTED");
    }
  }
  return <section className="rounded-lg border border-border p-4 space-y-3">
    <h3 className="font-semibold">YouTube uploads</h3>
    <p className="text-sm text-muted-foreground">Uploads continue on our server when you leave this screen. Videos over 15 minutes require a phone-verified YouTube channel. Verify at youtube.com/verify before uploading.</p>
    <div className="flex flex-wrap gap-2">{(["highlight", "lowlight", "film"] as const).map(mediaKind => {
      const job = jobs.data?.find(j => j.kind === mediaKind);
      const active = job?.status === "queued" || job?.status === "uploading";
      return <div key={mediaKind} className="space-y-1">
        <Button type="button" variant="outline" disabled={!available[mediaKind] || active || queue.isPending}
          data-testid={`youtube-${mediaKind}`}
          onClick={() => { setTitle(`StecStats ${labels[mediaKind]}`); setKind(mediaKind); setError(null); }}>
          {labels[mediaKind]} {active ? `— ${job.status} ${job.progress}%` : "to YouTube"}
        </Button>
        {job?.youtubeUrl && <a className="block text-sm underline text-primary" href={job.youtubeUrl} target="_blank" rel="noopener noreferrer">Watch {labels[mediaKind]} on YouTube</a>}
        {job?.error && <p role="status" className="text-sm text-muted-foreground max-w-sm">{job.error}</p>}
        {job?.error?.includes("Reconnect") && <a className="block text-sm underline" href={connectUrl}>Connect YouTube</a>}
      </div>;
    })}</div>
    {jobs.isError && <p role="alert">Upload status is unavailable. Refresh to check it; queued uploads are not cancelled.</p>}
    {kind && <div className="space-y-2">
      <Input aria-label="YouTube video title" maxLength={100} value={title} onChange={e => setTitle(e.target.value)} />
      <select aria-label="YouTube privacy" value={privacy} onChange={e => setPrivacy(e.target.value as typeof privacy)}
        className="bg-background border rounded p-2">
        <option value="unlisted">Unlisted</option><option value="private">Private</option><option value="public">Public</option>
      </select>
      <Button type="button" onClick={() => void submit()} disabled={queue.isPending || !title.trim()}>Queue upload</Button>
      <Button type="button" variant="ghost" onClick={() => setKind(null)}>Cancel</Button>
    </div>}
    {error && <p role="alert" className="text-sm">{error} {needsConnection && <a className="underline" href={connectUrl}>Connect YouTube</a>}</p>}
  </section>;
}
