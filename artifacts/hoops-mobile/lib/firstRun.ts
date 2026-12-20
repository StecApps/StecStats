import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * First-run guide bookkeeping. A new account (no players yet) is shown the
 * setup guide once; finishing or skipping it marks it seen for that account,
 * so a coach who skips is not asked again on every launch. The Profile
 * "No team yet" row and Score/Rec can still open the guide by hand.
 */
const KEY_PREFIX = 'stecstats:first-run-seen:';

export function firstRunSeenKey(userId: string): string {
  return `${KEY_PREFIX}${userId}`;
}

export async function hasSeenFirstRun(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return true;
  try {
    return (await AsyncStorage.getItem(firstRunSeenKey(userId))) === '1';
  } catch {
    // Storage trouble should never trap a coach in the guide.
    return true;
  }
}

export async function markFirstRunSeen(userId: string | null | undefined): Promise<void> {
  if (!userId) return;
  try {
    await AsyncStorage.setItem(firstRunSeenKey(userId), '1');
  } catch {
    // Best effort: worst case the guide shows once more.
  }
}

export type FirstRunStep = 'player' | 'team' | 'done';

/** Where the guide starts, from what the account already has. */
export function firstRunStartStep(playerCount: number, teamCount: number): FirstRunStep {
  if (playerCount === 0) return 'player';
  if (teamCount === 0) return 'team';
  return 'done';
}

/** Whether a signed-in account should be sent into the guide automatically. */
export function shouldAutoOpenFirstRun(input: {
  playersLoaded: boolean;
  playerCount: number;
  seen: boolean;
  onTabs: boolean;
}): boolean {
  return input.playersLoaded && input.onTabs && !input.seen && input.playerCount === 0;
}
