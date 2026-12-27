import React, { useState, useRef, useEffect } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  useColorScheme,
} from 'react-native';
import { useSSO } from '@clerk/expo/experimental';
import { useSignIn, useSignUp } from '@clerk/expo/legacy';
import { useColors } from '@/hooks/useColors';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import * as AppleAuthentication from 'expo-apple-authentication';
import { withAuthTimeout } from '@/lib/authTimeout';
import { googlePlayReviewerSignIn } from '@workspace/api-client-react';
import { tekoStyle } from '@/lib/tekoStyle';
import { GOOGLE_PLAY_REVIEWER_EMAIL, isGooglePlayReviewerEmail } from '@/lib/googlePlayReviewer';

type Phase = 'email' | 'otp';
type Mode = 'signIn' | 'signUp';

const RESEND_WAIT_SECONDS = 30;

function isAlreadyVerifiedError(error: any) {
  return (error?.errors ?? []).some((item: any) =>
    item?.code === 'verification_already_verified' ||
    /already (been )?verified/i.test(`${item?.longMessage ?? ''} ${item?.message ?? ''}`),
  );
}

function incompleteAuthMessage(mode: Mode, result: any) {
  if (mode === 'signUp' && result?.status === 'missing_requirements') {
    const missing = Array.isArray(result?.missingFields) ? result.missingFields : [];
    if (missing.includes('password')) {
      return 'Your email is verified, but this account still needs a password. Please finish sign-up on the StecStats website, then sign in here.';
    }
    return 'Your email is verified, but account setup needs more information. Please review the required details or contact support.';
  }
  if (result?.status === 'needs_second_factor') {
    return 'Your code was accepted, but another verification step is required. Please contact support for help.';
  }
  return 'We couldn’t finish signing you in. Please try again or contact support.';
}

