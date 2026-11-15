/**
 * Regression guard for iPad email-code autofill/paste.
 *
 * React Native can deliver all six OTP digits in one TextInput change event.
 * The verification handler must use that event value, not the previous render's
 * five-digit state.
 */

jest.mock('@clerk/expo/legacy', () => ({
  useSignIn: jest.fn(),
  useSignUp: jest.fn(),
}));
jest.mock('@clerk/expo/experimental', () => ({
  useSSO: jest.fn(() => ({ startSSOFlow: jest.fn() })),
}));
jest.mock('@workspace/api-client-react', () => ({
  googlePlayReviewerSignIn: jest.fn(),
}));

jest.mock('@/hooks/useColors', () => ({
  useColors: jest.fn(() => ({
    background: '#000',
    foreground: '#fff',
    mutedForeground: '#aaa',
    input: '#111',
    border: '#333',
    primary: '#fff',
    primaryForeground: '#000',
    destructive: '#f00',
    radius: 12,
  })),
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: jest.fn(() => ({ top: 0, bottom: 0, left: 0, right: 0 })),
}));

jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('expo-haptics', () => ({
  notificationAsync: jest.fn().mockResolvedValue(undefined),
  NotificationFeedbackType: { Success: 'success', Error: 'error' },
}));
jest.mock('expo-apple-authentication', () => ({
  isAvailableAsync: jest.fn().mockResolvedValue(false),
}));

