describe('Daily local recording native capability', () => {
  function loadCamera(nativeModule: unknown, webRTCBridge: unknown = null) {
    jest.resetModules();
    jest.doMock('expo', () => ({
      requireOptionalNativeModule: jest.fn(() => nativeModule),
      requireNativeView: jest.fn(() => null),
    }));
    jest.doMock('react-native', () => ({
      NativeModules: { WebRTCModule: webRTCBridge },
    }));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('../src') as typeof import('../src');
  }

  test('falls back when current store native module lacks the new capability flag', () => {
    const camera = loadCamera({
      startRecordingAsync: jest.fn(),
      stopRecordingAsync: jest.fn(),
    });
    expect(camera.isHoopsCameraDailyLocalRecordingAvailable()).toBe(false);
    return expect(camera.startHoopsCameraDailyLocalCopyRecordingAsync()).rejects.toThrow(
      'Daily local recording is unavailable',
    );
  });

  test('falls back when the native module is absent', () => {
    const camera = loadCamera(null);
    expect(camera.isHoopsCameraDailyLocalRecordingAvailable()).toBe(false);
  });

  test('requires explicit native capability and the complete existing WebRTC bridge', () => {
    const camera = loadCamera(
      {
        supportsDailyLocalRecording: true,
        startRecordingAsync: jest.fn(),
        stopRecordingAsync: jest.fn(),
      },
      {
        createHoopsCameraVideoStreamNative: jest.fn(),
        getHoopsCameraVideoStreamStatsNative: jest.fn(),
        releaseHoopsCameraVideoStreamNative: jest.fn(),
      },
    );
    expect(camera.isHoopsCameraDailyLocalRecordingAvailable()).toBe(true);
  });
});
