/**
 * Android's first screen: says what StecStats does, offers Google like the
 * website, and lets a parent ask for another code. iPhone keeps its screen.
 */
const mockStartSSOFlow = jest.fn();
jest.mock('@clerk/expo/legacy', () => ({ useSignIn: jest.fn(), useSignUp: jest.fn() }));
jest.mock('@clerk/expo/experimental', () => ({ useSSO: () => ({ startSSOFlow: mockStartSSOFlow }) }));
jest.mock('@workspace/api-client-react', () => ({ googlePlayReviewerSignIn: jest.fn() }));
jest.mock('@/hooks/useColors', () => ({ useColors: () => ({ radius: 12, primary: '#f50', border: '#333' }) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('expo-haptics', () => ({
  notificationAsync: jest.fn().mockResolvedValue(undefined),
  NotificationFeedbackType: { Success: 'success', Error: 'error' },
}));
jest.mock('expo-apple-authentication', () => ({ isAvailableAsync: jest.fn().mockResolvedValue(false) }));
jest.mock('react-native', () => {
  const React = require('react');
  const host = (type: string) => ({ children, ...props }: any) => React.createElement(type, props, children ?? null);
  return {
    View: host('View'), Text: host('Text'), TextInput: host('TextInput'), TouchableOpacity: host('TouchableOpacity'),
    ScrollView: host('ScrollView'), KeyboardAvoidingView: host('KeyboardAvoidingView'), ActivityIndicator: host('ActivityIndicator'),
    StyleSheet: { create: (styles: any) => styles },
    Platform: { OS: 'android' },
    useColorScheme: () => 'dark',
  };
});

import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { useSignIn, useSignUp } from '@clerk/expo/legacy';
import AuthScreen from '../app/(auth)/index';
import { redirectSystemPath } from '../app/+native-intent';

const platform = require('react-native').Platform;
const prepareFirstFactor = jest.fn();
let screen: renderer.ReactTestRenderer;

const byId = (testID: string) => screen.root.findAll((node) => (node.type as unknown) === 'TouchableOpacity' && node.props.testID === testID);
const text = () => JSON.stringify(screen.toJSON());

async function open(os: 'android' | 'ios') {
  platform.OS = os;
  await act(async () => { screen = renderer.create(<AuthScreen />); });
}

beforeEach(() => {
  jest.useFakeTimers();
  mockStartSSOFlow.mockReset();
  prepareFirstFactor.mockReset().mockResolvedValue(undefined);
  (useSignIn as jest.Mock).mockReturnValue({
    signIn: {
      create: jest.fn().mockResolvedValue({
        status: 'needs_first_factor',
        supportedFirstFactors: [{ strategy: 'email_code', emailAddressId: 'address_1' }],
      }),
      prepareFirstFactor,
    },
    setActive: jest.fn(),
    isLoaded: true,
  });
  (useSignUp as jest.Mock).mockReturnValue({ signUp: {}, setActive: jest.fn(), isLoaded: true });
});
afterEach(() => {
  act(() => screen.unmount());
  jest.useRealTimers();
});

test('Android says what the app does and offers Google', async () => {
  await open('android');
  expect(text()).toContain('let family watch live');
  expect(byId('auth-google')).toHaveLength(1);
  mockStartSSOFlow.mockResolvedValue({ authSessionResult: { type: 'success' } });
  await act(async () => { await byId('auth-google')[0].props.onPress(); });
  expect(mockStartSSOFlow).toHaveBeenCalledWith({ strategy: 'oauth_google' });
});

test('closing the Google window is not an error, but a failure points to email', async () => {
  await open('android');
  mockStartSSOFlow.mockResolvedValueOnce({ authSessionResult: { type: 'dismiss' } });
  await act(async () => { await byId('auth-google')[0].props.onPress(); });
  expect(text()).not.toContain('did not finish');
  mockStartSSOFlow.mockResolvedValueOnce({ authSessionResult: null });
  await act(async () => { await byId('auth-google')[0].props.onPress(); });
  expect(text()).toContain('or use your email');
  expect(text()).toContain('did not finish');
  expect(byId('auth-google')[0].props.disabled).toBe(false);
});

test('iPhone keeps the screen Apple is reviewing', async () => {
  await open('ios');
  expect(byId('auth-google')).toHaveLength(0);
  expect(text()).toContain('Sign in or create');
});

test('a second code can be sent after 30 seconds, to the same address', async () => {
  await open('android');
  const input = () => screen.root.findByType('TextInput' as any);
  await act(async () => { input().props.onChangeText('parent@example.com'); });
  await act(async () => { await input().props.onSubmitEditing(); });
  expect(byId('auth-resend')[0].props.disabled).toBe(true);
  for (let i = 0; i < 30; i += 1) await act(async () => { jest.advanceTimersByTime(1000); });
  expect(text()).toContain('Send a new code');
  await act(async () => { byId('auth-resend')[0].props.onPress(); });
  expect(prepareFirstFactor).toHaveBeenCalledTimes(2);
  expect(prepareFirstFactor).toHaveBeenLastCalledWith({ strategy: 'email_code', emailAddressId: 'address_1' });
  expect(text()).toContain('New code sent.');
});

test('the sign-in return link never opens a missing page; other links are untouched', () => {
  expect(redirectSystemPath({ path: 'hoopsstats://sso-callback?rotating_token_nonce=x', initial: false })).toBe('');
  expect(redirectSystemPath({ path: 'hoopsstats:///sso-callback', initial: true })).toBe('/');
  for (const path of ['hoopsstats://?youtube=connected', 'hoopsstats://game/12', '/']) {
    expect(redirectSystemPath({ path, initial: false })).toBe(path);
  }
});
