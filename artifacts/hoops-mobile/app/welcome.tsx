import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  Alert,
  Platform,
  KeyboardAvoidingView,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { useAuth } from '@clerk/expo';
import { useQueryClient } from '@tanstack/react-query';
import {
  useListPlayers,
  useListTeams,
  useCreatePlayer,
  useCreateTeam,
  getListPlayersQueryKey,
  getListTeamsQueryKey,
} from '@workspace/api-client-react';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { tekoStyle } from '@/lib/tekoStyle';
import { ScreenGlow, BasketballWatermark } from '@/lib/ScreenBackground';
import { firstRunStartStep, markFirstRunSeen, type FirstRunStep } from '@/lib/firstRun';

const STEPS: FirstRunStep[] = ['player', 'team', 'done'];

function errorText(err: any, fallback: string): string {
  const raw = err?.data?.error ?? err?.message ?? fallback;
  return String(raw).replace(/^HTTP \d+ [^:]*:\s*/, '');
}

function isUpgradeRequired(err: any): boolean {
  return err?.status === 403 || err?.data?.code === 'UPGRADE_REQUIRED';
}

/**
 * First-run guide: add the player you're tracking, name their team/season,
 * then start a first game. Mirrors the website's onboarding flow.
 */
export default function WelcomeScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const qc = useQueryClient();
  const { userId } = useAuth();

  const { data: players, isLoading: playersLoading } = useListPlayers();
  const { data: teams, isLoading: teamsLoading } = useListTeams();
  const createPlayer = useCreatePlayer();
  const createTeam = useCreateTeam();

  const [step, setStep] = useState<FirstRunStep | null>(null);
  const [playerName, setPlayerName] = useState('');
  const [teamName, setTeamName] = useState('');
  const [saving, setSaving] = useState(false);
  const [limitHit, setLimitHit] = useState(false);

  // Start where the account actually is (e.g. players added on the website).
  useEffect(() => {
    if (step || playersLoading || teamsLoading) return;
    setStep(firstRunStartStep(players?.length ?? 0, teams?.length ?? 0));
  }, [step, playersLoading, teamsLoading, players, teams]);

  const firstPlayer = players?.[0]?.name ?? '';
  const firstName = firstPlayer.split(' ')[0] || firstPlayer;
  const firstTeam = teams?.[0]?.name ?? '';

  function leave(then?: '/(tabs)' | '/(tabs)/record') {
    void markFirstRunSeen(userId);
    if (then) {
      // One action that closes the guide AND lands on the chosen tab. A
      // back() followed by navigate() lost the second step on Android and
      // left the coach on the Stats tab instead of Score/Rec.
      try {
        router.dismissTo(then as any);
      } catch (err) {
        // Never let a navigation error close the app; the tabs are a safe landing.
        console.warn('[FirstRun] Could not open the chosen tab', err);
        router.replace('/(tabs)' as any);
      }
      return;
    }
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)' as any);
  }

  async function handleAddPlayer() {
    const name = playerName.trim();
    if (!name || saving) return;
    setSaving(true);
    try {
      await createPlayer.mutateAsync({ data: { name } });
      await qc.invalidateQueries({ queryKey: getListPlayersQueryKey() });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setPlayerName('');
      setStep((teams?.length ?? 0) > 0 ? 'done' : 'team');
    } catch (err: any) {
      if (isUpgradeRequired(err)) {
        setLimitHit(true);
      } else {
        Alert.alert('Could not add player', errorText(err, 'Please try again.'));
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleAddTeam() {
    const name = teamName.trim();
    if (!name || saving) return;
    setSaving(true);
    try {
      await createTeam.mutateAsync({ data: { name, sport: 'basketball' } });
      await qc.invalidateQueries({ queryKey: getListTeamsQueryKey() });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setTeamName('');
      setStep('done');
    } catch (err: any) {
      Alert.alert('Could not add team', errorText(err, 'Please try again.'));
    } finally {
      setSaving(false);
    }
  }

  const styles = makeStyles(colors, insets);
  const stepIndex = step ? STEPS.indexOf(step) : 0;

  if (!step) {
    return (
      <View style={[styles.root, styles.centered]}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <ScreenGlow primary={colors.primary} />
      <BasketballWatermark color={colors.primary} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Progress + skip */}
          <View style={styles.topRow}>
            <View style={styles.progress} accessibilityLabel={`Step ${stepIndex + 1} of 3`}>
              {STEPS.map((s, i) => (
                <View
                  key={s}
                  style={[styles.progressBar, { backgroundColor: i <= stepIndex ? colors.primary : colors.border }]}
                />
              ))}
            </View>
            {step !== 'done' && (
              <TouchableOpacity onPress={() => leave()} style={styles.skipBtn} accessibilityRole="button" testID="welcome-skip">
                <Text style={[styles.skipText, { color: colors.mutedForeground }]}>Skip for now</Text>
              </TouchableOpacity>
            )}
          </View>

          {step === 'player' && (
            <>
              <View style={styles.hero}>
                <View style={[styles.heroIcon, { backgroundColor: colors.primary + '25' }]}>
                  <Ionicons name="person-outline" size={26} color={colors.primary} />
                </View>
                <Text style={styles.title}>WHO ARE YOU TRACKING?</Text>
                <Text style={styles.sub}>
                  Add the player whose games you'll score. Every stat, game and highlight is built around them.
                </Text>
              </View>

              {limitHit ? (
                <View style={[styles.limitCard, { borderColor: colors.primary + '60', backgroundColor: colors.card }]}>
                  <Text style={[styles.limitTitle, { color: colors.foreground }]}>The free plan covers one player</Text>
                  <Text style={styles.sub}>Pro adds as many players as you track.</Text>
                  <TouchableOpacity onPress={() => router.push('/paywall')} style={[styles.primaryBtn, { backgroundColor: colors.primary }]}>
                    <Text style={styles.primaryBtnText}>See Pro</Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <>
                  <Text style={styles.label}>PLAYER NAME</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="e.g. Jordan Lee"
                    placeholderTextColor={colors.mutedForeground}
                    value={playerName}
                    onChangeText={setPlayerName}
                    autoFocus
                    autoCapitalize="words"
                    returnKeyType="done"
                    onSubmitEditing={() => void handleAddPlayer()}
                    testID="welcome-player-name"
                  />
                  <TouchableOpacity
                    onPress={() => void handleAddPlayer()}
                    disabled={!playerName.trim() || saving}
                    style={[styles.primaryBtn, { backgroundColor: colors.primary, opacity: playerName.trim() && !saving ? 1 : 0.4 }]}
                    accessibilityRole="button"
                    testID="welcome-add-player"
                  >
                    {saving ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryBtnText}>Add player</Text>}
                  </TouchableOpacity>
                  <Text style={[styles.note, { color: colors.mutedForeground }]}>
                    The free plan covers one player. Pro adds as many as you track.
                  </Text>
                </>
              )}
            </>
          )}

          {step === 'team' && (
            <>
              <View style={styles.hero}>
                <View style={[styles.heroIcon, { backgroundColor: colors.primary + '25' }]}>
                  <Ionicons name="trophy-outline" size={26} color={colors.primary} />
                </View>
                <Text style={styles.title}>
                  {firstName ? `NAME ${firstName.toUpperCase()}'S TEAM` : 'NAME THE TEAM'}
                </Text>
                <Text style={styles.sub}>
                  Games are grouped by team and season, so name it the way you'll look for it later.
                </Text>
              </View>
              <Text style={styles.label}>TEAM / SEASON</Text>
              <TextInput
                style={styles.input}
                placeholder="e.g. Travel 26-27"
                placeholderTextColor={colors.mutedForeground}
                value={teamName}
                onChangeText={setTeamName}
                autoFocus
                autoCapitalize="words"
                returnKeyType="done"
                onSubmitEditing={() => void handleAddTeam()}
                testID="welcome-team-name"
              />
              <Text style={[styles.note, { color: colors.mutedForeground, textAlign: 'left', marginTop: 0 }]}>
                For example Travel 26-27 or Varsity Winter
              </Text>
              <TouchableOpacity
                onPress={() => void handleAddTeam()}
                disabled={!teamName.trim() || saving}
                style={[styles.primaryBtn, { backgroundColor: colors.primary, opacity: teamName.trim() && !saving ? 1 : 0.4 }]}
                accessibilityRole="button"
                testID="welcome-add-team"
              >
                {saving ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryBtnText}>Continue</Text>}
              </TouchableOpacity>
            </>
          )}

          {step === 'done' && (
            <>
              <View style={styles.hero}>
                <View style={[styles.heroIcon, { backgroundColor: colors.primary + '25' }]}>
                  <Ionicons name="checkmark" size={28} color={colors.primary} />
                </View>
                <Text style={styles.title}>YOU'RE ALL SET</Text>
                <Text style={styles.sub}>
                  {firstTeam && firstName
                    ? `Score your first game under ${firstTeam} and ${firstName}'s stats fill in as you tap.`
                    : 'Score your first game and the stats fill in as you tap.'}
                </Text>
              </View>
              {!!firstPlayer && (
                <View style={[styles.summaryRow, { backgroundColor: colors.card, borderColor: colors.border }]}>
                  <View style={[styles.avatar, { backgroundColor: colors.primary + '25' }]}>
                    <Text style={[styles.avatarText, { color: colors.primary }]}>{firstPlayer.charAt(0).toUpperCase()}</Text>
                  </View>
                  <Text style={[styles.summaryText, { color: colors.foreground }]} numberOfLines={1}>{firstPlayer}</Text>
                </View>
              )}
              {!!firstTeam && (
                <View style={[styles.summaryRow, { backgroundColor: colors.card, borderColor: colors.border }]}>
                  <View style={[styles.teamIcon, { backgroundColor: colors.muted }]}>
                    <Ionicons name="basketball-outline" size={18} color={colors.foreground} />
                  </View>
                  <Text style={[styles.summaryText, { color: colors.foreground }]} numberOfLines={1}>{firstTeam}</Text>
                </View>
              )}
              <TouchableOpacity
                onPress={() => leave('/(tabs)/record')}
                style={[styles.primaryBtn, { backgroundColor: colors.primary, marginTop: 12 }]}
                accessibilityRole="button"
                testID="welcome-start-game"
              >
                <Ionicons name="play-circle" size={22} color="#fff" />
                <Text style={styles.primaryBtnText}>Start first game</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => leave('/(tabs)')}
                style={[styles.secondaryBtn, { borderColor: colors.border }]}
                accessibilityRole="button"
                testID="welcome-go-stats"
              >
                <Text style={[styles.secondaryBtnText, { color: colors.foreground }]}>Go to Stats</Text>
              </TouchableOpacity>
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

function makeStyles(colors: any, insets: any) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.background },
    centered: { alignItems: 'center', justifyContent: 'center' },
    content: {
      paddingTop: insets.top + (Platform.OS === 'web' ? 40 : 16),
      paddingBottom: insets.bottom + 32,
      paddingLeft: 24 + (insets.left ?? 0),
      paddingRight: 24 + (insets.right ?? 0),
      maxWidth: 520,
      width: '100%',
      alignSelf: 'center',
      gap: 12,
    },
    topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44, marginBottom: 12 },
    progress: { flexDirection: 'row', gap: 6 },
    progressBar: { width: 40, height: 6, borderRadius: 3 },
    skipBtn: { minHeight: 44, minWidth: 44, justifyContent: 'center', paddingLeft: 12 },
    skipText: { fontSize: 14, fontFamily: 'Inter_500Medium' },
    hero: { alignItems: 'center', gap: 10, marginBottom: 16 },
    heroIcon: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center' },
    title: { ...tekoStyle(36), color: colors.foreground, textAlign: 'center', letterSpacing: 1 },
    sub: { fontSize: 15, fontFamily: 'Inter_400Regular', lineHeight: 22, color: colors.mutedForeground, textAlign: 'center' },
    label: { fontSize: 11, fontFamily: 'Inter_600SemiBold', letterSpacing: 1, color: colors.mutedForeground },
    input: {
      height: 52,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
      color: colors.foreground,
      paddingHorizontal: 14,
      fontSize: 16,
      fontFamily: 'Inter_400Regular',
    },
    primaryBtn: {
      flexDirection: 'row',
      gap: 10,
      height: 56,
      borderRadius: 16,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 8,
    },
    primaryBtnText: { fontSize: 17, fontFamily: 'Inter_700Bold', color: '#fff' },
    secondaryBtn: {
      height: 52,
      borderRadius: 16,
      borderWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    secondaryBtnText: { fontSize: 16, fontFamily: 'Inter_600SemiBold' },
    note: { fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 19, textAlign: 'center', marginTop: 4 },
    limitCard: { borderWidth: 1, borderRadius: 12, padding: 16, gap: 8 },
    limitTitle: { fontSize: 16, fontFamily: 'Inter_700Bold', textAlign: 'center' },
    summaryRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      borderWidth: 1,
      borderRadius: 12,
      paddingHorizontal: 14,
      paddingVertical: 12,
    },
    avatar: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
    avatarText: { fontSize: 16, fontFamily: 'Inter_700Bold' },
    teamIcon: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
    summaryText: { flex: 1, fontSize: 15, fontFamily: 'Inter_500Medium' },
  });
}
