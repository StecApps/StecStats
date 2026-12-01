jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(),
    setItem: jest.fn(),
  },
}));

import {
  applyCameraLifecycleDiagnosticEvent,
  createLiveLocalCopyDiagnostic,
  isLiveLocalCopyDiagnosticAccount,
} from '../lib/liveLocalCopyDiagnostics';

describe('Live local-copy diagnostics', () => {
  test('restricts the production diagnostic to the Live-session owner account', () => {
    expect(isLiveLocalCopyDiagnosticAccount('sstec@stecco.org')).toBe(true);
    expect(isLiveLocalCopyDiagnosticAccount('  SSTEC@STECCO.ORG ')).toBe(true);
    expect(isLiveLocalCopyDiagnosticAccount('someone-else@example.com')).toBe(false);
    expect(isLiveLocalCopyDiagnosticAccount(null)).toBe(false);
  });

  test('counts a shared-camera interruption once and records its recovery restart', () => {
    let diagnostic = createLiveLocalCopyDiagnostic({
      sessionCode: 'live-session-code',
      cameraInput: 'shared-camera-track',
      localCopyStatus: 'recording',
    });

    diagnostic = applyCameraLifecycleDiagnosticEvent(diagnostic, {
      kind: 'state',
      state: 'paused',
      reason: 'session-interruption-began',
    })!;
    expect(diagnostic).toMatchObject({
      interruptions: 1,
      restarts: 0,
      localCopyRecording: false,
      localCopyStatus: 'paused',
    });

    diagnostic = applyCameraLifecycleDiagnosticEvent(diagnostic, {
      kind: 'error',
      reason: 'duplicate native notification',
      recoverable: true,
    })!;
    expect(diagnostic.interruptions).toBe(1);

    diagnostic = applyCameraLifecycleDiagnosticEvent(diagnostic, {
      kind: 'state',
      state: 'previewing',
      reason: 'session-interruption-ended',
    })!;
    expect(diagnostic).toMatchObject({
      interruptions: 1,
      restarts: 1,
      pendingCameraRestart: false,
      localCopyStatus: 'starting',
    });

    diagnostic = applyCameraLifecycleDiagnosticEvent(diagnostic, {
      kind: 'state',
      state: 'recording',
    })!;
    expect(diagnostic).toMatchObject({
      interruptions: 1,
      restarts: 1,
      localCopyRecording: true,
      localCopyStatus: 'recording',
    });
  });

  test('manual pause does not count as a camera interruption; Daily fallback has no HoopsCamera counters', () => {
    let shared = createLiveLocalCopyDiagnostic({
      sessionCode: 'live-session-code',
      cameraInput: 'shared-camera-track',
      localCopyStatus: 'recording',
    });
    shared = applyCameraLifecycleDiagnosticEvent(shared, {
      kind: 'state',
      state: 'paused',
      reason: 'coach-paused-video',
    })!;
    expect(shared.interruptions).toBe(0);
    expect(shared.localCopyRecording).toBe(false);

    const daily = createLiveLocalCopyDiagnostic({
      sessionCode: 'fallback-session',
      cameraInput: 'daily-camera',
      localCopyStatus: 'failed',
      fallbackReason: 'Daily rejected external track',
    });
    expect(applyCameraLifecycleDiagnosticEvent(daily, {
      kind: 'state',
      state: 'paused',
      reason: 'session-interruption-began',
    })).toBe(daily);
  });
});
