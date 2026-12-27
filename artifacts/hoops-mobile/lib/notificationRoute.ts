import type { NotificationResponse } from 'expo-notifications';

/**
 * Where a tapped StecStats notification should go, or null for anything else.
 *
 * Android also reports a "notification" when another app opens StecStats with
 * extra launch details (the Play Store's Open button does this). Those carry no
 * StecStats data, and used to send every such launch to the Games tab.
 */
export function notificationRoute(response: NotificationResponse | null | undefined): string | null {
  const request = response?.notification?.request;
  if (!request) return null;
  const data = request.content?.data as Record<string, unknown> | null | undefined;
  const gameId = Number(data?.gameId);
  if (Number.isInteger(gameId) && gameId > 0) return `/game/${gameId}`;
  // A season reel names its team; reels are watched from the Games tab.
  return data?.teamId != null ? '/(tabs)/games' : null;
}