export default function AuthScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const colorScheme = useColorScheme();
  const { signIn, setActive: setSignInActive, isLoaded: signInLoaded } = useSignIn();
  const { signUp, setActive: setSignUpActive, isLoaded: signUpLoaded } = useSignUp();
  const { startSSOFlow } = useSSO();

  const [phase, setPhase] = useState<Phase>('email');
  const [mode, setMode] = useState<Mode>('signIn');
  const [email, setEmail] = useState('');
  const [reviewerPassword, setReviewerPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [appleAvailable, setAppleAvailable] = useState(false);
  const otpRef = useRef<TextInput>(null);
  const appleFlowInProgressRef = useRef(false);
  const googleFlowInProgressRef = useRef(false);
  const emailFactorRef = useRef<string | null>(null);
  const [resendIn, setResendIn] = useState(0);
  const [codeResent, setCodeResent] = useState(false);

  // Google Play is where most new parents meet StecStats, so Android opens on
  // what it does. iPhone keeps the screen Apple is reviewing.
  const isAndroid = Platform.OS === 'android';

  const isLoaded = signInLoaded && signUpLoaded;
  const isGooglePlayReviewer =
    Platform.OS === 'android' && isGooglePlayReviewerEmail(email);

  useEffect(() => {
    if (Platform.OS === 'ios') {
      AppleAuthentication.isAvailableAsync().then(setAppleAvailable).catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = setTimeout(() => setResendIn((seconds) => seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendIn]);

  function openCodeStep(nextMode: Mode) {
    setMode(nextMode);
    setPhase('otp');
    setCodeResent(false);
    setResendIn(RESEND_WAIT_SECONDS);
    setTimeout(() => otpRef.current?.focus(), 300);
  }

  async function handleResend() {
    if (!isLoaded || loading || resendIn > 0) return;
    setLoading(true);
    setError('');
    setCodeResent(false);
    try {
      if (mode === 'signIn') {
        await withAuthTimeout(
          signIn!.prepareFirstFactor({ strategy: 'email_code', emailAddressId: emailFactorRef.current! }),
          'sending your verification code',
        );
      } else {
        await withAuthTimeout(
          signUp!.prepareEmailAddressVerification({ strategy: 'email_code' }),
          'sending your verification code',
        );
      }
      setOtp('');
      setCodeResent(true);
      setResendIn(RESEND_WAIT_SECONDS);
    } catch (err: any) {
      setError(err?.errors?.[0]?.longMessage ?? err?.message ?? 'We couldn’t send a new code. Please try again.');
    } finally {
      setLoading(false);
    }
  }

  // The website already offers Google. Without it here, a parent who joined
  // that way had to guess that typing the same email would find their account.
  async function handleGoogleSignIn() {
    if (!isLoaded || loading || googleFlowInProgressRef.current) return;
    googleFlowInProgressRef.current = true;
    setLoading(true);
    setError('');
    try {
      const result = await startSSOFlow({ strategy: 'oauth_google' });
      const outcome = result.authSessionResult?.type;
      if (outcome === 'cancel' || outcome === 'dismiss') return;
      if (outcome !== 'success') throw new Error('Google sign-in did not finish. Try again, or use your email.');
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (err: any) {
      setError(
        err?.errors?.[0]?.longMessage ??
        err?.errors?.[0]?.message ??
        err?.message ??
        'Google sign-in did not finish. Try again, or use your email.',
      );
    } finally {
      googleFlowInProgressRef.current = false;
      setLoading(false);
    }
  }

  async function handleAppleSignIn() {
    if (!isLoaded || appleFlowInProgressRef.current) return;
    appleFlowInProgressRef.current = true;
    setLoading(true);
    setError('');
    try {
      // The managed Clerk instance supports Apple OAuth, while its native
      // oauth_token_apple exchange rejects or mis-parses production iOS
      // tokens. Use the configured OAuth flow directly instead of attempting
      // that broken native exchange first.
      // Core 3 finalizes newly created sessions and also activates an existing
      // session when this Apple identity has signed in before. The legacy SSO
      // hook only exposed createdSessionId, so returning users could complete
      // Apple's sheet and then remain silently stuck on this screen.
      const result = await startSSOFlow({ strategy: 'oauth_apple' });
      const authResultType = result.authSessionResult?.type;
      if (authResultType === 'cancel' || authResultType === 'dismiss') {
        return;
      }
      if (authResultType !== 'success') {
        throw new Error('Apple Sign-In did not complete. Please try again.');
      }
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (err: any) {
      if (err?.code === 'ERR_REQUEST_CANCELED') return;
      setError(
        err?.errors?.[0]?.longMessage ??
        err?.errors?.[0]?.message ??
        err?.message ??
        'Apple Sign-In failed',
      );
    } finally {
      appleFlowInProgressRef.current = false;
      setLoading(false);
    }
  }

  async function handleEmailSubmit() {
    if (!isLoaded || !email.trim()) return;
    setLoading(true);
    setError('');
    try {
      if (Platform.OS === 'android' && isGooglePlayReviewerEmail(email)) {
        if (!reviewerPassword) {
          setError('Enter the reviewer password to continue.');
          return;
        }
        const { ticket } = await withAuthTimeout(
          googlePlayReviewerSignIn({
            email: GOOGLE_PLAY_REVIEWER_EMAIL,
            password: reviewerPassword,
          }),
          'signing in',
        );
        const result = await withAuthTimeout(
          signIn!.create({ strategy: 'ticket', ticket }),
          'opening your account',
        );
        if (result.status === 'complete' && result.createdSessionId) {
          await withAuthTimeout(
            setSignInActive!({ session: result.createdSessionId }),
            'opening your account',
          );
          return;
        }
        setError('Reviewer sign-in could not be completed. Please try again.');
        return;
      }

      // Try sign-in first; if account not found, switch to sign-up
      const result = await withAuthTimeout(
        signIn!.create({ identifier: email.trim() }),
        'starting email sign-in',
      );
      if (result.status === 'complete') {
        await withAuthTimeout(
          setSignInActive!({ session: result.createdSessionId }),
          'opening your account',
        );
        return;
      }
      // Need email OTP
      const factor = result.supportedFirstFactors?.find(
        (f: any) => f.strategy === 'email_code',
      ) as any;
      if (factor) {
        await withAuthTimeout(
          signIn!.prepareFirstFactor({
            strategy: 'email_code',
            emailAddressId: factor.emailAddressId,
          }),
          'sending your verification code',
        );
        emailFactorRef.current = factor.emailAddressId;
        openCodeStep('signIn');
      }
    } catch (err: any) {
      const code = err?.errors?.[0]?.code ?? '';
      if (code === 'form_identifier_not_found') {
        // No account → sign up
        try {
          await withAuthTimeout(
            signUp!.create({ emailAddress: email.trim() }),
            'creating your account',
          );
          await withAuthTimeout(
            signUp!.prepareEmailAddressVerification({ strategy: 'email_code' }),
            'sending your verification code',
          );
          openCodeStep('signUp');
        } catch (suErr: any) {
          setError(suErr?.errors?.[0]?.longMessage ?? 'Could not create account');
        }
      } else {
        setError(
          Platform.OS === 'android' && isGooglePlayReviewerEmail(email)
            ? 'Reviewer sign-in failed. Check the password and try again.'
            : err?.errors?.[0]?.longMessage ?? 'Something went wrong',
        );
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleOtpSubmit(submittedCode = otp) {
    const code = submittedCode.replace(/\D/g, '').slice(0, 6);
    if (!isLoaded || code.length !== 6) return;
    setLoading(true);
    setError('');
    try {
      if (mode === 'signIn') {
        let result: any;
        try {
          result = await withAuthTimeout(
            signIn!.attemptFirstFactor({
              strategy: 'email_code',
              code,
            }),
            'verifying your code',
          );
        } catch (err: any) {
          if (!isAlreadyVerifiedError(err)) throw err;
          result = await withAuthTimeout(signIn!.reload(), 'checking your sign-in');
        }
        if (result.status === 'complete' && result.createdSessionId) {
          await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          await withAuthTimeout(
            setSignInActive!({ session: result.createdSessionId }),
            'opening your account',
          );
        } else {
          setError(incompleteAuthMessage('signIn', result));
        }
      } else {
        let result: any;
        try {
          result = await withAuthTimeout(
            signUp!.attemptEmailAddressVerification({ code }),
            'verifying your code',
          );
        } catch (err: any) {
          if (!isAlreadyVerifiedError(err)) throw err;
          result = await withAuthTimeout(signUp!.reload(), 'checking your sign-up');
        }
        if (result.status === 'complete' && result.createdSessionId) {
          await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          await withAuthTimeout(
            setSignUpActive!({ session: result.createdSessionId }),
            'opening your account',
          );
        } else {
          setError(incompleteAuthMessage('signUp', result));
        }
      }
    } catch (err: any) {
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setError(err?.errors?.[0]?.longMessage ?? 'Invalid code — try again');
      setOtp('');
    } finally {
      setLoading(false);
    }
  }

  const styles = makeStyles(colors, insets);

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <ScrollView
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Logo */}
        <Image
          source={require('@/assets/images/logo.png')}
          style={styles.logo}
          contentFit="contain"
        />
        <Text style={styles.brandCredit}>StecStats by Stecco LLC</Text>

        {phase === 'email' && isAndroid ? (
          <>
            <View accessible accessibilityRole="header" accessibilityLabel="Be there for every bucket.">
              <Text style={styles.heroTitle}>BE THERE FOR</Text>
              <Text style={[styles.heroTitle, styles.heroAccent]}>EVERY BUCKET.</Text>
            </View>
            <Text style={styles.heroText}>
              Keep your player's stats, film the game, and let family watch live when they can't make the trip.
            </Text>
            <TouchableOpacity
              style={[styles.googleBtn, (!isLoaded || loading) && styles.btnDisabled]}
              onPress={handleGoogleSignIn}
              disabled={!isLoaded || loading}
              activeOpacity={0.85}
              accessibilityRole="button"
              testID="auth-google"
            >
              <Image source={require('@/assets/images/google-g.png')} style={styles.googleMark} contentFit="contain" />
              <Text style={styles.googleText}>Continue with Google</Text>
            </TouchableOpacity>
            <View style={styles.dividerRow}>
              <View style={[styles.dividerLine, { backgroundColor: colors.border }]} />
              <Text style={styles.androidDivider}>or use your email</Text>
              <View style={[styles.dividerLine, { backgroundColor: colors.border }]} />
            </View>
          </>
        ) : (
          <>
            <Text style={styles.title}>
              {phase === 'email' ? 'Sign in or create\nan account' : 'Check your email'}
            </Text>
            <Text style={styles.subtitle}>
              {phase === 'email'
                ? 'Enter your email to continue'
                : `We sent a 6-digit code to\n${email}`}
            </Text>
          </>
        )}

        {phase === 'email' ? (
          <>
            <View style={styles.inputWrap}>
              <Ionicons name="mail-outline" size={18} color={colors.mutedForeground} style={styles.inputIcon} />
              <TextInput
                style={styles.input}
                placeholder="you@example.com"
                accessibilityLabel="Email"
                placeholderTextColor={colors.mutedForeground}
                value={email}
                onChangeText={(value) => {
                  setEmail(value);
                  if (!isGooglePlayReviewerEmail(value)) setReviewerPassword('');
                }}
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="go"
                onSubmitEditing={handleEmailSubmit}
                autoComplete="email"
                autoFocus={!isAndroid}
              />
            </View>

            {isGooglePlayReviewer ? (
              <>
                <View style={styles.inputWrap}>
                  <Ionicons name="lock-closed-outline" size={18} color={colors.mutedForeground} style={styles.inputIcon} />
                  <TextInput
                    style={styles.input}
                    placeholder="Reviewer password"
                    placeholderTextColor={colors.mutedForeground}
                    value={reviewerPassword}
                    onChangeText={setReviewerPassword}
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="go"
                    onSubmitEditing={handleEmailSubmit}
                    testID="google-reviewer-password"
                  />
                </View>
                <Text style={styles.reviewerHint}>Google Play review access</Text>
              </>
            ) : null}

            {error ? <Text style={styles.error}>{error}</Text> : null}

            <TouchableOpacity
              style={[styles.btn, (!isLoaded || !email.trim() || (isGooglePlayReviewer && !reviewerPassword) || loading) && styles.btnDisabled]}
              onPress={handleEmailSubmit}
              disabled={!isLoaded || !email.trim() || (isGooglePlayReviewer && !reviewerPassword) || loading}
              activeOpacity={0.8}
              testID="auth-continue"
            >
              {loading ? (
                <ActivityIndicator color={colors.primaryForeground} />
              ) : (
                <Text style={styles.btnText}>Continue</Text>
              )}
            </TouchableOpacity>

            {isAndroid ? (
              <Text style={styles.newHere}>New here? This creates your account. Free for one player, no card.</Text>
            ) : null}

            {appleAvailable && (
              <>
                <View style={styles.dividerRow}>
                  <View style={[styles.dividerLine, { backgroundColor: colors.border }]} />
                  <Text style={[styles.dividerText, { color: colors.mutedForeground }]}>or</Text>
                  <View style={[styles.dividerLine, { backgroundColor: colors.border }]} />
                </View>
                <AppleAuthentication.AppleAuthenticationButton
                  buttonType={AppleAuthentication.AppleAuthenticationButtonType.SIGN_IN}
                  buttonStyle={
                    colorScheme === 'light'
                      ? AppleAuthentication.AppleAuthenticationButtonStyle.BLACK
                      : AppleAuthentication.AppleAuthenticationButtonStyle.WHITE
                  }
                  cornerRadius={colors.radius + 6}
                  style={styles.appleBtn}
                  onPress={handleAppleSignIn}
                />
              </>
            )}
          </>
        ) : (
          <>
            <View style={styles.inputWrap}>
              <Ionicons name="keypad-outline" size={18} color={colors.mutedForeground} style={styles.inputIcon} />
              <TextInput
                ref={otpRef}
                style={styles.input}
                placeholder="000000"
                accessibilityLabel="6-digit code"
                placeholderTextColor={colors.mutedForeground}
                value={otp}
                onChangeText={(t) => {
                  const sanitized = t.replace(/\D/g, '').slice(0, 6);
                  setOtp(sanitized);
                  // Use the value from this event rather than the previous
                  // render's state. iPad autofill/paste can deliver all six
                  // digits in one event before React has committed setOtp.
                  if (sanitized.length === 6) void handleOtpSubmit(sanitized);
                }}
                keyboardType="number-pad"
                returnKeyType="done"
                maxLength={6}
                onSubmitEditing={() => void handleOtpSubmit()}
              />
            </View>

            {error ? <Text style={styles.error}>{error}</Text> : null}

            <TouchableOpacity
              style={[styles.btn, (otp.length !== 6 || loading) && styles.btnDisabled]}
              onPress={() => void handleOtpSubmit()}
              disabled={otp.length !== 6 || loading}
              activeOpacity={0.8}
            >
              {loading ? (
                <ActivityIndicator color={colors.primaryForeground} />
              ) : (
                <Text style={styles.btnText}>Verify</Text>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.back}
              onPress={() => void handleResend()}
              disabled={resendIn > 0 || loading}
              accessibilityRole="button"
              testID="auth-resend"
            >
              <Text style={resendIn > 0 ? styles.backText : styles.resendText}>
                {resendIn > 0
                  ? `${codeResent ? 'New code sent. ' : ''}Send another in ${resendIn}s`
                  : 'Send a new code'}
              </Text>
            </TouchableOpacity>
            {resendIn === 0 ? <Text style={styles.spamHint}>Nothing yet? Check your spam folder too.</Text> : null}

            <TouchableOpacity
              style={styles.back}
              onPress={() => { setPhase('email'); setOtp(''); setError(''); setResendIn(0); }}
            >
              <Text style={styles.backText}>← Use a different email</Text>
            </TouchableOpacity>
          </>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
function makeStyles(colors: ReturnType<typeof import('@/hooks/useColors').useColors>, insets: ReturnType<typeof useSafeAreaInsets>) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.background },
    scroll: {
      flexGrow: 1,
      paddingTop: insets.top + (Platform.OS === 'web' ? 67 : 60),
      paddingHorizontal: 28,
      paddingBottom: insets.bottom + 40,
    },
    logo: { width: 220, height: 52, marginBottom: 0 },
    brandCredit: {
      fontSize: 11,
      lineHeight: 15,
      fontFamily: 'Inter_400Regular',
      color: colors.mutedForeground,
      marginBottom: 25,
    },
    title: {
      fontSize: 28,
      fontFamily: 'Inter_700Bold',
      color: colors.foreground,
      marginBottom: 8,
      lineHeight: 34,
    },
    subtitle: {
      fontSize: 15,
      color: colors.mutedForeground,
      marginBottom: 32,
      lineHeight: 22,
    },
    heroTitle: {
      ...tekoStyle(52, 'semiBold'),
      color: colors.foreground,
      marginBottom: 6,
    },
    // The safe Teko line height leaves a wide gap between two lines, so pull them together.
    heroAccent: { color: colors.primary, marginTop: -26 },
    heroText: {
      fontSize: 17,
      lineHeight: 25,
      fontFamily: 'Inter_400Regular',
      color: colors.mutedForeground,
      marginBottom: 26,
    },
    googleBtn: {
      minHeight: 52,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 12,
      borderRadius: colors.radius + 6,
      borderWidth: 1,
      borderColor: '#747775',
      backgroundColor: '#FFFFFF',
    },
    googleMark: { width: 20, height: 20 },
    googleText: { fontSize: 16, fontFamily: 'Inter_600SemiBold', color: '#1F1F1F' },
    androidDivider: { fontSize: 14, fontFamily: 'Inter_400Regular', color: colors.mutedForeground },
    newHere: {
      marginTop: 14,
      fontSize: 14,
      lineHeight: 20,
      textAlign: 'center',
      fontFamily: 'Inter_400Regular',
      color: colors.mutedForeground,
    },
    inputWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.input,
      borderRadius: colors.radius + 6,
      borderWidth: 1,
      borderColor: colors.border,
      marginBottom: 12,
    },
    inputIcon: { paddingLeft: 14 },
    input: {
      flex: 1,
      height: 52,
      paddingHorizontal: 12,
      fontSize: 16,
      color: colors.foreground,
      fontFamily: 'Inter_400Regular',
    },
    error: {
      color: colors.destructive,
      fontSize: 13,
      marginBottom: 12,
      fontFamily: 'Inter_400Regular',
    },
    reviewerHint: {
      color: colors.mutedForeground,
      fontSize: 12,
      marginTop: -3,
      marginBottom: 10,
      fontFamily: 'Inter_400Regular',
    },
    btn: {
      height: 52,
      borderRadius: colors.radius + 6,
      backgroundColor: colors.primary,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 4,
    },
    btnDisabled: { opacity: 0.4 },
    btnText: {
      fontSize: 16,
      fontFamily: 'Inter_600SemiBold',
      color: colors.primaryForeground,
    },
    back: { marginTop: 12, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
    resendText: { color: colors.primary, fontSize: 15, fontFamily: 'Inter_600SemiBold' },
    spamHint: { color: colors.mutedForeground, fontSize: 14, textAlign: 'center', fontFamily: 'Inter_400Regular' },
    backText: { color: colors.mutedForeground, fontSize: 14, fontFamily: 'Inter_400Regular' },
    dividerRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginVertical: 16 },
    dividerLine: { flex: 1, height: 1 },
    dividerText: { fontSize: 12, fontFamily: 'Inter_400Regular' },
    appleBtn: { height: 52, width: '100%' },
  });
}
