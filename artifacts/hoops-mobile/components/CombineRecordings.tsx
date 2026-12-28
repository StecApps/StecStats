import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Modal, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Game } from '@workspace/api-client-react';
import { useColors } from '@/hooks/useColors';
import {
  combineErrorText, fetchCombines, inPlayingOrder, requestCombine, requestRetryJoin, requestSeparate, scoreChoices, suggestionKey, suggestParts,
  type CombinedGame,
} from '@/lib/combineGames';

const DISMISSED_KEY = 'stecstats:not-the-same-game';
const clock = (value: string | Date) => new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const day = (date: string) => {
  const [y, m, d] = date.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

/** Null until the server has answered, so nothing is offered that it can't do. */
export function useCombinedGames(): { combined: CombinedGame[] | null; refresh: () => void } {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ['game-combines'],
    queryFn: fetchCombines,
    retry: 1,
    refetchInterval: (query) => (query.state.data?.some((c) => c.status === 'joining') ? 10_000 : false),
  });
  const joining = (data ?? []).filter((c) => c.status === 'joining').map((c) => c.gameId).join();
  const before = useRef(joining);
  const refresh = () => { void queryClient.invalidateQueries(); };
  useEffect(() => {
    if (before.current && before.current !== joining) void queryClient.invalidateQueries();
    before.current = joining;
  }, [joining, queryClient]);
  return { combined: data ?? null, refresh };
}

/** Sits above the games: a video being joined, one that needs a retry, two halves that belong together, or the way in. */
export function CombineRecordings({ games, combined, onChanged }: { games: Game[]; combined: CombinedGame[] | null; onChanged: () => void }) {
  const colors = useColors();
  const [dismissed, setDismissed] = useState<string[] | null>(null);
  const [picking, setPicking] = useState<Game[] | null>(null);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    AsyncStorage.getItem(DISMISSED_KEY).then((v) => setDismissed(v ? JSON.parse(v) : [])).catch(() => setDismissed([]));
  }, []);
  const suggestion = useMemo(() => (combined && dismissed ? suggestParts(games, combined, dismissed) : null), [games, combined, dismissed]);
  if (!combined || !dismissed) return null;
  const nameOf = (id: number) => games.find((g) => g.id === id)?.opponent;
  const failed = combined.find((c) => c.status === 'failed' && nameOf(c.gameId));
  const joining = combined.find((c) => c.status === 'joining' && nameOf(c.gameId));
  if (games.length < 2 && !failed && !joining) return null;

  const box = [styles.box, { backgroundColor: colors.card, borderColor: colors.border }];
  const title = (text: string) => <Text style={[styles.title, { color: colors.foreground }]}>{text}</Text>;
  const text = (value: string) => <Text style={[styles.text, { color: colors.mutedForeground }]}>{value}</Text>;
  let card: React.ReactElement;
  if (failed) {
    const retry = async () => {
      setRetrying(true);
      try { await requestRetryJoin(failed.gameId); onChanged(); } catch (error) { Alert.alert("Couldn't start again", combineErrorText(error)); } finally { setRetrying(false); }
    };
    card = (
      <View style={box} testID="combine-failed">
        {title(`The video for ${nameOf(failed.gameId)} couldn't be joined`)}
        {text("Your stats are together, and every part's video is safe.")}
        <TouchableOpacity accessibilityRole="button" disabled={retrying} onPress={() => { void retry(); }} style={[styles.button, { backgroundColor: colors.primary }]} testID="combine-retry">
          {retrying ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>Try again</Text>}
        </TouchableOpacity>
      </View>
    );
  } else if (joining) {
    card = (
      <View style={box} accessibilityLiveRegion="polite" testID="combine-joining">
        {title(`Joining the video for ${nameOf(joining.gameId)}${joining.progress > 0 ? `: ${joining.progress}%` : ''}`)}
        <View style={[styles.track, { backgroundColor: colors.border }]}>
          <View style={{ height: 5, borderRadius: 3, width: `${Math.max(2, joining.progress)}%`, backgroundColor: colors.primary }} />
        </View>
        {text('Stats are ready now. You can close the app while this runs.')}
      </View>
    );
  } else if (suggestion) {
    const dismiss = () => {
      const next = [...dismissed, suggestionKey(suggestion)].slice(-50);
      setDismissed(next);
      AsyncStorage.setItem(DISMISSED_KEY, JSON.stringify(next)).catch(() => {});
    };
    card = (
      <View style={[...box, { borderColor: colors.primary }]} testID="combine-suggestion">
        {title(`${suggestion[0].opponent} looks like one game in ${suggestion.length} parts`)}
        {text(`Saved ${day(suggestion[0].date)} at ${suggestion.map((g) => clock(g.createdAt)).join(' and ')}. Put them together as one full game.`)}
        <View style={styles.row}>
          <TouchableOpacity accessibilityRole="button" onPress={() => setPicking(suggestion)} style={[styles.button, { flex: 1, backgroundColor: colors.primary }]} testID="combine-open-suggestion">
            <MaterialCommunityIcons name="set-merge" size={18} color="#fff" />
            <Text style={styles.buttonText}>Combine</Text>
          </TouchableOpacity>
          <TouchableOpacity accessibilityRole="button" onPress={dismiss} style={[styles.button, { paddingHorizontal: 14 }]} testID="combine-dismiss">
            <Text style={[styles.buttonText, { color: colors.mutedForeground }]}>Different games</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  } else {
    card = (
      <TouchableOpacity accessibilityRole="button" onPress={() => setPicking([])} style={[...box, styles.invite]} testID="combine-invite">
        <MaterialCommunityIcons name="set-merge" size={22} color={colors.primary} />
        <View style={{ flex: 1 }}>
          {title('Recording got cut off?')}
          {text('Combine the parts into one full game.')}
        </View>
        <Ionicons name="chevron-forward" size={18} color={colors.mutedForeground} />
      </TouchableOpacity>
    );
  }
  return (
    <>
      {card}
      {picking && <CombineSheet games={games} combined={combined} initial={picking} onClose={() => setPicking(null)} onCombined={onChanged} />}
    </>
  );
}

