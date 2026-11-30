import fs from 'node:fs';
import path from 'node:path';

const scorekeeper = fs.readFileSync(
  path.resolve(__dirname, '../app/scorekeeper.tsx'),
  'utf8',
);
const daily = fs.readFileSync(
  path.resolve(__dirname, '../lib/dailyBroadcast.ts'),
  'utf8',
);
const relay = fs.readFileSync(
  path.resolve(__dirname, '../lib/startOptionalYoutubeRelay.ts'),
  'utf8',
);

describe('Daily cloud recording migration guards', () => {
  test('uses Daily as the camera owner for Live', () => {
    expect(scorekeeper).toContain('startDailyBroadcast');
    expect(scorekeeper).toContain('if (dailyLiveRef.current && !dailyLocalCopyActiveRef.current) return;');
    expect(scorekeeper).toContain('if (recordVideo && sharedCameraMode && isDailyLocalCopySupported())');
    expect(scorekeeper).toContain('sharedVideo?.track');
    expect(scorekeeper).toContain('await startDailyBroadcast(');
    expect(scorekeeper).toContain('receiveDailyNetworkQuality,\n          );');
    expect(scorekeeper).toContain('dailyLiveRef.current || dailyLive');
    expect(scorekeeper).toContain('recordVideo && !dailyLive && !cameraReady');
    expect(scorekeeper).toContain('<DailyMediaView');
    expect(scorekeeper).toContain('videoTrack={dailyLocalVideoTrack}');
    expect(daily).toContain("safelyAddDailyListener(call, 'participant-updated', participantUpdatedListener)");
    expect(scorekeeper).toContain('(cameraReady || dailyLive)');
    expect(scorekeeper).toContain('cycleDailyCamera()');
    expect(scorekeeper).toContain('setDailyMicrophoneMuted(nextMuted)');
    expect(scorekeeper).toContain('(cameraReady || dailyLive)');
    expect(scorekeeper).toContain('setDailyCameraZoom(cameraZoom)');
    expect(daily).toContain('NativeModules.WebRTCModule?.setCameraZoom');
  });

  test('keeps Live framing full and scores both teams from the shared scoreboard', () => {
    expect(scorekeeper).toContain('objectFit="cover"');
    expect(scorekeeper).toContain('Opponent score — mirrors our quick-score controls');
    expect(scorekeeper).not.toContain('Opponent score bar — shown only during recording');
  });

  test('timestamps Live events from the Daily recording clock', () => {
    expect(scorekeeper).toContain('dailyRecordingElapsedMs()');
  });

  test('stops Daily before saving and imports after game creation', () => {
    expect(scorekeeper).toContain('stopDailyBroadcast()');
    expect(scorekeeper).toContain('liveSessionCode');
    expect(scorekeeper).not.toContain('onGameCreated');
  });

  test('authorizes every broadcaster join and retains the token for reconnects', () => {
    expect(scorekeeper).toContain('payload.broadcasterToken');
    expect(scorekeeper).toContain('authToken: broadcasterTokenRef.current');
    expect(scorekeeper).toContain('broadcasterTokenRef.current = null');
  });

  test('starts the optional YouTube relay only after Daily joins; Daily failure still rolls back', () => {
    expect(relay).toContain('/youtube/start');
    expect(scorekeeper).toContain("if (liveModeRef.current === 'live_video') {");
    expect(scorekeeper).toContain(
      'await startDailyBroadcast(\n            daily!,\n            setDailyLocalVideoTrack,\n            cameraFacing,\n            receiveDailyNetworkQuality,\n            sharedVideo?.track,\n          );',
    );
    expect(scorekeeper).toContain(
      'await startDailyBroadcast(\n            daily!,\n            setDailyLocalVideoTrack,\n            cameraFacing,\n            receiveDailyNetworkQuality,\n          );',
    );
    expect(scorekeeper).toContain('if (!sharedVideo) throw error;');
    expect(scorekeeper).toContain('await stopLiveBroadcast(code)');
    expect(scorekeeper).toContain('startOptionalYoutubeRelay(API_BASE, code, getToken)');
    expect(scorekeeper).toContain('if (daily!.youtubeRelayAvailable)');
    expect(scorekeeper).toContain('youtubeRelayAvailable: payload.youtubeRelayAvailable === true');
    expect(scorekeeper).toContain('youtubeLiveDistributedRef.current = relay.distributed');
    expect(relay).toContain('YOUTUBE_NOT_CONNECTED');
    expect(relay).toContain('YOUTUBE_RECONNECT_REQUIRED');
    expect(relay).toContain('YOUTUBE_LIVE_NOT_ENABLED');
    expect(relay).toContain('First activation may take up to 24 hours');
  });

  test('keeps the public StecStats watch link instead of exposing YouTube details', () => {
    expect(scorekeeper).toContain('watch through StecStats without an account');
    expect(scorekeeper).toContain('without an account');
    expect(scorekeeper).toContain('videoId/watchUrl are intentionally not exposed');
  });

  test('stops server YouTube distribution before leaving Daily and coalesces duplicate stops', () => {
    const serverStop = scorekeeper.indexOf('/api/live/${encodeURIComponent(code)}/stop');
    const dailyStop = scorekeeper.indexOf('stopDailyBroadcast().catch', serverStop);
    expect(serverStop).toBeGreaterThan(-1);
    expect(dailyStop).toBeGreaterThan(serverStop);
    expect(scorekeeper).toContain('liveStopPromiseRef.current');
    expect(scorekeeper).toContain('Live stop needs retry');
    expect(scorekeeper).toContain('dailyRecordingRef.current = await stopDailyBroadcast().catch(() => null)');
  });

  test('requests an actual cloud recording, not a local movie', () => {
    expect(daily).toContain("type: 'cloud'");
    expect(daily).toContain('startVideoOff: false');
    expect(daily).toContain('startAudioOff: false');
    expect(daily).toContain("layout: { preset: 'default', max_cam_streams: 1 }");
    expect(scorekeeper).toContain('recordVideo && !dailyRecordingCodeRef.current');
    expect(daily).not.toContain("layout: { preset: 'single-participant' }");
  });

  test('routes Score only through signaling without taking the camera from the local recorder', () => {
    expect(scorekeeper).toContain("if (liveModeRef.current === 'live_video' && !daily) {");
    expect(scorekeeper).toContain("...(mode === 'score_only' ? { videoMode: 'webrtc' as const } : {})");
    expect(scorekeeper).toContain("liveModeRef.current === 'score_only' || (recordVideo && !sharedCameraMode)");
    expect(scorekeeper).toContain("if (isLive && liveCode && liveMode === 'score_only')");
    expect(scorekeeper).toContain('void startRecordingRef.current?.();');
  });

  test('does not call Daily input updates through the unsupported native runtime', () => {
    expect(daily).toContain('applyDailyInputSettingsIfSupported');
    expect(daily).toContain("platform !== 'web'");
    expect(daily).not.toContain('await call.updateInputSettings(dailyLiveVideoOptions');
    expect(daily).toContain('callStopping');
    expect(daily).toContain('activeCall !== call');
  });

  test('uses guarded WebRTC teardown for stale tracks and peers', () => {
    expect(scorekeeper).toContain('closePeerConnectionIfOpen');
    expect(scorekeeper).toContain('stopLiveMediaTracks(videoStream)');
    expect(scorekeeper).toContain('stopLiveMediaTracks(audioStream)');
  });
});
