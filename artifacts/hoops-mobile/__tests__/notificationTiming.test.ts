const mockStore = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (key: string) => mockStore.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => void mockStore.set(key, value)),
  },
}));
jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));

import { mayAskForNotifications, noteSavedGame, onFirstSavedGame } from '../lib/notificationTiming';
const platform = require('react-native').Platform;

beforeEach(() => { mockStore.clear(); platform.OS = 'android'; });

test('Android waits for the first saved game, then asks once', async () => {
  const ask = jest.fn();
  const stop = onFirstSavedGame(ask);
  expect(await mayAskForNotifications()).toBe(false);
  await noteSavedGame();
  expect(await mayAskForNotifications()).toBe(true);
  await noteSavedGame();
  expect(ask).toHaveBeenCalledTimes(1);
  stop();
});

test('iPhone still asks after sign-in', async () => {
  platform.OS = 'ios';
  expect(await mayAskForNotifications()).toBe(true);
});
