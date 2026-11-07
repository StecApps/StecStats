import { uploadVideoBlob } from "./videoUpload";

export type RecordingSession = { sessionId: string; mimeType: string | null };

/** A paused recording can consist of exactly one completed segment. */
export function selectRecordingParts(completed: readonly Blob[], current: Blob | null): Blob[] {
  return [...completed, ...(current ? [current] : [])].filter(part => part.size > 0);
}

/** Independent MP4/WebM sessions must be merged on the server, never Blob-concatenated. */
export async function uploadRecordingParts(
  parts: readonly Blob[],
  onProgress?: (pct: number) => void,
  signal?: AbortSignal,
): Promise<string> {
  if (!parts.length || parts.some(part => part.size === 0)) throw new Error("Recording footage is not ready");
  if (parts.length === 1) return uploadVideoBlob(parts[0], onProgress, signal);

  const segmentPaths: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    segmentPaths.push(await uploadVideoBlob(parts[i], pct => {
      onProgress?.(Math.round((i + pct / 100) / parts.length * 85));
    }, signal));
  }
  const response = await fetch("/api/storage/concat-segments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ segmentPaths }),
    signal,
  });
  if (!response.ok) throw new Error("Failed to merge video segments on server");
  const { videoObjectPath } = await response.json();
  if (typeof videoObjectPath !== "string" || !videoObjectPath) throw new Error("Video merge returned no video");
  return videoObjectPath;
}
