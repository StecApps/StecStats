import { NativeModules, Platform } from 'react-native';

/**
 * Daily cloud-recorded broadcaster.
 *
 * The API server owns room creation and Daily credentials.  The mobile app
 * only receives a short-lived room URL/token from POST /api/live/start.
 * After stopping, the server-side import contract is:
 * POST /api/live/:code/recording/attach { gameId }
 *
 * Daily's recording-stopped event is the authoritative recording id.  The
 * server may also resolve the newest recording by roomName when the event
 * arrives without an id (for example after an iOS background transition).
 */

export type DailyRoomCredentials = {
  url: string;
  token: string;
  roomName?: string;
  youtubeRelayAvailable?: boolean;
};

export type DailyRecordingResult = {
  recordingId?: string;
  roomName: string;
  durationMs: number;
};

type DailyCall = {
  join: (options: { url: string; token: string; startVideoOff?: boolean; startAudioOff?: boolean }) => Promise<unknown>;
  updateInputSettings?: (settings: ReturnType<typeof dailyLiveVideoOptions>['inputSettings']) => Promise<unknown>;
  startRecording: (options?: Record<string, unknown>) => Promise<unknown>;
  stopRecording: () => Promise<unknown>;
  leave: () => Promise<unknown>;
  destroy: () => Promise<unknown>;
  setLocalAudio?: (enabled: boolean) => DailyCall;
  cycleCamera?: () => Promise<{ device: { facingMode: 'user' | 'environment' } | null }>;
  participants?: () => {
    local?: {
      local?: boolean;
      videoTrack?: unknown | false;
      tracks?: { video?: { persistentTrack?: unknown } };
    };
  };
  on?: (event: string, listener: (event?: any) => void) => unknown;
  off?: (event: string, listener: (event?: any) => void) => unknown;
};

type DailyModule = {
  createCallObject: (options?: Record<string, unknown>) => DailyCall;
};

type CameraFacing = 'front' | 'back';

export type DailyLiveVideoOptions = {
  inputSettings: {
    video: {
      settings: {
        facingMode: 'user' | 'environment';
        width: number;
        height: number;
        frameRate: number;
      };
    };
  };
  sendSettings: { video: 'quality-optimized' };
  videoSource?: unknown;
};

export function dailyLiveVideoOptions(
  cameraFacing: CameraFacing,
  sharedVideoTrack?: unknown,
): DailyLiveVideoOptions {
  const options: DailyLiveVideoOptions = {
    inputSettings: {
      video: { settings: {
        facingMode: cameraFacing === 'back' ? 'environment' : 'user',
        // Request an explicit iOS capture format and preserve the lens
        // selected in the scorekeeper when Live starts.
        width: 1920,
        height: 1080,
        frameRate: 30,
      } },
    },
    // Daily's default React Native profile is optimized for video calls.
    // Give the cloud recorder and Live viewers the best source the network
    // supports without hard-coding a bitrate that can stall a weak uplink.
    sendSettings: { video: 'quality-optimized' },
  };
  // Daily's videoSource accepts a MediaStreamTrack directly. HoopsCamera's
  // patched WebRTC track is backed by the same AVCaptureSession that writes
  // the local movie, so this does not open Daily's second camera capturer.
  if (sharedVideoTrack) options.videoSource = sharedVideoTrack;
  return options;
}

let activeCall: DailyCall | null = null;
let callStarting = false;
let callStopping = false;
let callStopPromise: Promise<DailyRecordingResult | null> | null = null;
let activeRoomName = '';
let recordingStartedAt = 0;
let recordingId: string | undefined;
let recordingStoppedListener: ((event?: any) => void) | undefined;
let participantUpdatedListener: ((event?: any) => void) | undefined;
let localVideoTrackListener: ((track: unknown | null) => void) | undefined;
let networkQualityListener: ((event?: any) => void) | undefined;
let localNetworkQualityListener: ((quality: unknown) => void) | undefined;

