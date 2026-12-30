import React, { useState, useRef, useEffect, useCallback } from 'react';
import { linkShareContent } from '@/lib/linkShareContent';
import { cancelScorekeeperUpload, leaveScorekeeperUpload, runScorekeeperSave } from '@/lib/scorekeeperSaveActions';
import { serializeGameEvents } from '@/lib/serializeGameEvents';
import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import {
  saveDraft,
  clearDraft,
  resolveDraft,
  queueGame,
  generateClientId,
  type ScorekeeperDraft,
} from '@/lib/offlineQueue';
import { useAutosaveDraft } from '@/lib/useAutosaveDraft';

export type { PendingUpload } from '@/lib/pendingMasterUpload';
import {
  tryAcquirePendingMasterLease,
  releasePendingMasterLease,
  enqueuePendingMasterUpload,
  updatePendingMasterUpload,
  appendPendingClip,
  loadPendingMasterUploads,
  syncPendingMasterUpload,
  setPendingRecordingActive,
  setPendingUploadRetryHeld,
  removePendingMasterUpload,
} from '@/lib/pendingMasterUpload';
import { preserveFinishedClip, recordingDirectory, setNativeRecordingContext, finishFallbackRecording } from '@/lib/durableRecordings';
import { createCourtsideSession, nativeCourtsideDependencies } from '@/lib/courtsideSession';
import { undoTaggedPlay } from '@/lib/undoTaggedPlay';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  FlatList,
  Alert,
  ActivityIndicator,
  Platform,
  useWindowDimensions,
  Modal,
  Animated,
  Share,
  findNodeHandle,
  PermissionsAndroid,
  ToastAndroid,
  TextInput,
  BackHandler,
  KeyboardAvoidingView,
} from 'react-native';
import { useAuth, useUser } from '@clerk/expo';
import { useLocalSearchParams, useRouter, useFocusEffect } from 'expo-router';
import { showNoVideoAlert } from '@/lib/noVideoAlert';
import { uploadVideoFile, UPLOAD_CANCELLED_MSG } from '@/lib/uploadVideoFile';
import { useColors } from '@/hooks/useColors';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useListPlayers, useCreateGame, useRequestUploadUrl, useCreatePlayer, getListPlayersQueryKey } from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { tekoStyle } from '@/lib/tekoStyle';
import { computeCourtsideLayout, isTabletDimensions, type CourtsideLayout } from '@/lib/courtsideLayout';
import { CameraView, useCameraPermissions, useMicrophonePermissions } from 'expo-camera';
import { LinearGradient } from 'expo-linear-gradient';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSharedValue, runOnJS } from 'react-native-reanimated';
// Daily's WebRTC fork is a native module — not available in Expo Go.
// Require it dynamically so the app degrades to score-only live stream
// instead of crashing on the module-not-found error.
let RTCPeerConnection: any = null;
let RTCIceCandidate: any = null;
let RTCSessionDescription: any = null;
let mediaDevices: any = null;
let DailyMediaView: any = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const rn = require('@daily-co/react-native-webrtc');
  RTCPeerConnection = rn.RTCPeerConnection;
  RTCIceCandidate = rn.RTCIceCandidate;
  RTCSessionDescription = rn.RTCSessionDescription;
  mediaDevices = rn.mediaDevices;
} catch {
  // Expo Go — WebRTC unavailable; live video will fall back to score-only
}
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  DailyMediaView = require('@daily-co/react-native-daily-js').DailyMediaView;
} catch {
  // Expo Go — Daily's native media view is unavailable.
}
import { saveGame, type StatLine, type GameEvent } from '@/lib/saveGame';
import { noteSavedGame } from '@/lib/notificationTiming';
import {
  createVideoTimelineClock,
  readVideoTimelineMs,
  finishVideoTimelineSegment,
  startVideoTimelineSegment,
  stopVideoTimelineSegment,
} from '@/lib/videoTimelineClock';
import { makeUploadStallHandler } from '@/lib/uploadStallAlert';
import { rememberLocalGameVideo } from '@/lib/localGameVideo';
import { concatSegmentsWithTimeout } from '@/lib/concatSegmentsWithTimeout';
import { fetchIceServers } from '@/lib/fetchIceServers';
import { drainPendingViewers } from '@/lib/drainPendingViewers';
import { startLiveSession } from '@/lib/startLiveSession';
import { startOptionalYoutubeRelay } from '@/lib/startOptionalYoutubeRelay';
import { closePeerConnectionIfOpen, stopLiveMediaTracks } from '@/lib/legacyMediaGuards';
import {
  DEFAULT_LIVE_MODE,
  loadLiveModePreference,
  saveLiveModePreference,
  type LiveMode,
} from '@/lib/liveModePreference';
import {
  initialWeakConnectionState,
  isDailyQualityWeak,
  observeWeakConnection,
} from '@/lib/weakConnectionWarning';
import {
  HoopsCameraView,
  isHoopsCameraAvailable,
  isHoopsCameraMjpegAvailable,
  requestHoopsCameraPermissionsAsync,
  startHoopsCameraRecordingAsync,
  stopHoopsCameraRecordingAsync,
  setHoopsCameraMicrophoneMutedAsync,
  createHoopsCameraLiveVideoAsync,
  waitForHoopsCameraLiveVideoFramesAsync,
  releaseHoopsCameraLiveVideoAsync,
  type HoopsCameraLiveVideo,
  startHoopsCameraMjpegAsync,
  stopHoopsCameraMjpegAsync,
  suspendHoopsCameraForSharingAsync,
  resumeHoopsCameraAfterSharingAsync,
  addHoopsCameraListener,
  getHoopsCameraRecordingDiagnosticsAsync,
} from '@/modules/hoops-camera/src';
import {
  beginLiveLocalCopyIfAvailable,
  endLiveLocalCopyIfAvailable,
  isDailyLocalCopySupported,
} from '@/lib/liveLocalRecordingCapability';
import {
  BITRATE_LADDER,
  initialBitrateState,
  nextBitrateState,
} from '@/lib/adaptiveBitrate';
import {
  applyCameraLifecycleDiagnosticEvent,
  createLiveLocalCopyDiagnostic,
  isLiveLocalCopyDiagnosticAccount,
  saveLiveLocalCopyDiagnostic,
  type LiveLocalCopyDiagnostic,
} from '@/lib/liveLocalCopyDiagnostics';
import {
  dailyRecordingElapsedMs,
  cycleDailyCamera,
  setDailyCameraZoom,
  setDailyMicrophoneMuted,
  startDailyBroadcast,
  stopDailyBroadcast,
  type DailyRecordingResult,
  type DailyRoomCredentials,
} from '@/lib/dailyBroadcast';

const defaultLine = (): StatLine => ({
  ftMade: 0, ftAttempted: 0,
  twoMade: 0, twoAttempted: 0,
  threeMade: 0, threeAttempted: 0,
  assists: 0, rebounds: 0,
  steals: 0, turnovers: 0, blocks: 0,
});

const CAMERA_ZOOM_STEP = 0.05;
const CAMERA_PINCH_SENSITIVITY = 0.2;

export function clampCameraZoom(zoom: number) {
  return Math.min(1, Math.max(0, zoom));
}

type RecordingCameraPreviewProps = {
  cameraRef: React.RefObject<any>;
  sharedCameraMode: boolean;
  cameraActive: boolean;
  cameraReady: boolean;
  cameraFacing: 'front' | 'back';
  cameraZoom: number;
  containerWidth: number;
  containerHeight: number;
  isLandscape: boolean;
  onCameraReady: () => void;
};

// One native AVFoundation session now owns preview, recording, and the bounded
// WebRTC frame sink. This avoids opening a competing camera capturer while the
// master recording is being written.
const ENABLE_SHARED_CAMERA_MODE = true;

// Recording runs in a native AVFoundation session. Keep CameraView isolated
// from scoring state updates so a make/miss tap does not resend new style props
// to the active native recorder while it is writing a movie file.
const RecordingCameraPreview = React.memo(
  function RecordingCameraPreview({
    cameraRef,
    sharedCameraMode,
    cameraActive,
    cameraReady,
    cameraFacing,
    cameraZoom,
    containerWidth,
    containerHeight,
    isLandscape,
    onCameraReady,
  }: RecordingCameraPreviewProps) {
    if (!cameraReady) {
      return <View style={[StyleSheet.absoluteFill, { backgroundColor: '#0d0d0d' }]} />;
    }

    if (sharedCameraMode && HoopsCameraView) {
      return (
        <HoopsCameraView
          style={StyleSheet.absoluteFill}
          facing={cameraFacing}
          active={cameraActive}
          zoom={cameraZoom}
          onPreviewReady={onCameraReady}
        />
      );
    }

    return (
      <CameraView
        ref={cameraRef}
        // Do not scale the iPad preview to "cover" this box. That artificial
        // transform cropped most of the court and became distorted on rotation.
        style={StyleSheet.absoluteFill}
        facing={cameraFacing}
        active={cameraActive}
        mode="video"
        // 720p is substantially less demanding than the iPad's default
        // recording profile and leaves headroom for responsive stat controls.
        videoQuality="720p"
        zoom={cameraZoom}
        // The scorekeeper locks the screen before recording. Do not let the
        // fallback sample a different physical orientation for later segments.
        responsiveOrientationWhenOrientationLocked={false}
        onCameraReady={onCameraReady}
      />
    );
  },
  (previous, next) =>
    previous.cameraRef === next.cameraRef &&
    previous.sharedCameraMode === next.sharedCameraMode &&
    previous.cameraActive === next.cameraActive &&
    previous.cameraReady === next.cameraReady &&
    previous.cameraFacing === next.cameraFacing &&
    previous.cameraZoom === next.cameraZoom &&
    previous.containerWidth === next.containerWidth &&
    previous.containerHeight === next.containerHeight &&
    previous.isLandscape === next.isLandscape,
);

function calcPoints(line: StatLine): number {
  return line.twoMade * 2 + line.threeMade * 3 + line.ftMade;
}

function formatTime(secs: number): string {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}


