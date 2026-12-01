import AsyncStorage from '@react-native-async-storage/async-storage';

export const LIVE_LOCAL_COPY_DIAGNOSTIC_KEY = 'stec:live-local-copy-diagnostic';
export const LIVE_LOCAL_COPY_DIAGNOSTIC_EMAIL = 'sstec@stecco.org';

export type LiveCameraInput = 'shared-camera-track' | 'daily-camera';
export type LocalCopyStatus = 'not-requested' | 'starting' | 'recording' | 'paused' | 'failed' | 'stopped';

export type LiveLocalCopyDiagnostic = {
  sessionCode: string;
  cameraInput: LiveCameraInput;
  localCopyStatus: LocalCopyStatus;
  localCopyRecording: boolean;
  bitrateEstimateBitsPerSecond: number;
  interruptions: number;
  restarts: number;
  pendingCameraRestart: boolean;
  fallbackReason?: string;
  lastError?: string;
  updatedAt: number;
  liveActive: boolean;
};

export type CameraLifecycleDiagnosticEvent =
  | { kind: 'state'; state: string; reason?: string }
  | { kind: 'error'; reason?: string; recoverable: boolean };

export function isLiveLocalCopyDiagnosticAccount(email?: string | null): boolean {
  return email?.trim().toLowerCase() === LIVE_LOCAL_COPY_DIAGNOSTIC_EMAIL;
}

export function createLiveLocalCopyDiagnostic(input: {
  sessionCode: string;
  cameraInput: LiveCameraInput;
  localCopyStatus: LocalCopyStatus;
  fallbackReason?: string;
}): LiveLocalCopyDiagnostic {
  return {
    ...input,
    localCopyRecording: input.localCopyStatus === 'recording',
    bitrateEstimateBitsPerSecond: 0,
    interruptions: 0,
    restarts: 0,
    pendingCameraRestart: false,
    updatedAt: Date.now(),
    liveActive: true,
  };
}

export function applyCameraLifecycleDiagnosticEvent(
  current: LiveLocalCopyDiagnostic | null,
  event: CameraLifecycleDiagnosticEvent,
): LiveLocalCopyDiagnostic | null {
  if (!current || !current.liveActive || current.cameraInput !== 'shared-camera-track') return current;

  const reason = event.reason ?? '';
  if (event.kind === 'error') {
    if (!event.recoverable || current.pendingCameraRestart) return current;
    return {
      ...current,
      interruptions: current.interruptions + 1,
      pendingCameraRestart: true,
      localCopyRecording: false,
      localCopyStatus: 'paused',
      lastError: reason.slice(0, 180),
      updatedAt: Date.now(),
    };
  }

  if (
    event.state === 'paused' &&
    (reason.startsWith('session-interruption-') || reason === 'lifecycle-interruption')
  ) {
    if (current.pendingCameraRestart) return current;
    return {
      ...current,
      interruptions: current.interruptions + 1,
      pendingCameraRestart: true,
      localCopyRecording: false,
      localCopyStatus: 'paused',
      lastError: reason.slice(0, 180),
      updatedAt: Date.now(),
    };
  }

  if (
    current.pendingCameraRestart &&
    (event.state === 'previewing' || event.state === 'recording')
  ) {
    return {
      ...current,
      restarts: current.restarts + 1,
      pendingCameraRestart: false,
      localCopyRecording: event.state === 'recording',
      localCopyStatus: event.state === 'recording' ? 'recording' : 'starting',
      updatedAt: Date.now(),
    };
  }

  if (event.state === 'recording') {
    return {
      ...current,
      localCopyRecording: true,
      localCopyStatus: 'recording',
      updatedAt: Date.now(),
    };
  }
  if (event.state === 'paused' || event.state === 'previewing') {
    return {
      ...current,
      localCopyRecording: false,
      localCopyStatus: current.localCopyStatus === 'recording' ? 'paused' : current.localCopyStatus,
      updatedAt: Date.now(),
    };
  }
  return current;
}

export async function saveLiveLocalCopyDiagnostic(
  diagnostic: LiveLocalCopyDiagnostic,
): Promise<void> {
  await AsyncStorage.setItem(LIVE_LOCAL_COPY_DIAGNOSTIC_KEY, JSON.stringify(diagnostic));
}

export async function loadLiveLocalCopyDiagnostic(): Promise<LiveLocalCopyDiagnostic | null> {
  const raw = await AsyncStorage.getItem(LIVE_LOCAL_COPY_DIAGNOSTIC_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as LiveLocalCopyDiagnostic;
    if (
      typeof parsed.sessionCode !== 'string' ||
      (parsed.cameraInput !== 'shared-camera-track' && parsed.cameraInput !== 'daily-camera') ||
      !Number.isFinite(parsed.interruptions) ||
      !Number.isFinite(parsed.restarts)
    ) return null;
    return parsed;
  } catch {
    return null;
  }
}