function readLocalVideoTrack(participant?: {
  videoTrack?: unknown | false;
  tracks?: { video?: { persistentTrack?: unknown } };
}): unknown | null {
  try {
    const track = participant?.tracks?.video?.persistentTrack ?? participant?.videoTrack;
    return track || null;
  } catch (error) {
    console.warn('[Daily] Could not read the local video track:', error);
    return null;
  }
}

function localVideoDimensions(track: unknown): { width?: number; height?: number } | undefined {
  try {
    const { width, height } = (track as { getSettings?: () => { width?: number; height?: number } } | null)
      ?.getSettings?.() ?? {};
    return { width, height };
  } catch {
    return undefined;
  }
}

export function cloudRecordingQualityForTrack(track: unknown): { width: number; height: number; videoBitrate?: number } {
  // Do not pay to upscale a 720p input. Some native tracks do not report
  // settings; those continue to record at the proven 720p profile.
  const dimensions = localVideoDimensions(track);
  const width = dimensions?.width ?? 0;
  const height = dimensions?.height ?? 0;
  if (Number.isFinite(width) && Number.isFinite(height) &&
      Math.max(width, height) >= 1920 && Math.min(width, height) >= 1080) {
    // Daily's 1080p default is 5 Mbps. 4 Mbps reduces stored bytes by 20%.
    return { width: 1920, height: 1080, videoBitrate: 4000 };
  }
  return { width: 1280, height: 720 };
}

export async function applyDailyInputSettingsIfSupported(
  call: Pick<DailyCall, 'updateInputSettings'>,
  settings: ReturnType<typeof dailyLiveVideoOptions>['inputSettings'],
  isCurrentSession: () => boolean,
  platform: string = Platform.OS,
): Promise<boolean> {
  // Daily's updateInputSettings is not implemented by its React Native
  // runtime. The constructor options are authoritative on native platforms.
  if (platform !== 'web' || !call.updateInputSettings || !isCurrentSession()) return false;
  try {
    await call.updateInputSettings(settings);
    return true;
  } catch (error) {
    console.warn('[Daily] Input settings update failed; keeping constructor settings:', error);
    return false;
  }
}

function getDailyModule(): DailyModule {
  // Keep Expo Go scorekeeping usable. Daily is a native module and is loaded
  // only when the coach explicitly starts a Daily-backed Live session.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const loaded = require('@daily-co/react-native-daily-js') as DailyModule & { default?: DailyModule };
  const daily = loaded.default ?? loaded;
  if (!daily?.createCallObject) {
    throw new Error('Daily video is unavailable in this build. Install the Daily development client.');
  }
  return daily;
}

export function isDailyBroadcastActive(): boolean {
  return activeCall !== null && !callStopping;
}

export function dailyRecordingElapsedMs(): number {
  return recordingStartedAt > 0 ? Math.max(0, Date.now() - recordingStartedAt) : 0;
}

export async function cycleDailyCamera(): Promise<'front' | 'back' | null> {
  const call = activeCall;
  if (!call || callStopping || !call.cycleCamera) return null;
  try {
    const result = await call.cycleCamera();
    if (activeCall !== call || callStopping) return null;
    return result.device?.facingMode === 'user'
      ? 'front'
      : result.device?.facingMode === 'environment'
        ? 'back'
        : null;
  } catch (error) {
    console.warn('[Daily] Camera switch failed:', error);
    return null;
  }
}

export function setDailyMicrophoneMuted(muted: boolean): void {
  const call = activeCall;
  if (!call || callStopping || !call.setLocalAudio) return;
  try {
    call.setLocalAudio(!muted);
  } catch (error) {
    console.warn('[Daily] Microphone state update failed:', error);
  }
}

