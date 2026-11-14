import { closePeerConnectionIfOpen, stopLiveMediaTracks } from '@/lib/legacyMediaGuards';

describe('legacy media bridge guards', () => {
  test('does not stop a track already ended by the native camera session', () => {
    const stop = jest.fn();
    stopLiveMediaTracks({
      getTracks: () => [
        { readyState: 'ended', stop },
        { readyState: 'live', stop },
      ],
    });
    expect(stop).toHaveBeenCalledTimes(1);
  });

  test('does not close an already-closed peer connection twice', () => {
    const close = jest.fn();
    closePeerConnectionIfOpen({ signalingState: 'closed', close });
    closePeerConnectionIfOpen({ connectionState: 'closed', close });
    closePeerConnectionIfOpen({ signalingState: 'stable', close });
    expect(close).toHaveBeenCalledTimes(1);
  });

  test('contains synchronous native bridge cleanup failures', () => {
    const stop = jest.fn(() => { throw new Error('bridge already released'); });
    const close = jest.fn(() => { throw new Error('bridge already closed'); });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(() => stopLiveMediaTracks({ getTracks: () => [{ readyState: 'live', stop }] })).not.toThrow();
    expect(() => closePeerConnectionIfOpen({ signalingState: 'stable', close })).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
