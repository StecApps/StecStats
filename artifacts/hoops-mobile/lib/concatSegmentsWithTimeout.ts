/**
 * Fetches /api/storage/concat-segments with a hard AbortController timeout.
 *
 * If the server hangs and the timeout elapses, this function shows an Alert
 * offering "Retry merge" or "Save without video" and resolves the returned
 * Promise with `{ timedOut: true }` so the caller can exit cleanly.
 *
 * On success it resolves with `{ timedOut: false, videoObjectPath: string }`.
 * On a non-OK HTTP response it throws so the caller's catch block handles it.
 */

import { Alert } from 'react-native';

export const CONCAT_TIMEOUT_MS = 10 * 60_000;

export type ConcatResult =
  | { timedOut: true }
  | { timedOut: false; videoObjectPath: string };

export interface ConcatDeps {
  /** Base URL of the API server (e.g. process.env.EXPO_PUBLIC_API_BASE). */
  apiBase: string;
  /** Bearer token for the Authorization header, or null/undefined. */
  token: string | null | undefined;
  /** Segment object paths returned from individual uploads. */
  segmentPaths: string[];
  /** Optional identifiers carried only for server-side diagnostics. */
  gameId?: number;
  liveSessionCode?: string;
  clientId?: string;
  /** Called when the coach taps "Retry merge" — should restart the save flow. */
  onRetry: () => void;
  /** Called when the coach taps "Save without video". */
  onSaveWithoutVideo: () => void;
}

export async function concatSegmentsWithTimeout(deps: ConcatDeps): Promise<ConcatResult> {
  const {
    apiBase, token, segmentPaths, gameId, liveSessionCode, clientId, onRetry, onSaveWithoutVideo,
  } = deps;
  const correlation = { gameId, liveSessionCode, clientId };

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), CONCAT_TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetch(`${apiBase}/api/storage/concat-segments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ segmentPaths, ...correlation }),
      signal: ac.signal,
    });
  } catch (err: any) {
    clearTimeout(timer);
    if (err?.name === 'AbortError') {
      console.warn('[RecordingConcat] Local master concat timed out', {
        ...correlation,
        pathCount: segmentPaths.length,
        reason: err?.message ?? 'request timed out',
      });
      // Timed out — surface the recovery alert and signal the caller.
      await new Promise<void>((resolve) => {
        Alert.alert(
          'Merge timed out',
          'The server took too long to combine your clips. You can retry or save stats without the video.',
          [
            {
              text: 'Retry merge',
              onPress: () => { resolve(); onRetry(); },
            },
            {
              text: 'Save without video',
              style: 'default',
              onPress: () => { resolve(); onSaveWithoutVideo(); },
            },
          ],
        );
      });
      return { timedOut: true };
    }
    console.warn('[RecordingConcat] Local master concat request failed', {
      ...correlation,
      pathCount: segmentPaths.length,
      reason: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }

  clearTimeout(timer);

  if (!res.ok) {
    const responseText = typeof res.text === 'function'
      ? await res.text().catch(() => '')
      : '';
    let exactReason = responseText || `Concat failed (${res.status})`;
    try {
      const errBody = responseText
        ? JSON.parse(responseText) as { error?: unknown }
        : await res.json().catch(() => ({})) as { error?: unknown };
      if (typeof errBody.error === 'string') exactReason = errBody.error;
    } catch {
      // Keep the raw server body; it is the most useful local diagnostic.
    }
    console.warn('[RecordingConcat] Local master concat rejected', {
      ...correlation,
      status: res.status,
      pathCount: segmentPaths.length,
      reason: exactReason,
    });
    throw new Error(exactReason);
  }

  const { videoObjectPath } = await res.json();
  return { timedOut: false, videoObjectPath };
}
