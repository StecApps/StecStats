jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(),
    setItem: jest.fn(),
  },
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  DEFAULT_LIVE_MODE,
  LIVE_MODE_PREFERENCE_KEY,
  loadLiveModePreference,
  saveLiveModePreference,
} from '../lib/liveModePreference';

const storage = AsyncStorage as jest.Mocked<typeof AsyncStorage>;

describe('Live mode preference', () => {
  beforeEach(() => jest.clearAllMocks());

  test('defaults to score-only when no choice has been saved', async () => {
    storage.getItem.mockResolvedValue(null);

    await expect(loadLiveModePreference()).resolves.toBe('score_only');
    expect(DEFAULT_LIVE_MODE).toBe('score_only');
  });

  test('loads and saves the coach’s last choice on the device', async () => {
    storage.getItem.mockResolvedValue('live_video');
    await expect(loadLiveModePreference()).resolves.toBe('live_video');

    await saveLiveModePreference('score_only');
    expect(storage.setItem).toHaveBeenCalledWith(LIVE_MODE_PREFERENCE_KEY, 'score_only');
  });

  test('ignores invalid stored values', async () => {
    storage.getItem.mockResolvedValue('unexpected');
    await expect(loadLiveModePreference()).resolves.toBe('score_only');
  });
});
