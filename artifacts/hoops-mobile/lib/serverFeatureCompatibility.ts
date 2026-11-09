import { getGameYoutubeUploads } from '@workspace/api-client-react';

export const YOUTUBE_SERVER_UNAVAILABLE =
  'YouTube background uploads are not available on this server yet. Your video is safe. You can still save it to your device and upload it in YouTube.';
export const LOWLIGHT_SHARE_UNAVAILABLE =
  'Lowlight share links are not available on this server yet. You can still save the lowlight video and share the file.';

export function isMissingServerFeature(error: unknown): boolean {
  const status = (error as { status?: number; response?: { status?: number } } | null)?.status
    ?? (error as { response?: { status?: number } } | null)?.response?.status;
  return status === 404 || status === 405 || status === 501;
}

/** Probe the new GET before POST: older servers have a synchronous highlight
 * POST at the same path. Never silently start that old long-running request. */
export async function requireYoutubeBackgroundUploads(gameId: number): Promise<void> {
  try {
    await getGameYoutubeUploads(gameId);
  } catch (error) {
    if (isMissingServerFeature(error)) {
      throw Object.assign(new Error(YOUTUBE_SERVER_UNAVAILABLE), { status: 404 });
    }
    throw error;
  }
}
