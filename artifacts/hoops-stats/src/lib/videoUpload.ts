// Limit inactivity, not total duration: full games can take well over ten
// minutes to upload on a healthy but slow connection.
export const UPLOAD_IDLE_TIMEOUT_MS = 3 * 60 * 1000;

export async function uploadVideoBlob(
  blob: Blob,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) throw new Error("Upload cancelled");

  const requestRes = await fetch("/api/storage/uploads/request-url", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: `game-recording-${Date.now()}.webm`,
      size: blob.size,
      contentType: blob.type || "video/webm",
    }),
    signal,
  });
  if (!requestRes.ok) throw new Error("Failed to request upload URL");
  const { uploadURL, objectPath } = await requestRes.json();
  if (signal?.aborted) throw new Error("Upload cancelled");

  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", uploadURL);
    xhr.setRequestHeader("Content-Type", blob.type || "video/webm");
    xhr.timeout = 0;
    let settled = false;
    let lastLoaded = 0;
    let idleTimer: ReturnType<typeof setTimeout>;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(idleTimer);
      signal?.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve();
    };
    const armIdleTimer = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        finish(new Error("Upload stalled — no progress for 3 minutes. Keep this page open and tap Retry when your connection improves."));
        xhr.abort();
      }, UPLOAD_IDLE_TIMEOUT_MS);
    };
    const onAbort = () => {
      finish(new Error("Upload cancelled"));
      xhr.abort();
    };
    xhr.upload.onprogress = (e) => {
      if (settled) return;
      if (e.loaded > lastLoaded) {
        lastLoaded = e.loaded;
        armIdleTimer();
      }
      if (e.lengthComputable && onProgress) {
        onProgress(Math.round((e.loaded / e.total) * 100));
      }
    };
    // Give storage time to acknowledge after the final bytes have been sent.
    xhr.upload.onload = () => { if (!settled) armIdleTimer(); };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) finish();
      else finish(new Error(`Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => finish(new Error("Network error — check your connection and tap Retry"));
    xhr.ontimeout = () => finish(new Error("Upload timed out — move to a stronger signal and tap Retry"));
    xhr.onabort = () => finish(new Error("Upload cancelled"));

    // User cancellation remains immediate, including after a long transfer.
    signal?.addEventListener("abort", onAbort, { once: true });
    armIdleTimer();
    try {
      xhr.send(blob);
    } catch (error) {
      finish(error instanceof Error ? error : new Error("Upload could not start"));
    }
  });

  return objectPath as string;
}
