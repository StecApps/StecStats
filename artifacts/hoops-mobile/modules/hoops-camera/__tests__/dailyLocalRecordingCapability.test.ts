jest.mock('expo', () => ({
  requireOptionalNativeModule: jest.fn(),
  requireNativeView: jest.fn(),
}));

describe('Daily local recording native capability', () => {
  const expo = require('expo') as { requireOptionalNativeModule: jest.Mock };

  beforeEach(() => {
    jest.resetModules();
  });

  test('falls back when current store native module lacks the new capability flag', () => {
    expo.requireOptionalNativeModule.mockReturnValue({
      startRecordingAsync: jest.fn(),
      stopRecordingAsync: jest.fn(),
    });
    const camera = require('../src') as typeof import('../src');
    expect(camera.isHoopsCameraDailyLocalRecordingAvailable()).toBe(false);
    expect(camera.startHoopsCameraDailyLocalCopyRecordingAsync()).rejects.toThrow(
      'Daily local recording is unavailable',
    );
  });

  test('falls back when the native module is absent', () => {
    expo.requireOptionalNativeModule.mockReturnValue(null);
    const camera = require('../src') as typeof import('../src');
    expect(camera.isHoopsCameraDailyLocalRecordingAvailable()).toBe(false);
  });

  test('requires explicit native capability and the complete existing WebRTC bridge', () => {
    expo.requireOptionalNativeModule.mockReturnValue({
      supportsDailyLocalRecording: true,
      startRecordingAsync: jest.fn(),
      stopRecordingAsync: jest.fn(),
    });
    jest.doMock('react-native', () => ({
      NativeModules: {
        WebRTCModule: {
          createHoopsCameraVideoStreamNative: jest.fn(),
          getHoopsCameraVideoStreamStatsNative: jest.fn(),
          releaseHoopsCameraVideoStreamNative: jest.fn(),
        },
      },
    }));
    const camera = require('../src') as typeof import('../src');
    expect(camera.isHoopsCameraDailyLocalRecordingAvailable()).toBe(true);
  });
});