jest.mock('react-native', () => {
  const React = require('react');
  const host = (type: string) =>
    function MockNativeElement({ children, ...props }: any) {
      return React.createElement(type, props, children ?? null);
    };
  return {
    View: host('View'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    TouchableOpacity: host('TouchableOpacity'),
    ScrollView: host('ScrollView'),
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    ActivityIndicator: host('ActivityIndicator'),
    StyleSheet: { create: (styles: any) => styles },
    Platform: { OS: 'ios' },
    useColorScheme: jest.fn(() => 'dark'),
  };
});

import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { useSignIn, useSignUp } from '@clerk/expo/legacy';
import { googlePlayReviewerSignIn } from '@workspace/api-client-react';
import AuthScreen from '../app/(auth)/index';
const mockPlatform = require('react-native').Platform;

describe('AuthScreen — email OTP autofill', () => {
  beforeEach(() => {
    mockPlatform.OS = 'ios';
    (googlePlayReviewerSignIn as jest.Mock).mockReset();
  });

  test('verifies the six-digit value delivered by one TextInput event', async () => {
    const attemptFirstFactor = jest.fn().mockResolvedValue({
      status: 'complete',
      createdSessionId: 'session_from_autofill',
    });
    const prepareFirstFactor = jest.fn().mockResolvedValue(undefined);
    const create = jest.fn().mockResolvedValue({
      status: 'needs_first_factor',
      supportedFirstFactors: [
        { strategy: 'email_code', emailAddressId: 'email_address_1' },
      ],
    });
    const setActive = jest.fn().mockResolvedValue(undefined);

    (useSignIn as jest.Mock).mockReturnValue({
      signIn: { create, prepareFirstFactor, attemptFirstFactor },
      setActive,
      isLoaded: true,
    });
    (useSignUp as jest.Mock).mockReturnValue({
      signUp: {},
      setActive: jest.fn(),
      isLoaded: true,
    });

    let screen!: renderer.ReactTestRenderer;
    await act(async () => {
      screen = renderer.create(<AuthScreen />);
    });

    let emailInput = screen.root.findByType('TextInput');
    await act(async () => {
      emailInput.props.onChangeText('reviewer@stecstats.com');
    });
    emailInput = screen.root.findByType('TextInput');
    await act(async () => {
      await emailInput.props.onSubmitEditing();
    });

    const otpInput = screen.root.findByType('TextInput');
    await act(async () => {
      // This is the event shape produced by iPad OTP autofill/paste. Include a
      // non-digit too, proving the production sanitization remains active.
      otpInput.props.onChangeText('12a3456');
      await Promise.resolve();
    });

    expect(prepareFirstFactor).toHaveBeenCalledWith({
      strategy: 'email_code',
      emailAddressId: 'email_address_1',
    });
    expect(attemptFirstFactor).toHaveBeenCalledWith({
      strategy: 'email_code',
      code: '123456',
    });
    expect(setActive).toHaveBeenCalledWith({ session: 'session_from_autofill' });
  });

  test('shows a clear message when Clerk accepts a code but signup is incomplete', async () => {
    const signInCreate = jest.fn().mockRejectedValue({
      errors: [{ code: 'form_identifier_not_found' }],
    });
    const signUpCreate = jest.fn().mockResolvedValue(undefined);
    const prepareEmailAddressVerification = jest.fn().mockResolvedValue(undefined);
    const attemptEmailAddressVerification = jest.fn().mockResolvedValue({
      status: 'missing_requirements',
      missingFields: ['password'],
    });
    const setActive = jest.fn();
    (useSignIn as jest.Mock).mockReturnValue({
      signIn: { create: signInCreate },
      setActive: jest.fn(),
      isLoaded: true,
    });
    (useSignUp as jest.Mock).mockReturnValue({
      signUp: { create: signUpCreate, prepareEmailAddressVerification, attemptEmailAddressVerification },
      setActive,
      isLoaded: true,
    });

    let screen!: renderer.ReactTestRenderer;
    await act(async () => { screen = renderer.create(<AuthScreen />); });
    await act(async () => {
      const emailInput = screen.root.findByType('TextInput');
      emailInput.props.onChangeText('newuser@example.com');
    });
    await act(async () => {
      const emailInput = screen.root.findByType('TextInput');
      await emailInput.props.onSubmitEditing();
    });
    await act(async () => {
      const otpInput = screen.root.findByType('TextInput');
      otpInput.props.onChangeText('123456');
    });
    await act(async () => { await Promise.resolve(); });

    expect(attemptEmailAddressVerification).toHaveBeenCalledWith({ code: '123456' });
    expect(JSON.stringify(screen.toJSON())).toContain('this account still needs a password');
    expect(setActive).not.toHaveBeenCalled();
  });

  test('recovers an already-verified signup by reloading and activating its completed session', async () => {
    const signInCreate = jest.fn().mockRejectedValue({
      errors: [{ code: 'form_identifier_not_found' }],
    });
    const signUpCreate = jest.fn().mockResolvedValue(undefined);
    const prepareEmailAddressVerification = jest.fn().mockResolvedValue(undefined);
    const attemptEmailAddressVerification = jest.fn().mockRejectedValue({
      errors: [{ code: 'verification_already_verified', longMessage: 'This verification has already been verified.' }],
    });
    const reload = jest.fn().mockResolvedValue({
      status: 'complete',
      createdSessionId: 'recovered_session',
    });
    const setActive = jest.fn().mockResolvedValue(undefined);
    (useSignIn as jest.Mock).mockReturnValue({
      signIn: { create: signInCreate },
      setActive: jest.fn(),
      isLoaded: true,
    });
    (useSignUp as jest.Mock).mockReturnValue({
      signUp: { create: signUpCreate, prepareEmailAddressVerification, attemptEmailAddressVerification, reload },
      setActive,
      isLoaded: true,
    });

    let screen!: renderer.ReactTestRenderer;
    await act(async () => { screen = renderer.create(<AuthScreen />); });
    await act(async () => {
      const emailInput = screen.root.findByType('TextInput');
      emailInput.props.onChangeText('newuser@example.com');
    });
    await act(async () => {
      const emailInput = screen.root.findByType('TextInput');
      await emailInput.props.onSubmitEditing();
    });
    await act(async () => {
      const otpInput = screen.root.findByType('TextInput');
      otpInput.props.onChangeText('123456');
    });
    await act(async () => { await Promise.resolve(); });

    expect(reload).toHaveBeenCalledTimes(1);
    expect(setActive).toHaveBeenCalledWith({ session: 'recovered_session' });
  });

  test('shows an error instead of silently stopping on an incomplete sign-in status', async () => {
    const attemptFirstFactor = jest.fn().mockResolvedValue({ status: 'needs_second_factor' });
    const prepareFirstFactor = jest.fn().mockResolvedValue(undefined);
    const create = jest.fn().mockResolvedValue({
      status: 'needs_first_factor',
      supportedFirstFactors: [{ strategy: 'email_code', emailAddressId: 'email_address_1' }],
    });
    (useSignIn as jest.Mock).mockReturnValue({
      signIn: { create, prepareFirstFactor, attemptFirstFactor },
      setActive: jest.fn(),
      isLoaded: true,
    });
    (useSignUp as jest.Mock).mockReturnValue({
      signUp: {},
      setActive: jest.fn(),
      isLoaded: true,
    });

    let screen!: renderer.ReactTestRenderer;
    await act(async () => { screen = renderer.create(<AuthScreen />); });
    await act(async () => {
      const emailInput = screen.root.findByType('TextInput');
      emailInput.props.onChangeText('existing@example.com');
    });
    await act(async () => {
      const emailInput = screen.root.findByType('TextInput');
      await emailInput.props.onSubmitEditing();
    });
    await act(async () => {
      const otpInput = screen.root.findByType('TextInput');
      otpInput.props.onChangeText('654321');
    });
    await act(async () => { await Promise.resolve(); });

    expect(JSON.stringify(screen.toJSON())).toContain('another verification step is required');
  });

  test('Android reviewer email uses password ticket sign-in and activates the Clerk session', async () => {
    mockPlatform.OS = 'android';
    (googlePlayReviewerSignIn as jest.Mock).mockResolvedValue({ ticket: 'short_lived_ticket' });
    const create = jest.fn().mockResolvedValue({
      status: 'complete',
      createdSessionId: 'google_reviewer_session',
    });
    const setActive = jest.fn().mockResolvedValue(undefined);
    (useSignIn as jest.Mock).mockReturnValue({
      signIn: { create },
      setActive,
      isLoaded: true,
    });
    (useSignUp as jest.Mock).mockReturnValue({
      signUp: {},
      setActive: jest.fn(),
      isLoaded: true,
    });

    let screen!: renderer.ReactTestRenderer;
    await act(async () => { screen = renderer.create(<AuthScreen />); });
    await act(async () => {
      screen.root.findByType('TextInput').props.onChangeText('GoogleReviewer@StecStats.com');
    });
    const passwordInput = screen.root.findByProps({ testID: 'google-reviewer-password' });
    await act(async () => { passwordInput.props.onChangeText('reviewer-secret'); });
    await act(async () => {
      await screen.root.findByProps({ testID: 'auth-continue' }).props.onPress();
    });

    expect(googlePlayReviewerSignIn).toHaveBeenCalledWith({
      email: 'googlereviewer@stecstats.com',
      password: 'reviewer-secret',
    });
    expect(create).toHaveBeenCalledWith({
      strategy: 'ticket',
      ticket: 'short_lived_ticket',
    });
    expect(setActive).toHaveBeenCalledWith({ session: 'google_reviewer_session' });
  });

  test('the reviewer password flow is not enabled on iOS', async () => {
    const prepareFirstFactor = jest.fn().mockResolvedValue(undefined);
    const create = jest.fn().mockResolvedValue({
      status: 'needs_first_factor',
      supportedFirstFactors: [{ strategy: 'email_code', emailAddressId: 'email_1' }],
    });
    (useSignIn as jest.Mock).mockReturnValue({
      signIn: { create, prepareFirstFactor },
      setActive: jest.fn(),
      isLoaded: true,
    });
    (useSignUp as jest.Mock).mockReturnValue({
      signUp: {},
      setActive: jest.fn(),
      isLoaded: true,
    });

    let screen!: renderer.ReactTestRenderer;
    await act(async () => { screen = renderer.create(<AuthScreen />); });
    await act(async () => {
      screen.root.findByType('TextInput').props.onChangeText('googlereviewer@stecstats.com');
    });
    expect(screen.root.findAllByProps({ testID: 'google-reviewer-password' })).toHaveLength(0);

    await act(async () => {
      await screen.root.findByProps({ testID: 'auth-continue' }).props.onPress();
    });
    expect(googlePlayReviewerSignIn).not.toHaveBeenCalled();
    expect(prepareFirstFactor).toHaveBeenCalledWith({
      strategy: 'email_code',
      emailAddressId: 'email_1',
    });
  });
});