export default function ScorekeeperScreen() {
  const {
    opponent = 'Opponent',
    teamId = '0',
    teamName = 'Your Team',
    date = new Date().toISOString().split('T')[0],
    recordVideo: recordVideoParam = 'false',
  } = useLocalSearchParams<{ opponent: string; teamId: string; teamName: string; date: string; recordVideo: string }>();

  const recordVideo = recordVideoParam === 'true';

  const { getToken } = useAuth();
  const { user } = useUser();
  const showLiveCopyDiagnostic = isLiveLocalCopyDiagnosticAccount(user?.primaryEmailAddress?.emailAddress);

  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const qc = useQueryClient();
  const { width: sw, height: sh, fontScale } = useWindowDimensions();
  const createGame = useCreateGame();
  const requestUploadUrlMutation = useRequestUploadUrl();

  const { data: players, isLoading: playersLoading, refetch: refetchPlayers } = useListPlayers({
    // Camera recording is deliberately free of background roster requests.
    // On some physical Android devices a React Query refresh at 30 seconds
    // coincided with the camera/network native modules becoming unresponsive.
    // Focus refresh still keeps the roster current before recording begins.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    query: { refetchInterval: recordVideo ? false : 30_000 } as any,
  });

  // Refetch the player list whenever this screen comes into focus so that
  // a player added in the Roster screen is visible immediately at game start.
  useFocusEffect(
    useCallback(() => {
      refetchPlayers();
    }, [refetchPlayers]),
  );

  // ── Draft recovery on mount ────────────────────────────────────────────────
  // If a previous session was interrupted (crash, force-quit), offer to restore.
  // resolveDraft() is the single source of truth for match eligibility —
  // it loads, checks teamId/opponent/date, and clears stale drafts internally.
  useEffect(() => {
    (async () => {
      const draft = await resolveDraft(
        Number(teamId),
        opponent as string,
        date as string,
      );
      if (!draft) return;
      const { Alert: RNAlert } = await import('react-native');
      RNAlert.alert(
        'Resume Game?',
        'It looks like this game was interrupted. Restore your stats from the last autosave?',
        [
          {
            text: 'Discard',
            style: 'destructive',
            onPress: () => clearDraft(),
          },
          {
            text: 'Restore',
            style: 'default',
            onPress: () => {
              setStats(draft.stats);
              setEvents(draft.events);
              setOpponentScore(draft.opponentScore);
              setTeamScoreAdj(draft.teamScoreAdj);
              setHalf(draft.half);
              setSeconds(draft.seconds);
              setGameStarted(
                draft.seconds > 0 ||
                draft.events.length > 0 ||
                draft.opponentScore !== 0 ||
                draft.teamScoreAdj !== 0,
              );
            },
          },
        ],
      );
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [selectedPlayerId, setSelectedPlayerId] = useState<number | null>(null);
  // Quick "add a player" sheet for a game started with an empty roster, so the
  // coach can save the game (and its recording) instead of being stuck.
  const createPlayerMutation = useCreatePlayer();
  const [addPlayerVisible, setAddPlayerVisible] = useState(false);
  const [newPlayerName, setNewPlayerName] = useState('');
  const [addingPlayer, setAddingPlayer] = useState(false);
  const [stats, setStats] = useState<Record<number, StatLine>>({});
  const [events, setEvents] = useState<GameEvent[]>([]);
  const [gameStarted, setGameStarted] = useState(false);

  // ── Offline / connectivity state ───────────────────────────────────────────
  const [isOnline, setIsOnline] = useState(true);
  // Mirror in a ref so async callbacks read the latest value without stale closures.
  const isOnlineRef = useRef(true);
  const [opponentScore, setOpponentScore] = useState(0);
  // Manual quick-score adjustment for our team (on top of auto-calculated player stats).
  // Coaches can tap +1/+2/+3 in the camera overlay to credit untracked points quickly.
  const [teamScoreAdj, setTeamScoreAdj] = useState(0);
  // Camera section dimensions — used to compute the scale factor that makes
  // the CameraView fill (cover) its container regardless of the camera's
  // native preview aspect ratio.
  const [cameraContainerSize, setCameraContainerSize] = useState({ w: 0, h: 0 });
  const [half, setHalf] = useState<1 | 2>(1);
  const [seconds, setSeconds] = useState(0);
  const [running, setRunning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [cancellingUpload, setCancellingUpload] = useState(false);
  const foregroundSaveRef = useRef<Promise<void> | null>(null);
  const cancelInProgressRef = useRef(false);
  const heldUploadRetryRef = useRef<string | null>(null);
  useEffect(() => () => {
    // Leaving returns ownership to app-level recovery. Relaunch also resets
    // this in-memory hold; the durable pending marker was never removed.
    if (heldUploadRetryRef.current) setPendingUploadRetryHeld(heldUploadRetryRef.current, false);
  }, []);
  // The transfer promise and its lease outlive this screen. Never cancel it
  // merely because the user returns to the tabs, or navigate back on completion.
  const uploadScreenDetachedRef = useRef(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const uploadXhrRef = useRef<{ abort(): void } | null>(null);
  // Per-attempt cancel token. Each handleSave() creates a fresh object; async stages
  // close over their own token so a subsequent attempt's reset can't un-cancel an
  // in-flight attempt.
  const uploadAttemptRef = useRef<{ cancelled: boolean } | null>(null);
  // When the concat-merge times out and the coach taps "Retry merge", we can't
  // call handleSave() directly because its closure still sees saving===true.
  // Instead, onRetry stores the already-uploaded paths here and calls
  // setSaving(false); a useEffect below detects the transition and re-runs
  // just the concat + doSaveGame step — skipping the upload entirely.
  const pendingMergeRetryRef = useRef<string[] | null>(null);
  const [uploadRetryGeneration, setUploadRetryGeneration] = useState(0);
  const handledUploadRetryGenerationRef = useRef(0);
  // Guards against stacking multiple stall alerts if progress stays frozen.
  const stallAlertActiveRef = useRef(false);
  // Latches to true after the coach taps 'Keep waiting' once.  Prevents a
  // second identical alert from firing if the upload stays frozen — the coach
  // has already been warned and has chosen to wait, so re-alerting every 45 s
  // only increases anxiety without giving them new information.
  const stallFiredOnceRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startRef = useRef<number>(0);
  // Reel timestamps must follow bytes that actually exist in the final movie,
  // not the game clock. Each camera segment advances this clock only while it
  // is recording; camera-switch/finalization gaps are excluded because the
  // uploaded segments are concatenated without those gaps.
  const videoTimelineClockRef = useRef(createVideoTimelineClock());
  // Broadcaster-side signaling WebSocket — kept open for the duration of a live session
  const liveWsRef = useRef<WebSocket | null>(null);
  const broadcasterJoinedRef = useRef(false);
  const pendingVideoModeRef = useRef<{
    code: string;
    hasVideo: boolean;
    videoMode: 'webrtc' | 'mjpeg' | 'none';
  } | null>(null);
  // Server-issued broadcaster authorization. It must accompany every
  // join-broadcaster, including later mode updates and reconnects.
  const broadcasterTokenRef = useRef<string | null>(null);
  const pendingClientDiagnosticsRef = useRef<Array<{
    code: string;
    category: string;
    details: Record<string, unknown>;
  }>>([]);
  // WebRTC broadcaster: one RTCPeerConnection per connected viewer (keyed by viewerId)
  const webrtcPeersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  // Per-viewer ICE restart attempt counters — reset when a viewer's connection recovers
  const iceRestartCountRef = useRef<Map<string, number>>(new Map());
  // Per-viewer disconnect-state watchdog timers (preemptive ICE restart after 10 s)
  const disconnectWatchdogRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  // Per-viewer adaptive-bitrate poll intervals — cleared when a peer is torn down
  const bitrateIntervalRef = useRef<Map<string, ReturnType<typeof setInterval>>>(new Map());
  const outboundStartupWatchdogRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  // Viewer IDs for which createPeerForViewer is currently in-flight.
  // Prevents duplicate concurrent peer-creation attempts for the same viewer
  // (e.g. two rapid new-viewer messages after a WS reconnect storm).
  const peerCreationInFlightRef = useRef<Map<string, number>>(new Map());
  // Live camera MediaStream used for WebRTC. In the shared iOS build this is
  // backed by HoopsCamera's existing capture session instead of getUserMedia.
  const webrtcStreamRef = useRef<any>(null);
  const sharedStreamSessionRef = useRef<string | null>(null);
  // Invalidates async native video/audio acquisition when Live stops, the
  // invite changes, or a reconnect starts a new WebSocket session.
  const liveMediaGenerationRef = useRef(0);
  // Every broadcaster WebSocket lifecycle gets a unique generation. Peer
  // creation and ICE callbacks must never publish into a newer session.
  const liveSessionGenerationRef = useRef(0);
  // Optional audio-only stream. Keeping audio acquisition separate means an
  // audio permission/device failure never prevents shared-camera video live.
  const webrtcAudioStreamRef = useRef<any>(null);
  // Viewer IDs that sent new-viewer while a live video stream was in-flight
  // (including the shared native stream after a camera flip). Drained as soon
  // as video is ready; optional audio must not hold this queue.
  const pendingViewerIdsRef = useRef<string[]>([]);
  const liveWsReconnectRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Set to true before an intentional close (stopLiveBroadcast) so ws.onclose
  // does not schedule a reconnect. Reset to false whenever a new connection is
  // opened so unintentional drops still auto-reconnect normally.
  const liveWsIntentionalCloseRef = useRef(false);
  // Tracks whether getUserMedia resolved to a failure before the signaling
  // WebSocket opened. ws.onopen reads this ref so it always sends the
  // authoritative videoMode — not the optimistic permission-based guess.
  // Reset at the top of the WebRTC stream effect whenever isLive/liveCode
  // change so a fresh broadcast starts in the 'pending' (optimistic) state.
  const webrtcCameraFailedRef = useRef(false);
  const mjpegFallbackActiveRef = useRef(false);
  const mjpegFallbackTransitionRef = useRef(false);
  const mjpegFallbackGenerationRef = useRef(0);
  const mjpegFrameSubscriptionRef = useRef<{ remove: () => void } | null>(null);
  const liveVideoTransportErrorRef = useRef<string | null>(null);
  const diagnosticAckResolversRef = useRef<Map<string, () => void>>(new Map());
  // Mirrors the latest team/opponent scores so reconnect callbacks don't
  // depend on derived consts that are declared later in the function body.
  const latestScoresRef = useRef({ teamScore: 0, opponentScore: 0 });

  // Camera / recording state
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const [micPermission, requestMicPermission] = useMicrophonePermissions();
  const cameraRef = useRef<any>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [isVideoPaused, setIsVideoPaused] = useState(false);
  const videoPausedRef = useRef(false);
  const recordingPromiseRef = useRef<Promise<{ uri: string } | undefined> | null>(null);
  const recordingCompletionRef = useRef<{
    resolve: (recording: { uri: string } | undefined) => void;
    reject: (error: unknown) => void;
  } | null>(null);
  // All clip URIs collected so far (one per camera-flip segment + final clip).
  const recordedUrisRef = useRef<string[]>([]);
  const pendingMasterClientIdRef = useRef<string | null>(null);
  const clipWritesRef = useRef<Promise<void>>(Promise.resolve());
  const clipWriteErrorRef = useRef<unknown>(null);
  const seenClipUrisRef = useRef(new Set<string>());
  const failedClipUrisRef = useRef(new Set<string>());
  const recordingSnapshotRef = useRef<import('@/lib/pendingMasterUpload').PendingUpload | null>(null);
  // A lifecycle stop is native-owned. This remains true while the finalized
  // clip is settling, and is cleared only by the matching native resume event.
  const lifecycleInterruptedRef = useRef(false);
  const lifecycleResumeHandledRef = useRef<string | null>(null);
  const lifecycleFinalizedRef = useRef(true);
  const lifecycleResumePendingRef = useRef(false);
  const recordingDesiredRef = useRef(false);
  const unexpectedRecordingResumePendingRef = useRef(false);
  const nativeRecordingActiveRef = useRef(false);
  const pendingClockStartRef = useRef(false);
  const recordingRecoveryWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recordingFailureRecoveryRef = useRef(false);
  const startRecordingRef = useRef<(() => Promise<void>) | null>(null);
  // Saving is terminal for this recording session: a delayed native resume
  // event must never start another segment after End Game was tapped.
  const recordingTerminalIntentRef = useRef(false);
  // Generation counter: incremented on each new startRecording call so the
  // finally block of an older recording doesn't clobber a newer one's state.
  const recordingGenerationRef = useRef(0);
  const recordingStartedRef = useRef(false);
  const recordingStartPendingRef = useRef(false);
  const recordingFinishedForSaveRef = useRef<
    ((details: Record<string, unknown>) => void) | null
  >(null);
  const cameraReadyRef = useRef(false);
  const pendingRecordRef = useRef(false);
  const sharedCameraMode =
    ENABLE_SHARED_CAMERA_MODE &&
    Platform.OS === 'ios' &&
    isHoopsCameraAvailable;
  const courtsideSessionRef = useRef<ReturnType<typeof createCourtsideSession> | null>(null);
  const courtsideStartPendingRef = useRef(false);
  const [recordingElapsedSeconds, setRecordingElapsedSeconds] = useState(0);
  const sessionIsTablet = isTabletDimensions(sw, sh);
  useFocusEffect(useCallback(() => {
    const session = createCourtsideSession(nativeCourtsideDependencies(sharedCameraMode));
    courtsideSessionRef.current = session;
    void session.wake().catch((error) => {
      Alert.alert('Screen awake protection unavailable', 'Keep this screen awake manually until the app is reopened. ' + String(error));
    });
    return () => {
      courtsideSessionRef.current = null;
      session.close();
      void (async () => {
        // Navigation must not unlock the interface under an unfinished movie.
        // Normal Save/Exit already finalized it; this also protects an
        // unexpected navigation away from the scorekeeper.
        try {
          if (dailyLiveRef.current) {
            if (dailyLocalCopyActiveRef.current && recordingStartedRef.current) {
              recordingDesiredRef.current = false;
              recordingTerminalIntentRef.current = true;
              await settleRecordingForSave();
              await clipWritesRef.current;
            }
            await stopLiveBroadcast(liveCodeRef.current ?? '');
          } else if (recordingStartedRef.current) {
            recordingDesiredRef.current = false;
            recordingTerminalIntentRef.current = true;
            await settleRecordingForSave();
            await clipWritesRef.current;
          }
        } finally {
          await session.release(sessionIsTablet);
        }
      })().catch((error) => console.warn('[Courtside] Session cleanup failed:', error));
    };
  }, [sharedCameraMode, sessionIsTablet]));

  async function ensureRecordingOrientation(): Promise<boolean> {
    const session = courtsideSessionRef.current;
    if (!session) return false;
    const orientation = await session.prepare(sessionIsTablet, sw > sh, () => new Promise<boolean>((resolve) => {
      Alert.alert(
        'A wider view of the court',
        'Turn your phone sideways before starting for a wider view. Keep the same orientation while filming.',
        [
          { text: 'Turn sideways first', style: 'cancel', onPress: () => resolve(false) },
          { text: 'Keep portrait', onPress: () => resolve(true) },
        ],
        { cancelable: true, onDismiss: () => resolve(false) },
      );
    }));
    return orientation !== null;
  }
  const [hoopsCameraPermission, setHoopsCameraPermission] = useState<{
    camera: string;
    microphone: string;
  } | null>(null);

  function addRecordedUri(uri: string | undefined) {
    if (!uri) return;
    if (seenClipUrisRef.current.has(uri)) return;
    seenClipUrisRef.current.add(uri);
    const snapshot = recordingSnapshotRef.current;
    if (!snapshot?.clientId) {
      clipWriteErrorRef.current = new Error('Recording game identity is unavailable.');
      return;
    }
    clipWritesRef.current = clipWritesRef.current.then(async () => {
      const durableUri = await preserveFinishedClip(uri, { ...snapshot, savedAt: new Date().toISOString() });
      await appendPendingClip({ ...snapshot, capturing: true }, durableUri);
      failedClipUrisRef.current.delete(uri);
      if (!recordedUrisRef.current.includes(durableUri)) recordedUrisRef.current.push(durableUri);
    }).catch((error) => {
      clipWriteErrorRef.current = error;
      failedClipUrisRef.current.add(uri);
      seenClipUrisRef.current.delete(uri);
      Alert.alert('Recording needs attention', 'Your clip has not been deleted, but its recovery record could not be saved. Keep this screen open and retry End Game.');
    });
  }

  // Camera UI state
  const [cameraFacing, setCameraFacing] = useState<'back' | 'front'>('back');
  const [previewVisible, setPreviewVisible] = useState(true);
  const [micMuted, setMicMuted] = useState(false);
  // ── Camera zoom (pinch-to-zoom) ───────────────────────────────────────────
  // cameraZoom is 0-1 passed to CameraView's zoom prop.
  // pinchBaseZoom is the committed zoom at the START of each pinch gesture.
  const [cameraZoom, setCameraZoom] = useState(0);
  const [zoomBadgeVisible, setZoomBadgeVisible] = useState(false);
  const zoomBadgeOpacity = useRef(new Animated.Value(0)).current;
  const zoomHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pinchBaseZoom = useSharedValue(0);
  const dailyZoomTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDailyZoomRef = useRef(0);

  function showZoomBadge(zoom: number) {
    const nextZoom = clampCameraZoom(zoom);
    setCameraZoom(nextZoom);
    if (dailyLiveRef.current) {
      pendingDailyZoomRef.current = nextZoom;
      if (!dailyZoomTimerRef.current) {
        dailyZoomTimerRef.current = setTimeout(() => {
          dailyZoomTimerRef.current = null;
          void setDailyCameraZoom(pendingDailyZoomRef.current).catch((error) => {
            showCameraNotice(error instanceof Error ? error.message : 'Could not zoom the Live camera.');
          });
        }, 80);
      }
    }
    setZoomBadgeVisible(true);
    zoomBadgeOpacity.stopAnimation();
    Animated.timing(zoomBadgeOpacity, { toValue: 1, duration: 120, useNativeDriver: true }).start();
    if (zoomHideTimer.current) clearTimeout(zoomHideTimer.current);
    zoomHideTimer.current = setTimeout(() => {
      Animated.timing(zoomBadgeOpacity, { toValue: 0, duration: 400, useNativeDriver: true }).start(() => setZoomBadgeVisible(false));
    }, 1400);
  }

  function adjustCameraZoom(delta: number) {
    showZoomBadge(cameraZoom + delta);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }

  const pinchGesture = Gesture.Pinch()
    .onStart(() => {
      pinchBaseZoom.value = cameraZoom;
    })
    .onUpdate((e) => {
      // Keep two-finger adjustments gradual so a small pinch cannot jump from
      // a full-court view to a tight crop while the coach is recording.
      const newZoom = Math.min(
        1,
        Math.max(0, pinchBaseZoom.value + (e.scale - 1) * CAMERA_PINCH_SENSITIVITY),
      );
      runOnJS(showZoomBadge)(newZoom);
    });

  // Live broadcast state
  const [liveCode, setLiveCode] = useState<string | null>(null);
  const liveCodeRef = useRef<string | null>(liveCode);
  liveCodeRef.current = liveCode;
  const [isLive, setIsLive] = useState(false);
  const [liveMediaRecoveryGeneration, setLiveMediaRecoveryGeneration] = useState(0);
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveMode, setLiveMode] = useState<LiveMode>(DEFAULT_LIVE_MODE);
  const liveModeRef = useRef<LiveMode>(DEFAULT_LIVE_MODE);
  liveModeRef.current = liveMode;
  const [showLiveModePicker, setShowLiveModePicker] = useState(false);
  const [dailyLive, setDailyLive] = useState(false);
  const [dailyLocalVideoTrack, setDailyLocalVideoTrack] = useState<any>(null);
  const [dailyLocalCopyActive, setDailyLocalCopyActive] = useState(false);
  const [liveLocalCopyDiagnostic, setLiveLocalCopyDiagnostic] = useState<LiveLocalCopyDiagnostic | null>(null);
  const liveLocalCopyDiagnosticRef = useRef<LiveLocalCopyDiagnostic | null>(null);
  const dailyLiveRef = useRef(false);
  const dailyLocalCopyActiveRef = useRef(false);
  const dailyLocalCopyUsedRef = useRef(false);
  const dailySharedVideoRef = useRef<HoopsCameraLiveVideo | null>(null);
  const dailyCredentialsRef = useRef<DailyRoomCredentials | null>(null);
  const dailyRecordingRef = useRef<DailyRecordingResult | null>(null);
  const dailyRecordingCodeRef = useRef<string | null>(null);
  const youtubeLiveDistributedRef = useRef(false);
  const liveStopPromiseRef = useRef<Promise<void> | null>(null);
  const [dailyProcessing, setDailyProcessing] = useState(false);
  const [showGoLiveSheet, setShowGoLiveSheet] = useState(false);
  const [showWeakConnectionWarning, setShowWeakConnectionWarning] = useState(false);
  const dailyQualityWeakRef = useRef<boolean | null>(null);
  const weakConnectionStateRef = useRef(initialWeakConnectionState());
  const [isSharingLiveLink, setIsSharingLiveLink] = useState(false);
  const isSharingLiveLinkRef = useRef(false);
  const [cameraRecoveryBlocked, setCameraRecoveryBlocked] = useState(false);
  const [cameraNotice, setCameraNotice] = useState<string | null>(null);
  const cameraNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sharePresentationAnchorRef = useRef<View>(null);
  const pendingShareRef = useRef<{ code: string; anchor?: number } | null>(null);

  function persistLiveLocalCopyDiagnostic(next: LiveLocalCopyDiagnostic | null) {
    liveLocalCopyDiagnosticRef.current = next;
    setLiveLocalCopyDiagnostic(next);
    if (next) {
      void saveLiveLocalCopyDiagnostic(next).catch((error) => {
        console.warn('[LiveLocalCopyDiagnostic] Could not save diagnostic snapshot:', error instanceof Error ? error.message : String(error));
      });
    }
  }

  function updateLiveLocalCopyDiagnostic(patch: Partial<LiveLocalCopyDiagnostic>) {
    const current = liveLocalCopyDiagnosticRef.current;
    if (!current) return;
    persistLiveLocalCopyDiagnostic({ ...current, ...patch, updatedAt: Date.now() });
  }

  function applyLiveCameraDiagnosticEvent(event: { kind: 'state'; state: string; reason?: string } | { kind: 'error'; reason?: string; recoverable: boolean }) {
    const next = applyCameraLifecycleDiagnosticEvent(liveLocalCopyDiagnosticRef.current, event);
    if (next && next !== liveLocalCopyDiagnosticRef.current) persistLiveLocalCopyDiagnostic(next);
  }

  function beginLiveLocalCopyDiagnostic(
    code: string,
    cameraInput: 'shared-camera-track' | 'daily-camera',
    localCopyStatus: 'not-requested' | 'starting' | 'recording' | 'paused' | 'failed' | 'stopped',
    fallbackReason?: string,
  ) {
    persistLiveLocalCopyDiagnostic(createLiveLocalCopyDiagnostic({
      sessionCode: code,
      cameraInput,
      localCopyStatus,
      ...(fallbackReason ? { fallbackReason: fallbackReason.slice(0, 180) } : {}),
    }));
  }
  // A timed-out POST may still have committed server-side. Reuse this ID on
  // retries so the server returns that same session instead of creating a
  // second invite link.
  useEffect(() => {
    if (!dailyLive || !dailyLocalCopyActive || !showLiveCopyDiagnostic) return;
    let active = true;
    const sample = async () => {
      const diagnostics = await getHoopsCameraRecordingDiagnosticsAsync();
      if (!active || !diagnostics.supported) return;
      const current = liveLocalCopyDiagnosticRef.current;
      if (!current || current.cameraInput !== 'shared-camera-track') return;
      const localCopyStatus = diagnostics.isRecording
        ? 'recording'
        : current.localCopyStatus === 'recording'
          ? 'paused'
          : current.localCopyStatus;
      updateLiveLocalCopyDiagnostic({
        localCopyRecording: diagnostics.isRecording,
        localCopyStatus,
        bitrateEstimateBitsPerSecond: diagnostics.bitrateBitsPerSecond,
      });
    };
    void sample();
    // Camera session changes are counted from native state events, not polling.
    const timer = setInterval(() => void sample(), 15_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [dailyLive, dailyLocalCopyActive, showLiveCopyDiagnostic]);
  const liveStartRequestIdRef = useRef<string | null>(null);
  // Pulsing animation for the LIVE badge
  const livePulse = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    let active = true;
    void loadLiveModePreference().then((stored) => {
      if (!active) return;
      liveModeRef.current = stored;
      setLiveMode(stored);
    });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!dailyLive) {
      weakConnectionStateRef.current = initialWeakConnectionState();
      dailyQualityWeakRef.current = null;
      setShowWeakConnectionWarning(false);
      return;
    }
    const timer = setInterval(() => {
      const weak = dailyQualityWeakRef.current;
      if (weak === null) return;
      weakConnectionStateRef.current = observeWeakConnection(
        weakConnectionStateRef.current,
        weak,
      );
      setShowWeakConnectionWarning(weakConnectionStateRef.current.visible);
    }, 5_000);
    return () => clearInterval(timer);
  }, [dailyLive]);
  useEffect(() => {
    if (!isLive) { livePulse.setValue(1); return; }
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(livePulse, { toValue: 0.25, duration: 700, useNativeDriver: true }),
        Animated.timing(livePulse, { toValue: 1,    duration: 700, useNativeDriver: true }),
      ]),
    );
    anim.start();
    return () => anim.stop();
  }, [isLive]);
  useEffect(() => () => {
    if (cameraNoticeTimerRef.current) clearTimeout(cameraNoticeTimerRef.current);
  }, []);

  // ─── Live broadcast helpers ────────────────────────────────────────────────
  function watchUrl(code: string): string {
    const publicOrigin = API_BASE || (
      process.env.EXPO_PUBLIC_DOMAIN ? `https://${process.env.EXPO_PUBLIC_DOMAIN}` : ''
    );
    return publicOrigin ? `${publicOrigin}/watch/${encodeURIComponent(code)}` : '';
  }

  function showCameraNotice(message: string) {
    setCameraNotice(message);
    if (cameraNoticeTimerRef.current) clearTimeout(cameraNoticeTimerRef.current);
    cameraNoticeTimerRef.current = setTimeout(() => {
      setCameraNotice(null);
      cameraNoticeTimerRef.current = null;
    }, 3200);
  }

  async function chooseLiveMode(mode: LiveMode) {
    liveModeRef.current = mode;
    setLiveMode(mode);
    setShowLiveModePicker(false);
    try {
      await saveLiveModePreference(mode);
    } catch (error) {
      console.warn('[Live] Could not save the mode preference:', error);
    }
    void startLiveBroadcast(mode);
  }

  function receiveDailyNetworkQuality(quality: unknown) {
    const weak = isDailyQualityWeak(quality);
    if (weak !== null) dailyQualityWeakRef.current = weak;
  }

  async function releaseDailySharedVideo(): Promise<void> {
    if (!dailySharedVideoRef.current) return;
    dailySharedVideoRef.current = null;
    await releaseHoopsCameraLiveVideoAsync().catch((error) => {
      console.warn('[Daily] Could not release the shared camera track:', error);
    });
  }

  async function waitForLocalCopyStart(timeoutMs = 5_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (nativeRecordingActiveRef.current) return true;
      if (
        !recordingStartPendingRef.current &&
        !recordingStartedRef.current &&
        recordingPromiseRef.current === null
      ) return false;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return nativeRecordingActiveRef.current;
  }

  async function activateLiveBroadcast(code: string, daily?: DailyRoomCredentials) {
    if (isLive) return;
    if (recordingStartedRef.current || isRecording) {
      setShowGoLiveSheet(false);
      showCameraNotice('Recording protected — start Live before recording.');
      return;
    }
    if (liveModeRef.current === 'live_video' && !daily) {
      Alert.alert('Live unavailable', 'The server did not return a Daily video room. Please update the app and try again.');
      return;
    }
    try {
      // Prepare the same court orientation for local or cloud video.
      if (!(await ensureRecordingOrientation())) {
        await stopLiveBroadcast(code);
        return;
      }
      if (liveModeRef.current === 'live_video') {
        weakConnectionStateRef.current = initialWeakConnectionState();
        dailyQualityWeakRef.current = null;
        setShowWeakConnectionWarning(false);
        let sharedVideo: HoopsCameraLiveVideo | null = null;
        let fallbackReason: string | undefined;
        beginLiveLocalCopyDiagnostic(
          code,
          'daily-camera',
          recordVideo ? 'starting' : 'not-requested',
        );
        if (recordVideo && sharedCameraMode && isDailyLocalCopySupported()) {
          try {
            sharedVideo = await createHoopsCameraLiveVideoAsync();
            await waitForHoopsCameraLiveVideoFramesAsync();
          } catch (error) {
            console.warn('[Daily] Shared camera input unavailable; using Daily camera capture:', error);
            fallbackReason = error instanceof Error ? error.message : String(error);
            await releaseHoopsCameraLiveVideoAsync().catch(() => undefined);
            sharedVideo = null;
          }
        } else if (recordVideo) {
          fallbackReason = !sharedCameraMode
            ? 'shared camera mode unavailable'
            : 'native local-copy capability missing';
        }
        try {
          await startDailyBroadcast(
            daily!,
            setDailyLocalVideoTrack,
            cameraFacing,
            receiveDailyNetworkQuality,
            sharedVideo?.track,
          );
        } catch (error) {
          if (!sharedVideo) throw error;
          // Keep Live available if this Daily native runtime rejects an
          // externally-owned track. The old Daily camera path remains intact.
          console.warn('[Daily] Shared camera track was rejected; retrying with Daily capture:', error);
          fallbackReason = error instanceof Error ? error.message : String(error);
          await releaseHoopsCameraLiveVideoAsync().catch(() => undefined);
          sharedVideo = null;
          await startDailyBroadcast(
            daily!,
            setDailyLocalVideoTrack,
            cameraFacing,
            receiveDailyNetworkQuality,
          );
        }
        dailySharedVideoRef.current = sharedVideo;
        dailyLocalCopyActiveRef.current = !!sharedVideo;
        dailyLocalCopyUsedRef.current = false;
        setDailyLocalCopyActive(!!sharedVideo);
        updateLiveLocalCopyDiagnostic({
          cameraInput: sharedVideo ? 'shared-camera-track' : 'daily-camera',
          localCopyStatus: sharedVideo && recordVideo
            ? 'starting'
            : recordVideo
              ? 'failed'
              : 'not-requested',
          localCopyRecording: false,
          ...(fallbackReason ? { fallbackReason: fallbackReason.slice(0, 180) } : {}),
        });
        dailyLiveRef.current = true;
        if (sharedVideo && recordVideo) {
          // Start the local movie while HoopsCameraView is still mounted.
          // Daily and AVFoundation then consume the same native capture session.
          void startRecordingRef.current?.();
          if (await waitForLocalCopyStart()) {
            dailyLocalCopyUsedRef.current = true;
            updateLiveLocalCopyDiagnostic({
              localCopyStatus: 'recording',
              localCopyRecording: true,
              fallbackReason: undefined,
            });
          } else {
            console.warn('[Daily] Local full-quality recording did not start; the Daily cloud copy remains active.');
            dailyLocalCopyActiveRef.current = false;
            setDailyLocalCopyActive(false);
            updateLiveLocalCopyDiagnostic({
              localCopyStatus: 'failed',
              localCopyRecording: false,
              fallbackReason: 'local full-quality recording did not start',
            });
          }
        }
        setDailyLive(true);
        await setDailyCameraZoom(cameraZoom).catch((error) => {
          showCameraNotice(error instanceof Error ? error.message : 'Could not restore the camera zoom.');
        });

        // The coach's Daily stream and cloud recording do not require YouTube.
        // A connected channel gets an additional relay for the owner's review
        // workflow; no connection (or a relay failure) never ends the game.
        if (daily!.youtubeRelayAvailable) {
          const relay = await startOptionalYoutubeRelay(API_BASE, code, getToken);
          youtubeLiveDistributedRef.current = relay.distributed;
          if (relay.warning) {
            Alert.alert('YouTube relay unavailable', `${relay.warning} StecStats Live and cloud recording will continue.`);
          }
        }
      } else {
        dailyLiveRef.current = false;
        setDailyLive(false);
        dailyCredentialsRef.current = null;
      }
      // The StecStats watch link remains the only link shared with viewers.
      // YouTube videoId/watchUrl are intentionally not exposed here.
    } catch (error: any) {
      // Roll back both Daily and the server-side live session. This also keeps
      // the normal /live/:code/stop cleanup path authoritative.
      await stopLiveBroadcast(code).catch(() => {});
      youtubeLiveDistributedRef.current = false;
      dailyLiveRef.current = false;
      setDailyLive(false);
      dailyLocalCopyActiveRef.current = false;
      dailyLocalCopyUsedRef.current = false;
      setDailyLocalCopyActive(false);
      updateLiveLocalCopyDiagnostic({
        liveActive: false,
        localCopyRecording: false,
        localCopyStatus: 'failed',
        fallbackReason: error instanceof Error ? error.message.slice(0, 180) : 'Live video could not start',
      });
      await releaseDailySharedVideo();
      dailyRecordingRef.current = null;
      dailyRecordingCodeRef.current = null;
      setDailyProcessing(false);
      Alert.alert('Live video unavailable', error?.message ?? 'Could not open the Daily camera.');
      return;
    }
    setIsLive(true);
    // Score-only keeps the phone recorder as camera owner. The WebRTC effect
    // must never open another capture session for the same camera.
    webrtcCameraFailedRef.current =
      liveModeRef.current === 'score_only' || (recordVideo && !sharedCameraMode);
    connectBroadcasterWs(code, teamScore, opponentScore);
    if (liveModeRef.current === 'score_only' && recordVideo) {
      if (cameraReadyRef.current) {
        void startRecordingRef.current?.();
      } else {
        pendingRecordRef.current = true;
      }
    }
  }

  function shareLiveLink(code: string) {
    const url = watchUrl(code);
    if (!url) {
      Alert.alert('Share Link Unavailable', 'The public app address is missing. Close and reopen StecStats, then try Go Live again.');
      return;
    }
    if (recordingStartedRef.current || isRecording) {
      Alert.alert(
        'Keep recording open',
        'Opening Messages backgrounds StecStats, and iPadOS pauses the active camera. Share the live link before you start the game clock. The watch address is shown below so another device can also enter it manually.',
      );
      return;
    }
    // The invite exists, but the live socket and WebRTC stack are not started
    // yet. Legacy CameraView pauses while Messages is open. The shared native
    // session stays active and lets iOS handle its interruption in place.
    // Dismiss the React Native Modal first; iPadOS presents Share.share from
    // Modal.onDismiss rather than racing another native presentation against
    // the modal animation.
    const anchor = findNodeHandle(sharePresentationAnchorRef.current) ?? undefined;
    pendingShareRef.current = { code, anchor };
    // The previous preview readiness is no longer valid once CameraView is
    // deactivated for Messages. Recording must wait for a fresh ready callback.
    cameraReadyRef.current = false;
    isSharingLiveLinkRef.current = true;
    setIsSharingLiveLink(true);
    setShowGoLiveSheet(false);
    if (Platform.OS !== 'ios') {
      // Modal.onDismiss is iOS-only. Android's share dialog is not a popover,
      // so schedule it after the modal state update instead.
      setTimeout(() => { void sharePendingLiveLink(); }, 0);
    }
  }

  async function sharePendingLiveLink() {
    const pending = pendingShareRef.current;
    if (!pending) return;
    pendingShareRef.current = null;
    const url = watchUrl(pending.code);
    const anchor = pending.anchor;
    let didShare = false;
    let recoveryFailed = false;
    const withTimeout = async <T,>(operation: Promise<T>, timeoutMs: number, message: string): Promise<T> =>
      Promise.race([
        operation,
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error(message)), timeoutMs);
        }),
      ]);
    try {
      if (sharedCameraMode) {
        // Resolves only after stopRunning() completes on the native camera
        // queue. Do not present Messages while capture is still active.
        await withTimeout(
          suspendHoopsCameraForSharingAsync(),
          4_000,
          'The iPad camera did not stop safely before sharing.',
        );
      }
      const result = await Share.share(linkShareContent(url, `Watch ${teamName} live:`, `${teamName} live game`), Platform.OS === 'ios' && anchor ? {
        anchor,
      } : undefined);
      if (result.action === Share.sharedAction) {
        didShare = true;
      }
    } catch (err: any) {
      Alert.alert('Could not open sharing', err?.message ?? 'The iPad share sheet could not be opened. Please try again.');
    } finally {
      try {
        if (sharedCameraMode) {
          // Resolves only after startRunning() succeeds. Live and recording
          // remain unavailable until this native acknowledgement.
          await withTimeout(
            resumeHoopsCameraAfterSharingAsync(),
            8_000,
            'The iPad camera did not restart after Messages.',
          );
        }
        if (didShare) {
          setCameraRecoveryBlocked(false);
          void activateLiveBroadcast(pending.code, dailyCredentialsRef.current ?? undefined);
        }
      } catch (error: any) {
        didShare = false;
        recoveryFailed = true;
        setCameraRecoveryBlocked(true);
        Alert.alert(
          'Camera did not recover',
          error?.message ?? 'The iPad camera did not restart after Messages. Close and reopen StecStats before recording this game.',
        );
      }
      isSharingLiveLinkRef.current = false;
      setIsSharingLiveLink(false);
      // Cancel and presentation errors leave the invite available so the
      // coach can retry without creating a second live session.
      if (!didShare && !recoveryFailed) setShowGoLiveSheet(true);
    }
  }

  async function startLiveBroadcast(mode: LiveMode = liveModeRef.current) {
    if (liveLoading || isLive) return;
    liveModeRef.current = mode;
    setLiveMode(mode);
    // A fresh invite is a new authorization lifecycle. Reconnects within the
    // same lifecycle retain the token returned below.
    broadcasterTokenRef.current = null;
    if (recordingStartedRef.current || isRecording) {
      // Starting WebRTC audio or presenting native UI after AVCaptureMovieFileOutput
      // has begun can interrupt iPad recording and silently finalize a short,
      // playable prefix. Live and recording may run together, but Live must own
      // the camera/audio session first.
      showCameraNotice('Recording protected — start Live before recording.');
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
      return;
    }

    // Android 12+ (API 31+) requires BLUETOOTH_CONNECT at runtime for WebRTC
    // to route audio through a connected Bluetooth headset. Request it before
    // opening the broadcast. On denial the broadcast still starts but audio
    // falls back to the device speaker.
    if (mode === 'live_video' && Platform.OS === 'android' && (Platform.Version as number) >= 31) {
      try {
        const btResult = await PermissionsAndroid.request(
          PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
          {
            title: 'Bluetooth Headset',
            message:
              'Allow Hoops Stats to use your Bluetooth headset for broadcast audio.',
            buttonPositive: 'Allow',
            buttonNegative: 'Deny',
          },
        );
        if (btResult !== PermissionsAndroid.RESULTS.GRANTED) {
          ToastAndroid.show(
            'Bluetooth permission denied — broadcast audio will use the speaker.',
            ToastAndroid.LONG,
          );
        }
      } catch {
        // Permission API unavailable on this device — proceed without headset routing
      }
    }

    setLiveLoading(true);
    try {
      const requestId = liveStartRequestIdRef.current ?? generateClientId();
      liveStartRequestIdRef.current = requestId;
      const res = await startLiveSession({
        apiBase: API_BASE,
        opponent: opponent as string,
        teamName: teamName as string,
        requestId,
        getToken,
        ...(mode === 'score_only' ? { videoMode: 'webrtc' as const } : {}),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        if ((body as any)?.code === 'UPGRADE_REQUIRED') {
          Alert.alert('Pro Feature', 'Live streaming requires a Pro subscription.');
        } else {
          Alert.alert('Go Live failed', (body as any)?.error ?? `Server error (${res.status})`);
        }
        return;
      }
      const payload = await res.json();
      const { code } = payload;
      broadcasterTokenRef.current = payload.broadcasterToken ?? null;
      const daily: DailyRoomCredentials | undefined =
        payload.daily ?? (payload.roomUrl && payload.token
          ? { url: payload.roomUrl, token: payload.token, roomName: payload.roomName, youtubeRelayAvailable: payload.youtubeRelayAvailable === true }
          : payload.dailyUrl && payload.dailyToken
          ? { url: payload.dailyUrl, token: payload.dailyToken, roomName: payload.dailyRoomName, youtubeRelayAvailable: payload.youtubeRelayAvailable === true }
          : undefined);
      dailyCredentialsRef.current = daily ?? null;
      setLiveCode(code);
      liveStartRequestIdRef.current = null;
      setShowGoLiveSheet(true);
      // Do not connect the broadcaster yet. The coach can open Messages and
      // send the invite while the camera and live socket are both inactive.
      // Broadcasting begins after Share reports success or the coach taps
      // "Start Live Now" after returning to StecStats.
    } catch (err: any) {
      Alert.alert('Go Live failed', err?.message ?? 'Could not start broadcast');
    } finally {
      setLiveLoading(false);
    }
  }

  // ─── WebRTC broadcaster helpers ─────────────────────────────────────────────
  // Tear down a single viewer's peer and all associated timers/counters.
  // Safe to call even if the viewer was never fully set up.
  function teardownPeerForViewer(viewerId: string) {
    const interval = bitrateIntervalRef.current.get(viewerId);
    if (interval) { clearInterval(interval); bitrateIntervalRef.current.delete(viewerId); }
    const watchdog = disconnectWatchdogRef.current.get(viewerId);
    if (watchdog) { clearTimeout(watchdog); disconnectWatchdogRef.current.delete(viewerId); }
    const outboundWatchdog = outboundStartupWatchdogRef.current.get(viewerId);
    if (outboundWatchdog) {
      clearTimeout(outboundWatchdog);
      outboundStartupWatchdogRef.current.delete(viewerId);
    }
    iceRestartCountRef.current.delete(viewerId);
    const pc = webrtcPeersRef.current.get(viewerId);
    if (pc) { closePeerConnectionIfOpen(pc); webrtcPeersRef.current.delete(viewerId); }
  }

  function closeAllWebRtcPeers() {
    for (const timer of disconnectWatchdogRef.current.values()) {
      clearTimeout(timer);
    }
    disconnectWatchdogRef.current.clear();
    for (const timer of outboundStartupWatchdogRef.current.values()) {
      clearTimeout(timer);
    }
    outboundStartupWatchdogRef.current.clear();
    for (const interval of bitrateIntervalRef.current.values()) {
      clearInterval(interval);
    }
    bitrateIntervalRef.current.clear();
    iceRestartCountRef.current.clear();
    // Clear in-flight creation guards so a fresh broadcast doesn't block on
    // stale viewer IDs from the previous session.
    peerCreationInFlightRef.current.clear();
    for (const pc of webrtcPeersRef.current.values()) {
      closePeerConnectionIfOpen(pc);
    }
    webrtcPeersRef.current.clear();
  }

  function stopWebRtcStream() {
    const videoStream = webrtcStreamRef.current;
    const audioStream = webrtcAudioStreamRef.current;
    webrtcStreamRef.current = null;
    webrtcAudioStreamRef.current = null;
    sharedStreamSessionRef.current = null;

    if (sharedCameraMode && videoStream) {
      // The shared video track is owned by HoopsCamera's AVFoundation
      // session. Stopping that WebRTC track would also stop local preview and
      // recording, so release it through the native facade instead.
      void releaseHoopsCameraLiveVideoAsync().catch(() => undefined);
    } else {
      stopLiveMediaTracks(videoStream);
    }
    stopLiveMediaTracks(audioStream);
  }

  function stopMjpegFallback(): Promise<void> {
    mjpegFallbackGenerationRef.current += 1;
    mjpegFallbackActiveRef.current = false;
    mjpegFallbackTransitionRef.current = false;
    mjpegFrameSubscriptionRef.current?.remove();
    mjpegFrameSubscriptionRef.current = null;
    return stopHoopsCameraMjpegAsync().catch(() => undefined);
  }

  async function startMjpegWithTimeout(): Promise<void> {
    let timeout: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        startHoopsCameraMjpegAsync(),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('HoopsCamera MJPEG start timed out.')),
            3_000,
          );
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  async function startMjpegFallback(code: string, reason: string) {
    if (
      !sharedCameraMode ||
      recordingTerminalIntentRef.current ||
      mjpegFallbackActiveRef.current ||
      mjpegFallbackTransitionRef.current ||
      liveCodeRef.current !== code
    ) return;
    if (!isHoopsCameraMjpegAvailable()) {
      webrtcCameraFailedRef.current = true;
      liveVideoTransportErrorRef.current = 'HoopsCamera MJPEG is unavailable in this build.';
      broadcastVideoModeWhenJoined(code, false, 'none');
      return;
    }
    const fallbackGeneration = ++mjpegFallbackGenerationRef.current;
    mjpegFallbackTransitionRef.current = true;
    try {
      let resolveFirstFrame!: () => void;
      const firstFrame = new Promise<void>((resolve) => {
        resolveFirstFrame = resolve;
      });
      mjpegFrameSubscriptionRef.current?.remove();
      mjpegFrameSubscriptionRef.current = addHoopsCameraListener('onMjpegFrame', (event) => {
        resolveFirstFrame();
        const ws = liveWsRef.current;
        if (
          !mjpegFallbackActiveRef.current ||
          liveCodeRef.current !== code ||
          !ws ||
          ws.readyState !== WebSocket.OPEN ||
          (ws.bufferedAmount ?? 0) > 512 * 1024
        ) return;
        ws.send(JSON.stringify({ type: 'video-frame', code, frame: event.base64 }));
      });
      await startMjpegWithTimeout();
      let firstFrameTimeout: ReturnType<typeof setTimeout> | null = null;
      try {
        await Promise.race([
          firstFrame,
          new Promise<never>((_, reject) => {
            firstFrameTimeout = setTimeout(
              () => reject(new Error('HoopsCamera MJPEG did not produce a camera frame.')),
              3_000,
            );
          }),
        ]);
      } finally {
        if (firstFrameTimeout) clearTimeout(firstFrameTimeout);
      }
      // An older native start may settle after a newer fallback already owns
      // the listener. Never let that stale continuation tear down the owner.
      if (fallbackGeneration !== mjpegFallbackGenerationRef.current) return;
      if (liveCodeRef.current !== code) {
        stopMjpegFallback();
        return;
      }
      mjpegFallbackActiveRef.current = true;
      webrtcCameraFailedRef.current = false;
      liveVideoTransportErrorRef.current = null;
      closeAllWebRtcPeers();
      stopWebRtcStream();
      broadcastClientDiagnostic('live-video-mjpeg-fallback', { reason });
      broadcastVideoModeWhenJoined(code, true, 'mjpeg');
    } catch (error) {
      if (fallbackGeneration !== mjpegFallbackGenerationRef.current) return;
      await stopMjpegFallback();
      webrtcCameraFailedRef.current = true;
      const message = error instanceof Error ? error.message : String(error);
      liveVideoTransportErrorRef.current = message;
      broadcastClientDiagnostic('live-video-mjpeg-failed', {
        reason,
        message,
      });
      // A JS timeout cannot cancel work already queued in a native module.
      // Never stack retries on the AVFoundation path. The next authoritative
      // camera-ready/recording event may make one fresh attachment attempt.
      broadcastVideoModeWhenJoined(code, false, 'none');
    } finally {
      if (fallbackGeneration === mjpegFallbackGenerationRef.current) {
        mjpegFallbackTransitionRef.current = false;
      }
    }
  }

  async function createPeerForViewer(
    viewerId: string,
    code: string,
    sessionGeneration = liveSessionGenerationRef.current,
  ) {
    if (!RTCPeerConnection) return; // native module not available (Expo Go)
    const isCurrentSession = () =>
      liveSessionGenerationRef.current === sessionGeneration;
    // Guard against concurrent duplicate calls for the same viewer (e.g. two
    // rapid new-viewer messages arriving during a WS reconnect storm).  If a
    // creation is already in-flight for this viewer, the second call would
    // tear down the peer the first is building, leaving both in a broken state.
    if (peerCreationInFlightRef.current.has(viewerId) &&
        peerCreationInFlightRef.current.get(viewerId) === sessionGeneration) {
      console.log(`[WebRTC] createPeerForViewer: already in-flight for ${viewerId} — skipping`);
      return;
    }
    peerCreationInFlightRef.current.set(viewerId, sessionGeneration);
    try {
    // Close and fully clean up any prior peer for this viewer before replacing it.
    // Without this, the old peer's callbacks keep firing and can send conflicting
    // ICE-restart offers or peer-connection-failed after the viewer has reconnected.
    teardownPeerForViewer(viewerId);
    const iceServers = await fetchIceServers(API_BASE);
    if (!isCurrentSession() || !webrtcStreamRef.current) return;
    const pc = new RTCPeerConnection({ iceServers });
    if (!isCurrentSession()) {
      closePeerConnectionIfOpen(pc);
      return;
    }
    webrtcPeersRef.current.set(viewerId, pc);

    // Add the shared/native video tracks and optional audio tracks to each
    // viewer. Audio is intentionally a separate getUserMedia call so it
    // cannot open a second camera capturer or take down shared video.
    for (const source of [webrtcStreamRef.current, webrtcAudioStreamRef.current]) {
      if (source) {
        for (const track of source.getTracks()) {
          pc.addTrack(track, source);
        }
      }
    }

    // Relay locally gathered ICE candidates to this viewer
    pc.onicecandidate = (event: any) => {
      if (event.candidate) {
        if (!isCurrentSession() || webrtcPeersRef.current.get(viewerId) !== pc) return;
        broadcastWsSend({
          type: 'ice-candidate',
          code,
          targetId: viewerId,
          candidate: event.candidate.toJSON?.() ?? event.candidate,
        });
      }
    };

    // Helper: attempt an ICE restart for this viewer, capped at 3 tries.
    // Prevents duplicate in-flight restarts via an async flag.
    let iceRestartPending = false;
    async function attemptIceRestart() {
      if (!isCurrentSession() || webrtcPeersRef.current.get(viewerId) !== pc) return;
      if (iceRestartPending) return;
      const attempts = (iceRestartCountRef.current.get(viewerId) ?? 0) + 1;
      if (attempts > 3) {
        console.warn(`[WebRTC] ICE restart cap reached for viewer ${viewerId} — sending peer-connection-failed`);
        broadcastWsSend({ type: 'peer-connection-failed', code, targetId: viewerId });
        webrtcPeersRef.current.delete(viewerId);
        // Clean up the adaptive-bitrate interval and disconnect watchdog for
        // this viewer so they don't keep firing after the peer is gone.
        const interval = bitrateIntervalRef.current.get(viewerId);
        if (interval) { clearInterval(interval); bitrateIntervalRef.current.delete(viewerId); }
        const watchdog = disconnectWatchdogRef.current.get(viewerId);
        if (watchdog) { clearTimeout(watchdog); disconnectWatchdogRef.current.delete(viewerId); }
        iceRestartCountRef.current.delete(viewerId);
        closePeerConnectionIfOpen(pc);
        return;
      }
      iceRestartCountRef.current.set(viewerId, attempts);
      iceRestartPending = true;
      try {
        const offer = await pc.createOffer({ iceRestart: true } as any);
        if (!isCurrentSession() || webrtcPeersRef.current.get(viewerId) !== pc) return;
        await pc.setLocalDescription(offer as any);
        if (!isCurrentSession() || webrtcPeersRef.current.get(viewerId) !== pc) return;
        broadcastWsSend({ type: 'offer', code, targetId: viewerId, sdp: (offer as any).sdp, renegotiate: true });
        console.log(`[WebRTC] ICE restart offer sent (attempt ${attempts}) for viewer ${viewerId}`);
      } catch (err) {
        console.warn(`[WebRTC] ICE restart failed for viewer ${viewerId}:`, err);
      } finally {
        iceRestartPending = false;
      }
    }

    (pc as any).onconnectionstatechange = () => {
      // Guard: ignore callbacks from a stale peer that has already been replaced
      // or torn down (e.g. after a viewer reconnect issued a fresh offer).
      if (webrtcPeersRef.current.get(viewerId) !== pc) return;
      if (!isCurrentSession()) return;
      const state = (pc as any).connectionState;
      if (state === 'failed') {
        // Cancel any pending disconnect watchdog — connection already hard-failed.
        const existing = disconnectWatchdogRef.current.get(viewerId);
        if (existing) { clearTimeout(existing); disconnectWatchdogRef.current.delete(viewerId); }
        attemptIceRestart();
      } else if (state === 'disconnected') {
        // Arm a 10 s watchdog: if the connection doesn't self-heal, fire a
        // preemptive ICE restart before it reaches 'failed'.
        if (!disconnectWatchdogRef.current.has(viewerId)) {
          const timer = setTimeout(() => {
            disconnectWatchdogRef.current.delete(viewerId);
            if ((pc as any).connectionState === 'disconnected') {
              console.log(`[WebRTC] Disconnect watchdog fired for viewer ${viewerId} — preemptive ICE restart`);
              attemptIceRestart();
            }
          }, 10_000);
          disconnectWatchdogRef.current.set(viewerId, timer);
        }
      } else if (state === 'connected') {
        // Connection recovered — cancel watchdog and reset the restart counter.
        const existing = disconnectWatchdogRef.current.get(viewerId);
        if (existing) { clearTimeout(existing); disconnectWatchdogRef.current.delete(viewerId); }
        iceRestartCountRef.current.delete(viewerId);
      }
    };

    // ── Adaptive bitrate ──────────────────────────────────────────────────────
    // Poll getStats() every 5 s and step maxBitrate through a 3-rung quality
    // ladder based on remote RTT and packet-loss fraction.
    // Hysteresis: 2 consecutive bad polls → step down; 4 clean polls → step up.
    // State machine logic lives in lib/adaptiveBitrate.ts (unit-tested there).
    let abrState = initialBitrateState();
    let consecutiveZeroOutboundPolls = 0;
    let outboundSuccessReported = false;

    const bitrateInterval = setInterval(async () => {
      if (!isCurrentSession() || webrtcPeersRef.current.get(viewerId) !== pc) return;
      if ((pc as any).connectionState !== 'connected') return;
      try {
        const stats: RTCStatsReport = await pc.getStats();
        let rtt = 0;
        let fractionLost = 0;
        let outboundFramesEncoded = 0;
        let outboundBytesSent = 0;
        let sawOutboundVideo = false;
        stats.forEach((report: any) => {
          if (report.type === 'remote-inbound-rtp' && report.kind === 'video') {
            if (typeof report.roundTripTime === 'number') rtt = report.roundTripTime;
            if (typeof report.fractionLost === 'number') fractionLost = report.fractionLost;
          }
          if (report.type === 'outbound-rtp' && report.kind === 'video' && !report.isRemote) {
            sawOutboundVideo = true;
            if (typeof report.framesEncoded === 'number') outboundFramesEncoded += report.framesEncoded;
            if (typeof report.bytesSent === 'number') outboundBytesSent += report.bytesSent;
          }
        });

        if (sawOutboundVideo && outboundFramesEncoded === 0 && outboundBytesSent === 0) {
          consecutiveZeroOutboundPolls += 1;
          if (consecutiveZeroOutboundPolls >= 2) {
            void startMjpegFallback(code, 'outbound-rtp-zero');
            return;
          }
        } else if (sawOutboundVideo) {
          consecutiveZeroOutboundPolls = 0;
          if (!outboundSuccessReported) {
            outboundSuccessReported = true;
            broadcastClientDiagnostic('live-video-outbound-ready', {
              viewerId,
              framesEncoded: outboundFramesEncoded,
              bytesSent: outboundBytesSent,
            });
          }
        }

        const { state: nextState, rungChanged } = nextBitrateState(abrState, { rtt, fractionLost });
        abrState = nextState;

        if (rungChanged) {
          const sender = pc.getSenders().find((s: any) => s.track?.kind === 'video');
          if (sender) {
            const params = sender.getParameters();
            if (params.encodings && params.encodings.length > 0) {
              params.encodings[0].maxBitrate = BITRATE_LADDER[abrState.rung];
              await sender.setParameters(params);
              console.log(`[WebRTC] Bitrate → rung ${abrState.rung} (${BITRATE_LADDER[abrState.rung]} bps) for viewer ${viewerId}`);
            }
          }
        }
      } catch {
        // getStats() or setParameters() can throw if the connection is being torn down — ignore
      }
    }, 5_000);
    bitrateIntervalRef.current.set(viewerId, bitrateInterval);

    // Create the initial offer and send it to the viewer
    const offer = await pc.createOffer({} as any);
    if (!isCurrentSession() || !webrtcStreamRef.current ||
        webrtcPeersRef.current.get(viewerId) !== pc) {
      if (webrtcPeersRef.current.get(viewerId) === pc) teardownPeerForViewer(viewerId);
      else closePeerConnectionIfOpen(pc);
      return;
    }
    await pc.setLocalDescription(offer as any);
    if (!isCurrentSession() || !webrtcStreamRef.current ||
        webrtcPeersRef.current.get(viewerId) !== pc) {
      if (webrtcPeersRef.current.get(viewerId) === pc) teardownPeerForViewer(viewerId);
      else closePeerConnectionIfOpen(pc);
      return;
    }
    broadcastWsSend({ type: 'offer', code, targetId: viewerId, sdp: (offer as any).sdp });
    const outboundWatchdog = setTimeout(() => {
      outboundStartupWatchdogRef.current.delete(viewerId);
      if (
        isCurrentSession() &&
        webrtcPeersRef.current.get(viewerId) === pc &&
        (pc as any).connectionState !== 'connected'
      ) {
        void startMjpegFallback(code, 'peer-not-connected');
      }
    }, 15_000);
    outboundStartupWatchdogRef.current.set(viewerId, outboundWatchdog);
    } finally {
      // Always remove the in-flight guard so a future new-viewer for this
      // viewer can create a fresh peer (e.g. after the viewer rejoins).
      if (peerCreationInFlightRef.current.get(viewerId) === sessionGeneration) {
        peerCreationInFlightRef.current.delete(viewerId);
      }
    }
  }

  async function stopLiveBroadcast(code: string) {
    if (liveStopPromiseRef.current) {
      return liveStopPromiseRef.current;
    }
    const stopPromise = (async () => {
      const youtubeDistributed = youtubeLiveDistributedRef.current;
      let serverStopSucceeded = false;
      // An intentional stop begins a new idempotency lifecycle. A future
      // broadcast must not resume this invite code.
      liveStartRequestIdRef.current = null;
      broadcasterTokenRef.current = null;
      liveSessionGenerationRef.current += 1;
      liveMediaGenerationRef.current += 1;

      // YouTube RTMP must be stopped while the Daily room still exists.
      // Otherwise the server cannot finalize the distributed broadcast.
      try {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 5000);
        try {
          const token = await Promise.race([
            getToken(),
            new Promise<null>((_, rej) => setTimeout(() => rej(new Error('getToken timeout')), 4000)),
          ]);
          const response = await fetch(`${API_BASE}/api/live/${encodeURIComponent(code)}/stop`, {
            method: 'POST',
            headers: token ? { Authorization: `Bearer ${token}` } : {},
            signal: ac.signal,
          });
          if (!response.ok) throw new Error(`Server returned HTTP ${response.status}`);
          serverStopSucceeded = true;
        } finally {
          clearTimeout(timer);
        }
      } catch (error: any) {
        if (youtubeDistributed) {
          Alert.alert(
            'Live stop needs retry',
            `YouTube could not be stopped cleanly (${error?.message ?? 'connection failed'}). The live session is retained; try End Broadcast again when you are back online.`,
          );
        }
      }

      if (dailyLiveRef.current) {
        setDailyProcessing(true);
        dailyRecordingCodeRef.current = code;
        dailyRecordingRef.current = await stopDailyBroadcast().catch(() => null);
        await releaseDailySharedVideo();
        const diagnostic = liveLocalCopyDiagnosticRef.current;
        updateLiveLocalCopyDiagnostic({
          liveActive: false,
          localCopyRecording: !!dailyLocalCopyActiveRef.current && nativeRecordingActiveRef.current,
          localCopyStatus: diagnostic?.localCopyStatus === 'failed'
            ? 'failed'
            : diagnostic?.localCopyStatus === 'not-requested'
              ? 'not-requested'
              : nativeRecordingActiveRef.current
                ? 'recording'
                : 'stopped',
        });
        dailyLiveRef.current = false;
        setDailyLive(false);
      }
      // Dismiss the go-live sheet first so it doesn't linger open while the
      // stop sequence runs (handles the case where handleSave calls us directly
      // without the sheet's own dismiss-then-stop button handler).
      setShowGoLiveSheet(false);
      // Mark as intentional BEFORE closing so ws.onclose does not schedule a
      // reconnect — even if the stop-API call below is slow or hangs.
      liveWsIntentionalCloseRef.current = true;
      closeAllWebRtcPeers();
      stopWebRtcStream();
      await stopMjpegFallback();
      if (liveWsReconnectRef.current) {
        clearTimeout(liveWsReconnectRef.current);
        liveWsReconnectRef.current = null;
      }
      if (liveWsRef.current) {
        liveWsRef.current.close();
        liveWsRef.current = null;
      }

      if (serverStopSucceeded || !youtubeDistributed) {
        youtubeLiveDistributedRef.current = false;
        setIsLive(false);
        setLiveCode(null);
        liveCodeRef.current = null;
        pendingClientDiagnosticsRef.current = [];
        for (const resolve of diagnosticAckResolversRef.current.values()) resolve();
        diagnosticAckResolversRef.current.clear();
      }
    })();
    liveStopPromiseRef.current = stopPromise;
    try {
      await stopPromise;
    } finally {
      if (liveStopPromiseRef.current === stopPromise) {
        liveStopPromiseRef.current = null;
      }
    }
  }

  // ─── Broadcaster WebSocket helpers ───────────────────────────────────────
  // Map StatLine field names to the readable labels shown in the viewer ticker.
  const STAT_LABELS: Record<string, string> = {
    twoMade: '2PT', threeMade: '3PT', ftMade: 'FT',
    rebounds: 'REB', assists: 'AST', steals: 'STL',
    blocks: 'BLK', turnovers: 'TO',
  };

  function broadcastWsSend(payload: object) {
    const ws = liveWsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  function broadcastClientDiagnostic(
    category: string,
    details: Record<string, unknown>,
  ) {
    const code = liveCodeRef.current;
    if (!code) return;
    const ws = liveWsRef.current;
    if (
      broadcasterJoinedRef.current &&
      ws &&
      ws.readyState === WebSocket.OPEN
    ) {
      ws.send(JSON.stringify({
        type: 'client-diagnostic',
        code,
        category,
        details,
      }));
      return;
    }
    pendingClientDiagnosticsRef.current = [
      ...pendingClientDiagnosticsRef.current.slice(-7),
      { code, category, details },
    ];
  }

  async function broadcastClientDiagnosticWithAck(
    category: string,
    details: Record<string, unknown>,
  ): Promise<boolean> {
    const code = liveCodeRef.current;
    const ws = liveWsRef.current;
    if (
      !code ||
      !broadcasterJoinedRef.current ||
      !ws ||
      ws.readyState !== WebSocket.OPEN
    ) {
      return false;
    }
    const diagnosticId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    return new Promise<boolean>((resolve) => {
      const timeout = setTimeout(() => {
        diagnosticAckResolversRef.current.delete(diagnosticId);
        resolve(false);
      }, 2_000);
      diagnosticAckResolversRef.current.set(diagnosticId, () => {
        clearTimeout(timeout);
        diagnosticAckResolversRef.current.delete(diagnosticId);
        resolve(true);
      });
      ws.send(JSON.stringify({
        type: 'client-diagnostic',
        code,
        category,
        details,
        diagnosticId,
      }));
    });
  }

  function broadcastVideoModeWhenJoined(
    code: string,
    hasVideo: boolean,
    videoMode: 'webrtc' | 'mjpeg' | 'none' = hasVideo ? 'webrtc' : 'none',
  ) {
    if (!broadcasterJoinedRef.current) {
      pendingVideoModeRef.current = { code, hasVideo, videoMode };
      const ws = liveWsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          type: 'join-broadcaster',
          code,
          authToken: broadcasterTokenRef.current,
          teamScore: latestScoresRef.current.teamScore,
          opponentScore: latestScoresRef.current.opponentScore,
          hasVideo,
          videoMode,
          videoTransportError: liveVideoTransportErrorRef.current,
        }));
      }
      return;
    }
    pendingVideoModeRef.current = null;
    broadcastWsSend({
      type: 'join-broadcaster',
      code,
      authToken: broadcasterTokenRef.current,
      hasVideo,
      videoMode,
      videoTransportError: liveVideoTransportErrorRef.current,
    });
  }

  function connectBroadcasterWs(code: string, initTeamScore: number, initOppScore: number) {
    const sessionGeneration = ++liveSessionGenerationRef.current;
    broadcasterJoinedRef.current = false;
    pendingVideoModeRef.current = null;
    pendingClientDiagnosticsRef.current =
      pendingClientDiagnosticsRef.current.filter((entry) => entry.code === code);
    // A reconnect is a new signaling session. Stale peer attempts/callbacks
    // must not remain attached to the replacement WebSocket.
    closeAllWebRtcPeers();
    if (liveWsRef.current) {
      liveWsRef.current.close();
      liveWsRef.current = null;
    }
    // Opening a new connection — this is intentional, so clear the intentional-close
    // flag so that an unintentional drop later can trigger auto-reconnect.
    liveWsIntentionalCloseRef.current = false;
    // Build wss:// URL from the same base the HTTP calls use
    const wsBase = API_BASE
      ? API_BASE.replace(/^https?:\/\//, (m) => (m.startsWith('https') ? 'wss://' : 'ws://'))
      : `${typeof window !== 'undefined' && window.location?.protocol === 'https:' ? 'wss' : 'ws'}://localhost`;
    const ws = new WebSocket(`${wsBase}/api/live/ws`);
    liveWsRef.current = ws;

    ws.onopen = () => {
      if (liveSessionGenerationRef.current !== sessionGeneration) return;
      const pendingMode = pendingVideoModeRef.current;
      if (
        sharedCameraMode &&
        !pendingMode &&
        !mjpegFallbackActiveRef.current &&
        !webrtcStreamRef.current &&
        !webrtcCameraFailedRef.current
      ) {
        // MJPEG startup is still unresolved. Do not publish a false score-only
        // state merely because the signaling socket opened first. The native
        // success or terminal-failure path will send the authoritative initial
        // join through broadcastVideoModeWhenJoined.
        return;
      }
      // Shared camera video is never advertised optimistically. Its optional
      // patched bridge is discovered lazily, so only an already-created stream
      // proves video is available. Stream creation sends a second authoritative
      // join-broadcaster with hasVideo=true and then drains queued viewers.
      const cameraFailed = webrtcCameraFailedRef.current;
      // RTCPeerConnection is null when running in Expo Go (native module unavailable)
      const webrtcSupported = RTCPeerConnection !== null;
      const hasCameraPermission = sharedCameraMode
        ? hoopsCameraPermission?.camera === 'granted'
        : !!cameraPermission?.granted;
      const hasVideo = pendingMode?.code === code
        ? pendingMode.hasVideo
        : sharedCameraMode
        ? (mjpegFallbackActiveRef.current || !!webrtcStreamRef.current) && !cameraFailed
        : webrtcSupported && !cameraFailed && hasCameraPermission;
      const videoMode = pendingMode?.code === code
        ? pendingMode.videoMode
        : hasVideo
        ? (mjpegFallbackActiveRef.current ? 'mjpeg' : 'webrtc')
        : 'none';
      ws.send(JSON.stringify({
        type: 'join-broadcaster',
        code,
        authToken: broadcasterTokenRef.current,
        teamScore: initTeamScore,
        opponentScore: initOppScore,
        hasVideo,
        videoMode,
        videoTransportError: liveVideoTransportErrorRef.current,
      }));
    };

    ws.onmessage = async (event: MessageEvent) => {
      try {
        if (liveSessionGenerationRef.current !== sessionGeneration) return;
        const msg = JSON.parse(event.data as string);
        if (msg.type === 'broadcaster-joined') {
          broadcasterJoinedRef.current = true;
          const pendingMode = pendingVideoModeRef.current;
          if (pendingMode?.code === code) {
            broadcastVideoModeWhenJoined(
              pendingMode.code,
              pendingMode.hasVideo,
              pendingMode.videoMode,
            );
          }
          const diagnostics = pendingClientDiagnosticsRef.current
            .filter((diagnostic) => diagnostic.code === code);
          pendingClientDiagnosticsRef.current = [];
          for (const diagnostic of diagnostics) {
            broadcastWsSend({
              type: 'client-diagnostic',
              code,
              category: diagnostic.category,
              details: diagnostic.details,
            });
          }
        } else if (msg.type === 'client-diagnostic-received') {
          const resolve = diagnosticAckResolversRef.current.get(msg.diagnosticId);
          resolve?.();
        } else if (msg.type === 'new-viewer') {
          if (mjpegFallbackActiveRef.current) return;
          // A record-enabled game intentionally advertises score-only mode.
          // Do not queue viewer IDs for an offer that can never be created.
          if (webrtcCameraFailedRef.current) return;
          if (webrtcStreamRef.current) {
            // Stream is ready — offer immediately.
            await createPeerForViewer(msg.viewerId, code, sessionGeneration);
          } else {
            // getUserMedia is still in-flight (e.g. after a camera flip).
            // Queue this viewer; drainPendingViewers will offer them once
            // the stream resolves, rather than leaving them on the watchdog.
            pendingViewerIdsRef.current.push(msg.viewerId);
          }
        } else if (msg.type === 'answer') {
          // Viewer responded with an SDP answer
          const pc = webrtcPeersRef.current.get(msg.viewerId);
          if (pc) {
            await pc.setRemoteDescription(
              new RTCSessionDescription({ type: 'answer', sdp: msg.sdp })
            );
          }
        } else if (msg.type === 'ice-candidate') {
          // Viewer sent an ICE candidate
          const pc = webrtcPeersRef.current.get(msg.viewerId);
          if (pc && msg.candidate) {
            await pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
          }
        } else if (msg.type === 'viewer-left') {
          // Viewer disconnected — tear down their peer and all associated timers.
          teardownPeerForViewer(msg.viewerId);
        }
      } catch { /* signaling error */ }
    };

    ws.onclose = () => {
      if (liveWsRef.current !== ws) return; // already replaced by a newer connection
      if (liveSessionGenerationRef.current !== sessionGeneration) return;
      if (liveWsIntentionalCloseRef.current) return; // stopLiveBroadcast — do not reconnect
      liveWsRef.current = null;
      // Auto-reconnect while we're still live (api-server may have restarted)
      liveWsReconnectRef.current = setTimeout(() => {
        liveWsReconnectRef.current = null;
        // Read current liveCode from state — only reconnect if still live.
        // Use latestScoresRef so this closure doesn't depend on derived consts
        // (teamScore / opponentScore) that are declared later in the render body.
        setLiveCode((current) => {
          if (current) {
            const { teamScore: ts, opponentScore: os } = latestScoresRef.current;
            connectBroadcasterWs(current, ts, os);
          }
          return current;
        });
      }, 3000);
    };

    ws.onerror = () => ws.close();
  }

  function toggleCameraFacing() {
    // Changing AVFoundation inputs while an iPad is actively writing a video
    // has caused native app termination. Preserve the recording rather than
    // trying to split and reconfigure the session mid-game.
    if (isRecording && isTablet) {
      Alert.alert(
        'Camera is recording',
        'Finish this game before switching cameras. This keeps the iPad recording stable.',
      );
      return;
    }
    if (!isRecording) {
      // Not recording — switch immediately
      setCameraFacing((f) => (f === 'back' ? 'front' : 'back'));
      cameraReadyRef.current = false;
      return;
    }
    // Recording — confirm before stopping the clip and switching
    Alert.alert(
      'Switch Camera?',
      'Current clip will be saved as Part 1. Recording will resume from the new camera.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Switch',
          style: 'default',
          onPress: async () => {
            // Stop the active recording and capture the URI
            void stopCameraRecording();
            const activeRecording = recordingPromiseRef.current;
            if (activeRecording) {
              const watchdog = setTimeout(() => {
                showCameraNotice('Finalizing recording… camera switch will continue when the clip is safe.');
              }, 3_000);
              try {
                // Never reconfigure the native camera until AVFoundation has
                // returned the authoritative URI. The watchdog is feedback
                // only and cannot turn a still-recording clip into undefined.
                const result = await activeRecording;
                addRecordedUri(result?.uri);
              } catch { /* recording stopped cleanly */ }
              finally { clearTimeout(watchdog); }
            }
            // Invalidate the old session and reset even if iPad's native
            // recording promise did not settle after stopRecording().
            recordingGenerationRef.current += 1;
            recordingStartedRef.current = false;
            recordingPromiseRef.current = null;
            setIsRecording(false);
            // Switch camera; onCameraReady will restart recording via pendingRecordRef
            cameraReadyRef.current = false;
            pendingRecordRef.current = true;
            setCameraFacing((f) => (f === 'back' ? 'front' : 'back'));
          },
        },
      ],
    );
  }

  function togglePreview() {
    setPreviewVisible((v) => !v);
  }

  useEffect(() => {
    if (!recordVideo) return;
    (async () => {
      if (sharedCameraMode) {
        try {
          const permission = await requestHoopsCameraPermissionsAsync();
          setHoopsCameraPermission(permission);
        } catch (error) {
          console.warn('[HoopsCamera] permission request failed:', error);
          setHoopsCameraPermission(null);
        }
        return;
      }
      if (!cameraPermission?.granted) await requestCameraPermission();
      if (!micPermission?.granted) await requestMicPermission();
    })();
  }, [recordVideo, sharedCameraMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // HoopsCamera controls the movie output's audio connection directly, so
  // mute/unmute never opens a second capture session or interrupts video.
  useEffect(() => {
    if (!sharedCameraMode) return;
    void setHoopsCameraMicrophoneMutedAsync(micMuted).catch((error) => {
      console.warn('[HoopsCamera] microphone mute update failed:', error);
    });
  }, [sharedCameraMode, micMuted]);

  useEffect(() => {
    if (!players) return;
    setStats((prev) => {
      const next = { ...prev };
      for (const p of players as any[]) {
        if (!next[p.id]) next[p.id] = defaultLine();
      }
      return next;
    });
    if (!selectedPlayerId && (players as any[]).length > 0) {
      setSelectedPlayerId((players as any[])[0].id);
    }
  }, [players]);

  useEffect(() => {
    if (running) {
      timerRef.current = setInterval(() => setSeconds((s) => s + 1), 1000);
    } else {
      if (timerRef.current) clearInterval(timerRef.current);
    }
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, [running]);

  // Recording elapsed time is independent of the game clock and excludes
  // interruption gaps not represented by saved video segments.
  useEffect(() => {
    const update = () => setRecordingElapsedSeconds(Math.floor(
      (dailyLiveRef.current && !dailyLocalCopyUsedRef.current
        ? dailyRecordingElapsedMs()
        : readVideoTimelineMs(videoTimelineClockRef.current)) / 1000,
    ));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, []);

  async function stopCameraRecording(): Promise<void> {
    stopVideoTimelineSegment(videoTimelineClockRef.current);
    if (!sharedCameraMode) {
      cameraRef.current?.stopRecording();
      return;
    }

    // HoopsCamera resolves startRecordingAsync when AVFoundation finalizes
    // the movie, while stopRecordingAsync is the explicit stop request. The
    // watchdog is feedback only: it must never settle
    // recordingPromiseRef with an invented/undefined URI.
    const completion = recordingCompletionRef.current;
    const stopRequest = dailyLocalCopyActiveRef.current
      ? endLiveLocalCopyIfAvailable()
      : stopHoopsCameraRecordingAsync();
    stopRequest
      .then((recording) => {
        if (recording?.uri) completion?.resolve(recording);
      })
      .catch((error) => completion?.reject(error));
    try {
      await Promise.race([
        stopRequest,
        new Promise<undefined>((resolve) => setTimeout(resolve, 3_000)),
      ]);
    } catch (error) {
      // The recording promise is rejected above as well. Keep this request
      // helper non-throwing so the save/flip path can await the authoritative
      // recordingPromiseRef and retain its existing recovery behavior.
      console.warn('[HoopsCamera] stop request failed:', error);
    }
  }

  function clearRecordingRecoveryWatchdog() {
    if (recordingRecoveryWatchdogRef.current) {
      clearTimeout(recordingRecoveryWatchdogRef.current);
      recordingRecoveryWatchdogRef.current = null;
    }
  }

  async function pauseForRecordingFailure(reason: string) {
    if (
      recordingFailureRecoveryRef.current ||
      recordingTerminalIntentRef.current
    ) return;
    recordingFailureRecoveryRef.current = true;
    clearRecordingRecoveryWatchdog();
    setCameraRecoveryBlocked(true);
    setRunning(false);
    setIsRecording(false);
    pendingClockStartRef.current = false;
    recordingDesiredRef.current = false;
    unexpectedRecordingResumePendingRef.current = false;
    broadcastClientDiagnostic('recording-recovery-timeout', { reason });

    // A missing native "recording" event is ambiguous: capture may have
    // started even though JS never received confirmation. Stop/finalize that
    // possible segment before clearing refs so the next Play tap cannot overlap
    // an active AVCaptureMovieFileOutput.
    const staleCompletion = recordingPromiseRef.current;
    recordingGenerationRef.current += 1;
    try {
      const stopped = await Promise.race([
        stopHoopsCameraRecordingAsync().catch(() => undefined),
        new Promise<undefined>((resolve) => setTimeout(resolve, 3_000)),
      ]);
      addRecordedUri(stopped?.uri);
      if (staleCompletion) {
        const finalized = await Promise.race([
          staleCompletion.catch(() => undefined),
          new Promise<undefined>((resolve) => setTimeout(resolve, 500)),
        ]);
        addRecordedUri(finalized?.uri);
      }
    } finally {
      recordingStartedRef.current = false;
      nativeRecordingActiveRef.current = false;
      recordingPromiseRef.current = null;
      recordingCompletionRef.current = null;
      recordingFailureRecoveryRef.current = false;
      setCameraRecoveryBlocked(false);
    }
    Alert.alert(
      'Recording paused',
      'The camera stopped and did not recover. The game clock was paused so no more action is recorded without video. Tap Play to resume recording.',
    );
  }

  function armRecordingRecoveryWatchdog(reason: string) {
    // Preserve one fixed deadline across native restart retries. Re-arming on
    // every rejected attempt would let an endless retry loop keep the game
    // clock running forever without confirmed video.
    if (recordingRecoveryWatchdogRef.current) return;
    recordingRecoveryWatchdogRef.current = setTimeout(() => {
      recordingRecoveryWatchdogRef.current = null;
      if (
        nativeRecordingActiveRef.current ||
        !recordingDesiredRef.current ||
        recordingTerminalIntentRef.current
      ) return;
      void pauseForRecordingFailure(reason);
    }, 5_000);
  }

  async function settleRecordingForSave(): Promise<void> {
    if (recordingStartedRef.current) {
      await stopCameraRecording();
    }
    const pendingRecording = recordingPromiseRef.current;
    if (pendingRecording) {
      try {
        const result = await pendingRecording;
        addRecordedUri(result?.uri);
      } catch {
        // A failed interrupted segment cannot contribute a URI, but all
        // previously finalized segments remain in recordedUrisRef.
      }
    }
    recordingStartedRef.current = false;
    recordingPromiseRef.current = null;
    recordingCompletionRef.current = null;
    setIsRecording(false);
  }

  async function startRecording() {
    if (dailyLiveRef.current && !dailyLocalCopyActiveRef.current) return;
    if (
      recordingStartPendingRef.current ||
      recordingTerminalIntentRef.current ||
      isSharingLiveLinkRef.current ||
      (!sharedCameraMode && !cameraRef.current) ||
      recordingStartedRef.current
    ) return;
    const hasRecordingPermission = sharedCameraMode
      ? hoopsCameraPermission?.camera === 'granted' &&
        hoopsCameraPermission?.microphone === 'granted'
      : !!cameraPermission?.granted && !!micPermission?.granted;
    if (!hasRecordingPermission) return;
    recordingStartPendingRef.current = true;
    try {
      if (!(await ensureRecordingOrientation())) return;
    } catch (error) {
      pendingClockStartRef.current = false;
      setRunning(false);
      Alert.alert('Recording could not start safely', String(error));
      return;
    } finally {
      recordingStartPendingRef.current = false;
    }
    // Older camera stacks cannot reliably service expo-camera recording and
    // react-native-webrtc capture at the same time. Trying to keep both
    // sessions open can wedge the camera service; the compiled HoopsCamera
    // pipeline is explicitly designed to share them and must stay open.
    if (webrtcStreamRef.current && !sharedCameraMode) {
      webrtcCameraFailedRef.current = true;
      closeAllWebRtcPeers();
      stopWebRtcStream();
      if (liveCode) {
        broadcastVideoModeWhenJoined(liveCode, false);
      }
    }
    recordingStartedRef.current = true;
    recordingDesiredRef.current = true;
    nativeRecordingActiveRef.current = false;
    if (sharedCameraMode) {
      armRecordingRecoveryWatchdog('recording-start');
    }
    if (!sharedCameraMode) {
      startVideoTimelineSegment(videoTimelineClockRef.current);
    }
    const myGen = ++recordingGenerationRef.current;
    // Native modal presentation over CameraView can interrupt AVFoundation on
    // iPad. Recording always wins: close any prepared invite sheet first.
    setShowGoLiveSheet(false);
    setIsRecording(true);
    try {
      const clientId = pendingMasterClientIdRef.current ?? generateClientId();
      pendingMasterClientIdRef.current = clientId;
      setPendingRecordingActive(clientId, true);
      const snapshot = recordingSnapshotRef.current;
      if (!snapshot) throw new Error('Game recovery information is not ready.');
      snapshot.clientId = clientId;
      await recordingDirectory();
      await setNativeRecordingContext(snapshot);
      if (sharedCameraMode) {
        let resolveCompletion!: (recording: { uri: string } | undefined) => void;
        let rejectCompletion!: (error: unknown) => void;
        const completion = new Promise<{ uri: string } | undefined>((resolve, reject) => {
          resolveCompletion = resolve;
          rejectCompletion = reject;
        });
        recordingCompletionRef.current = {
          resolve: resolveCompletion,
          reject: rejectCompletion,
        };
        recordingPromiseRef.current = completion;
        // The native start promise intentionally remains pending until
        // stopRecordingAsync has finalized the movie.
        const localCopy = dailyLocalCopyActiveRef.current
          ? beginLiveLocalCopyIfAvailable(micMuted)
          : null;
        if (dailyLocalCopyActiveRef.current && !localCopy?.supported) {
          throw new Error('Daily local recording is unavailable in this native build.');
        }
        void (localCopy?.supported
          ? localCopy.completion
          : startHoopsCameraRecordingAsync(micMuted))
          .then(resolveCompletion)
          .catch(rejectCompletion);
      } else {
        recordingPromiseRef.current = cameraRef.current.recordAsync({ mute: micMuted } as any) as Promise<{ uri: string } | undefined>;
      }
      const result = await recordingPromiseRef.current;
      addRecordedUri(result?.uri);
      if (myGen === recordingGenerationRef.current) {
        recordingStartedRef.current = false;
        recordingPromiseRef.current = null;
        recordingCompletionRef.current = null;
        // HoopsCamera emits a timestamped recording-finished event; that event
        // owns its exact timeline boundary. Legacy CameraView has no matching
        // event, so close its timeline as soon as recordAsync resolves.
        if (!sharedCameraMode) {
          stopVideoTimelineSegment(videoTimelineClockRef.current);
          recordingDesiredRef.current = false;
        }
      }
    } catch (err: any) {
      const shouldRetryRecoveredRecording =
        sharedCameraMode &&
        unexpectedRecordingResumePendingRef.current &&
        recordingDesiredRef.current &&
        !recordingTerminalIntentRef.current;
      const shouldPauseForFailedStart =
        sharedCameraMode &&
        recordingDesiredRef.current &&
        !recordingTerminalIntentRef.current &&
        !lifecycleInterruptedRef.current &&
        !shouldRetryRecoveredRecording;
      if (myGen === recordingGenerationRef.current) {
        stopVideoTimelineSegment(videoTimelineClockRef.current);
        // Error on this specific session (not superseded by a camera flip)
        recordingStartedRef.current = false;
        if (
          !lifecycleInterruptedRef.current &&
          !shouldRetryRecoveredRecording &&
          !shouldPauseForFailedStart
        ) {
          recordingDesiredRef.current = false;
        }
        recordingPromiseRef.current = null;
        recordingCompletionRef.current = null;
      }
      console.warn('Camera recording ended:', err?.message);
      if (shouldPauseForFailedStart) {
        void pauseForRecordingFailure('recording-start-failed');
      } else if (shouldRetryRecoveredRecording) {
        setTimeout(() => {
          if (
            unexpectedRecordingResumePendingRef.current &&
            recordingDesiredRef.current &&
            !recordingTerminalIntentRef.current &&
            !recordingStartedRef.current
          ) {
            void startRecordingRef.current?.();
          }
        }, 1_000);
      }
    } finally {
      // Only update isRecording if a newer recording session hasn't already taken over
      if (myGen === recordingGenerationRef.current) {
        setIsRecording(false);
        recordingCompletionRef.current = null;
      }
    }
  }
  startRecordingRef.current = startRecording;

  async function pauseRecordingVideo() {
    if (
      (dailyLiveRef.current && !dailyLocalCopyActiveRef.current) ||
      videoPausedRef.current ||
      recordingStartPendingRef.current ||
      (!recordingStartedRef.current && !recordingPromiseRef.current)
    ) return;
    recordingDesiredRef.current = false;
    pendingClockStartRef.current = false;
    pendingRecordRef.current = false;
    unexpectedRecordingResumePendingRef.current = false;
    await settleRecordingForSave();
    await clipWritesRef.current;
    try {
      await saveDraft({
        teamId: Number(teamId),
        teamName: teamName as string,
        opponent: opponent as string,
        date: date as string,
        stats,
        events,
        opponentScore,
        teamScoreAdj,
        half,
        seconds,
        savedAt: new Date().toISOString(),
      });
    } catch (error) {
      console.warn('[Recording] Could not refresh the paused-game draft:', error);
    }
    videoPausedRef.current = true;
    setIsVideoPaused(true);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (clipWriteErrorRef.current) {
      Alert.alert(
        'Video paused; recovery needs attention',
        'The finished segment is still on this device. Keep the game open and retry End Game so it can be saved.',
      );
    }
  }

  function resumeRecordingVideo() {
    if (
      !videoPausedRef.current ||
      (dailyLiveRef.current && !dailyLocalCopyActiveRef.current) ||
      recordingTerminalIntentRef.current
    ) return;
    videoPausedRef.current = false;
    setIsVideoPaused(false);
    if (cameraReadyRef.current) {
      void startRecordingRef.current?.();
    } else {
      pendingRecordRef.current = true;
    }
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  }

  function onCameraReady() {
    cameraReadyRef.current = true;
    if (
      pendingRecordRef.current &&
      !recordingStartedRef.current &&
      !isSharingLiveLinkRef.current
    ) {
      pendingRecordRef.current = false;
      startRecording();
    }
  }

  // The native session is authoritative for lifecycle interruption. Do not
  // infer recording pauses from AppState: iPadOS can background the JS surface
  // while AVFoundation is still finalizing the interrupted movie.
  useEffect(() => {
    if (!sharedCameraMode) return;
    const maybeResumeRecording = () => {
      if (
        !lifecycleResumePendingRef.current ||
        !lifecycleFinalizedRef.current ||
        !recordingDesiredRef.current ||
        recordingTerminalIntentRef.current ||
        recordingStartedRef.current
      ) return;
      lifecycleResumePendingRef.current = false;
      lifecycleInterruptedRef.current = false;
      void startRecordingRef.current?.();
    };
    const stateSubscription = addHoopsCameraListener('onStateChange', (event) => {
      applyLiveCameraDiagnosticEvent({
        kind: 'state',
        state: event.state,
        reason: event.reason,
      });
      broadcastClientDiagnostic('camera-state', {
        state: event.state,
        reason: event.reason ?? '',
        isRecording: event.isRecording,
      });
      const isSessionInterruption =
        event.state === 'paused' &&
        event.reason?.startsWith('session-interruption-');
      if (isSessionInterruption) {
        nativeRecordingActiveRef.current = false;
        stopVideoTimelineSegment(videoTimelineClockRef.current, event.timestampMs);
        setIsRecording(false);
        setRunning((wasRunning) => {
          if (wasRunning) pendingClockStartRef.current = true;
          return false;
        });
      }
      if (
        event.state === 'previewing' &&
        unexpectedRecordingResumePendingRef.current &&
        recordingDesiredRef.current &&
        !recordingTerminalIntentRef.current
      ) {
        setTimeout(() => void startRecordingRef.current?.(), 100);
      }
      if (event.state === 'recording' && recordingDesiredRef.current) {
        nativeRecordingActiveRef.current = true;
        clearRecordingRecoveryWatchdog();
        unexpectedRecordingResumePendingRef.current = false;
        startVideoTimelineSegment(videoTimelineClockRef.current, event.timestampMs);
        if (
          pendingClockStartRef.current &&
          !recordingTerminalIntentRef.current
        ) {
          pendingClockStartRef.current = false;
          startRef.current = Date.now();
          setRunning(true);
        }
      }
      if (event.reason !== 'lifecycle-interruption') return;
      lifecycleInterruptedRef.current = true;
      lifecycleFinalizedRef.current = false;
      lifecycleResumePendingRef.current = false;
      recordingStartedRef.current = false;
      nativeRecordingActiveRef.current = false;
      pendingRecordRef.current = false;
      stopVideoTimelineSegment(videoTimelineClockRef.current, event.timestampMs);
      setIsRecording(false);
    });
    const errorSubscription = addHoopsCameraListener('onError', (event) => {
      applyLiveCameraDiagnosticEvent({
        kind: 'error',
        reason: `${event.code}: ${event.message}`,
        recoverable: event.recoverable,
      });
    });
    const finishedSubscription = addHoopsCameraListener('onRecordingFinished', (event) => {
      const diagnosticDetails = {
        usable: event.usable ?? false,
        reason: event.reason ?? '',
        durationSeconds: event.durationSeconds ?? 0,
        fileSizeBytes: event.fileSizeBytes ?? 0,
        error: event.error ?? '',
      };
      broadcastClientDiagnostic('recording-finished', diagnosticDetails);
      recordingFinishedForSaveRef.current?.(diagnosticDetails);
      addRecordedUri(event.uri);
      recordingStartedRef.current = false;
      nativeRecordingActiveRef.current = false;
      finishVideoTimelineSegment(videoTimelineClockRef.current, event, event.timestampMs);
      if (event.reason === 'lifecycle') {
        lifecycleInterruptedRef.current = true;
        lifecycleFinalizedRef.current = true;
      } else if (
        (event.reason === 'unexpected' ||
          event.reason === 'session-interruption' ||
          event.reason === 'runtime-error') &&
        recordingDesiredRef.current &&
        !recordingTerminalIntentRef.current
      ) {
        unexpectedRecordingResumePendingRef.current = true;
        armRecordingRecoveryWatchdog(event.reason);
        // A plain movie-output stop can leave the capture session running, so
        // there may be no later "previewing" event to trigger recovery.
        setTimeout(() => {
          if (
            unexpectedRecordingResumePendingRef.current &&
            recordingDesiredRef.current &&
            !recordingTerminalIntentRef.current
          ) {
            void startRecordingRef.current?.();
          }
        }, 350);
      } else if (!recordingTerminalIntentRef.current) {
        recordingDesiredRef.current = false;
      }
      // Do not settle the mutable completion ref from this event. Native
      // resolves the exact segment's start promise before emitting the event;
      // a delayed old event must never resolve a newer recording segment.
      maybeResumeRecording();
    });
    const resumeSubscription = addHoopsCameraListener('onLifecycleResume', (event) => {
      // JS may have been suspended before pause/finalization events crossed
      // the bridge. Restore from the native checkpoint carried on foreground.
      if (event.interruptionId) {
        lifecycleInterruptedRef.current = true;
        lifecycleFinalizedRef.current = event.finalizationComplete === true;
        recordingStartedRef.current = false;
        pendingRecordRef.current = false;
        addRecordedUri(event.finalizedUri);
        stopVideoTimelineSegment(videoTimelineClockRef.current, event.interruptedAtMs);
        setIsRecording(false);
      }
      if (!lifecycleInterruptedRef.current) return;
      const interruptionId = event.interruptionId ?? 'unknown';
      if (lifecycleResumeHandledRef.current === interruptionId) return;
      lifecycleResumeHandledRef.current = interruptionId;
      lifecycleResumePendingRef.current = true;
      closeAllWebRtcPeers();
      stopWebRtcStream();
      setLiveMediaRecoveryGeneration((generation) => generation + 1);
      maybeResumeRecording();
    });
    return () => {
      clearRecordingRecoveryWatchdog();
      stateSubscription.remove();
      errorSubscription.remove();
      finishedSubscription.remove();
      resumeSubscription.remove();
    };
  }, [sharedCameraMode]); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleStartStop() {
    if (courtsideStartPendingRef.current) return;
    if (!running && recordVideo && !recordingStartedRef.current && !dailyLiveRef.current) {
      courtsideStartPendingRef.current = true;
      try {
        if (!(await ensureRecordingOrientation())) return;
      } catch (error) {
        Alert.alert('Recording could not start safely', String(error));
        return;
      } finally {
        courtsideStartPendingRef.current = false;
      }
    }
    if (!running) {
      if (pendingClockStartRef.current) return;
      if (isSharingLiveLinkRef.current) {
        Alert.alert(
          'Sharing in progress',
          'Return to StecStats and wait for the camera before starting the game.',
        );
        return;
      }
      if (cameraRecoveryBlocked) {
        Alert.alert(
          'Camera unavailable',
          'The camera did not recover after Messages. Close and reopen StecStats before recording this game.',
        );
        return;
      }
      setGameStarted(true);
      if (dailyLiveRef.current) {
        if (seconds === 0) startRef.current = Date.now();
        setRunning(true);
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        return;
      }
      if (
        recordVideo &&
        sharedCameraMode &&
        !nativeRecordingActiveRef.current
      ) {
        // Never let the game clock get ahead of the master recording. Sharing
        // the Live link can leave AVCaptureSession recovering for several
        // seconds, so wait for the authoritative native "recording" event.
        pendingClockStartRef.current = true;
        recordingDesiredRef.current = true;
        armRecordingRecoveryWatchdog('camera-start-confirmation');
        if (cameraReadyRef.current) {
          void startRecording();
        } else {
          pendingRecordRef.current = true;
        }
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        return;
      }
      if (seconds === 0) startRef.current = Date.now();
      setRunning(true);
      if (recordVideo && !recordingStartedRef.current) {
        if (cameraReadyRef.current) {
          startRecording();
        } else {
          pendingRecordRef.current = true;
        }
      }
    } else {
      pendingClockStartRef.current = false;
      setRunning(false);
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  }

  function eventVideoTimestampFields() {
    // Stats-only games retain the game-clock timestamp for compatibility even
    // though no reel will consume it. Recorded games use only finalized/in-
    // progress movie time so every tagged play maps onto the uploaded video.
    const localTimestampMs = Math.round(dailyLiveRef.current && !dailyLocalCopyUsedRef.current
      ? dailyRecordingElapsedMs()
      : recordVideo
      ? readVideoTimelineMs(videoTimelineClockRef.current)
      : running ? Date.now() - startRef.current : seconds * 1000);
    return {
      videoTimestampMs: localTimestampMs,
      ...(dailyLiveRef.current && dailyLocalCopyUsedRef.current
        ? { dailyVideoTimestampMs: Math.round(dailyRecordingElapsedMs()) }
        : {}),
    };
  }

  function expectedRecordingDurationMs(): number | undefined {
    const durationMs =
      dailyRecordingCodeRef.current && !dailyLocalCopyUsedRef.current
        ? dailyRecordingElapsedMs()
        : readVideoTimelineMs(videoTimelineClockRef.current);
    return durationMs > 0 ? Math.round(durationMs) : undefined;
  }

  // ─── Shooting stat handlers ────────────────────────────────────────────────
  function handleShoot(
    action: 'make' | 'miss' | 'undoMake' | 'undoMiss',
    madeKey: keyof StatLine,
    attKey: keyof StatLine,
    statField: string,
  ) {
    if (!selectedPlayerId) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const timestamps = eventVideoTimestampFields();
    setStats((prev) => {
      const line = prev[selectedPlayerId] ?? defaultLine();
      const made = line[madeKey] as number;
      const att = line[attKey] as number;
      let nextMade = made;
      let nextAtt = att;
      if (action === 'make') { nextMade = made + 1; nextAtt = att + 1; }
      else if (action === 'miss') { nextAtt = att + 1; }
      else if (action === 'undoMake') { nextMade = Math.max(0, made - 1); nextAtt = Math.max(0, att - 1); }
      else if (action === 'undoMiss') {
        // Only undo a miss if there are more attempts than makes
        if (att > made) nextAtt = att - 1;
      }
      // Safety clamp: made must never exceed attempted
      nextMade = Math.min(nextMade, nextAtt);
      return { ...prev, [selectedPlayerId]: { ...line, [madeKey]: nextMade, [attKey]: nextAtt } };
    });
    if (action === 'make') {
      setEvents((prev) => [...prev, { playerId: selectedPlayerId, statField, delta: 1, ...timestamps }]);
      if (isLive && liveCode) {
        const playerName = (players as any[])?.find((p: any) => p.id === selectedPlayerId)?.name ?? 'Player';
        broadcastWsSend({ type: 'stat-event', code: liveCode, playerName, label: STAT_LABELS[statField] ?? statField });
      }
    } else if (action === 'miss') {
      // Log the *attempted* field so the lowlight generator can identify missed shots.
      // It pairs each attempted event with nearby make events; unmatched ones = true misses.
      setEvents((prev) => [...prev, { playerId: selectedPlayerId, statField: attKey as string, delta: 1, ...timestamps }]);
    } else if (action === 'undoMake' || action === 'undoMiss') {
      const line = stats[selectedPlayerId] ?? defaultLine();
      const allowed = action === 'undoMake'
        ? Number(line[madeKey]) > 0
        : Number(line[attKey]) > Number(line[madeKey]);
      if (allowed) setEvents((prev) => undoTaggedPlay(prev, selectedPlayerId, action === 'undoMake' ? statField : String(attKey)));
    }
  }

  // ─── Counting stat handlers ────────────────────────────────────────────────
  function handleCount(field: keyof StatLine, delta: 1 | -1) {
    if (!selectedPlayerId) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const timestamps = eventVideoTimestampFields();
    setStats((prev) => {
      const line = prev[selectedPlayerId] ?? defaultLine();
      const current = line[field] as number;
      return { ...prev, [selectedPlayerId]: { ...line, [field]: Math.max(0, current + delta) } };
    });
    if (delta === 1) {
      setEvents((prev) => [...prev, { playerId: selectedPlayerId, statField: field as string, delta: 1, ...timestamps }]);
      if (isLive && liveCode) {
        const playerName = (players as any[])?.find((p: any) => p.id === selectedPlayerId)?.name ?? 'Player';
        broadcastWsSend({ type: 'stat-event', code: liveCode, playerName, label: STAT_LABELS[field as string] ?? String(field) });
      }
    } else if (Number((stats[selectedPlayerId] ?? defaultLine())[field]) > 0) {
      setEvents((prev) => undoTaggedPlay(prev, selectedPlayerId, String(field)));
    }
  }

  const teamScore = Object.values(stats).reduce((sum, line) => sum + calcPoints(line), 0) + teamScoreAdj;
  const hasGameActivity =
    gameStarted ||
    seconds > 0 ||
    events.length > 0 ||
    teamScore !== 0 ||
    opponentScore !== 0;

  // ─── WebRTC camera stream — opened when live, closed when done ──────────────
  useEffect(() => {
    const mediaGeneration = ++liveMediaGenerationRef.current;
    let cancelled = false;
    const isCurrentMedia = () =>
      !cancelled && liveMediaGenerationRef.current === mediaGeneration;

    // Reset the camera-failed flag whenever broadcast state changes so that a
    // fresh go-live starts optimistically ('pending'), not stuck on a prior failure.
    webrtcCameraFailedRef.current = false;

    if (isLive && liveCode && liveMode === 'score_only') {
      webrtcCameraFailedRef.current = true;
      closeAllWebRtcPeers();
      stopWebRtcStream();
      void stopMjpegFallback();
      broadcastVideoModeWhenJoined(liveCode, false, 'none');
      return;
    }

    const hasCameraPermission = sharedCameraMode
      ? hoopsCameraPermission?.camera === 'granted'
      : !!cameraPermission?.granted;
    if (dailyLiveRef.current || dailyLive || !isLive || !liveCode || !hasCameraPermission) {
      stopMjpegFallback();
      closeAllWebRtcPeers();
      stopWebRtcStream();
      return;
    }
    // Older binaries retain the conservative score-only behavior while local
    // recording is active. HoopsCamera's compiled iOS pipeline is the
    // exception: it exposes the existing capture session as a WebRTC video
    // track, so viewers can receive video while recording continues.
    if (recordVideo && !sharedCameraMode) {
      webrtcCameraFailedRef.current = true;
      closeAllWebRtcPeers();
      stopWebRtcStream();
      broadcastVideoModeWhenJoined(liveCode, false);
      return;
    }
    // HoopsCameraView applies facing changes to the existing native session.
    // Do not tear down a shared viewer stream just because that prop changed
    // (notably while a recording is being split for a phone camera flip).
    if (mjpegFallbackActiveRef.current) {
      return;
    }
    if (sharedCameraMode && webrtcStreamRef.current && sharedStreamSessionRef.current === liveCode) {
      return;
    }
    if (sharedCameraMode && webrtcStreamRef.current) {
      closeAllWebRtcPeers();
      stopWebRtcStream();
    }
    (async () => {
      try {
        let stream: any;
        if (sharedCameraMode) {
          // Do not call getUserMedia with video here: that would create a
          // second camera capturer and defeat the shared native pipeline.
          const liveVideo = await createHoopsCameraLiveVideoAsync();
          const nativeFrameCount = await waitForHoopsCameraLiveVideoFramesAsync();
          broadcastClientDiagnostic('live-video-native-ready', {
            nativeFrameCount,
            trackId: liveVideo.track.id,
            trackEnabled: liveVideo.track.enabled,
            trackReadyState: liveVideo.track.readyState,
          });
          stream = liveVideo.stream;
          if (!isCurrentMedia()) {
            await releaseHoopsCameraLiveVideoAsync().catch(() => undefined);
            return;
          }
          webrtcStreamRef.current = stream;
          sharedStreamSessionRef.current = liveCode;

          // Audio is deliberately isolated from camera acquisition and is
          // launched without delaying video readiness or queued-viewer
          // draining. A denied microphone/device degrades to video-only.
          if (mediaDevices?.getUserMedia) {
            void (async () => {
              try {
                const audioStream = await mediaDevices.getUserMedia({ audio: true, video: false });
                if (!isCurrentMedia()) {
                  stopLiveMediaTracks(audioStream);
                  return;
                }
                webrtcAudioStreamRef.current = audioStream;
              } catch (audioError) {
                if (isCurrentMedia()) {
                  console.warn('[WebRTC] shared live audio unavailable — using video-only:', audioError);
                }
              }
            })();
          }
        } else {
          if (!mediaDevices) return; // native module not available (Expo Go)
          stream = await mediaDevices.getUserMedia({
            video: { facingMode: cameraFacing === 'back' ? 'environment' : 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
            audio: true,
          });
        }
        if (isCurrentMedia()) {
          webrtcStreamRef.current = stream;
          broadcastVideoModeWhenJoined(liveCode, true);

          // Watch for the camera track ending unexpectedly (iOS thermal throttle,
          // AVFoundation session conflict with expo-camera, or system preemption).
          // Switch viewers to score-only mode so the broadcast can continue
          // without the frozen camera preview requiring a force-quit.
          const videoTrack = stream.getVideoTracks?.()[0];
          if (videoTrack) {
            (videoTrack as any).addEventListener?.('ended', () => {
              // Ignore callbacks from a superseded stream while retaining the
              // listener across shared-camera facing updates.
              if (webrtcStreamRef.current !== stream) return;
              console.warn('[WebRTC] Camera track ended unexpectedly — switching to MJPEG');
              webrtcCameraFailedRef.current = true;
              liveMediaGenerationRef.current += 1;
              // Close all peer connections — they can no longer send video.
              closeAllWebRtcPeers();
              stopWebRtcStream();
              void startMjpegFallback(liveCode, 'shared-track-ended');
            });
          }

          // Offer any viewers who arrived while the stream was opening.
          drainPendingViewers(
            pendingViewerIdsRef.current,
            stream,
            (id) => createPeerForViewer(id, liveCode!, liveSessionGenerationRef.current),
          );
        }
      } catch (e) {
        if (sharedCameraMode) {
          await releaseHoopsCameraLiveVideoAsync().catch(() => undefined);
        }
        console.warn(`[WebRTC] ${sharedCameraMode ? 'HoopsCamera video stream' : 'getUserMedia'} failed — viewers will see score-only:`, e);
        broadcastClientDiagnostic('live-video-failed', {
          sharedCameraMode,
          message: e instanceof Error ? e.message : String(e),
        });
        if (isCurrentMedia()) {
          // Mark the failure so ws.onopen sends the authoritative score-only
          // mode when the socket hasn't opened yet (race: getUserMedia rejected
          // before onopen fired). If the socket is already open, broadcastWsSend
          // immediately notifies the server to push session-mode to viewers.
          webrtcCameraFailedRef.current = true;
          void startMjpegFallback(liveCode, 'shared-stream-failed');
        }
      }
    })();
    return () => {
      cancelled = true;
      pendingViewerIdsRef.current = [];
      // Keep the shared stream and peers alive across a native facing update;
      // all other lifecycle changes still release them below.
      if (!(sharedCameraMode && isLive && liveCode && sharedStreamSessionRef.current === liveCode)) {
        closeAllWebRtcPeers();
        stopWebRtcStream();
      }
    };
  }, [isLive, dailyLive, liveCode, liveMode, cameraPermission?.granted, hoopsCameraPermission?.camera, cameraFacing, recordVideo, sharedCameraMode, liveMediaRecoveryGeneration]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Live scoreboard push — fires whenever score changes while broadcasting ──
  useEffect(() => {
    latestScoresRef.current = { teamScore, opponentScore };
    if (!isLive || !liveCode) return;
    broadcastWsSend({ type: 'scoreboard', code: liveCode, teamScore, opponentScore });
  }, [teamScore, opponentScore, isLive, liveCode]); // eslint-disable-line react-hooks/exhaustive-deps

  recordingSnapshotRef.current = {
    uris: [], teamId: Number(teamId), teamName: teamName as string,
    opponent: opponent as string, date: date as string,
    teamScore, opponentScore, stats, events,
    clientId: pendingMasterClientIdRef.current ?? '',
    savedAt: new Date().toISOString(), capturing: true,
  };
  useEffect(() => {
    const snapshot = recordingSnapshotRef.current;
    if ((sharedCameraMode || Platform.OS === 'android') && snapshot?.clientId) {
      void setNativeRecordingContext(snapshot).catch((error) => {
        clipWriteErrorRef.current = error;
        console.warn('[Recording] Context persistence failed:', error);
      });
    }
  }, [stats, events, teamScore, opponentScore, sharedCameraMode]);

  // ─── Cleanup broadcaster WS on unmount ───────────────────────────────────
  useEffect(() => {
    return () => {
      liveWsIntentionalCloseRef.current = true;
      liveSessionGenerationRef.current += 1;
      liveMediaGenerationRef.current += 1;
      if (liveWsReconnectRef.current) clearTimeout(liveWsReconnectRef.current);
      liveWsRef.current?.close();
      closeAllWebRtcPeers();
      stopWebRtcStream();
      stopMjpegFallback();
    };
  }, []);

  // ─── Deferred merge retry ─────────────────────────────────────────────────
  // When the concat-merge times out the coach taps "Retry merge". We can't
  // call handleSave() from inside the alert callback because the closure still
  // sees saving===true and the guard returns immediately.  Instead, onRetry
  // stores paths in pendingMergeRetryRef and calls setSaving(false).  This
  // effect fires once React has flushed the state update and re-runs only
  // the concat + doSaveGame step (the clips are already uploaded).
  useEffect(() => {
    if (saving || !pendingMergeRetryRef.current) return;
    const paths = pendingMergeRetryRef.current;
    pendingMergeRetryRef.current = null;
    doMergeAndSave(paths);
  }, [saving]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (
      saving ||
      uploadRetryGeneration === handledUploadRetryGenerationRef.current
    ) return;
    handledUploadRetryGenerationRef.current = uploadRetryGeneration;
    void handleSave();
  }, [saving, uploadRetryGeneration]); // eslint-disable-line react-hooks/exhaustive-deps

  const API_BASE = process.env.EXPO_PUBLIC_DOMAIN
    ? `https://${process.env.EXPO_PUBLIC_DOMAIN}`
    : '';

  // ── Connectivity state ─────────────────────────────────────────────────────
  // NetInfo uses native network-change notifications (and its web equivalent),
  // avoiding periodic HTTP work while the camera is recording. Queue recovery
  // remains owned app-wide by useOfflineQueueSync in _layout.tsx.
  useEffect(() => {
    return NetInfo.addEventListener((state) => {
      // Preserve the last known value while NetInfo is still determining the
      // connection. A connected transport counts as online unless NetInfo has
      // positively determined that the internet is unreachable.
      if (state.isConnected === null) return;
      const online = state.isConnected && state.isInternetReachable !== false;
      isOnlineRef.current = online;
      setIsOnline(online);
    });
  }, []);

  // ── Draft autosave ─────────────────────────────────────────────────────────
  // Debounced: waits 2 s after the last change before writing to AsyncStorage,
  // so rapid stat taps don't hammer the storage layer.
  useAutosaveDraft({
    teamId: Number(teamId),
    teamName: teamName as string,
    opponent: opponent as string,
    date: date as string,
    stats,
    events,
    opponentScore,
    teamScoreAdj,
    half,
    seconds,
    saving,
  });

  // ─── Guarded back navigation ──────────────────────────────────────────────
  // Leaving a save is not cancellation. The native upload and its lease stay
  // alive; the app-wide worker recovers the durable marker after any failure.
  async function discardGameAndExit() {
    setRunning(false);
    pendingClockStartRef.current = false;
    recordingTerminalIntentRef.current = true;
    const activeCode = liveCodeRef.current ?? liveCode;
    if (activeCode) {
      await stopLiveBroadcast(activeCode);
    } else if (dailyLiveRef.current) {
      await stopDailyBroadcast().catch(() => null);
      dailyLiveRef.current = false;
      setDailyLive(false);
    } else if (recordVideo && (recordingStartedRef.current || recordingPromiseRef.current)) {
      await settleRecordingForSave().catch(() => undefined);
    }
    if (dailyLocalCopyActiveRef.current && (recordingStartedRef.current || recordingPromiseRef.current)) {
      recordingDesiredRef.current = false;
      recordingTerminalIntentRef.current = true;
      await settleRecordingForSave().catch(() => undefined);
      await clipWritesRef.current;
    }
    await clearDraft();
    router.replace('/(tabs)/record' as any);
  }

  // Saved game video is a Pro feature on the server. Ask the server for the
  // current plan right before uploading, so a free account isn't made to
  // upload a whole game only to be refused. null = unknown (let the server
  // decide; its refusal is caught below too).
  async function fetchServerPlan(): Promise<string | null> {
    try {
      const token = await getToken();
      if (!token) return null;
      const res = await fetch(`${API_BASE}/api/billing/status`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return null;
      const body = await res.json();
      return typeof body?.plan === 'string' ? body.plan : null;
    } catch {
      return null;
    }
  }

  async function saveStatsOnlyWithoutVideo(clientId?: string) {
    // The video can't be attached on the free plan, so drop its upload
    // marker; otherwise the background worker would keep re-uploading it
    // only to be refused again.
    const id = clientId ?? pendingMasterClientIdRef.current ?? undefined;
    if (id) await removePendingMasterUpload(id).catch(() => undefined);
    await doSaveGame(null, id);
  }

  function promptVideoNeedsPro(clientId?: string) {
    setSaving(false);
    setUploadProgress(null);
    Alert.alert(
      'Saving video is a Pro feature',
      "Your stats are safe. Save them now without this game's video, or start a free trial to keep the video too.",
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Start free trial', onPress: () => router.push('/paywall') },
        { text: 'Save stats only', onPress: () => void saveStatsOnlyWithoutVideo(clientId) },
      ],
    );
  }

  // A game can't be saved without a player. Offer to add one right here,
  // keep working, or discard, so the coach is never left with only "OK".
  function promptNoPlayers() {
    Alert.alert(
      'Add a player to save this game',
      'Stats are saved under a player. Add one now and your game and video stay as they are.',
      [
        { text: 'Keep working', style: 'cancel' },
        { text: 'Add a player', onPress: () => { setNewPlayerName(''); setAddPlayerVisible(true); } },
        { text: 'Discard game', style: 'destructive', onPress: () => void discardGameAndExit() },
      ],
    );
  }

  async function handleAddPlayerInGame() {
    const name = newPlayerName.trim();
    if (!name || addingPlayer) return;
    setAddingPlayer(true);
    try {
      await createPlayerMutation.mutateAsync({ data: { name } });
      await qc.invalidateQueries({ queryKey: getListPlayersQueryKey() });
      await refetchPlayers();
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setAddPlayerVisible(false);
      setNewPlayerName('');
    } catch (err: any) {
      const message = err?.data?.error ?? err?.message ?? 'Please try again.';
      Alert.alert('Could not add player', String(message).replace(/^HTTP \d+ [^:]*:\s*/, ''));
    } finally {
      setAddingPlayer(false);
    }
  }

  // Android's back gesture/button acts like the Exit button instead of
  // leaving the game without asking.
  const handleCloseRef = useRef<() => void>(() => {});
  // Only while this screen is focused, so a sheet opened on top (like the
  // upgrade screen) still closes normally with back.
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== 'android') return undefined;
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        handleCloseRef.current();
        return true;
      });
      return () => sub.remove();
    }, []),
  );

  function handleClose() {
    if (!saving) {
      const hasActivity =
        gameStarted ||
        events.length > 0 ||
        seconds > 0 ||
        opponentScore !== 0 ||
        teamScoreAdj !== 0 ||
        Boolean(liveCodeRef.current) ||
        dailyLiveRef.current;
      if (!hasActivity) {
        router.replace('/(tabs)/record' as any);
        return;
      }
      Alert.alert(
        'Exit this game?',
        'You can save the game, keep working, or discard it. Discarding ends Live and removes unsaved stats.',
        [
          { text: 'Keep working', style: 'cancel' },
          { text: 'Save game', onPress: () => void handleSave() },
          { text: 'Discard game', style: 'destructive', onPress: () => void discardGameAndExit() },
        ],
      );
      return;
    }
    void exitWhileUploading();
  }

  handleCloseRef.current = handleClose;

  async function exitWhileUploading() {
    try {
      await leaveScorekeeperUpload({
        persist: async () => {
          const pending = (await loadPendingMasterUploads()).find(
            item => item.clientId === pendingMasterClientIdRef.current,
          );
          if (recordVideo && !dailyRecordingCodeRef.current && (!pending || pending.capturing)) {
            throw new Error('The recording is still being finalized. Please wait a moment and tap Exit again.');
          }
          // Stats are recoverable even if the process dies before the upload
          // response. The same clientId deduplicates both recovery paths.
          const clientId = pending?.clientId ?? pendingMasterClientIdRef.current ?? generateClientId();
          pendingMasterClientIdRef.current = clientId;
          await queueCurrentGame(clientId);
        },
        leave: () => {
          uploadScreenDetachedRef.current = true;
          router.replace('/(tabs)/games' as any);
        },
      });
    } catch (error) {
      Alert.alert('Not ready to leave yet', (error as Error).message);
    }
  }

  // Retry only the concat + save step when the coach taps "Retry merge" after a
  // timeout. Called by the useEffect above once saving===false has been flushed.
  // The clips are already uploaded so we skip straight to concat-segments.
  async function doMergeAndSave(segmentPaths: string[]) {
    const freshToken = { cancelled: false };
    uploadAttemptRef.current = freshToken;
    setSaving(true);
    setUploadProgress(92);
    try {
      const clientId = pendingMasterClientIdRef.current ?? undefined;
      const pending = clientId
        ? (await loadPendingMasterUploads()).find((item) => item.clientId === clientId)
        : undefined;
      const authToken = await getToken();
      const result = await concatSegmentsWithTimeout({
        apiBase: API_BASE,
        token: authToken,
        segmentPaths,
        ...(clientId ? { clientId } : {}),
        ...(pending?.gameId ? { gameId: pending.gameId } : {}),
        ...(dailyRecordingCodeRef.current ? { liveSessionCode: dailyRecordingCodeRef.current } : {}),
        onRetry: () => {
          freshToken.cancelled = true;
          pendingMergeRetryRef.current = segmentPaths;
          setSaving(false);
        },
        onSaveWithoutVideo: () => {
          freshToken.cancelled = true;
          doSaveGame(null);
        },
      });
      if (result.timedOut) {
        setUploadProgress(null);
        return;
      }
      if (freshToken.cancelled) return;
      setUploadProgress(100);
      setUploadProgress(null);
      await doSaveGame(result.videoObjectPath);
    } catch (err: any) {
      setUploadProgress(null);
      console.warn('[RecordingConcat] Foreground merge failed', {
        clientId: pendingMasterClientIdRef.current ?? undefined,
        liveSessionCode: dailyRecordingCodeRef.current ?? undefined,
        pathCount: segmentPaths.length,
        reason: err instanceof Error ? err.message : String(err),
      });
      Alert.alert('Video merge failed', err?.message ?? 'Could not merge clips. Save without video?', [
        { text: 'Cancel', style: 'cancel', onPress: () => setSaving(false) },
        { text: 'Save without video', onPress: () => doSaveGame(null) },
      ]);
    }
  }

  async function handleSave() {
    if (foregroundSaveRef.current) {
      Alert.alert('Game save in progress', 'Please wait for the current transfer to stop, or use Exit.');
      return;
    }
    const work = runScorekeeperSave({
      saving,
      finalized: recordingTerminalIntentRef.current,
      save: beginGameSave,
      retry: retryFinalizedSave,
      busy: () => Alert.alert('Game save in progress', 'You can use Exit to return to your games while the recording uploads.'),
    });
    foregroundSaveRef.current = work;
    try {
      await work;
    } catch (error) {
      setSaving(false);
      setUploadProgress(null);
      Alert.alert('Game could not be saved yet', `${(error as Error).message}\nYour local recording has not been deleted. Tap Save Game to retry.`);
    } finally {
      if (foregroundSaveRef.current === work) foregroundSaveRef.current = null;
    }
  }

  async function beginGameSave() {
    if (!players || (players as any[]).length === 0) {
      promptNoPlayers();
      return;
    }
    const pendingClientId = pendingMasterClientIdRef.current ?? generateClientId();
    const ownsPendingMasterLease = recordVideo && tryAcquirePendingMasterLease(pendingClientId);
    if (recordVideo && !ownsPendingMasterLease) {
      Alert.alert('Recording is still finishing', 'Please wait a moment, then tap End Game again.');
      return;
    }
    if (recordVideo) pendingMasterClientIdRef.current = pendingClientId;
    try {
      await saveWithPendingMasterLease();
    } finally {
      if (ownsPendingMasterLease) releasePendingMasterLease(pendingClientId);
    }
  }

  async function retryFinalizedSave() {
    if (saving) return;
    const pendingClientId = pendingMasterClientIdRef.current ?? generateClientId();
    const ownsPendingMasterLease = recordVideo && tryAcquirePendingMasterLease(pendingClientId);
    if (recordVideo && !ownsPendingMasterLease) {
      Alert.alert('Upload is still finishing', 'Please wait a moment, then retry the upload.');
      return;
    }
    if (recordVideo) pendingMasterClientIdRef.current = pendingClientId;
    // Clear the recovery hold only AFTER acquiring this game's lease.
    setPendingUploadRetryHeld(pendingClientId, false);
    heldUploadRetryRef.current = null;
    try {
      await saveWithPendingMasterLease();
    } finally {
      if (ownsPendingMasterLease) releasePendingMasterLease(pendingClientId);
    }
  }

  async function saveWithPendingMasterLease() {
    setSaving(true);
    // Latch terminal intent before any asynchronous stop/finalization work.
    // A didBecomeActive callback already queued by native recovery must never
    // create another segment after End Game begins.
    recordingTerminalIntentRef.current = true;
    pendingClockStartRef.current = false;
    recordingDesiredRef.current = false;
    unexpectedRecordingResumePendingRef.current = false;
    pendingRecordRef.current = false;

    if (dailyLiveRef.current) {
      setDailyProcessing(true);
      dailyRecordingCodeRef.current = liveCodeRef.current;
      if (dailyLocalCopyActiveRef.current) {
        // Finalize the local segment before the shared capture session is
        // released. Its normal recording journal remains authoritative.
        await settleRecordingForSave();
        await clipWritesRef.current;
      }
      // Daily is stopped before stats are persisted. The recording remains in
      // Daily Cloud; doSaveGame attaches it after the game row is committed.
      dailyRecordingRef.current = await stopDailyBroadcast().catch(() => null);
      await releaseDailySharedVideo();
      dailyLiveRef.current = false;
      setDailyLive(false);
      dailyLocalCopyActiveRef.current = false;
      setDailyLocalCopyActive(false);
    } else if (recordVideo) {
      // Remove all CPU/GPU-heavy Live media before AVFoundation writes the
      // movie trailer, but retain the signaling socket for the final result.
      liveMediaGenerationRef.current += 1;
      closeAllWebRtcPeers();
      stopWebRtcStream();
      await stopMjpegFallback();
      const expectsFinishedEvent =
        recordingStartedRef.current || recordingPromiseRef.current !== null;
      let resolveFinishedEvent!: (details: Record<string, unknown> | null) => void;
      const finishedEvent = new Promise<Record<string, unknown> | null>((resolve) => {
        resolveFinishedEvent = resolve;
      });
      if (expectsFinishedEvent) {
        recordingFinishedForSaveRef.current = resolveFinishedEvent;
      }
      await settleRecordingForSave();
      let finalRecordingDetails: Record<string, unknown> | null = null;
      if (expectsFinishedEvent) {
        finalRecordingDetails = await Promise.race([
          finishedEvent,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000)),
        ]);
        recordingFinishedForSaveRef.current = null;
      }
      if (finalRecordingDetails && liveCodeRef.current) {
        await broadcastClientDiagnosticWithAck(
          'recording-finalized-for-save',
          finalRecordingDetails,
        );
      }
    }

    // End any active broadcast after finalization so viewers get the final
    // score and the server receives the native recording result first.
    const activeLiveCode = liveCodeRef.current ?? liveCode;
    if (activeLiveCode) {
      await stopLiveBroadcast(activeLiveCode);
    }

    // ── Offline shortcut ───────────────────────────────────────────────────
    // When there's no network, skip video upload entirely and queue the game
    // locally.  Video requires a working upload connection so we offer
    // stats-only or cancellation.
    await clipWritesRef.current;
    try {
      // A transient disk error must be retryable without losing the original
      // URI or leaving the End Game action permanently blocked.
      if (recordingSnapshotRef.current?.clientId) {
        await setNativeRecordingContext(recordingSnapshotRef.current);
      }
      clipWriteErrorRef.current = null;
      for (const uri of [...failedClipUrisRef.current]) addRecordedUri(uri);
      await clipWritesRef.current;
    } catch (error) {
      clipWriteErrorRef.current = error;
    }
    if (clipWriteErrorRef.current) {
      setSaving(false);
      recordingTerminalIntentRef.current = false;
      Alert.alert('Recording is kept on this device', String(clipWriteErrorRef.current));
      return;
    }
    if (pendingMasterClientIdRef.current) {
      try {
        if (recordingSnapshotRef.current) await finishFallbackRecording(recordingSnapshotRef.current);
        await updatePendingMasterUpload(pendingMasterClientIdRef.current, { capturing: false });
        setPendingRecordingActive(pendingMasterClientIdRef.current, false);
      } catch (error) {
        setSaving(false);
        recordingTerminalIntentRef.current = false;
        Alert.alert('Could not finish the recovery record', 'Footage has not been deleted. Keep this screen open and retry End Game. ' + (error as Error).message);
        return;
      }
    }
    if (!isOnlineRef.current) {
      if (recordVideo && recordedUrisRef.current.length > 0) {
        const clientId = pendingMasterClientIdRef.current ?? generateClientId();
        try {
          await enqueuePendingMasterUpload({
            uris: recordedUrisRef.current,
            teamId: Number(teamId), teamName: teamName as string,
            opponent: opponent as string, date: date as string,
            teamScore, opponentScore, stats, events, clientId,
            liveSessionCode: dailyRecordingCodeRef.current ?? undefined,
            savedAt: new Date().toISOString(), capturing: false,
          });
          pendingMasterClientIdRef.current = clientId;
          await clearDraft();
          setSaving(false);
          Alert.alert('Game saved for upload', 'Your full-game recording is queued on this device. Reopen the app on cellular or Wi-Fi to resume the upload.', [
            { text: 'OK', onPress: () => router.replace('/(tabs)/games' as any) },
          ]);
        } catch {
          Alert.alert('Could not save recording', 'Storage could not save this recording for retry. Keep this screen open and try End Game again.');
        }
      } else {
        setSaving(true);
        doSaveGame(null);
      }
      return;
    }

    // Create a fresh per-attempt token. The async stages below close over this
    // object, so a subsequent attempt's fresh token can never un-cancel us.
    const attemptToken = { cancelled: false };
    uploadAttemptRef.current = attemptToken;
    setSaving(true);
    try {
      let videoObjectPath: string | null = null;
      let pendingClientId: string | undefined;
      // On newer iOS builds, upload the same-session local master first.
      // When no local clip is available, the Daily recording remains the
      // fallback attached through liveSessionCode.
      if (recordVideo && (!dailyRecordingCodeRef.current || recordedUrisRef.current.length > 0)) {
        if (recordedUrisRef.current.length === 0) {
          showNoVideoAlert(recordingStartedRef.current, setSaving, doSaveGame);
          return;
        }
        if ((await fetchServerPlan()) === 'free') {
          promptVideoNeedsPro();
          return;
        }

        let previousGameId: number | undefined;
        try {
          const uris = recordedUrisRef.current;
          const previous = (await loadPendingMasterUploads()).find((item) => item.clientId === pendingMasterClientIdRef.current);
          previousGameId = previous?.gameId;
          const uploadedPaths: string[] = [...(previous?.uploadedPaths ?? [])];

          // Persist video URIs + game data now — before any bytes are sent.
          // If the upload is cancelled or the app is killed, the games tab can
          // offer recovery so nothing is permanently lost.
          const clientId = pendingMasterClientIdRef.current ?? generateClientId();
          pendingClientId = clientId;
          await enqueuePendingMasterUpload({
            uris,
            teamId: Number(teamId),
            teamName: teamName as string,
            opponent: opponent as string,
            date: date as string,
            teamScore,
            opponentScore,
            stats,
            events,
            clientId,
            ...(previous?.gameId ? { gameId: previous.gameId } : {}),
            liveSessionCode: dailyRecordingCodeRef.current ?? undefined,
            expectedRecordingDurationMs: expectedRecordingDurationMs(),
            savedAt: new Date().toISOString(), capturing: false, uploadedPaths,
          });
          pendingMasterClientIdRef.current = clientId;

          setUploadProgress(0);
          stallAlertActiveRef.current = false;
          stallFiredOnceRef.current = false;

          // Stall callback: called by uploadVideoFile when real XHR progress
          // hasn't advanced for ~45 s. Shows a non-blocking alert so the coach
          // can decide to keep waiting, save without video, or cancel the upload.
          // Guards against duplicate alerts if progress stays frozen:
          //   • stallAlertActiveRef prevents re-entry while the alert is visible.
          //   • stallFiredOnceRef prevents a second alert after 'Keep waiting' —
          //     the coach has already been warned; re-alerting every 45 s only
          //     increases anxiety without providing new information.
          const warnUploadStall = makeUploadStallHandler({
            stallAlertActiveRef,
            stallFiredOnceRef,
            attemptToken,
            uploadXhrRef,
            setUploadProgress,
            setSaving,
            doSaveGame,
            handleCancelUpload,
          });
          const onUploadStall = () => {
            if (!uploadScreenDetachedRef.current) warnUploadStall();
          };

          for (let i = uploadedPaths.length; i < uris.length; i++) {
            // Scale overall progress: each clip gets an equal slice of 0–90 %
            const segStart = Math.round((i / uris.length) * 90);
            const segEnd   = Math.round(((i + 1) / uris.length) * 90);
            const p = await uploadVideoFile(
              uris[i],
              (body) => requestUploadUrlMutation.mutateAsync({ data: body }),
              (pct) => setUploadProgress(segStart + Math.round((pct / 100) * (segEnd - segStart))),
              uploadXhrRef,
              attemptToken,
              onUploadStall,
              {
                clientId,
                ...(previous?.gameId ? { gameId: previous.gameId } : {}),
                ...(dailyRecordingCodeRef.current ? { liveSessionCode: dailyRecordingCodeRef.current } : {}),
              },
            );
            if (attemptToken.cancelled) return;
            uploadedPaths.push(p);
            await updatePendingMasterUpload(clientId, { uploadedPaths });
          }

          if (attemptToken.cancelled) return;

          if (uploadedPaths.length === 1) {
            videoObjectPath = uploadedPaths[0];
            setUploadProgress(100);
          } else {
            // Multiple clips from camera flips or native session recovery are
            // concatenated server-side. The longer timeout covers full games
            // made from many interruption checkpoints.
            // surfaces "Retry merge" / "Save without video" if the server hangs.
            setUploadProgress(92);
            const token = await getToken();
            const concatResult = await concatSegmentsWithTimeout({
              apiBase: API_BASE,
              token,
              segmentPaths: uploadedPaths,
              clientId,
              ...(previous?.gameId ? { gameId: previous.gameId } : {}),
              ...(dailyRecordingCodeRef.current ? { liveSessionCode: dailyRecordingCodeRef.current } : {}),
              onRetry: () => {
                // Can't call handleSave() here — the closure sees saving===true
                // and returns immediately.  Store the paths so the useEffect
                // above can re-run just the concat + doSaveGame once React
                // flushes the saving===false state update.
                attemptToken.cancelled = true;
                pendingMergeRetryRef.current = uploadedPaths;
                setSaving(false);
              },
              onSaveWithoutVideo: () => {
                attemptToken.cancelled = true;
                doSaveGame(null);
              },
            });
            if (concatResult.timedOut) {
              setUploadProgress(null);
              return;
            }
            videoObjectPath = concatResult.videoObjectPath;
            setUploadProgress(100);
          }
          await updatePendingMasterUpload(clientId, { uploadedPaths, videoObjectPath: videoObjectPath! });

          setUploadProgress(null);
          // Guard: if cancel was pressed just as the last upload finished, honour
          // the cancellation and let handleCancelUpload's alert drive next action.
          if (attemptToken.cancelled) return;
        } catch (uploadErr: any) {
          // Silently return if the coach deliberately cancelled — handleCancelUpload
          // already reset state and showed the "save without video" prompt.
          if (attemptToken.cancelled) return;
          console.warn('[RecordingUpload] Foreground local master transfer failed', {
            clientId: pendingClientId,
            gameId: previousGameId,
            liveSessionCode: dailyRecordingCodeRef.current ?? undefined,
            segmentCount: recordedUrisRef.current.length,
            reason: uploadErr instanceof Error ? uploadErr.message : String(uploadErr),
          });
          setUploadProgress(null);
          setSaving(false);
          if (uploadScreenDetachedRef.current) {
            // The app-wide recovery worker retries after this lease releases.
            // Do not display a stale screen's alert over the tabs.
            console.warn('[RecordingUpload] Kept for retry:', uploadErr);
            return;
          }
          Alert.alert(
            'Recording upload needs retry',
            `${uploadErr?.message ?? 'The recording could not be uploaded.'}\nThe local recording is kept. Save your stats now and the video will retry automatically.`,
            [
              { text: 'Retry later', style: 'cancel' },
              { text: 'Save Game', style: 'default', onPress: () => void doSaveGame(null) },
            ],
          );
          return;
        }
      }
      await doSaveGame(videoObjectPath, pendingClientId);
    } catch (err: any) {
      setUploadProgress(null);
      if (!uploadScreenDetachedRef.current) Alert.alert('Save failed', err?.message ?? 'Could not save game');
      setSaving(false);
    }
  }

  /**
   * Builds the QueuedGame payload from current state and persists it locally.
   * Accepts the `clientId` that was generated at the start of the save attempt
   * so that a retry after a dropped-response scenario can hit the server's
   * ON CONFLICT DO NOTHING path rather than creating a duplicate game.
   */
  async function queueCurrentGame(clientId: string): Promise<void> {
    const statLines = (players as any[]).map((p: any) => {
      const line = stats[p.id] ?? defaultLine();
      return { playerId: p.id, ...line };
    });
    const result = teamScore > opponentScore ? 'W' : 'L';
    // queueGame throws on AsyncStorage failure — let it propagate so the
    // caller can alert the coach instead of silently losing data.
    await queueGame({
      clientId,
      teamId: Number(teamId),
      opponent: opponent as string,
      date: date as string,
      result,
      teamScore,
      opponentScore,
      stats: statLines,
      events: serializeGameEvents(events),
      liveSessionCode: dailyRecordingCodeRef.current ?? undefined,
      expectedRecordingDurationMs: expectedRecordingDurationMs(),
      queuedAt: new Date().toISOString(),
    });
    await clearDraft();
    // A recorded master has its own durable upload marker. Never delete it
    // while queuing stats after a network failure.
  }

  async function doSaveGame(videoObjectPath: string | null, existingClientId?: string) {
    setSaving(true);
    // Generate ONE stable ID for this entire save attempt.  The same ID is:
    //   • sent in the online POST body so the server stores it as client_game_id
    //   • used by onNetworkFailure when queuing locally after a dropped response
    //   • used by the offline-only path below
    // This ensures a retry of a queued game finds the already-created server row
    // via ON CONFLICT DO NOTHING instead of inserting a duplicate.
    // If a coach elects to save stats while a recorded master is pending, use
    // the marker's same idempotency key. The recovery worker's POST then finds
    // this exact game and PATCH attaches the master rather than making a twin.
    const saveClientId = existingClientId ?? pendingMasterClientIdRef.current ?? generateClientId();
    pendingMasterClientIdRef.current = saveClientId;
    const liveSessionCode = dailyRecordingCodeRef.current ?? undefined;

    // ── Offline path: queue locally and navigate back ─────────────────────
    // Only available for stats-only saves (no video) — video upload requires
    // an active connection and is automatically skipped when offline.
    if (!isOnlineRef.current && !videoObjectPath) {
      return (async () => {
        try {
          await queueCurrentGame(saveClientId);
          Alert.alert(
            'Game saved locally',
            'Your stats are saved on this device and will sync automatically when your connection returns.',
            [{
              text: 'OK',
              onPress: () => router.replace('/(tabs)/games' as any),
            }],
          );
        } catch {
          Alert.alert('Save failed', 'Could not save game locally — storage may be full. Please try again.');
        } finally {
          setSaving(false);
        }
      })();
    }

    // ── Online path: save to server ────────────────────────────────────────
    return saveGame(videoObjectPath, {
      players: (players as any[]),
      stats,
      teamScore,
      opponentScore,
      teamId: Number(teamId),
      opponent: opponent as string,
      date: date as string,
      events,
      liveSessionCode,
      expectedRecordingDurationMs: expectedRecordingDurationMs(),
      // Pass the stable ID so the server can store it and detect replays.
      clientId: saveClientId,
      onUpgradeRequired: () => promptVideoNeedsPro(saveClientId),
      createGameMutateAsync: (args) => createGame.mutateAsync(args as any),
      invalidateQueries: (opts) => qc.invalidateQueries(opts),
      routerReplace: async (path) => {
        // Only remove this game's marker after the attached video is confirmed.
        // A stats-only save leaves its local movie queued for later attachment.
        // onVideoAttached owns cleanup after BOTH reel requests are accepted.
        await clearDraft();
        if (!uploadScreenDetachedRef.current) router.replace(path as any);
      },
      // Both server endpoints are idempotent: a retry sees an existing
      // processing job instead of creating a duplicate.  This runs only after
      // create-game confirms the master is attached.
      onVideoAttached: async (gameId) => {
        if (!videoObjectPath) return;
        // Keep the just-finalized native movie available after navigation.
        // One continuous local file can play immediately while the uploaded
        // copy is still being optimized; multi-segment games use the merged
        // server copy so Film Room never presents only part of the game.
        // Durable foreground transition: a crash after server linkage but
        // before navigation leaves the worker with the exact game/path.
        if (pendingMasterClientIdRef.current) {
          await updatePendingMasterUpload(pendingMasterClientIdRef.current, { gameId, videoObjectPath });
        }
        const pending = (await loadPendingMasterUploads()).find((item) => item.clientId === saveClientId);
        if (pending) {
          try {
            // Use the very same state machine as relaunch recovery. It
            // explicitly confirms PATCH attachment before deleting any file.
            await syncPendingMasterUpload(pending, {
              apiBase: API_BASE, getToken,
              requestUploadUrl: (body) => requestUploadUrlMutation.mutateAsync({ data: body }),
            });
            pendingMasterClientIdRef.current = null;
          } catch (error) {
            if (!uploadScreenDetachedRef.current) Alert.alert('Game saved; video finishing', 'Video attachment and reel requests remain queued on this device and will retry automatically when connected.');
            console.warn('[ReelStart] Deferred:', error);
          }
        }
      },
      onSaveSuccess: async () => {
        void noteSavedGame();
        dailyRecordingRef.current = null;
        dailyRecordingCodeRef.current = null;
        dailyCredentialsRef.current = null;
        dailyLocalCopyActiveRef.current = false;
        dailyLocalCopyUsedRef.current = false;
        setDailyLocalCopyActive(false);
        setDailyProcessing(false);
      },
      setSaving,
      // If the network drops between tapping "End Game" and the POST completing,
      // queue the game locally using the SAME clientId so the server-side
      // ON CONFLICT DO NOTHING deduplicates the replay if the row was already
      // committed before the response was lost.
      onNetworkFailure: async () => {
        try {
          await queueCurrentGame(saveClientId);
          Alert.alert(
            'Connection lost — game saved locally',
            'Stats are saved on this device and will sync automatically when your connection returns.',
            [{ text: 'OK', onPress: () => router.replace('/(tabs)/games' as any) }],
          );
        } catch {
          Alert.alert(
            'Save failed',
            'Connection lost and local storage failed. Please screenshot your stats and try again.',
          );
        }
      },
    });
  }

  async function handleCancelUpload() {
    if (cancelInProgressRef.current) return;
    cancelInProgressRef.current = true;
    setCancellingUpload(true);
    // Mark the current attempt's token first so every in-flight async stage sees
    // it — even if the XHR doesn't exist yet (fetch/presign phase). Because each
    // handleSave() captures its own token object by closure, a subsequent save
    // attempt's fresh token is unaffected by this mutation.
    await cancelScorekeeperUpload({
      holdRecovery: () => {
        const clientId = pendingMasterClientIdRef.current;
        if (clientId) {
          heldUploadRetryRef.current = clientId;
          setPendingUploadRetryHeld(clientId, true);
        }
      },
      cancel: () => {
        if (uploadAttemptRef.current) uploadAttemptRef.current.cancelled = true;
        uploadXhrRef.current?.abort();
      },
      settled: foregroundSaveRef.current,
    });
    setUploadProgress(null);
    setSaving(false);
    setCancellingUpload(false);
    cancelInProgressRef.current = false;
    if (uploadScreenDetachedRef.current) return;
    Alert.alert(
      'Upload cancelled',
      'Your recording is still on this device. Retry the upload, or save your stats now without video.',
      [
        {
          text: 'Retry upload',
          style: 'default',
          onPress: () => {
            // The state-backed generation guarantees a new render even though
            // saving was already cleared before this alert action runs.
            setUploadRetryGeneration((generation) => generation + 1);
          },
        },
        { text: 'Save without video', onPress: () => doSaveGame(null) },
        { text: 'Dismiss', style: 'cancel' },
      ],
    );
  }

  function confirmSave() {
    if (!players || (players as any[]).length === 0) {
      promptNoPlayers();
      return;
    }
    Alert.alert(
      'Save Game',
      `${teamName} ${teamScore} – ${opponentScore} ${opponent}. Save?`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Save', style: 'default', onPress: handleSave },
      ],
    );
  }

  // Orientation is owned by the OS / app orientation lock; layout always
  // follows the real screen dimensions.
  const isLandscape = sw > sh;
  const courtsideLayout = computeCourtsideLayout({
    width: sw,
    height: sh,
    fontScale,
    topInset: insets.top,
    horizontalInset: isLandscape ? insets.right : insets.left + insets.right,
    previewVisible,
    recordVideo,
  });
  const isTablet = courtsideLayout.isTablet;

  const styles = makeStyles(colors, insets, courtsideLayout);
  const cameraReady = recordVideo && !dailyLive && (
    sharedCameraMode
      ? hoopsCameraPermission?.camera === 'granted' && hoopsCameraPermission?.microphone === 'granted'
      : cameraPermission?.granted && micPermission?.granted
  );
  const selectedLine = selectedPlayerId ? (stats[selectedPlayerId] ?? defaultLine()) : null;
  const recordingClock = formatTime(Math.max(0, Math.floor(recordingElapsedSeconds)));
  const recordingActive = isRecording || dailyLive;
  const toolIconSize = isTablet ? 26 : 22;

  if (playersLoading) {
    return (
      <View style={[styles.root, styles.centered]}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  const SHOT_COLUMNS = [
    { label: '2PT', madeKey: 'twoMade',   attKey: 'twoAttempted',   statField: 'twoMade' },
    { label: '3PT', madeKey: 'threeMade', attKey: 'threeAttempted', statField: 'threeMade' },
    { label: 'FT',  madeKey: 'ftMade',    attKey: 'ftAttempted',    statField: 'ftMade' },
  ] as const;
  const COUNT_STATS = [
    { label: 'REB', field: 'rebounds',  color: 'primary' },
    { label: 'AST', field: 'assists',   color: 'primary' },
    { label: 'STL', field: 'steals',    color: 'primary' },
    { label: 'BLK', field: 'blocks',    color: 'primary' },
    { label: 'TO',  field: 'turnovers', color: 'destructive' },
  ] as const;

  // ── Shared: scoreboard (clock strip + one row per team) ──
  // Rendered OUTSIDE the camera preview so the framing stays fully visible.
  const scoreboardPanel = (
    <View style={[styles.scorePanel, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={styles.clockStrip}>
        <TouchableOpacity
          onPress={handleClose}
          style={[styles.closeBtn, { borderColor: colors.foreground + '55', backgroundColor: colors.muted }]}
          accessibilityRole="button"
          accessibilityLabel="Exit game"
        >
          <Ionicons name="close" size={20} color={colors.foreground} />
          <Text style={[styles.closeBtnText, { color: colors.foreground }]}>Exit</Text>
        </TouchableOpacity>
        <View style={styles.clockReadout}>
          <Text style={[styles.timer, { color: colors.foreground }]}>{formatTime(seconds)}</Text>
          {recordVideo && recordingActive && (
            <View style={styles.recInline}>
              <View style={styles.recDot} />
              <Text style={styles.recInlineText}>REC {recordingClock}</Text>
            </View>
          )}
        </View>
        <TouchableOpacity
          onPress={handleStartStop}
          accessibilityRole="button"
          accessibilityLabel={running ? 'Pause game clock' : 'Start game clock'}
          style={[styles.timerBtn, { backgroundColor: running ? colors.muted : colors.primary }]}
        >
          <Ionicons name={running ? 'pause' : 'play'} size={isTablet ? 30 : 26} color="#fff" />
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => { setHalf((h) => (h === 1 ? 2 : 1)); Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); }}
          accessibilityRole="button"
          accessibilityLabel={`Half: ${half === 1 ? 'first' : 'second'}. Tap to switch.`}
          style={[styles.halfBtn, { borderColor: colors.border }]}
        >
          <Text style={[styles.halfText, { color: colors.foreground }]}>{half === 1 ? '1st' : '2nd'}</Text>
        </TouchableOpacity>
      </View>

      {recordVideo && (!dailyLive || dailyLocalCopyActive) && (isRecording || isVideoPaused) && (
        <View style={[styles.videoCaptureRow, isVideoPaused && styles.videoPausedState]}>
          <View style={styles.videoCaptureState}>
            <Ionicons
              name={isVideoPaused ? 'pause-circle' : 'radio-button-on'}
              size={17}
              color={isVideoPaused ? '#FBBF24' : '#EF4444'}
            />
            <Text style={[styles.clockPausedText, isVideoPaused && styles.videoPausedText]}>
              {isVideoPaused
                ? 'Video paused — scoring continues'
                : !running
                  ? 'Clock paused — video still recording'
                  : `Video recording · ${recordingClock}`}
            </Text>
          </View>
          <TouchableOpacity
            testID={isVideoPaused ? 'resume-video' : 'pause-video'}
            accessibilityRole="button"
            accessibilityLabel={isVideoPaused ? 'Resume video' : 'Pause video'}
            disabled={recordingStartPendingRef.current || saving}
            onPress={() => {
              if (isVideoPaused) resumeRecordingVideo();
              else void pauseRecordingVideo();
            }}
            style={[styles.videoCaptureAction, { backgroundColor: isVideoPaused ? colors.primary : colors.muted }]}
          >
            <Ionicons
              name={isVideoPaused ? 'play' : 'pause'}
              size={16}
              color={isVideoPaused ? '#fff' : colors.foreground}
            />
            <Text style={[styles.videoCaptureActionText, { color: isVideoPaused ? '#fff' : colors.foreground }]}>
              {isVideoPaused ? 'Resume video' : 'Pause video'}
            </Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Our score — tap +1/+2/+3 to credit quick points not tracked to a player */}
      <View style={[styles.teamRow, { borderTopColor: colors.border }]}>
        <View style={styles.teamRowInfo}>
          <Text style={[styles.teamLabel, { color: colors.mutedForeground }]} numberOfLines={2}>{teamName}</Text>
          <Text style={[styles.scoreNum, { color: colors.foreground }]}>{teamScore}</Text>
        </View>
        {recordVideo && (
          <View style={styles.teamRowBtns}>
            <TouchableOpacity
              onPress={() => { setTeamScoreAdj((s) => (teamScore > 0 ? s - 1 : s)); Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); }}
              disabled={teamScore === 0}
              accessibilityLabel={`Remove one point from ${teamName}`}
              style={[styles.oppBtn, { backgroundColor: colors.muted, opacity: teamScore === 0 ? 0.35 : 1 }]}
            >
              <Text style={[styles.oppBtnText, { color: colors.foreground }]}>−</Text>
            </TouchableOpacity>
            {([1, 2, 3] as const).map((pts) => (
              <TouchableOpacity
                key={pts}
                onPress={() => { setTeamScoreAdj((s) => s + pts); Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); }}
                accessibilityLabel={`Add ${pts} to ${teamName}`}
                style={[styles.oppQuickBtn, { backgroundColor: colors.primary + '20', borderColor: colors.primary + '50' }]}
              >
                <Text style={[styles.oppQuickBtnText, { color: colors.primary }]}>+{pts}</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}
      </View>

      {/* Opponent score — mirrors our quick-score controls */}
      <View style={[styles.teamRow, { borderTopColor: colors.border }]}>
        <View style={styles.teamRowInfo}>
          <Text style={[styles.teamLabel, { color: colors.mutedForeground }]} numberOfLines={2}>{opponent}</Text>
          <Text style={[styles.scoreNum, { color: colors.foreground }]}>{opponentScore}</Text>
        </View>
        <View style={styles.teamRowBtns}>
          <TouchableOpacity
            onPress={() => { setOpponentScore((s) => Math.max(0, s - 1)); Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); }}
            disabled={opponentScore === 0}
            accessibilityLabel={`Remove one point from ${opponent}`}
            style={[styles.oppBtn, { backgroundColor: colors.muted, opacity: opponentScore === 0 ? 0.35 : 1 }]}
          >
            <Text style={[styles.oppBtnText, { color: colors.foreground }]}>−</Text>
          </TouchableOpacity>
          {([1, 2, 3] as const).map((pts) => (
            <TouchableOpacity
              key={pts}
              onPress={() => { setOpponentScore((s) => s + pts); Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); }}
              accessibilityLabel={`Add ${pts} to ${opponent}`}
              style={[styles.oppQuickBtn, { backgroundColor: colors.primary + '20', borderColor: colors.primary + '50' }]}
            >
              <Text style={[styles.oppQuickBtnText, { color: colors.primary }]}>+{pts}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>
    </View>
  );

  // ── Camera toolbar ──
  // Dedicated horizontally-scrollable strip outside the preview so no control
  // covers the court framing. Handlers are unchanged from the overlay version.
  const cameraToolbar = recordVideo && previewVisible && (cameraReady || dailyLive) ? (
    <View style={[styles.camToolbarWrap, { borderColor: colors.border }]}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.camToolbar}
      >
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={isLive ? 'Live broadcast options' : 'Go Live'}
          onPress={() => {
            if (isLive) {
              setShowGoLiveSheet(true);
              return;
            }
            if (recordingStartedRef.current || isRecording) {
              showCameraNotice('Recording protected — start Live before recording.');
              void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
              return;
            }
            setShowLiveModePicker(true);
          }}
          activeOpacity={0.75}
          disabled={liveLoading}
          style={[
            styles.camToolBtn,
            styles.camToolBtnWide,
            { backgroundColor: isLive ? 'rgba(239,68,68,0.85)' : colors.muted, borderColor: colors.border },
            isRecording && { opacity: 0.48 },
          ]}
        >
          {liveLoading ? (
            <ActivityIndicator size="small" color="#fff" />
          ) : isRecording && !isLive ? (
            <Ionicons name="lock-closed" size={toolIconSize} color={colors.foreground} />
          ) : isLive ? (
            <Ionicons name="radio" size={toolIconSize} color="#fff" />
          ) : (
            <Ionicons name="radio-outline" size={toolIconSize} color={colors.foreground} />
          )}
          <Text style={[styles.camToolText, { color: isLive ? '#fff' : colors.foreground }]}>
            {isLive ? 'LIVE' : 'GO LIVE'}
          </Text>
        </TouchableOpacity>

        {/* Flip front/back — always enabled; prompts to save clip while recording */}
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Flip camera"
          onPress={() => {
            if (dailyLive) {
              if (dailyLocalCopyActiveRef.current) {
                toggleCameraFacing();
                return;
              }
              void cycleDailyCamera()
                .then((facing) => {
                  if (facing) setCameraFacing(facing);
                  return setDailyCameraZoom(cameraZoom);
                })
                .then(() => {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                })
                .catch((error) => {
                  Alert.alert('Camera switch failed', error instanceof Error ? error.message : 'Could not switch cameras.');
                });
              return;
            }
            toggleCameraFacing();
          }}
          activeOpacity={0.75}
          style={[
            styles.camToolBtn,
            { backgroundColor: colors.muted, borderColor: colors.border },
            isRecording && isTablet && { opacity: 0.4 },
          ]}
        >
          <Ionicons name="camera-reverse" size={toolIconSize} color={colors.foreground} />
          <Text style={[styles.camToolText, { color: colors.foreground }]}>Flip</Text>
        </TouchableOpacity>

        {/* Mute / unmute mic */}
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={micMuted ? 'Unmute microphone' : 'Mute microphone'}
          onPress={() => {
            if (!dailyLive && isRecording && isTablet) {
              Alert.alert('Recording in progress', 'Microphone settings apply when the next recording starts.');
              return;
            }
            const nextMuted = !micMuted;
            setMicMuted(nextMuted);
            if (dailyLive) setDailyMicrophoneMuted(nextMuted);
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          }}
          activeOpacity={0.75}
          style={[
            styles.camToolBtn,
            { backgroundColor: micMuted ? 'rgba(239,68,68,0.75)' : colors.muted, borderColor: colors.border },
            !dailyLive && isRecording && isTablet && { opacity: 0.4 },
          ]}
        >
          <Ionicons name={micMuted ? 'mic-off' : 'mic'} size={toolIconSize} color={micMuted ? '#fff' : colors.foreground} />
          <Text style={[styles.camToolText, { color: micMuted ? '#fff' : colors.foreground }]}>{micMuted ? 'Muted' : 'Mic'}</Text>
        </TouchableOpacity>

        <View style={[styles.camToolDivider, { backgroundColor: colors.border }]} />

        <TouchableOpacity
          testID="camera-zoom-out"
          accessibilityRole="button"
          accessibilityLabel="Zoom camera out"
          disabled={cameraZoom <= 0}
          onPress={() => adjustCameraZoom(-CAMERA_ZOOM_STEP)}
          activeOpacity={0.75}
          style={[styles.camToolBtn, { backgroundColor: colors.muted, borderColor: colors.border }, cameraZoom <= 0 && styles.zoomControlBtnDisabled]}
        >
          <Ionicons name="remove" size={toolIconSize} color={colors.foreground} />
          <Text style={[styles.camToolText, { color: colors.foreground }]}>Wider</Text>
        </TouchableOpacity>
        <View style={styles.zoomControlLevel}>
          <Text style={[styles.zoomControlLevelText, { color: colors.foreground }]}>{(1 + cameraZoom * 4).toFixed(1)}×</Text>
        </View>
        <TouchableOpacity
          testID="camera-zoom-in"
          accessibilityRole="button"
          accessibilityLabel="Zoom camera in"
          disabled={cameraZoom >= 1}
          onPress={() => adjustCameraZoom(CAMERA_ZOOM_STEP)}
          activeOpacity={0.75}
          style={[styles.camToolBtn, { backgroundColor: colors.muted, borderColor: colors.border }, cameraZoom >= 1 && styles.zoomControlBtnDisabled]}
        >
          <Ionicons name="add" size={toolIconSize} color={colors.foreground} />
          <Text style={[styles.camToolText, { color: colors.foreground }]}>Closer</Text>
        </TouchableOpacity>

        <View style={[styles.camToolDivider, { backgroundColor: colors.border }]} />

        {/* Dismiss preview — recording keeps running */}
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Hide camera preview"
          onPress={togglePreview}
          activeOpacity={0.75}
          style={[styles.camToolBtn, { backgroundColor: colors.muted, borderColor: colors.border }]}
        >
          <Ionicons name="eye-off" size={toolIconSize} color={colors.foreground} />
          <Text style={[styles.camToolText, { color: colors.foreground }]}>Hide</Text>
        </TouchableOpacity>
      </ScrollView>
    </View>
  ) : null;

  // ── Shared: stat area ──
  // Camera visible → compact (denser) grid; camera hidden → full cards. Both
  // keep every control at or above the courtside minimum and scroll freely.
  const cameraCompact = recordVideo && previewVisible;

  const renderUndoPair = (s: typeof SHOT_COLUMNS[number], made: number, hasMiss: boolean) => (
    <View style={styles.undoRow}>
      <TouchableOpacity
        onPress={() => handleShoot('undoMake', s.madeKey as any, s.attKey as any, s.statField)}
        disabled={made === 0}
        activeOpacity={0.7}
        accessibilityLabel={`Undo ${s.label} make`}
        style={[styles.undoBtn, { borderColor: colors.border, opacity: made === 0 ? 0.3 : 1 }]}
      >
        <Text style={[styles.undoBtnText, { color: colors.mutedForeground }]}>−Make</Text>
      </TouchableOpacity>
      <TouchableOpacity
        onPress={() => handleShoot('undoMiss', s.madeKey as any, s.attKey as any, s.statField)}
        disabled={!hasMiss}
        activeOpacity={0.7}
        accessibilityLabel={`Undo ${s.label} miss`}
        style={[styles.undoBtn, { borderColor: colors.border, opacity: hasMiss ? 1 : 0.3 }]}
      >
        <Text style={[styles.undoBtnText, { color: colors.mutedForeground }]}>−Miss</Text>
      </TouchableOpacity>
    </View>
  );

  const countGrid = selectedLine ? (
    <View style={styles.countGrid}>
      {COUNT_STATS.map((s) => {
        const val = (selectedLine[s.field as keyof StatLine] as number);
        const accent = s.color === 'destructive' ? colors.destructive : colors.primary;
        return (
          <View key={s.label} style={[styles.countCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={styles.countHead}>
              <Text style={[styles.countLabel, { color: colors.mutedForeground }]}>{s.label}</Text>
              <Text style={[styles.countValue, { color: accent }]}>{val}</Text>
            </View>
            <View style={styles.countBtns}>
              <TouchableOpacity
                onPress={() => handleCount(s.field as keyof StatLine, -1)}
                disabled={val === 0}
                activeOpacity={0.7}
                accessibilityLabel={`Remove ${s.label}`}
                style={[styles.countBtn, { backgroundColor: colors.muted, opacity: val === 0 ? 0.3 : 1 }]}
              >
                <Text style={[styles.countBtnText, { color: colors.mutedForeground }]}>−</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => handleCount(s.field as keyof StatLine, 1)}
                activeOpacity={0.7}
                accessibilityLabel={`Add ${s.label}`}
                style={[styles.countBtn, { backgroundColor: accent + '20', borderColor: accent + '40', borderWidth: 1 }]}
              >
                <Text style={[styles.countBtnText, { color: accent }]}>+</Text>
              </TouchableOpacity>
            </View>
          </View>
        );
      })}
    </View>
  ) : null;

  const statArea = (
    <>
      {/* ── Offline banner ─────────────────────────────────────────────────── */}
      {!isOnline && (
        <View style={[styles.offlineBanner, { backgroundColor: '#78350f', borderBottomColor: '#92400e' }]}>
          <Ionicons name="cloud-offline-outline" size={14} color="#fde68a" />
          <Text style={styles.offlineBannerText}>Stats saving locally — will sync when connected</Text>
        </View>
      )}

      {!saving && cameraToolbar}

      <ScrollView
        style={[styles.statScroll, saving && { display: 'none' }]}
        contentContainerStyle={[styles.statContent, cameraCompact && styles.statContentCompact]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {scoreboardPanel}

        {/* Camera hidden badge — subtle reminder that recording is still running */}
        {recordVideo && !previewVisible && (
          <View style={[styles.cameraHiddenBadge, { backgroundColor: colors.muted, borderColor: colors.border }]}>
            {recordingActive ? <View style={styles.recDot} /> : <Ionicons name="videocam" size={12} color={colors.mutedForeground} />}
            <Text style={[styles.cameraHiddenText, { color: recordingActive ? '#EF4444' : colors.mutedForeground }]}>
              {recordingActive ? `REC ${recordingClock} — camera hidden` : 'Camera hidden'}
            </Text>
          </View>
        )}

        {/* Player selector */}
        <View style={[styles.playerBar, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <FlatList
            horizontal
            style={{ flexGrow: 0, flexShrink: 0 }}
            data={players as any[]}
            keyExtractor={(p) => String(p.id)}
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.playerBarContent}
            renderItem={({ item: p }) => {
              const isSelected = selectedPlayerId === p.id;
              const pts = calcPoints(stats[p.id] ?? defaultLine());
              return (
                <TouchableOpacity
                  onPress={() => {
                    setSelectedPlayerId(p.id);
                    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                  }}
                  activeOpacity={0.7}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isSelected }}
                  accessibilityLabel={`${p.name}, ${pts} points`}
                  style={[
                    styles.playerChip,
                    {
                      backgroundColor: isSelected ? colors.primary : colors.muted,
                      borderColor: isSelected ? colors.primary : colors.border,
                    },
                  ]}
                >
                  <Text style={[styles.playerChipName, { color: isSelected ? '#fff' : colors.foreground }]} numberOfLines={1}>
                    {p.name.split(' ')[0]}
                  </Text>
                  <Text style={[styles.playerChipPts, { color: isSelected ? 'rgba(255,255,255,0.75)' : colors.mutedForeground }]}>
                    {pts}
                  </Text>
                </TouchableOpacity>
              );
            }}
          />
        </View>

        {!selectedPlayerId || !selectedLine ? (
          <View style={styles.noPlayerBox}>
            <Ionicons name="person-circle-outline" size={28} color={colors.mutedForeground} />
            <Text style={[styles.noPlayerText, { color: colors.mutedForeground }]}>
              Select a player above to track stats
            </Text>
          </View>
        ) : cameraCompact ? (
          /* ─── COMPACT MODE: shared make/miss rows across all three shot types ─── */
          <>
            <View style={styles.compactShootGrid}>
              <View style={styles.compactBtnRow}>
                {SHOT_COLUMNS.map((s) => {
                  const made = (selectedLine[s.madeKey as keyof StatLine] as number);
                  const att  = (selectedLine[s.attKey  as keyof StatLine] as number);
                  return (
                    <View key={s.label} style={styles.compactShootHeaderCell}>
                      <Text style={[styles.compactShootLabel, { color: colors.mutedForeground }]}>{s.label}</Text>
                      <Text style={[styles.compactShootCount, { color: colors.foreground }]}>{made}/{att}</Text>
                    </View>
                  );
                })}
              </View>
              <View style={styles.compactBtnRow}>
                {SHOT_COLUMNS.map((s) => (
                  <TouchableOpacity
                    key={s.label}
                    onPress={() => handleShoot('make', s.madeKey as any, s.attKey as any, s.statField)}
                    accessibilityLabel={`${s.label} make`}
                    style={[styles.makeBtn, { backgroundColor: '#16a34a' }]}
                    activeOpacity={0.7}
                  >
                    <Ionicons name="checkmark" size={18} color="#fff" />
                    <Text style={styles.shootBtnText}>MAKE</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <View style={styles.compactBtnRow}>
                {SHOT_COLUMNS.map((s) => (
                  <TouchableOpacity
                    key={s.label}
                    onPress={() => handleShoot('miss', s.madeKey as any, s.attKey as any, s.statField)}
                    accessibilityLabel={`${s.label} miss`}
                    style={[styles.missBtn, { backgroundColor: colors.destructive }]}
                    activeOpacity={0.7}
                  >
                    <Ionicons name="close" size={18} color="#fff" />
                    <Text style={styles.shootBtnText}>MISS</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <View style={styles.compactBtnRow}>
                {SHOT_COLUMNS.map((s) => {
                  const made = (selectedLine[s.madeKey as keyof StatLine] as number);
                  const att  = (selectedLine[s.attKey  as keyof StatLine] as number);
                  return (
                    <View key={s.label} style={styles.compactUndoCell}>
                      {renderUndoPair(s, made, att > made)}
                    </View>
                  );
                })}
              </View>
            </View>
            {countGrid}
          </>
        ) : (
          /* ─── FULL MODE: tall cards (no camera taking space) ─── */
          <>
            <View style={styles.shootRow}>
              {SHOT_COLUMNS.map((s) => {
                const made = selectedLine[s.madeKey as keyof StatLine] as number;
                const att  = selectedLine[s.attKey as keyof StatLine] as number;
                return (
                  <View key={s.label} style={[styles.shootCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
                    <Text style={[styles.shootLabel, { color: colors.mutedForeground }]}>{s.label}</Text>
                    <Text style={[styles.shootValue, { color: colors.foreground }]}>{made}/{att}</Text>
                    <TouchableOpacity
                      onPress={() => handleShoot('make', s.madeKey as any, s.attKey as any, s.statField)}
                      accessibilityLabel={`${s.label} make`}
                      style={[styles.makeBtn, styles.shootCardBtn, { backgroundColor: '#16a34a' }]}
                      activeOpacity={0.7}
                    >
                      <Ionicons name="checkmark" size={20} color="#fff" />
                      <Text style={styles.shootBtnText}>MAKE</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => handleShoot('miss', s.madeKey as any, s.attKey as any, s.statField)}
                      accessibilityLabel={`${s.label} miss`}
                      style={[styles.missBtn, styles.shootCardBtn, { backgroundColor: colors.destructive }]}
                      activeOpacity={0.7}
                    >
                      <Ionicons name="close" size={20} color="#fff" />
                      <Text style={styles.shootBtnText}>MISS</Text>
                    </TouchableOpacity>
                    {renderUndoPair(s, made, att > made)}
                  </View>
                );
              })}
            </View>
            {countGrid}
          </>
        )}
      </ScrollView>

      {/* Save button */}
      <View style={[styles.footer, { borderTopColor: colors.border, paddingBottom: insets.bottom + (cameraCompact ? 8 : 14) }]}>
        {saving && (
          <TouchableOpacity
            testID="exit-during-upload"
            accessibilityRole="button"
            accessibilityLabel="Exit to games; keep upload running"
            onPress={() => void exitWhileUploading()}
            style={[styles.cancelUploadBtn, { borderColor: colors.border, marginBottom: 6 }]}
          >
            <Ionicons name="exit-outline" size={18} color={colors.foreground} />
            <Text style={[styles.cancelUploadText, { color: colors.foreground }]}>Exit — upload continues</Text>
          </TouchableOpacity>
        )}
        {uploadProgress !== null ? (
          <View style={{ gap: 8 }}>
            <View style={[styles.saveBtn, { backgroundColor: colors.primary, flexDirection: 'column', gap: 6 }]}>
              <Text style={[styles.saveBtnText, { fontSize: 14 }]}>
                {cancellingUpload ? 'Stopping upload — recording kept…' : `Uploading video… ${uploadProgress}%`}
              </Text>
              <View style={styles.uploadTrack}>
                <View style={[styles.uploadFill, { width: `${uploadProgress}%` as any }]} />
              </View>
            </View>
            <TouchableOpacity
              onPress={handleCancelUpload}
              disabled={cancellingUpload}
              activeOpacity={0.8}
              style={[styles.cancelUploadBtn, { borderColor: colors.border }]}
            >
              <Ionicons name="close-circle-outline" size={18} color={colors.mutedForeground} />
              <Text style={[styles.cancelUploadText, { color: colors.mutedForeground }]}>Cancel upload</Text>
            </TouchableOpacity>
          </View>
        ) : !hasGameActivity ? (
          <TouchableOpacity
            onPress={handleStartStop}
            activeOpacity={0.8}
            style={[styles.saveBtn, { backgroundColor: colors.primary }]}
            testID="start-game-footer"
          >
            <Ionicons name="play-circle" size={22} color="#fff" />
            <Text style={styles.saveBtnText}>Start Game</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            onPress={confirmSave}
            testID="save-game"
            disabled={saving}
            activeOpacity={0.8}
            style={[styles.saveBtn, { backgroundColor: colors.primary }]}
          >
            {saving ? (
              <>
                <ActivityIndicator color="#fff" size="small" />
                <Text style={styles.saveBtnText}>Saving…</Text>
              </>
            ) : (
              <>
                <Ionicons name="checkmark-circle" size={22} color="#fff" />
                <View style={styles.saveBtnLabel}>
                  <Text style={styles.saveBtnText}>Save Game</Text>
                  {recordVideo && recordingActive && (
                    <Text style={styles.saveBtnSub}>Ends recording</Text>
                  )}
                </View>
              </>
            )}
          </TouchableOpacity>
        )}
      </View>
    </>
  );

  const liveModePicker = (
    <Modal
      visible={showLiveModePicker}
      transparent
      animationType="slide"
      supportedOrientations={['portrait', 'landscape']}
      onRequestClose={() => setShowLiveModePicker(false)}
    >
      <View style={styles.sheetBackdrop}>
        <View style={[styles.sheetContainer, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={styles.sheetScrollContent}>
            <View style={styles.sheetHeader}>
              <Text style={[styles.sheetTitle, { color: colors.foreground }]}>Choose Live mode</Text>
              <TouchableOpacity
                onPress={() => setShowLiveModePicker(false)}
                style={styles.sheetCloseBtn}
                accessibilityRole="button"
                accessibilityLabel="Close Live mode choice"
              >
                <Ionicons name="close" size={20} color={colors.mutedForeground} />
              </TouchableOpacity>
            </View>
            <Text style={[styles.sheetSub, { color: colors.mutedForeground }]}>
              Choose how viewers follow this game. Your last choice is remembered on this device.
            </Text>
            <TouchableOpacity
              testID="live-mode-score-only"
              accessibilityRole="button"
              accessibilityLabel="Score only, best video"
              onPress={() => void chooseLiveMode('score_only')}
              disabled={liveLoading}
              activeOpacity={0.8}
              style={[
                styles.liveModeOption,
                { backgroundColor: colors.muted, borderColor: liveMode === 'score_only' ? colors.primary : colors.border },
              ]}
            >
              <Ionicons
                name={liveMode === 'score_only' ? 'radio-button-on' : 'radio-button-off'}
                size={21}
                color={liveMode === 'score_only' ? colors.primary : colors.mutedForeground}
              />
              <View style={styles.liveModeOptionText}>
                <Text style={[styles.liveModeOptionTitle, { color: colors.foreground }]}>Score only (best video)</Text>
                <Text style={[styles.liveModeOptionDescription, { color: colors.mutedForeground }]}>
                  Share the live score and stats. The phone records and saves the full-quality game film.
                </Text>
              </View>
            </TouchableOpacity>
            <TouchableOpacity
              testID="live-mode-video"
              accessibilityRole="button"
              accessibilityLabel="Live video"
              onPress={() => void chooseLiveMode('live_video')}
              disabled={liveLoading}
              activeOpacity={0.8}
              style={[
                styles.liveModeOption,
                { backgroundColor: colors.muted, borderColor: liveMode === 'live_video' ? colors.primary : colors.border },
              ]}
            >
              <Ionicons
                name={liveMode === 'live_video' ? 'radio-button-on' : 'radio-button-off'}
                size={21}
                color={liveMode === 'live_video' ? colors.primary : colors.mutedForeground}
              />
              <View style={styles.liveModeOptionText}>
                <Text style={[styles.liveModeOptionTitle, { color: colors.foreground }]}>Live video</Text>
                <Text style={[styles.liveModeOptionDescription, { color: colors.mutedForeground }]}>
                  Stream the camera and record the Live video in Daily Cloud.
                </Text>
              </View>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );

  // ── Go Live sheet ──
  const goLiveSheet = liveCode ? (
    <Modal
      visible={showGoLiveSheet}
      transparent
      animationType="slide"
      supportedOrientations={['portrait', 'landscape']}
      onDismiss={sharePendingLiveLink}
      onRequestClose={() => setShowGoLiveSheet(false)}
    >
      <View style={styles.sheetBackdrop}>
        <View style={[styles.sheetContainer, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <ScrollView contentContainerStyle={styles.sheetScrollContent} bounces={false}>
          {/* Header */}
          <View style={styles.sheetHeader}>
            <View style={styles.sheetTitleRow}>
              <Animated.View style={[styles.sheetLiveDot, { opacity: livePulse }]} />
              <Text style={[styles.sheetTitle, { color: colors.foreground }]}>
                {isLive ? "You're Live" : 'Share Before Going Live'}
              </Text>
            </View>
            <TouchableOpacity onPress={() => setShowGoLiveSheet(false)} style={styles.sheetCloseBtn} accessibilityRole="button" accessibilityLabel="Close">
              <Ionicons name="close" size={20} color={colors.mutedForeground} />
            </TouchableOpacity>
          </View>

          <Text style={[styles.sheetSub, { color: colors.mutedForeground }]}>
            {isLive
              ? liveMode === 'score_only'
                ? 'Anyone with this StecStats watch link can follow the live score and stats. Your phone is recording the full-quality game film.'
                : 'Anyone with this StecStats watch link can watch without an account. Your game is being recorded to the cloud.'
              : liveMode === 'score_only'
                ? 'Share this link so viewers can follow the score and stats. Your phone records the full-quality game film.'
                : 'Send this watch link first. When you start Live, anyone with the link can watch through StecStats without an account.'}
          </Text>

          {/* Session code */}
          <View style={[styles.codeBox, { backgroundColor: colors.muted, borderColor: colors.border }]}>
            <Text style={[styles.codeLabel, { color: colors.mutedForeground }]}>Session code</Text>
            <Text style={[styles.codeValue, { color: colors.foreground }]}>{liveCode}</Text>
            <Text
              selectable
              numberOfLines={1}
              style={[styles.watchAddress, { color: colors.primary }]}
            >
              {watchUrl(liveCode)}
            </Text>
          </View>

          {/* Share link */}
          <TouchableOpacity
            onPress={() => shareLiveLink(liveCode)}
            activeOpacity={0.8}
            style={styles.shareLinkBtn}
          >
            <LinearGradient
              colors={[colors.primary, colors.card, colors.background]}
              locations={[0, 0.68, 1]}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={styles.glossyButtonFill}
            >
              <LinearGradient
                pointerEvents="none"
                colors={['rgba(255,255,255,0.24)', 'rgba(255,255,255,0.04)', 'rgba(255,255,255,0)']}
                locations={[0, 0.38, 0.72]}
                style={StyleSheet.absoluteFillObject}
              />
              <Ionicons name="share-outline" size={18} color="#fff" />
              <Text style={styles.shareLinkText}>
                {isSharingLiveLink ? 'Opening Messages…' : 'Text Watch Link'}
              </Text>
            </LinearGradient>
          </TouchableOpacity>

          {!isLive && (
            <TouchableOpacity
              onPress={() => void activateLiveBroadcast(liveCode, dailyCredentialsRef.current ?? undefined)}
              activeOpacity={0.8}
              style={[styles.stopLiveBtn, { borderColor: colors.primary + '60' }]}
            >
              <Ionicons name="radio-outline" size={16} color={colors.primary} />
              <Text style={[styles.stopLiveText, { color: colors.primary }]}>Start Live Now</Text>
            </TouchableOpacity>
          )}

          {/* Stop broadcast / cancel prepared invite */}
          <TouchableOpacity
            onPress={async () => {
              setShowGoLiveSheet(false);
              await stopLiveBroadcast(liveCode);
            }}
            activeOpacity={0.8}
            style={[styles.stopLiveBtn, { borderColor: colors.destructive + '60' }]}
          >
            <Ionicons name="stop-circle-outline" size={18} color={colors.destructive} />
            <Text style={[styles.stopLiveText, { color: colors.destructive }]}>
              {isLive ? 'End Broadcast' : 'Cancel Invite'}
            </Text>
          </TouchableOpacity>
          </ScrollView>
        </View>
      </View>
    </Modal>
  ) : null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
    <View
      ref={sharePresentationAnchorRef}
      style={[styles.root, courtsideLayout.splitLandscape && styles.rootLandscape]}
    >
      {goLiveSheet}
      {liveModePicker}

      {/* ── CAMERA SECTION (top strip portrait / left column landscape) ── */}
      {/* Keep this View mounted so CameraView never unmounts mid-recording */}
      <GestureDetector gesture={pinchGesture}>
      <View
        style={[
          courtsideLayout.splitLandscape ? styles.cameraSectionLand : styles.cameraSectionPort,
          !previewVisible && styles.cameraSectionCollapsed,
          !recordVideo && styles.cameraSectionHidden,
        ]}
        onLayout={(e) => {
          const { width, height } = e.nativeEvent.layout;
          if (width > 0 && height > 0) setCameraContainerSize({ w: width, h: height });
        }}
      >
        {/* Daily owns the camera during Live; show its local track instead of
            the separate recording preview, which must stay inactive. */}
        {dailyLive ? (
          dailyLocalVideoTrack && DailyMediaView ? (
            <View pointerEvents="none" style={StyleSheet.absoluteFillObject}>
              <DailyMediaView
                videoTrack={dailyLocalVideoTrack}
                audioTrack={null}
                mirror={false}
                zOrder={0}
                objectFit="cover"
                style={StyleSheet.absoluteFillObject}
              />
            </View>
          ) : (
            <View pointerEvents="none" style={[StyleSheet.absoluteFillObject, styles.centered]}>
              <ActivityIndicator color="#ff5722" />
              <Text style={styles.dailyCameraStarting}>Starting live camera…</Text>
            </View>
          )
        ) : (
          <RecordingCameraPreview
            cameraRef={cameraRef}
            sharedCameraMode={sharedCameraMode}
            cameraActive={!isSharingLiveLink || recordingStartedRef.current || isRecording}
            cameraReady={!!cameraReady}
            cameraFacing={cameraFacing}
            cameraZoom={cameraZoom}
            containerWidth={cameraContainerSize.w}
            containerHeight={cameraContainerSize.h}
            isLandscape={isLandscape}
            onCameraReady={onCameraReady}
          />
        )}

        {previewVisible ? (
          <>
            {/* REC / CAM badge — small, top-right, leaves the framing visible */}
            {recordVideo && (
              <View style={styles.recBadgeRow} pointerEvents="box-none">
                <View style={styles.recBadge}>
                  {recordingActive ? <View style={styles.recDot} /> : <Ionicons name="videocam" size={12} color="#fff" />}
                  <Text style={styles.recText}>{recordingActive ? `REC ${recordingClock}` : 'CAM'}</Text>
                </View>
                {isLive && (isRecording ? (
                  <View style={styles.liveBadge}>
                    <Animated.View style={[styles.liveDot, { opacity: livePulse }]} />
                    <Text style={styles.liveText}>
                      {dailyLive ? 'LIVE · CLOUD REC' : liveMode === 'score_only' ? 'LIVE · SCORE ONLY' : 'LIVE · REC SAFE'}
                    </Text>
                  </View>
                ) : (
                  <TouchableOpacity onPress={() => setShowGoLiveSheet(true)} style={[styles.liveBadge, styles.liveBadgeTouchable]} activeOpacity={0.8}>
                    <Animated.View style={[styles.liveDot, { opacity: livePulse }]} />
                    <Text style={styles.liveText}>LIVE</Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}
            {dailyLive && showWeakConnectionWarning ? (
              <View style={styles.weakConnectionBanner} pointerEvents="none" accessibilityRole="alert">
                <Ionicons name="warning-outline" size={17} color="#FBBF24" />
                <Text style={styles.weakConnectionText}>
                  Live video is struggling on this connection. The saved film may look blurry. Use Score only next game for full-quality video.
                </Text>
              </View>
            ) : (dailyLive || dailyProcessing) && (
              <View style={styles.dailyStatusBanner} pointerEvents="none">
                <ActivityIndicator size="small" color="#fff" />
                <Text style={styles.dailyStatusText}>
                  {dailyProcessing
                    ? 'Saving game — processing cloud recording…'
                    : gameStarted
                      ? 'Live video is recording in the cloud'
                      : 'Live video is recording. Tap Start Game below when play begins.'}
                </Text>
              </View>
            )}

            {/* Permission denied — shown inside camera box */}
            {recordVideo && !dailyLive && !cameraReady && (
              <View style={styles.permBanner}>
                <Ionicons name="videocam-off" size={16} color="rgba(255,255,255,0.7)" />
                <Text style={styles.permText}>Camera permission needed</Text>
                <TouchableOpacity
                  onPress={async () => {
                    if (sharedCameraMode) {
                      try {
                        setHoopsCameraPermission(await requestHoopsCameraPermissionsAsync());
                      } catch {
                        setHoopsCameraPermission(null);
                      }
                    } else {
                      await requestCameraPermission();
                      await requestMicPermission();
                    }
                  }}
                  style={[styles.permBtn, { backgroundColor: colors.primary }]}
                >
                  <Text style={styles.permBtnText}>Allow</Text>
                </TouchableOpacity>
              </View>
            )}
          </>
        ) : (
          /* Preview hidden — full-width banner with prominent restore CTA */
          <View style={styles.previewHiddenOverlay}>
            {/* Restore CTA — fills the bar so it's impossible to miss */}
            <TouchableOpacity
              onPress={togglePreview}
              activeOpacity={0.75}
              style={styles.expandPreviewBtn}
              accessibilityRole="button"
              accessibilityLabel="Show camera preview"
            >
              <Ionicons name="videocam" size={20} color="#fff" />
              <Text style={styles.expandPreviewText}>Show camera</Text>
              <Ionicons name="chevron-down" size={16} color="rgba(255,255,255,0.7)" />
            </TouchableOpacity>

            {/* LIVE badge — always visible even when the camera preview is collapsed */}
            {isLive && (
              <View style={styles.collapsedLiveBadge}>
                <Animated.View style={[styles.liveDot, { opacity: livePulse }]} />
                <Text style={styles.liveText}>
                  {dailyLive ? 'LIVE · CLOUD REC' : isRecording && liveMode === 'score_only' ? 'LIVE · SCORE ONLY' : isRecording ? 'LIVE · REC SAFE' : 'LIVE'}
                </Text>
              </View>
            )}

            {recordVideo && recordingActive && (
              <View style={styles.recDotSmallRight}>
                <View style={styles.recDot} />
                <Text style={styles.recDotSmallLabel}>REC {recordingClock}</Text>
              </View>
            )}
          </View>
        )}

        {/* ── Zoom level badge — fades in after pinch or button adjustment ── */}
        {zoomBadgeVisible && (
          <Animated.View pointerEvents="none" style={[styles.zoomBadge, { opacity: zoomBadgeOpacity }]}>
            <Text style={styles.zoomBadgeText}>{(1 + cameraZoom * 4).toFixed(1)}×</Text>
          </Animated.View>
        )}
        {isLive && dailyLive && showLiveCopyDiagnostic && liveLocalCopyDiagnostic && (
          <View
            testID="live-local-copy-live-readout"
            pointerEvents="none"
            style={styles.liveLocalCopyDiagnostic}
          >
            <Text style={styles.liveLocalCopyDiagnosticText}>
              LOCAL COPY {liveLocalCopyDiagnostic.localCopyRecording ? 'YES' : 'NO'} · {(liveLocalCopyDiagnostic.bitrateEstimateBitsPerSecond / 1_000_000).toFixed(2)} Mbps est.
            </Text>
            <Text style={styles.liveLocalCopyDiagnosticText}>
              {liveLocalCopyDiagnostic.cameraInput === 'shared-camera-track' ? 'Shared track' : 'Daily camera fallback'}
              {liveLocalCopyDiagnostic.cameraInput === 'shared-camera-track'
                ? ` · interruptions ${liveLocalCopyDiagnostic.interruptions} / restarts ${liveLocalCopyDiagnostic.restarts}`
                : ' · native camera counters unavailable'}
            </Text>
          </View>
        )}
        {cameraNotice && (
          <View pointerEvents="none" style={styles.cameraNotice}>
            <Ionicons name="shield-checkmark" size={16} color="#fff" />
            <Text style={styles.cameraNoticeText}>{cameraNotice}</Text>
          </View>
        )}
      </View>
      </GestureDetector>

      {/* ── STATS SECTION (below portrait / right column landscape) ── */}
      <View style={[
        styles.statsSection,
        courtsideLayout.splitLandscape && styles.statsSectionLand,
        !recordVideo && { paddingTop: insets.top },
      ]}>
        {statArea}
      </View>

      {/* ── Quick add player (game started with an empty roster) ── */}
      <Modal
        visible={addPlayerVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setAddPlayerVisible(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.addPlayerOverlay}
        >
          <View style={[styles.addPlayerSheet, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.addPlayerTitle, { color: colors.foreground }]}>Add a player</Text>
            <Text style={[styles.addPlayerSub, { color: colors.mutedForeground }]}>
              Your game and video stay as they are. Tap Save Game again when you're ready.
            </Text>
            <TextInput
              style={[styles.addPlayerInput, { color: colors.foreground, borderColor: colors.border, backgroundColor: colors.background }]}
              placeholder="Player name"
              placeholderTextColor={colors.mutedForeground}
              value={newPlayerName}
              onChangeText={setNewPlayerName}
              autoFocus
              autoCapitalize="words"
              returnKeyType="done"
              onSubmitEditing={() => void handleAddPlayerInGame()}
              testID="scorekeeper-add-player-name"
            />
            <View style={styles.addPlayerActions}>
              <TouchableOpacity
                onPress={() => setAddPlayerVisible(false)}
                style={styles.addPlayerCancel}
                accessibilityRole="button"
              >
                <Text style={[styles.addPlayerCancelText, { color: colors.mutedForeground }]}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => void handleAddPlayerInGame()}
                disabled={!newPlayerName.trim() || addingPlayer}
                style={[styles.addPlayerSave, { backgroundColor: colors.primary, opacity: newPlayerName.trim() && !addingPlayer ? 1 : 0.4 }]}
                accessibilityRole="button"
                testID="scorekeeper-add-player-save"
              >
                {addingPlayer
                  ? <ActivityIndicator color="#fff" size="small" />
                  : <Text style={styles.addPlayerSaveText}>Add player</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
    </GestureHandlerRootView>
  );
}

function makeStyles(colors: any, insets: any, layout: CourtsideLayout) {
  // All target sizes come from lib/courtsideLayout so the tested metrics are
  // exactly what renders. Text containers use minHeight so accessibility
  // text sizes grow the control instead of clipping it.
  const {
    isTablet, splitLandscape, minTarget, primaryTarget, cameraFraction,
    portraitCameraHeight, contentPadding, gap, undoStacked,
    countCardWidth, countCardPadding, toolButtonSize,
  } = layout;
  const T = isTablet;

  return StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.background },
    rootLandscape: { flexDirection: 'row' },
    centered: { alignItems: 'center', justifyContent: 'center' },
    dailyCameraStarting: {
      marginTop: 10,
      color: 'rgba(255,255,255,0.72)',
      fontFamily: 'Inter_500Medium',
      fontSize: 13,
    },

    // ── Offline banner ──────────────────────────────────────────────────────
    offlineBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderBottomWidth: 1,
    },
    offlineBannerText: {
      fontSize: 12,
      fontFamily: 'Inter_500Medium',
      color: '#fde68a',
      flex: 1,
    },

    // ── Camera section ─────────────────────────────────────────────────────
    cameraSectionPort: {
      width: '100%',
      height: portraitCameraHeight + insets.top,
      backgroundColor: '#0d0d0d',
      overflow: 'hidden',
    },
    cameraSectionLand: {
      width: `${Math.round(cameraFraction * 100)}%`,
      height: '100%',
      backgroundColor: '#0d0d0d',
      overflow: 'hidden',
    },
    cameraSectionCollapsed: {
      width: '100%',
      height: insets.top + minTarget + 12,
      minHeight: insets.top + minTarget + 12,
    },
    cameraSectionHidden: {
      height: 0,
      minHeight: 0,
      overflow: 'hidden' as const,
    },

    // ── Scoreboard panel ───────────────────────────────────────────────────
    scoreHeader: {
      borderBottomWidth: 1,
      paddingHorizontal: contentPadding,
      paddingBottom: 8,
    },
    scorePanel: {
      borderRadius: 14,
      borderWidth: 1,
      overflow: 'hidden',
    },
    clockStrip: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: gap,
      padding: T ? 10 : 8,
    },
    closeBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 4,
      minWidth: minTarget,
      minHeight: minTarget,
      paddingHorizontal: 10,
      borderRadius: 10,
      borderWidth: 1,
    },
    closeBtnText: { fontSize: T ? 15 : 13, fontFamily: 'Inter_600SemiBold' },
    addPlayerOverlay: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.6)',
      justifyContent: 'center',
      paddingHorizontal: 24,
    },
    addPlayerSheet: { borderRadius: 14, borderWidth: 1, padding: 20, gap: 12 },
    addPlayerTitle: { fontSize: 18, fontFamily: 'Inter_700Bold' },
    addPlayerSub: { fontSize: 14, fontFamily: 'Inter_400Regular', lineHeight: 20 },
    addPlayerInput: {
      minHeight: 48,
      borderWidth: 1,
      borderRadius: 10,
      paddingHorizontal: 12,
      fontSize: 16,
      fontFamily: 'Inter_400Regular',
    },
    addPlayerActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
    addPlayerCancel: { minHeight: 44, minWidth: 44, paddingHorizontal: 14, justifyContent: 'center' },
    addPlayerCancelText: { fontSize: 15, fontFamily: 'Inter_500Medium' },
    addPlayerSave: {
      minHeight: 44,
      minWidth: 110,
      paddingHorizontal: 18,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
    },
    addPlayerSaveText: { fontSize: 15, fontFamily: 'Inter_700Bold', color: '#fff' },
    clockReadout: {
      flexGrow: 1,
      flexShrink: 1,
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: minTarget,
    },
    timer: { ...tekoStyle(T ? 42 : 34) },
    recInline: { flexDirection: 'row', alignItems: 'center', gap: 5 },
    recInlineText: { fontSize: T ? 13 : 11, fontFamily: 'Inter_700Bold', color: '#EF4444', letterSpacing: 0.6 },
    timerBtn: {
      width: primaryTarget,
      minHeight: primaryTarget,
      borderRadius: 14,
      alignItems: 'center',
      justifyContent: 'center',
    },
    halfBtn: {
      minWidth: primaryTarget,
      minHeight: primaryTarget,
      paddingHorizontal: 10,
      borderWidth: 1,
      borderRadius: 14,
      alignItems: 'center',
      justifyContent: 'center',
    },
    halfText: { fontSize: T ? 18 : 15, fontFamily: 'Inter_700Bold' },
    videoCaptureRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 6,
      marginHorizontal: T ? 10 : 8,
      marginBottom: 8,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 8,
      backgroundColor: 'rgba(239,68,68,0.13)',
    },
    videoCaptureState: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, minWidth: 130 },
    videoPausedState: { backgroundColor: 'rgba(245,158,11,0.17)' },
    clockPausedText: { flex: 1, fontSize: T ? 14 : 12, fontFamily: 'Inter_600SemiBold', color: '#FCA5A5' },
    videoPausedText: { color: '#FCD34D' },
    videoCaptureAction: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 5,
      minHeight: minTarget - 4,
      paddingHorizontal: 10,
      borderRadius: 8,
    },
    videoCaptureActionText: { fontSize: T ? 13 : 12, fontFamily: 'Inter_700Bold' },
    teamRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: gap,
      paddingHorizontal: T ? 12 : 10,
      paddingVertical: T ? 8 : 6,
      borderTopWidth: 1,
    },
    teamRowInfo: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 96,
    },
    teamLabel: {
      flexShrink: 1,
      fontSize: T ? 14 : 12,
      textTransform: 'uppercase',
      letterSpacing: 0.5,
      fontFamily: 'Inter_600SemiBold',
    },
    scoreNum: { ...tekoStyle(T ? 48 : 38), minWidth: T ? 52 : 40, textAlign: 'right' as const },
    teamRowBtns: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    oppQuickBtn: {
      minWidth: minTarget,
      minHeight: minTarget,
      paddingHorizontal: 6,
      borderRadius: 10,
      borderWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    oppQuickBtnText: { fontSize: T ? 17 : 15, fontFamily: 'Inter_700Bold' },
    oppBtn: {
      minWidth: minTarget,
      minHeight: minTarget,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
    },
    oppBtnText: { fontSize: 22, fontFamily: 'Inter_600SemiBold' },

    // ── Camera toolbar (outside the preview) ──────────────────────────────
    camToolbarWrap: { borderBottomWidth: 1 },
    camToolbar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: gap,
      paddingHorizontal: contentPadding,
      paddingVertical: 6,
    },
    camToolBtn: {
      minWidth: toolButtonSize,
      minHeight: toolButtonSize,
      paddingHorizontal: 8,
      paddingVertical: 6,
      borderRadius: 14,
      borderWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 2,
    },
    camToolBtnWide: { minWidth: toolButtonSize + 24 },
    camToolText: { fontSize: T ? 12 : 11, fontFamily: 'Inter_700Bold', letterSpacing: 0.3 },
    camToolDivider: { width: 1, alignSelf: 'stretch', marginVertical: 8 },
    zoomControlBtnDisabled: { opacity: 0.35 },
    zoomControlLevel: { minWidth: 44, alignItems: 'center', justifyContent: 'center' },
    zoomControlLevelText: { fontSize: T ? 16 : 14, fontFamily: 'Inter_700Bold' },

    // ── Overlays inside the preview (non-interactive, kept small) ─────────
    cameraNotice: {
      position: 'absolute',
      bottom: 12,
      left: 12,
      right: 12,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      paddingHorizontal: 14,
      paddingVertical: 10,
      borderRadius: 12,
      backgroundColor: 'rgba(15,23,42,0.92)',
      borderWidth: 1,
      borderColor: 'rgba(255,255,255,0.2)',
    },
    cameraNoticeText: {
      flexShrink: 1,
      color: '#fff',
      fontSize: 12,
      fontFamily: 'Inter_600SemiBold',
      textAlign: 'center',
    },
    zoomBadge: {
      position: 'absolute',
      top: insets.top + 10,
      alignSelf: 'center',
      backgroundColor: 'rgba(0,0,0,0.52)',
      borderRadius: 20,
      paddingHorizontal: 14,
      paddingVertical: 5,
    },
    zoomBadgeText: { color: '#fff', fontSize: 13, fontFamily: 'Inter_600SemiBold', letterSpacing: 0.5 },

    previewHiddenOverlay: {
      ...StyleSheet.absoluteFillObject,
      backgroundColor: '#0d0d0d',
      flexDirection: 'row',
      alignItems: 'stretch',
      gap: 6,
      paddingTop: insets.top + 6,
      paddingBottom: 6,
      paddingLeft: insets.left + 8,
      paddingRight: insets.right + 8,
    },
    expandPreviewBtn: {
      flex: 1,
      minHeight: minTarget,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      borderRadius: 12,
      backgroundColor: 'rgba(255,255,255,0.12)',
    },
    expandPreviewText: { fontSize: 15, fontFamily: 'Inter_700Bold', color: '#fff', letterSpacing: 0.2 },
    recDotSmallRight: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingHorizontal: 10,
      borderRadius: 12,
      backgroundColor: 'rgba(239,68,68,0.16)',
    },
    recDotSmallLabel: { fontSize: 13, fontFamily: 'Inter_700Bold', color: '#EF4444', letterSpacing: 0.5 },
    collapsedLiveBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 4,
      paddingHorizontal: 10,
      borderRadius: 12,
      backgroundColor: 'rgba(239,68,68,0.75)',
    },
    cameraHiddenBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      alignSelf: 'center',
      borderRadius: 20,
      borderWidth: 1,
      paddingHorizontal: 12,
      paddingVertical: 5,
    },
    cameraHiddenText: { fontSize: 12, fontFamily: 'Inter_700Bold', letterSpacing: 0.3 },

    recBadgeRow: {
      position: 'absolute',
      top: insets.top + 8,
      right: (splitLandscape ? 0 : insets.right) + 8,
      alignItems: 'flex-end',
      gap: 4,
    },
    liveLocalCopyDiagnostic: {
      position: 'absolute',
      top: insets.top + 8,
      left: insets.left + 8,
      maxWidth: 230,
      borderRadius: 7,
      paddingHorizontal: 7,
      paddingVertical: 5,
      backgroundColor: 'rgba(0,0,0,0.72)',
    },
    liveLocalCopyDiagnosticText: {
      color: '#fff',
      fontSize: 9,
      lineHeight: 13,
      fontFamily: 'Inter_600SemiBold',
    },
    recBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      backgroundColor: 'rgba(0,0,0,0.6)',
      borderRadius: 8,
      paddingHorizontal: 8,
      paddingVertical: 4,
    },
    recDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#EF4444' },
    recText: { fontSize: 12, fontFamily: 'Inter_700Bold', color: '#fff', letterSpacing: 0.6 },
    liveBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      backgroundColor: 'rgba(239,68,68,0.8)',
      borderRadius: 8,
      paddingHorizontal: 8,
      paddingVertical: 4,
    },
    liveBadgeTouchable: { minHeight: minTarget, minWidth: minTarget, justifyContent: 'center' },
    liveDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#fff' },
    liveText: { fontSize: 11, fontFamily: 'Inter_700Bold', color: '#fff', letterSpacing: 0.5 },
    dailyStatusBanner: {
      position: 'absolute',
      bottom: 10,
      left: 12,
      right: 12,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      paddingVertical: 8,
      paddingHorizontal: 10,
      borderRadius: 8,
      backgroundColor: 'rgba(0,0,0,0.68)',
    },
    dailyStatusText: { flexShrink: 1, color: '#fff', fontSize: 12, fontFamily: 'Inter_600SemiBold', textAlign: 'center' },
    weakConnectionBanner: {
      position: 'absolute',
      bottom: 10,
      left: 12,
      right: 12,
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8,
      paddingVertical: 9,
      paddingHorizontal: 10,
      borderRadius: 9,
      borderWidth: 1,
      borderColor: 'rgba(251,191,36,0.5)',
      backgroundColor: 'rgba(17,17,17,0.92)',
    },
    weakConnectionText: { flex: 1, color: '#FDE68A', fontSize: 12, lineHeight: 17, fontFamily: 'Inter_600SemiBold' },

    permBanner: {
      position: 'absolute',
      bottom: 12,
      left: 12,
      right: 12,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: 'rgba(255,255,255,0.15)',
      backgroundColor: 'rgba(0,0,0,0.75)',
      paddingHorizontal: 12,
      paddingVertical: 6,
    },
    permText: { flex: 1, fontSize: 13, fontFamily: 'Inter_500Medium', color: 'rgba(255,255,255,0.8)' },
    permBtn: { minHeight: minTarget, minWidth: minTarget + 20, borderRadius: 10, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center' },
    permBtnText: { fontSize: 14, fontFamily: 'Inter_700Bold', color: '#fff' },

    // ── Stats section ──────────────────────────────────────────────────────
    statsSection: {
      flex: 1,
      backgroundColor: colors.background,
      paddingLeft: splitLandscape ? 0 : insets.left,
      paddingRight: insets.right,
    },
    statsSectionLand: { flex: 1, paddingTop: insets.top },
    statScroll: { flex: 1, minHeight: 0 },
    statContent: { padding: contentPadding, gap: T ? 14 : 10, paddingBottom: 16 },
    statContentCompact: { gap: T ? 10 : 8 },

    playerBar: { flexShrink: 0, minHeight: primaryTarget + 14, borderRadius: 14, borderWidth: 1, paddingVertical: 6 },
    playerBarContent: { paddingHorizontal: 6, gap: gap, alignItems: 'center' },
    playerChip: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      minHeight: primaryTarget,
      minWidth: primaryTarget + 20,
      maxWidth: T ? 220 : 170,
      paddingHorizontal: T ? 18 : 14,
      paddingVertical: 6,
      borderRadius: 14,
      borderWidth: 1,
    },
    playerChipName: { flexShrink: 1, fontSize: T ? 18 : 15, fontFamily: 'Inter_600SemiBold' },
    playerChipPts: { fontSize: T ? 16 : 13, fontFamily: 'Inter_600SemiBold' },

    noPlayerBox: { alignItems: 'center', gap: 6, paddingVertical: 20 },
    noPlayerText: { textAlign: 'center', fontFamily: 'Inter_500Medium', fontSize: 14 },

    // Shooting — shared by compact grid and full cards
    makeBtn: {
      flex: 1,
      minWidth: primaryTarget,
      minHeight: primaryTarget,
      borderRadius: 12,
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 4,
      paddingHorizontal: 4,
      paddingVertical: 6,
    },
    missBtn: {
      flex: 1,
      minWidth: primaryTarget,
      minHeight: primaryTarget,
      borderRadius: 12,
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 4,
      paddingHorizontal: 4,
      paddingVertical: 6,
    },
    shootCardBtn: { flex: 0, width: '100%' },
    shootBtnText: { flexShrink: 1, fontSize: T ? 16 : 14, fontFamily: 'Inter_700Bold', color: '#fff', letterSpacing: 0.4, textAlign: 'center' },
    undoRow: { flexDirection: undoStacked ? 'column' : 'row', gap: 4, width: '100%' },
    undoBtn: {
      flex: undoStacked ? 0 : 1,
      minHeight: minTarget,
      minWidth: minTarget,
      paddingHorizontal: 2,
      borderRadius: 10,
      borderWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    undoBtnText: { fontSize: T ? 14 : 12, fontFamily: 'Inter_600SemiBold', textAlign: 'center' },

    compactShootGrid: { gap: T ? 10 : 6 },
    compactBtnRow: { flexDirection: 'row', gap: gap },
    compactShootHeaderCell: {
      flex: 1,
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'baseline',
      justifyContent: 'center',
      gap: 6,
    },
    compactShootLabel: { fontSize: T ? 14 : 12, fontFamily: 'Inter_700Bold', letterSpacing: 0.5, textTransform: 'uppercase' as const },
    compactShootCount: { ...tekoStyle(T ? 26 : 22) },
    compactUndoCell: { flex: 1 },

    shootRow: { flexDirection: 'row', gap: gap },
    shootCard: {
      flex: 1,
      borderRadius: 14,
      borderWidth: 1,
      padding: T ? 10 : 6,
      alignItems: 'center',
      gap: 6,
    },
    shootLabel: { fontSize: T ? 14 : 12, fontFamily: 'Inter_700Bold', textTransform: 'uppercase', letterSpacing: 0.5 },
    shootValue: { ...tekoStyle(T ? 34 : 28) },

    // Counting — wrapping cards sized from the tested layout metrics
    countGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: gap },
    countCard: {
      width: countCardWidth,
      borderRadius: 14,
      borderWidth: 1,
      padding: countCardPadding,
      gap: 6,
    },
    countHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4 },
    countLabel: { fontSize: T ? 14 : 12, fontFamily: 'Inter_700Bold', textTransform: 'uppercase', letterSpacing: 0.5 },
    countValue: { ...tekoStyle(T ? 34 : 28) },
    countBtns: { flexDirection: 'row', gap: gap },
    countBtn: {
      flex: 1,
      minWidth: primaryTarget,
      minHeight: primaryTarget,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
    },
    countBtnText: { fontSize: T ? 24 : 22, fontFamily: 'Inter_700Bold' },

    // Footer
    footer: { paddingHorizontal: contentPadding, paddingTop: 8, borderTopWidth: 1 },
    saveBtn: {
      minWidth: minTarget,
      flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
      gap: 10, minHeight: primaryTarget, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 8,
    },
    saveBtnLabel: { alignItems: 'flex-start', flexShrink: 1 },
    saveBtnText: { fontSize: T ? 18 : 16, fontFamily: 'Inter_700Bold', color: '#fff' },
    saveBtnSub: { fontSize: 12, fontFamily: 'Inter_600SemiBold', color: 'rgba(255,255,255,0.8)' },
    uploadTrack: {
      width: '80%', height: 4, borderRadius: 2,
      backgroundColor: 'rgba(255,255,255,0.3)',
      overflow: 'hidden',
    },
    uploadFill: { height: 4, borderRadius: 2, backgroundColor: '#fff' },
    cancelUploadBtn: {
      minWidth: minTarget,
      flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
      gap: 6, minHeight: minTarget, borderRadius: 12, borderWidth: 1, paddingHorizontal: 12,
    },
    cancelUploadText: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },

    // ── Go Live modal sheet ────────────────────────────────────────────────
    sheetBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' },
    sheetContainer: {
      maxHeight: '92%',
      borderTopLeftRadius: 20,
      borderTopRightRadius: 20,
      borderWidth: 1,
      borderBottomWidth: 0,
    },
    sheetScrollContent: {
      paddingLeft: insets.left + 20,
      paddingRight: insets.right + 20,
      paddingTop: 16,
      paddingBottom: insets.bottom + 24,
      gap: 14,
    },
    sheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    sheetTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
    sheetLiveDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#EF4444' },
    sheetTitle: { flexShrink: 1, fontSize: 20, fontFamily: 'Inter_700Bold' },
    liveModeOption: {
      minHeight: minTarget + 26,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 14,
      paddingVertical: 12,
      borderRadius: 12,
      borderWidth: 1,
    },
    liveModeOptionText: { flex: 1, gap: 4 },
    liveModeOptionTitle: { fontSize: 15, fontFamily: 'Inter_700Bold' },
    liveModeOptionDescription: { fontSize: 12, lineHeight: 17, fontFamily: 'Inter_400Regular' },
    sheetCloseBtn: { minWidth: minTarget, minHeight: minTarget, alignItems: 'center', justifyContent: 'center' },
    sheetSub: { fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 18 },
    codeBox: { borderRadius: 12, borderWidth: 1, padding: 14, alignItems: 'center', gap: 4 },
    codeLabel: { fontSize: 11, fontFamily: 'Inter_600SemiBold', textTransform: 'uppercase', letterSpacing: 0.8 },
    codeValue: { ...tekoStyle(36), letterSpacing: 6 },
    watchAddress: { fontSize: 11, fontFamily: 'Inter_500Medium', marginTop: 6 },
    shareLinkBtn: {
      minWidth: minTarget,
      minHeight: primaryTarget,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.primary + '80',
      overflow: 'hidden',
    },
    glossyButtonFill: {
      flex: 1,
      minHeight: primaryTarget,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      paddingHorizontal: 12,
    },
    shareLinkText: { fontSize: 15, fontFamily: 'Inter_700Bold', color: '#fff' },
    stopLiveBtn: {
      minWidth: minTarget,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      minHeight: minTarget + 8,
      paddingHorizontal: 12,
      borderRadius: 12,
      borderWidth: 1,
    },
    stopLiveText: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  });
}