function CombineSheet({ games, combined, initial, onClose, onCombined }: {
  games: Game[]; combined: CombinedGame[]; initial: Game[]; onClose: () => void; onCombined: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [order, setOrder] = useState(() => inPlayingOrder(initial).map((g) => g.id));
  const [useLast, setUseLast] = useState(false);
  const [shown, setShown] = useState(10);
  const [busy, setBusy] = useState(false);
  const parts = order.map((id) => games.find((g) => g.id === id)).filter((g): g is Game => !!g);
  const taken = new Set(combined.map((c) => c.gameId));
  const choices = [...games]
    .filter((g) => !taken.has(g.id) && (!parts.length || g.teamId === parts[0].teamId))
    .sort((a, b) => b.date.localeCompare(a.date) || +new Date(b.createdAt) - +new Date(a.createdAt));
  const { added, last } = scoreChoices(parts);
  const score = useLast && last ? last : added;
  const missing = parts.filter((g) => !g.videoObjectPath).length;
  const ready = parts.length >= 2;
  const toggle = (game: Game) => setOrder(order.includes(game.id) ? order.filter((id) => id !== game.id) : inPlayingOrder([...parts, game]).map((g) => g.id));
  const moveUp = (i: number) => setOrder(order.map((id, n) => (n === i - 1 ? order[i] : n === i ? order[i - 1] : id)));
  const close = () => { if (!busy) onClose(); };
  const combine = async () => {
    setBusy(true);
    try {
      await requestCombine(parts, score);
      onCombined();
      onClose();
    } catch (error) {
      setBusy(false);
      Alert.alert('Not combined', combineErrorText(error));
    }
  };
  const heading = (text: string) => <Text style={[styles.heading, { color: colors.foreground }]}>{text}</Text>;
  const scoreChoice = (label: string, value: { teamScore: number; opponentScore: number }, on: boolean, pick: () => void) => (
    <TouchableOpacity key={label} accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={pick} style={[styles.score, { borderColor: on ? colors.primary : colors.border }]}>
      <Text style={[styles.scoreText, { color: colors.foreground }]}>{value.teamScore}–{value.opponentScore}</Text>
      <Text style={[styles.text, { color: colors.mutedForeground }]}>{label}</Text>
    </TouchableOpacity>
  );
  return (
    <Modal visible transparent animationType="slide" onRequestClose={close}>
      <Pressable style={styles.backdrop} onPress={close} accessibilityLabel="Close" />
      <View style={[styles.sheet, { backgroundColor: colors.card, paddingBottom: insets.bottom + 16 }]}>
        <Text style={[styles.sheetTitle, { color: colors.foreground }]}>Combine recordings</Text>
        <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 8, paddingBottom: 12 }}>
          {parts.map((game, i) => (
            <View key={game.id} style={[styles.part, { borderColor: colors.primary }]} testID={`combine-part-${i + 1}`}>
              <Text style={[styles.partNo, { color: colors.primary }]}>Part {i + 1}</Text>
              <View style={{ flex: 1 }}>
                <Text style={[styles.name, { color: colors.foreground }]} numberOfLines={1}>{game.opponent} {game.teamScore}–{game.opponentScore}</Text>
                <Text style={[styles.text, { color: colors.mutedForeground }]}>Saved {clock(game.createdAt)}{game.videoObjectPath ? '' : ' · no video yet'}</Text>
              </View>
              {i > 0 && (
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Move part ${i + 1} earlier`} onPress={() => moveUp(i)} style={styles.icon}>
                  <Ionicons name="arrow-up" size={20} color={colors.mutedForeground} />
                </TouchableOpacity>
              )}
            </View>
          ))}
          {ready && (
            <>
              {heading('Final score')}
              <View style={styles.row} accessibilityRole="radiogroup">
                {scoreChoice(last ? 'Parts added together' : 'Added together', added, !(useLast && last), () => setUseLast(false))}
                {last && scoreChoice('From the last part', last, useLast, () => setUseLast(true))}
              </View>
            </>
          )}
          {ready && missing > 0 && (
            <Text style={[styles.text, { color: colors.mutedForeground }]} testID="combine-missing-film">
              {missing === 1 ? 'One part has' : `${missing} parts have`} no video yet. If it&apos;s still uploading, combine now and it will slot into place when it arrives.
            </Text>
          )}
          {heading(parts.length ? 'Add or remove parts' : 'Which are parts of the same game?')}
          {choices.slice(0, shown).map((game) => {
            const on = order.includes(game.id);
            return (
              <TouchableOpacity key={game.id} accessibilityRole="checkbox" accessibilityState={{ checked: on }} onPress={() => toggle(game)} style={[styles.pick, { borderBottomColor: colors.border }]} testID={`combine-pick-${game.id}`}>
                <Ionicons name={on ? 'checkbox' : 'square-outline'} size={22} color={on ? colors.primary : colors.mutedForeground} />
                <View style={{ flex: 1 }}>
                  <Text style={[styles.name, { color: colors.foreground }]} numberOfLines={1}>{game.opponent}</Text>
                  <Text style={[styles.text, { color: colors.mutedForeground }]} numberOfLines={1}>{game.teamName} · {day(game.date)}, {clock(game.createdAt)}</Text>
                </View>
                <Text style={[styles.text, { color: colors.mutedForeground }]}>{game.teamScore}–{game.opponentScore}</Text>
              </TouchableOpacity>
            );
          })}
          {choices.length > shown && (
            <TouchableOpacity accessibilityRole="button" onPress={() => setShown(shown + 20)} style={styles.button}><Text style={[styles.buttonText, { color: colors.primary }]}>Show older games</Text></TouchableOpacity>
          )}
        </ScrollView>
        <Text style={[styles.text, { color: colors.mutedForeground, textAlign: 'center' }]}>Nothing is deleted. You can separate them again later.</Text>
        <TouchableOpacity
          accessibilityRole="button" accessibilityState={{ disabled: !ready || busy }} disabled={!ready || busy} onPress={() => { void combine(); }}
          style={[styles.button, { backgroundColor: colors.primary, opacity: ready && !busy ? 1 : 0.5, marginTop: 8 }]} testID="combine-confirm"
        >
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>{ready ? `Combine ${parts.length} parts` : 'Pick at least two'}</Text>}
        </TouchableOpacity>
      </View>
    </Modal>
  );
}

/** On a combined game's row: says it is a full game, and is the way back. */
export function CombinedGameBadge({ info, onChanged }: { info: CombinedGame; onChanged: () => void }) {
  const colors = useColors();
  const missing = info.parts.findIndex((p) => !p.hasFilm);
  const waiting = missing >= 0 && info.parts.some((p) => p.hasFilm);
  const separate = () => Alert.alert(
    `Separate into ${info.parts.length} games?`,
    'Each part goes back to how it was saved, with its own stats and video. Changes made since combining are lost, and highlights are made again.',
    [
      { text: 'Keep as one game', style: 'cancel' },
      { text: 'Separate', onPress: () => { requestSeparate(info.gameId).then(onChanged).catch((error) => Alert.alert('Not separated', combineErrorText(error))); } },
    ],
  );
  const details = () => Alert.alert(
    `Full game in ${info.parts.length} parts`,
    info.parts.map((p, i) => `Part ${i + 1}: ${p.teamScore}–${p.opponentScore}, ${p.hasFilm ? 'film' : 'no video yet'}`).join('\n')
      + (waiting ? '\n\nIf the missing part was recorded in the app, open the app on that phone on Wi-Fi and keep it open. It is added in the right place when it finishes uploading.' : ''),
    [{ text: 'Separate the parts', onPress: separate }, { text: 'Close', style: 'cancel' }],
  );
  return (
    <TouchableOpacity accessibilityRole="button" onPress={details} hitSlop={10} style={[styles.badge, { borderColor: colors.primary }]} testID={`combined-badge-${info.gameId}`}>
      <Text style={[styles.badgeText, { color: colors.primary }]}>{info.status === 'joining' ? 'Joining video' : `Full game · ${info.parts.length} parts`}{waiting && info.status === 'ready' ? ' · video missing' : ''}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  box: { marginHorizontal: 16, marginBottom: 10, padding: 14, borderRadius: 12, borderWidth: 1, gap: 8 },
  invite: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10 },
  title: { fontSize: 15, fontFamily: 'Inter_600SemiBold' },
  text: { fontSize: 13, fontFamily: 'Inter_400Regular' },
  track: { height: 5, borderRadius: 3, overflow: 'hidden' },
  row: { flexDirection: 'row', gap: 8 },
  button: { minHeight: 44, borderRadius: 10, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: '#fff', fontSize: 15, fontFamily: 'Inter_600SemiBold' },
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.6)' },
  sheet: { marginTop: 'auto', maxHeight: '88%', borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingHorizontal: 16, paddingTop: 18 },
  sheetTitle: { fontSize: 18, fontFamily: 'Inter_700Bold', marginBottom: 12 },
  heading: { fontSize: 14, fontFamily: 'Inter_600SemiBold', marginTop: 8 },
  part: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, minHeight: 56 },
  partNo: { fontSize: 13, fontFamily: 'Inter_700Bold' },
  name: { fontSize: 15, fontFamily: 'Inter_600SemiBold' },
  icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  score: { flex: 1, borderWidth: 1, borderRadius: 10, padding: 10 },
  scoreText: { fontSize: 20, fontFamily: 'Inter_700Bold' },
  pick: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, borderBottomWidth: StyleSheet.hairlineWidth },
  badge: { alignSelf: 'flex-start', marginTop: 5, borderWidth: 1, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 3 },
  badgeText: { fontSize: 11, fontFamily: 'Inter_600SemiBold' },
});
