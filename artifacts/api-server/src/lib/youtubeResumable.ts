import { isGoogleAuthFailure, YouTubeAuthError } from "./youtubeClient";

export const YOUTUBE_UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024; // Multiple of YouTube's 256 KiB requirement.
export class YouTubeUploadError extends Error {
  constructor(message: string, public code: string, public retryable = false) { super(message); }
}

export async function youtubeFailure(response: Response): Promise<never> {
  const body = await response.json().catch(() => ({})) as any;
  const error = body.error;
  const reason = String(error?.errors?.[0]?.reason ?? (typeof error === "string" ? error : error?.status) ?? "");
  const detail = String(error?.message ?? body.error_description ?? response.statusText).slice(0, 500);
  if (isGoogleAuthFailure(response.status, reason, detail)) throw new YouTubeAuthError("Your YouTube connection expired. Reconnect YouTube in Profile.");
  throw new YouTubeUploadError(`YouTube: ${detail}${reason ? ` (${reason})` : ""}`, reason || "YOUTUBE_UPLOAD_FAILED",
    response.status === 429 || response.status >= 500 || reason === "rateLimitExceeded");
}

type UploadOptions = {
  request: (url: string, init: RequestInit) => Promise<Response>;
  size: number;
  mimeType: string;
  title: string;
  description: string;
  privacyStatus: string;
  sessionUrl: string | null;
  saveSession: (url: string) => Promise<void>;
  read: (start: number, end: number) => Promise<Buffer>;
  progress: (bytes: number) => Promise<void>;
};

/** Retry callers reopen this exact session and query Google's committed offset.
 * No local file or phone connection is required. Bytes are read in bounded ranges. */
export async function uploadResumable(options: UploadOptions): Promise<string> {
  let { sessionUrl } = options;
  let offset = 0;
  const result = async (response: Response) => {
    const data = await response.json() as { id?: string };
    if (!data.id) throw new YouTubeUploadError("YouTube did not return a video ID.", "MISSING_VIDEO_ID");
    await options.progress(options.size);
    return `https://www.youtube.com/watch?v=${encodeURIComponent(data.id)}`;
  };
  if (sessionUrl) {
    const response = await options.request(sessionUrl, { method: "PUT", headers: { "Content-Length": "0", "Content-Range": `bytes */${options.size}` } });
    if (response.ok) return result(response);
    if (response.status === 308) {
      offset = committedBytes(response);
    } else if (response.status === 404 || response.status === 410) {
      sessionUrl = null; // Expired resumable session; original game remains intact.
    } else await youtubeFailure(response);
  }
  if (!sessionUrl) {
    const response = await options.request("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Upload-Content-Type": options.mimeType, "X-Upload-Content-Length": String(options.size) },
      body: JSON.stringify({ snippet: { title: options.title, description: options.description, categoryId: "17" }, status: { privacyStatus: options.privacyStatus, selfDeclaredMadeForKids: false } }),
    });
    if (!response.ok) await youtubeFailure(response);
    sessionUrl = response.headers.get("location");
    if (!sessionUrl || !/^https:\/\/(?:www\.)?googleapis\.com\//.test(sessionUrl)) {
      throw new YouTubeUploadError("YouTube did not return a secure resumable upload session.", "MISSING_UPLOAD_SESSION");
    }
    await options.saveSession(sessionUrl);
  }
  await options.progress(offset);
  while (offset < options.size) {
    const end = Math.min(options.size, offset + YOUTUBE_UPLOAD_CHUNK_BYTES) - 1;
    const bytes = await options.read(offset, end);
    if (bytes.length !== end - offset + 1) throw new YouTubeUploadError("The saved recording could not be read completely.", "SOURCE_READ_FAILED", true);
    const response = await options.request(sessionUrl, {
      method: "PUT",
      headers: { "Content-Type": options.mimeType, "Content-Length": String(bytes.length), "Content-Range": `bytes ${offset}-${end}/${options.size}` },
      body: new Uint8Array(bytes),
    });
    if (response.ok) return result(response);
    if (response.status !== 308) await youtubeFailure(response);
    const next = committedBytes(response);
    if (next <= offset || next > end + 1) throw new YouTubeUploadError("YouTube stopped accepting upload data. Retrying shortly.", "UPLOAD_STALLED", true);
    offset = next;
    await options.progress(offset);
  }
  throw new YouTubeUploadError("YouTube has not confirmed the completed upload.", "UPLOAD_UNCONFIRMED", true);
}

function committedBytes(response: Response) {
  const match = /^bytes=0-(\d+)$/.exec(response.headers.get("range") ?? "");
  return match ? Number(match[1]) + 1 : 0;
}
