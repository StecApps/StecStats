import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

/**
 * Android allows a person to refuse notifications for good after two asks, and
 * the first ask used to appear the moment a new parent signed in, before the
 * app had done anything for them. On Android, wait until they have saved a
 * game: "your reel is ready" is then something they want. iPhone is unchanged.
 */
const SAVED_GAME_KEY = 'stecstats:has-saved-game';
const waiting = new Set<() => void>();

export async function mayAskForNotifications(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  try {
    return (await AsyncStorage.getItem(SAVED_GAME_KEY)) === '1';
  } catch {
    return false;
  }
}

export async function noteSavedGame(): Promise<void> {
  if (Platform.OS !== 'android') return;
  try {
    if ((await AsyncStorage.getItem(SAVED_GAME_KEY)) === '1') return;
    await AsyncStorage.setItem(SAVED_GAME_KEY, '1');
  } catch {
    // Best effort: they are asked after the next saved game instead.
    return;
  }
  waiting.forEach((listener) => listener());
}

/** Runs once this phone saves its first game; returns a function that stops waiting. */
export function onFirstSavedGame(listener: () => void): () => void {
  waiting.add(listener);
  return () => { waiting.delete(listener); };
}
