import { AppState } from 'react-native';
import { currentRecordingUri } from './recordingFileLocation';

export const UPLOAD_CANCELLED_MSG = 'Upload cancelled';
export const UPLOAD_STALL_MS = 45_000;
export const UPLOAD_INACTIVITY_MS = 180_000;

export type RecordingUploadContext = {
  gameId?: number;
  liveSessionCode?: string;
  clientId?: string;
};

function logRecordingUploadFailure(
  stage: string,
  error: unknown,
  context: RecordingUploadContext | undefined,
  extra: Record<string, unknown> = {},
) {
  const reason = error instanceof Error ? error.message : String(error);
  console.warn('[RecordingUpload] Local master upload failed', {
    stage,
    ...context,
    reason,
    ...extra,
  });
}

/**
 * Native binary file upload: URLSession uploads from disk on iOS; Android uses
 * the filesystem's native uploader. No fetch(uri).blob(), JS file buffer, or
 * artificial progress. Background execution is OS-managed, not guaranteed on
 * Android or after a user force-quits. Recovery restarts the incomplete file.
 */
export async function uploadVideoFile(
  uri: string,
  requestUploadUrlFn: (body: { name: string; size: number; contentType: string } & RecordingUploadContext) => Promise<{ uploadURL: string; objectPath: string }>,
  onProgress?: (pct: number) => void,
  abortRef?: { current: { abort(): void } | null },
  cancelToken?: { cancelled: boolean },
  onStall?: () => void,
  context?: RecordingUploadContext,
): Promise<string> {
  // Resolve only when uploading, not during auth/navigation cold start.
  const FileSystem = require('expo-file-system/legacy') as typeof import('expo-file-system/legacy');
  let info = await FileSystem.getInfoAsync(uri);
  if (!info.exists && currentRecordingUri(uri, 'file:///probe/')) {
    const { recordingDirectory } = require('./durableRecordings') as typeof import('./durableRecordings');
    const relocated = currentRecordingUri(uri, await recordingDirectory());
    if (relocated) {
      const candidate = await FileSystem.getInfoAsync(relocated);
      if (candidate.exists) { uri = relocated; info = candidate; }
    }
  }
  if (!info.exists || info.isDirectory || !info.size) {
    const error = new Error('The saved recording is missing or empty. No local footage was deleted.');
    logRecordingUploadFailure('local-file-check', error, context);
    throw error;
  }
  if (cancelToken?.cancelled) throw new Error(UPLOAD_CANCELLED_MSG);
  const mov = /\.mov(?:$|\?)/i.test(uri);
  const contentType = mov ? 'video/quicktime' : 'video/mp4';
  // Obtain the short-lived signed capability only after local file checks.
  let uploadURL: string;
  let objectPath: string;
  try {
    ({ uploadURL, objectPath } = await requestUploadUrlFn({
      name: `game-recording-${Date.now()}.${mov ? 'mov' : 'mp4'}`,
      size: info.size,
      contentType,
      ...context,
    }));
  } catch (error) {
    logRecordingUploadFailure('request-upload-url', error, context, {
      sizeBytes: info.size,
      contentType,
    });
    throw error;
  }
  if (cancelToken?.cancelled) throw new Error(UPLOAD_CANCELLED_MSG);

  let lastBytes = 0;
  let lastProgress = Date.now();
  let warned = false;
  let aborted = false;
  let cancellation: Promise<void> | null = null;
  let inactive = false;
  let rejectAbort!: (error: Error) => void;
  const abortPromise = new Promise<never>((_, reject) => { rejectAbort = reject; });
  const task = FileSystem.createUploadTask(uploadURL, uri, {
    httpMethod: 'PUT',
    uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
    sessionType: FileSystem.FileSystemSessionType.BACKGROUND,
    headers: { 'Content-Type': contentType },
  }, ({ totalBytesSent, totalBytesExpectedToSend }) => {
    if (aborted || cancelToken?.cancelled) return;
    if (totalBytesSent > lastBytes) {
      lastBytes = totalBytesSent;
      lastProgress = Date.now();
      warned = false;
      onProgress?.(Math.min(99, Math.floor(totalBytesSent / (totalBytesExpectedToSend || info.size) * 100)));
    }
  });
  const abort = () => {
    if (aborted) return;
    aborted = true;
    // Wait for the native task to acknowledge cancellation before releasing
    // the save lease or letting a retry reuse the source file.
    cancellation = task.cancelAsync().catch(() => {});
    rejectAbort(new Error(inactive ? 'Video upload stalled: no bytes sent for 3 minutes. Retry when connected.' : UPLOAD_CANCELLED_MSG));
  };
  const handle = { abort };
  if (abortRef) abortRef.current = handle;
  // JS timers are not the background transfer engine. Do not cancel a native
  // background task just because JS progress delivery was suspended.
  const foreground = AppState.addEventListener('change', (state) => {
    if (state === 'active') lastProgress = Date.now();
  });
  const timer = setInterval(() => {
    if (cancelToken?.cancelled) return abort();
    if (AppState.currentState !== 'active') return;
    const elapsed = Date.now() - lastProgress;
    if (elapsed >= UPLOAD_INACTIVITY_MS) {
      inactive = true;
      abort();
    } else if (!warned && elapsed >= UPLOAD_STALL_MS) {
      warned = true;
      onStall?.();
    }
  }, 1000);
  onProgress?.(0);
  try {
    const result = await Promise.race([task.uploadAsync(), abortPromise]);
    if (aborted || cancelToken?.cancelled) throw new Error(UPLOAD_CANCELLED_MSG);
    if (!result || result.status < 200 || result.status >= 300) {
      throw new Error(`Video upload failed (${result?.status ?? 'no response'}). The recording is kept for retry.`);
    }
    onProgress?.(100);
    return objectPath;
  } catch (error) {
    if (aborted || cancelToken?.cancelled) throw error;
    // Distinguish upload/file access from playback and preserve the OS error;
    // an unreadable movie is not permission to delete or discard the game.
    logRecordingUploadFailure('signed-file-upload', error, context, {
      sizeBytes: info.size,
      contentType,
      objectPath,
    });
    throw new Error(`Recording upload could not finish: ${(error as Error).message}. The recording is kept on this device for retry.`);
  } finally {
    clearInterval(timer);
    foreground.remove();
    if (cancellation) await cancellation;
    // A stale completion must never clear a newer attempt's cancel handle.
    if (abortRef?.current === handle) abortRef.current = null;
  }
}