export async function setDailyCameraZoom(normalizedZoom: number): Promise<number | null> {
  const call = activeCall;
  if (!call || callStopping || Platform.OS !== 'ios' || !Number.isFinite(normalizedZoom)) return null;
  let track: ({ id?: string; readyState?: string } & object) | null;
  try {
    track = readLocalVideoTrack(call.participants?.()?.local) as ({ id?: string; readyState?: string } & object) | null;
  } catch (error) {
    console.warn('[Daily] Could not read the active camera track:', error);
    return null;
  }
  const setCameraZoom = NativeModules.WebRTCModule?.setCameraZoom;
  if (typeof track?.id !== 'string' || !track.id || track.readyState === 'ended' || typeof setCameraZoom !== 'function') return null;
  try {
    const appliedZoom = await setCameraZoom(track.id, Math.min(1, Math.max(0, normalizedZoom)));
    return activeCall === call && !callStopping ? appliedZoom : null;
  } catch (error) {
    console.warn('[Daily] Camera zoom update failed:', error);
    return null;
  }
}

export async function startDailyBroadcast(
  credentials: DailyRoomCredentials,
  onLocalVideoTrack?: (track: unknown | null) => void,
  cameraFacing: CameraFacing = 'back',
  onNetworkQuality?: (quality: unknown) => void,
  sharedVideoTrack?: unknown,
): Promise<void> {
  if (activeCall || callStarting || callStopping || callStopPromise) return;
  if (!credentials.url || !credentials.token) {
    throw new Error('The server did not return Daily room credentials.');
  }

  callStarting = true;
  let call: DailyCall | null = null;
  try {
    call = getDailyModule().createCallObject(
      dailyLiveVideoOptions(cameraFacing, sharedVideoTrack),
    );
    activeCall = call;
    activeRoomName = credentials.roomName ?? credentials.url.split('/').pop() ?? '';
    recordingId = undefined;
    localVideoTrackListener = onLocalVideoTrack;
    localNetworkQualityListener = onNetworkQuality;
    recordingStoppedListener = (event) => {
      if (activeCall !== call) return;
      recordingId =
        event?.recordingId ??
        event?.data?.recordingId ??
        event?.recording?.id ??
        recordingId;
    };
    safelyAddDailyListener(call, 'recording-stopped', recordingStoppedListener);
    networkQualityListener = (event) => {
      if (activeCall !== call || callStopping) return;
      const quality =
        event?.quality ??
        event?.participant?.networkQuality ??
        event?.participant?.network_quality ??
        event?.networkQuality ??
        event?.network_quality;
      if (quality !== undefined) {
        try { localNetworkQualityListener?.(quality); }
        catch (error) { console.warn('[Daily] Network quality listener failed:', error); }
      }
    };
    safelyAddDailyListener(call, 'network-quality-change', networkQualityListener);
    participantUpdatedListener = (event) => {
      if (activeCall !== call || callStopping) return;
      const participant = event?.participant;
      if (participant?.local) {
        try { localVideoTrackListener?.(readLocalVideoTrack(participant)); }
        catch (error) { console.warn('[Daily] Local video listener failed:', error); }
      }
    };
    safelyAddDailyListener(call, 'participant-updated', participantUpdatedListener);
    await call.join({
      url: credentials.url,
      token: credentials.token,
      startVideoOff: false,
      startAudioOff: false,
    });
    if (activeCall !== call || callStopping) throw new Error('Live session ended while the camera was starting.');
    await applyDailyInputSettingsIfSupported(
      call,
      dailyLiveVideoOptions(cameraFacing).inputSettings,
      () => activeCall === call && !callStopping,
    );
    // Daily may resolve join before participant-updated publishes the camera.
    // Avoid locking in a 720p cloud recording merely because we inspected an
    // empty local participant on the first bridge tick.
    let localTrack = readLocalVideoTrack(call.participants?.()?.local);
    for (let attempt = 0; !localTrack && attempt < 20 && activeCall === call && !callStopping; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      localTrack = readLocalVideoTrack(call.participants?.()?.local);
    }
    if (activeCall !== call || callStopping) throw new Error('Live session ended while the camera was starting.');
    if (!localTrack) throw new Error('Live camera did not start. Please try again.');
    localVideoTrackListener?.(localTrack);
    const recordingQuality = cloudRecordingQualityForTrack(localTrack);
    const input = localVideoDimensions(localTrack);
    console.info('[Daily] Live camera quality', {
      cameraFacing,
      input: input?.width && input?.height ? `${input.width}x${input.height}` : 'unknown',
      recording: `${recordingQuality.width}x${recordingQuality.height}`,
    });
    try {
      await call.startRecording({
        type: 'cloud',
        ...recordingQuality,
        fps: 30,
        // single-participant requires Daily's participant session_id. The
        // default layout safely renders the sole coach without a target ID.
        layout: { preset: 'default', max_cam_streams: 1 },
      });
    } catch (error) {
      // The API may start the room recording before returning the broadcaster
      // token. Treat Daily's already-recording response as success; all other
      // errors still fail the Live start visibly.
      const message = error instanceof Error ? error.message : String(error);
      if (!/already\s+record|recording.*active/i.test(message)) throw error;
    }
    if (activeCall !== call || callStopping) throw new Error('Live session ended while recording was starting.');
    recordingStartedAt = Date.now();
  } catch (error) {
    await stopDailyBroadcast().catch(() => undefined);
    throw error;
  } finally {
    callStarting = false;
  }
}

