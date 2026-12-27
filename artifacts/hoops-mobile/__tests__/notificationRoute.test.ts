import { notificationRoute } from '../lib/notificationRoute';

const tapped = (data: unknown, identifier: string | null = 'm1') =>
  ({ actionIdentifier: 'default', notification: { date: 0, request: { identifier, content: { data }, trigger: null } } }) as any;

describe('notificationRoute', () => {
  it('opens the game or the Games tab for our own notifications', () => {
    expect(notificationRoute(tapped({ gameId: 42 }))).toBe('/game/42');
    expect(notificationRoute(tapped({ gameId: '42' }))).toBe('/game/42');
    expect(notificationRoute(tapped({ teamId: 7 }))).toBe('/(tabs)/games');
  });

  it('leaves a launch from the Play Store or another app on the first tab', () => {
    // What Android hands over when an app is opened with extra launch details.
    expect(notificationRoute(tapped({ 'android.intent.extra.REFERRER_NAME': 'android-app://com.android.vending' }, null))).toBeNull();
    expect(notificationRoute(tapped({}))).toBeNull();
    expect(notificationRoute(tapped(null))).toBeNull();
    expect(notificationRoute(null)).toBeNull();
    expect(notificationRoute(undefined)).toBeNull();
    expect(notificationRoute(tapped({ gameId: 'x/../paywall' }))).toBeNull();
  });
});
