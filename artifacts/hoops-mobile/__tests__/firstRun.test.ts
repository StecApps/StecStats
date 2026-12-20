jest.mock('@react-native-async-storage/async-storage', () => {
  const store = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      getItem: jest.fn(async (k: string) => store.get(k) ?? null),
      setItem: jest.fn(async (k: string, v: string) => { store.set(k, v); }),
    },
  };
});

import {
  firstRunStartStep,
  hasSeenFirstRun,
  markFirstRunSeen,
  shouldAutoOpenFirstRun,
} from '../lib/firstRun';

describe('first-run guide', () => {
  test('starts at the first missing piece of setup', () => {
    expect(firstRunStartStep(0, 0)).toBe('player');
    expect(firstRunStartStep(0, 2)).toBe('player');
    expect(firstRunStartStep(1, 0)).toBe('team');
    expect(firstRunStartStep(1, 1)).toBe('done');
  });

  test('opens automatically only for a new account that has not seen it', () => {
    const base = { playersLoaded: true, playerCount: 0, seen: false, onTabs: true };
    expect(shouldAutoOpenFirstRun(base)).toBe(true);
    expect(shouldAutoOpenFirstRun({ ...base, playerCount: 1 })).toBe(false);
    expect(shouldAutoOpenFirstRun({ ...base, seen: true })).toBe(false);
    expect(shouldAutoOpenFirstRun({ ...base, playersLoaded: false })).toBe(false);
    expect(shouldAutoOpenFirstRun({ ...base, onTabs: false })).toBe(false);
  });

  test('skipping or finishing is remembered per account', async () => {
    expect(await hasSeenFirstRun('user_a')).toBe(false);
    await markFirstRunSeen('user_a');
    expect(await hasSeenFirstRun('user_a')).toBe(true);
    expect(await hasSeenFirstRun('user_b')).toBe(false);
  });
});