export async function stopDailyBroadcast(): Promise<DailyRecordingResult | null> {
  if (callStopPromise) return callStopPromise;
  const call = activeCall;
  if (!call) return null;
  callStopping = true;
  const durationMs = dailyRecordingElapsedMs();
  const roomName = activeRoomName;
  const stopping = (async () => {
    try {
      await safelyCallDaily(call, 'stopRecording', () => call.stopRecording());
      // Give the native bridge a turn to deliver recording-stopped. The
      // server can resolve by room when the event is delayed.
      await new Promise((resolve) => setTimeout(resolve, 150));
      return { recordingId, roomName, durationMs };
    } finally {
      if (recordingStoppedListener) safelyRemoveDailyListener(call, 'recording-stopped', recordingStoppedListener);
      if (participantUpdatedListener) safelyRemoveDailyListener(call, 'participant-updated', participantUpdatedListener);
      if (networkQualityListener) safelyRemoveDailyListener(call, 'network-quality-change', networkQualityListener);
      try { localVideoTrackListener?.(null); }
      catch (error) { console.warn('[Daily] Local video cleanup listener failed:', error); }
      await safelyCallDaily(call, 'leave', () => call.leave());
      await safelyCallDaily(call, 'destroy', () => call.destroy());
      if (activeCall === call) activeCall = null;
      recordingStartedAt = 0;
      recordingStoppedListener = undefined;
      participantUpdatedListener = undefined;
      networkQualityListener = undefined;
      localVideoTrackListener = undefined;
      localNetworkQualityListener = undefined;
    }
  })();
  callStopPromise = stopping;
  try {
    return await stopping;
  } finally {
    if (callStopPromise === stopping) callStopPromise = null;
    callStopping = false;
  }
}

async function safelyCallDaily(call: DailyCall, methodName: string, invoke: () => Promise<unknown>): Promise<void> {
  if (activeCall !== call && methodName !== 'leave' && methodName !== 'destroy') return;
  try {
    await invoke();
  } catch (error) {
    console.warn(`[Daily] ${methodName} failed:`, error);
  }
}

function safelyRemoveDailyListener(call: DailyCall, eventName: string, listener: (event?: any) => void): void {
  if (activeCall !== call || !call.off) return;
  try { call.off(eventName, listener); }
  catch (error) { console.warn(`[Daily] Removing ${eventName} listener failed:`, error); }
}

function safelyAddDailyListener(call: DailyCall, eventName: string, listener: (event?: any) => void): void {
  if (activeCall !== call || callStopping || !call.on) return;
  try { call.on(eventName, listener); }
  catch (error) { console.warn(`[Daily] Adding ${eventName} listener failed:`, error); }
}
