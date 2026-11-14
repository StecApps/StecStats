import { applyDailyInputSettingsIfSupported, dailyLiveVideoOptions } from '@/lib/dailyBroadcast';

const settings = dailyLiveVideoOptions('back').inputSettings;

describe('Daily native call guards', () => {
  test('skips updateInputSettings in the React Native iPhone runtime', async () => {
    const updateInputSettings = jest.fn().mockRejectedValue(new Error('not supported in React Native'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(
      applyDailyInputSettingsIfSupported({ updateInputSettings }, settings, () => true, 'ios'),
    ).resolves.toBe(false);
    expect(updateInputSettings).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  test('catches and logs a supported web settings update failure', async () => {
    const failure = new Error('camera constraint rejected');
    const updateInputSettings = jest.fn().mockRejectedValue(failure);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(
      applyDailyInputSettingsIfSupported({ updateInputSettings }, settings, () => true, 'web'),
    ).resolves.toBe(false);
    expect(updateInputSettings).toHaveBeenCalledWith(settings);
    expect(warn).toHaveBeenCalledWith(
      '[Daily] Input settings update failed; keeping constructor settings:',
      failure,
    );
    warn.mockRestore();
  });

  test('does not touch an ended Daily call session', async () => {
    const updateInputSettings = jest.fn();
    await expect(
      applyDailyInputSettingsIfSupported({ updateInputSettings }, settings, () => false, 'web'),
    ).resolves.toBe(false);
    expect(updateInputSettings).not.toHaveBeenCalled();
  });
});
