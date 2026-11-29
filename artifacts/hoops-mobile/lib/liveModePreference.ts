import AsyncStorage from '@react-native-async-storage/async-storage';

export type LiveMode = 'score_only' | 'live_video';

export const DEFAULT_LIVE_MODE: LiveMode = 'live_video';
export const LIVE_MODE_PREFERENCE_KEY = 'stec:scorekeeper-live-mode';

export async function loadLiveModePreference(): Promise<LiveMode> {
  try {
    const stored = await AsyncStorage.getItem(LIVE_MODE_PREFERENCE_KEY);
    return stored === 'live_video' || stored === 'score_only'
      ? stored
      : DEFAULT_LIVE_MODE;
  } catch {
    return DEFAULT_LIVE_MODE;
  }
}

export async function saveLiveModePreference(mode: LiveMode): Promise<void> {
  await AsyncStorage.setItem(LIVE_MODE_PREFERENCE_KEY, mode);
}
