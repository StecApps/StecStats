import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet, Text, TextInput,
  TouchableOpacity, View, useWindowDimensions,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useAuth } from '@clerk/expo';
import { useQueryClient } from '@tanstack/react-query';
import { VideoView, useVideoPlayer } from 'expo-video';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  getListAllGamesQueryKey, getListPlayersQueryKey, getListTeamGamesQueryKey, getListTeamsQueryKey,
  useCreateGame, useCreatePlayer, useCreateTeam, useGetBillingStatus, useListPlayers, useListTeams,
} from '@workspace/api-client-react';
import { useColors } from '@/hooks/useColors';
import { tekoStyle } from '@/lib/tekoStyle';
import { generateClientId } from '@/lib/offlineQueue';
import { noteSavedGame } from '@/lib/notificationTiming';
import {
  MAX_FILM_BYTES, TAG_BUTTONS, dateFieldFromIso, filmSizeLabel, formatFilmClock, isoFromDate, isoFromDateField,
  pointsFromTags, shiftIsoDate, statsFromTags, tagButtonFor, type FilmTag, type TagButton, type TagKind,
} from '@/lib/filmTagging';
import {
  FilmSpaceError, clearFilmDraft, describeFilm, pickFilm, readFilmDraft, removeUnusedFilmCopies, saveFilmDraft,
  saveFilmGame, type FilmDraft, type PickedFilm,
} from '@/lib/filmStorage';

const SPEEDS = [0.5, 1, 1.5, 2];
const KIND_COLOR: Record<TagKind, string> = { made: '#15803D', miss: '#DC2626', other: '#33302D' };
const KIND_DOT: Record<TagKind, string> = { made: '#4FB377', miss: '#F87171', other: '#6FB1DE' };

function errorText(err: any, fallback: string): string {
  return String(err?.data?.error ?? err?.message ?? fallback).replace(/^HTTP \d+ [^:]*:\s*/, '');
}

/** Upload film: pick a game already filmed, play it back and tap each play. */
export default function TagFilmScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const qc = useQueryClient();
  const { userId } = useAuth();
  const { width, height } = useWindowDimensions();
  const wide = width > height;
  const styles = useMemo(() => makeStyles(colors), [colors.background]);

  const { data: billing, refetch: refetchBilling } = useGetBillingStatus();
  // With no signal the plan is unknown. Offer to keep the film: the server has
  // the last word, and hiding it would cost a Pro parent their game video.
  const canKeepFilm = !billing || billing.plan === 'pro' || billing.plan === 'premium';
  const { data: teams } = useListTeams();
  const { data: players } = useListPlayers();
  const createTeam = useCreateTeam();
  const createPlayer = useCreatePlayer();
  const createGame = useCreateGame();
  const basketballTeams = useMemo(() => ((teams ?? []) as any[]).filter((t) => !t.sport || t.sport === 'basketball'), [teams]);

  // ── Game details ───────────────────────────────────────────────────────────
  const [stage, setStage] = useState<'setup' | 'tag'>('setup');
  const [film, setFilm] = useState<PickedFilm | null>(null);
  const [filmError, setFilmError] = useState('');
  const [picking, setPicking] = useState(false);
  const [teamId, setTeamId] = useState<number | null>(null);
  const [newTeam, setNewTeam] = useState('');
  const [opponent, setOpponent] = useState('');
  const [dateText, setDateText] = useState(() => dateFieldFromIso(isoFromDate(new Date())));
  const [playerIds, setPlayerIds] = useState<number[]>([]);
  const [newPlayer, setNewPlayer] = useState('');
  const [starting, setStarting] = useState(false);
  const [draft, setDraft] = useState<FilmDraft | null>(null);
  const clientIdRef = useRef(generateClientId());
  const date = isoFromDateField(dateText);

  useEffect(() => {
    if (teamId == null && basketballTeams.length === 1) setTeamId(basketballTeams[0].id);
  }, [basketballTeams, teamId]);
  useEffect(() => {
    if (players?.length === 1) setPlayerIds((ids) => (ids.length ? ids : [players[0].id]));
  }, [players]);
  useEffect(() => {
    void removeUnusedFilmCopies();
    if (userId) void readFilmDraft(userId).then(setDraft);
  }, [userId]);

  // ── Film ───────────────────────────────────────────────────────────────────
  const [tags, setTags] = useState<FilmTag[]>([]);
  const [activePlayer, setActivePlayer] = useState<number | null>(null);
  const [positionMs, setPositionMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [cannotPlay, setCannotPlay] = useState(false);
  const [loading, setLoading] = useState(true);
  const endedRef = useRef(false);
  const [barWidth, setBarWidth] = useState(0);
  const [dragMs, setDragMs] = useState<number | null>(null);
  const resumeAtRef = useRef(0);
  const savedRef = useRef(false);

  const player = useVideoPlayer(film ? { uri: film.uri } : null, (p) => {
    p.timeUpdateEventInterval = 0.25;
    p.keepScreenOnWhilePlaying = true;
  });

  useEffect(() => {
    const readDuration = () => {
      if (Number.isFinite(player.duration) && player.duration > 0) setDurationMs(player.duration * 1000);
    };
    const onStatus = (status: string) => {
      if (status === 'error') setCannotPlay(true);
      if (status !== 'readyToPlay') return;
      endedRef.current = false;
      setLoading(false);
      setCannotPlay(false);
      readDuration();
      if (resumeAtRef.current > 0) {
        player.currentTime = resumeAtRef.current / 1000;
        setPositionMs(resumeAtRef.current);
        resumeAtRef.current = 0;
      }
    };
    // A long film can take a while to open, so say so instead of showing black.
    setLoading(true);
    endedRef.current = false;
    const subscriptions = [
      player.addListener('timeUpdate', ({ currentTime }) => { setPositionMs(currentTime * 1000); readDuration(); }),
      player.addListener('playingChange', ({ isPlaying }) => setPlaying(isPlaying)),
      player.addListener('playToEnd', () => { endedRef.current = true; }),
      player.addListener('statusChange', ({ status }) => onStatus(status)),
    ];
    // Events only report changes, so catch up on one that came before this ran.
    onStatus(player.status);
    return () => subscriptions.forEach((subscription) => subscription.remove());
  }, [player]);
  useEffect(() => { player.playbackRate = speed; }, [player, speed]);

  const teamName = basketballTeams.find((t) => t.id === teamId)?.name ?? '';
  // Every tap is written down at once. The position is close enough to go with it.
  useEffect(() => {
    if (stage !== 'tag' || savedRef.current || !film || !userId || teamId == null || !date || tags.length === 0) return;
    void saveFilmDraft({
      userId, clientId: clientIdRef.current, film, durationMs, positionMs: player.currentTime * 1000,
      teamId, teamName, opponent: opponent.trim(), date, playerIds, tags,
    });
  }, [stage, film, tags, teamId, opponent, date, playerIds, userId]);

  const chooseFilm = async () => {
    if (picking) return;
    setPicking(true);
    setFilmError('');
    try {
      const picked = await pickFilm();
      if (!picked) return;
      if (picked.size > MAX_FILM_BYTES) {
        setFilmError(`This film is ${filmSizeLabel(picked.size)}. The limit is 4 GB, so trim it or export it at 1080p first.`);
        return;
      }
      if (picked.webRecording) {
        setFilmError("This is a web recording (.webm), and Android can't skip through those. Pick the video from your camera, or an MP4 copy.");
        return;
      }
      setFilm(picked);
      setCannotPlay(false);
      setDurationMs(0);
      if (picked.filmedAt) setDateText(dateFieldFromIso(isoFromDate(new Date(picked.filmedAt))));
    } catch {
      setFilmError("That film didn't open. Try again, or pick it from another folder.");
    } finally {
      setPicking(false);
    }
  };

  const resumeDraft = async () => {
    if (!draft) return;
    let source = describeFilm(draft.film.uri);
    if (!source) {
      // Moved, deleted or permission gone: the taps are kept, so ask for the film again.
      const picked = await pickFilm().catch(() => null);
      if (!picked) return;
      if (draft.film.size > 0 && picked.size !== draft.film.size) {
        Alert.alert('That looks like a different film', `Your taps go with a ${filmSizeLabel(draft.film.size)} film of the ${draft.opponent} game.`);
        return;
      }
      source = picked;
    }
    clientIdRef.current = draft.clientId;
    resumeAtRef.current = draft.positionMs;
    setFilm({ ...draft.film, uri: source.uri });
    setTeamId(draft.teamId);
    setOpponent(draft.opponent);
    setDateText(dateFieldFromIso(draft.date));
    setPlayerIds(draft.playerIds);
    setTags(draft.tags);
    setDurationMs(draft.durationMs);
    setActivePlayer(draft.playerIds[0] ?? null);
    setDraft(null);
    setStage('tag');
  };

  const discardDraft = () => {
    if (!draft) return;
    Alert.alert('Delete these taps?', `The ${draft.tags.length} plays you tapped for ${draft.opponent} will be gone. The film stays on your phone.`, [
      { text: 'Keep them', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => { void clearFilmDraft(); setDraft(null); } },
    ]);
  };

  const addPlayer = async () => {
    const name = newPlayer.trim();
    if (!name) return;
    try {
      const added = await createPlayer.mutateAsync({ data: { name } });
      await qc.invalidateQueries({ queryKey: getListPlayersQueryKey() });
      setPlayerIds((ids) => [...ids, added.id]);
      setNewPlayer('');
    } catch (err: any) {
      const needsPro = err?.status === 403;
      Alert.alert("Couldn't add the player", errorText(err, 'Please try again.'), needsPro
        ? [{ text: 'Not now', style: 'cancel' }, { text: 'See Pro', onPress: () => router.push('/paywall') }]
        : undefined);
    }
  };

  const needsTeam = basketballTeams.length === 0;
  const missing = !film ? 'Choose your film to start.'
    : needsTeam ? (!newTeam.trim() ? 'Add your team name.' : '')
      : teamId == null ? 'Pick your team.' : '';
  const blocker = missing || (!opponent.trim() ? 'Add the opponent.' : !date ? 'Check the game date.' : playerIds.length === 0 ? 'Pick who you are tracking.' : '');

  const start = async () => {
    if (blocker || starting) return;
    setStarting(true);
    try {
      if (needsTeam) {
        const team = await createTeam.mutateAsync({ data: { name: newTeam.trim(), sport: 'basketball' } });
        await qc.invalidateQueries({ queryKey: getListTeamsQueryKey() });
        setTeamId(team.id);
      }
      setActivePlayer((id) => (id && playerIds.includes(id) ? id : playerIds[0]));
      setStage('tag');
    } catch (err) {
      Alert.alert("Couldn't create the team", errorText(err, 'Please try again.'));
    } finally {
      setStarting(false);
    }
  };

  // ── Tagging ────────────────────────────────────────────────────────────────
  const togglePlay = () => {
    if (playing) player.pause();
    else if (endedRef.current) player.replay();
    else player.play();
  };
  const seekTo = (ms: number) => {
    // Until it opens there is no length, and a skip could land past the end.
    if (loading || durationMs <= 0) return;
    const next = Math.max(0, Math.min(ms, durationMs || ms));
    player.currentTime = next / 1000;
    setPositionMs(next);
  };
  const tap = (button: TagButton) => {
    if (activePlayer == null || cannotPlay || loading) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setTags((list) => [...list, {
      id: `${Date.now().toString(36)}-${list.length}`,
      playerId: activePlayer,
      statField: button.statField,
      videoTimestampMs: Math.round(player.currentTime * 1000),
    }]);
  };
  const nameOf = (id: number) => players?.find((p) => p.id === id)?.name ?? 'Player';
  const line = activePlayer != null ? statsFromTags(tags, [activePlayer])[activePlayer] : null;
  const shownMs = dragMs ?? positionMs;
  const msAt = (x: number) => (barWidth > 0 ? Math.max(0, Math.min(1, x / barWidth)) * durationMs : 0);

  // ── Save ───────────────────────────────────────────────────────────────────
  const [saveOpen, setSaveOpen] = useState(false);
  const [ourScore, setOurScore] = useState('');
  const [theirScore, setTheirScore] = useState('');
  const [saving, setSaving] = useState<'' | 'stats' | 'film'>('');

  const saveRef = useRef<(withFilm: boolean) => Promise<void>>(async () => {});
  const openSave = () => {
    player.pause();
    void refetchBilling();
    setOurScore((value) => value || String(pointsFromTags(tags)));
    setSaveOpen(true);
  };

  const save = useCallback(async (withFilm: boolean) => {
    if (!film || teamId == null || !date || saving) return;
    setSaving(withFilm ? 'film' : 'stats');
    try {
      const saved = await saveFilmGame({
        clientId: clientIdRef.current, film, durationMs, teamId, teamName, opponent: opponent.trim(), date,
        teamScore: Math.max(0, parseInt(ourScore, 10) || 0),
        opponentScore: Math.max(0, parseInt(theirScore, 10) || 0),
        playerIds, tags,
      }, withFilm, (data) => createGame.mutateAsync({ data: data as any }));
      savedRef.current = true;
      await clearFilmDraft();
      void noteSavedGame();
      void qc.invalidateQueries({ queryKey: getListAllGamesQueryKey() });
      void qc.invalidateQueries({ queryKey: getListTeamGamesQueryKey(teamId) });
      setSaveOpen(false);
      const done = () => router.dismissTo('/(tabs)/games' as any);
      const later = saved.gameId ? '' : ' They are on this phone and will be sent when you have a signal.';
      if (saved.film === 'uploading') {
        Alert.alert('Stats saved', `Your film uploads next.${later} Keep StecStats open until it finishes. Clips and the highlight reel are made after that.`, [{ text: 'OK', onPress: done }]);
      } else if (saved.film === 'failed') {
        const space = saved.filmError instanceof FilmSpaceError;
        Alert.alert('Stats saved, but not the film', space
          ? `Your phone needs about ${filmSizeLabel((saved.filmError as FilmSpaceError).neededBytes)} more free space to upload it. The film is still where it was.`
          : 'The film could not be read. It is still where it was on your phone.', [{ text: 'OK', onPress: done }]);
      } else {
        Alert.alert('Stats saved', `The box score is on your games list.${later}`, [{ text: 'OK', onPress: done }]);
      }
    } catch (err) {
      if (err instanceof FilmSpaceError) {
        Alert.alert('Not enough space for the film', `Free up about ${filmSizeLabel(err.neededBytes)} on this phone, then save again. Your taps are kept, even if you close StecStats.`, [
          { text: 'Save stats only', onPress: () => void saveRef.current(false) },
          { text: "I'll make room", style: 'cancel' },
        ]);
        return;
      }
      Alert.alert("Couldn't save the game", `${errorText(err, 'Please try again.')} Your taps are still here.`);
    } finally {
      setSaving('');
    }
  }, [film, teamId, teamName, date, saving, durationMs, opponent, ourScore, theirScore, playerIds, tags, createGame, qc, router]);

  saveRef.current = save;

  // ── Setup screen ───────────────────────────────────────────────────────────
  if (stage === 'setup') {
    return (
      <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <View style={[styles.bar, { paddingTop: insets.top + 6 }]}>
          <TouchableOpacity style={styles.icon} onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="Back">
            <Ionicons name="chevron-back" size={24} color={colors.foreground} />
          </TouchableOpacity>
        </View>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: insets.bottom + 32 }} keyboardShouldPersistTaps="handled">
          <Text style={styles.title} accessibilityRole="header">UPLOAD GAME FILM</Text>
          <Text style={styles.lead}>Play it back and tap what happens. StecStats adds up the box score from your taps.</Text>

          {draft && !film ? (
            <View style={[styles.card, { borderColor: colors.primary }]}>
              <Text style={styles.cardTitle}>Pick up where you left off</Text>
              <Text style={styles.soft}>{draft.opponent} · {draft.tags.length} {draft.tags.length === 1 ? 'play' : 'plays'} tapped · at {formatFilmClock(draft.positionMs)}</Text>
              <TouchableOpacity style={styles.primary} onPress={() => void resumeDraft()} accessibilityRole="button" testID="film-resume">
                <Text style={styles.primaryText}>Keep going</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.textButton} onPress={discardDraft} accessibilityRole="button">
                <Text style={styles.soft}>Delete these taps</Text>
              </TouchableOpacity>
            </View>
          ) : null}

          <TouchableOpacity style={[styles.pick, film && styles.picked]} onPress={() => void chooseFilm()} disabled={picking} accessibilityRole="button" testID="film-choose">
            {picking ? <ActivityIndicator color={colors.primary} /> : <Ionicons name={film ? 'film' : 'cloud-upload-outline'} size={26} color={colors.primary} />}
            <View style={{ flexShrink: 1 }}>
              <Text style={styles.cardTitle}>{!film ? 'Choose your film' : loading ? 'Film chosen' : 'Film ready'}</Text>
              <Text style={styles.soft}>
                {film
                  ? `${film.size ? filmSizeLabel(film.size) : 'Video'}${durationMs ? ` · ${formatFilmClock(durationMs)}` : ''} · Tap to change`
                  : 'Any game video on this phone, up to 4 GB.'}
              </Text>
            </View>
          </TouchableOpacity>
          {filmError || cannotPlay ? (
            <Text style={styles.error} accessibilityRole="alert">{filmError || "This phone can't play that file. Export it as an MP4 and pick it again."}</Text>
          ) : null}

          <Text style={styles.label}>Your team</Text>
          {needsTeam ? (
            <TextInput style={styles.input} value={newTeam} onChangeText={setNewTeam} placeholder="Team name" placeholderTextColor={colors.mutedForeground} accessibilityLabel="Team name" />
          ) : (
            <View style={styles.chips}>
              {basketballTeams.map((t) => (
                <Chip key={t.id} label={t.name} on={t.id === teamId} onPress={() => setTeamId(t.id)} styles={styles} />
              ))}
            </View>
          )}

          <Text style={styles.label}>Opponent</Text>
          <TextInput style={styles.input} value={opponent} onChangeText={setOpponent} placeholder="Who did they play?" placeholderTextColor={colors.mutedForeground} autoCapitalize="words" accessibilityLabel="Opponent" testID="film-opponent" />

          <Text style={styles.label}>Game date</Text>
          <View style={styles.dateRow}>
            <TouchableOpacity style={styles.step} accessibilityRole="button" accessibilityLabel="One day earlier" onPress={() => setDateText(dateFieldFromIso(shiftIsoDate(date ?? isoFromDate(new Date()), -1)))}>
              <Ionicons name="chevron-back" size={20} color={colors.foreground} />
            </TouchableOpacity>
            <TextInput style={[styles.input, styles.dateInput]} value={dateText} onChangeText={setDateText} keyboardType="numbers-and-punctuation" placeholder="MM/DD/YYYY" placeholderTextColor={colors.mutedForeground} accessibilityLabel="Game date, month day year" />
            <TouchableOpacity
              style={styles.step} accessibilityRole="button" accessibilityLabel="One day later"
              onPress={() => {
                const next = shiftIsoDate(date ?? isoFromDate(new Date()), 1);
                if (next <= isoFromDate(new Date())) setDateText(dateFieldFromIso(next));
              }}
            >
              <Ionicons name="chevron-forward" size={20} color={colors.foreground} />
            </TouchableOpacity>
          </View>

          <Text style={styles.label}>Who are you tracking?</Text>
          <View style={styles.chips}>
            {(players ?? []).map((p) => (
              <Chip key={p.id} label={p.name} on={playerIds.includes(p.id)} styles={styles}
                onPress={() => setPlayerIds((ids) => (ids.includes(p.id) ? ids.filter((id) => id !== p.id) : [...ids, p.id]))} />
            ))}
          </View>
          <View style={styles.addRow}>
            <TextInput style={[styles.input, { flex: 1 }]} value={newPlayer} onChangeText={setNewPlayer} onSubmitEditing={() => void addPlayer()} placeholder="Add a player" placeholderTextColor={colors.mutedForeground} autoCapitalize="words" accessibilityLabel="New player name" />
            <TouchableOpacity style={styles.add} onPress={() => void addPlayer()} disabled={!newPlayer.trim() || createPlayer.isPending} accessibilityRole="button">
              <Text style={styles.cardTitle}>Add</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.keep}>
            <Text style={styles.soft}><Text style={styles.strong}>Free: </Text>the box score and stats.</Text>
            <Text style={styles.soft}><Text style={[styles.strong, { color: colors.primary }]}>Pro: </Text>the film too, with a clip of every play and a highlight reel.</Text>
          </View>

          <TouchableOpacity style={[styles.primary, (!!blocker || starting || cannotPlay) && styles.off]} onPress={() => void start()} disabled={!!blocker || starting || cannotPlay} accessibilityRole="button" testID="film-start">
            {starting ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>Start tapping stats</Text>}
          </TouchableOpacity>
          {blocker ? <Text style={styles.blocker}>{blocker}</Text> : null}
        </ScrollView>
      </KeyboardAvoidingView>
    );
  }

  // ── Tagging screen ─────────────────────────────────────────────────────────
  const filmArea = (
    <View style={wide ? { width: width * 0.55, paddingLeft: insets.left } : null}>
      <View style={[styles.video, wide && { maxHeight: height - insets.top - 176 }]}>
        <VideoView player={player} style={StyleSheet.absoluteFill} contentFit="contain" nativeControls={false} surfaceType="textureView" />
        {cannotPlay ? <Text style={styles.videoError}>This phone can't play that file. Go back and pick an MP4 copy of it.</Text> : null}
        {loading && !cannotPlay ? (
          <View style={styles.videoLoading} accessible pointerEvents="none" accessibilityLiveRegion="polite" testID="film-loading">
            <ActivityIndicator color="#fff" size="large" />
            <Text style={styles.videoLoadingText}>Opening your film. A long one can take a minute.</Text>
          </View>
        ) : null}
        <Text style={styles.clock}>{formatFilmClock(shownMs)}{durationMs ? ` / ${formatFilmClock(durationMs)}` : ''}</Text>
      </View>
      <View
        style={styles.scrub}
        onLayout={(e) => setBarWidth(e.nativeEvent.layout.width)}
        accessible accessibilityRole="adjustable" accessibilityLabel="Film position"
        accessibilityValue={{ text: formatFilmClock(shownMs) }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => seekTo(positionMs + (e.nativeEvent.actionName === 'increment' ? 10_000 : -10_000))}
        onStartShouldSetResponder={() => durationMs > 0}
        onResponderTerminationRequest={() => false}
        onResponderGrant={(e) => setDragMs(msAt(e.nativeEvent.locationX))}
        onResponderMove={(e) => setDragMs(msAt(e.nativeEvent.locationX))}
        onResponderRelease={(e) => { seekTo(msAt(e.nativeEvent.locationX)); setDragMs(null); }}
        onResponderTerminate={() => setDragMs(null)}
      >
        <View pointerEvents="none" style={styles.track} />
        <View pointerEvents="none" style={[styles.track, { width: durationMs ? `${Math.min(100, (shownMs / durationMs) * 100)}%` : 0, backgroundColor: colors.primary }]} />
        {durationMs > 0 && tags.map((t) => (
          <View key={t.id} pointerEvents="none" style={[styles.mark, { left: `${Math.min(99, (t.videoTimestampMs / durationMs) * 100)}%`, backgroundColor: KIND_DOT[tagButtonFor(t.statField)!.kind] }]} />
        ))}
      </View>
      <View style={styles.controls}>
        <TouchableOpacity style={styles.skip} onPress={() => seekTo(player.currentTime * 1000 - 10_000)} accessibilityRole="button" accessibilityLabel="Back 10 seconds">
          <Ionicons name="play-back" size={18} color={colors.foreground} /><Text style={styles.strong}>10s</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.play} onPress={togglePlay} accessibilityRole="button" accessibilityLabel={playing ? 'Pause film' : 'Play film'} testID="film-play">
          <Ionicons name={playing ? 'pause' : 'play'} size={26} color="#fff" />
        </TouchableOpacity>
        <TouchableOpacity style={styles.skip} onPress={() => seekTo(player.currentTime * 1000 + 10_000)} accessibilityRole="button" accessibilityLabel="Forward 10 seconds">
          <Text style={styles.strong}>10s</Text><Ionicons name="play-forward" size={18} color={colors.foreground} />
        </TouchableOpacity>
        <TouchableOpacity style={styles.skip} onPress={() => setSpeed((s) => SPEEDS[(SPEEDS.indexOf(s) + 1) % SPEEDS.length])} accessibilityRole="button" accessibilityLabel={`Speed ${speed} times. Tap to change.`}>
          <Text style={styles.strong}>{speed}x</Text>
        </TouchableOpacity>
      </View>
    </View>
  );

  return (
    <View style={styles.root}>
      <View style={[styles.bar, { paddingTop: insets.top + 6 }]}>
        <TouchableOpacity style={styles.icon} onPress={() => { player.pause(); setStage('setup'); }} accessibilityRole="button" accessibilityLabel="Back to game details">
          <Ionicons name="chevron-back" size={24} color={colors.foreground} />
        </TouchableOpacity>
        <Text style={[styles.cardTitle, { flex: 1 }]} numberOfLines={1}>vs {opponent}</Text>
        <TouchableOpacity style={[styles.save, tags.length === 0 && styles.off]} onPress={openSave} disabled={tags.length === 0} accessibilityRole="button" testID="film-save-open">
          <Text style={styles.primaryText}>Save</Text>
        </TouchableOpacity>
      </View>

      <View style={{ flex: 1, flexDirection: wide ? 'row' : 'column' }}>
        {filmArea}
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 12, paddingBottom: insets.bottom + 24, paddingRight: 12 + insets.right }}>
          {playerIds.length > 1 ? (
            <View style={[styles.chips, { marginBottom: 10 }]}>
              {playerIds.map((id) => <Chip key={id} label={nameOf(id)} on={id === activePlayer} onPress={() => setActivePlayer(id)} styles={styles} />)}
            </View>
          ) : null}
          <View style={styles.grid}>
            {TAG_BUTTONS.map((button) => (
              <TouchableOpacity key={button.statField} style={[styles.stat, { backgroundColor: KIND_COLOR[button.kind] }]} onPress={() => tap(button)} disabled={cannotPlay || loading} activeOpacity={0.65} accessibilityRole="button" testID={`film-${button.statField}`}>
                <Text style={styles.statText} numberOfLines={1} adjustsFontSizeToFit>{button.label}</Text>
              </TouchableOpacity>
            ))}
            <TouchableOpacity style={[styles.stat, styles.undo, tags.length === 0 && styles.off]} onPress={() => setTags((list) => list.slice(0, -1))} disabled={tags.length === 0} accessibilityRole="button" accessibilityLabel="Undo the last tap" testID="film-undo">
              <Ionicons name="arrow-undo" size={18} color={colors.foreground} />
              <Text style={[styles.statText, { color: colors.foreground }]}>Undo</Text>
            </TouchableOpacity>
          </View>
          {line && activePlayer != null ? (
            <Text style={styles.lineText}>
              {nameOf(activePlayer)}: {pointsFromTags(tags, activePlayer)} PTS · {line.rebounds} REB · {line.assists} AST · {line.twoMade + line.threeMade}/{line.twoAttempted + line.threeAttempted} FG
            </Text>
          ) : null}
          {tags.length === 0 ? <Text style={[styles.soft, { textAlign: 'center', marginTop: 8 }]}>Press play, then tap a stat when it happens.</Text> : null}
          {[...tags].reverse().slice(0, 40).map((t) => (
            <View key={t.id} style={styles.tagRow}>
              <TouchableOpacity style={styles.tagJump} onPress={() => seekTo(t.videoTimestampMs - 3000)} accessibilityRole="button" accessibilityLabel={`Watch ${tagButtonFor(t.statField)!.label} at ${formatFilmClock(t.videoTimestampMs)}`}>
                <View style={[styles.dot, { backgroundColor: KIND_DOT[tagButtonFor(t.statField)!.kind] }]} />
                <Text style={[styles.soft, { width: 58 }]}>{formatFilmClock(t.videoTimestampMs)}</Text>
                <Text style={[styles.strong, { flex: 1 }]} numberOfLines={1}>{tagButtonFor(t.statField)!.label}{playerIds.length > 1 ? ` · ${nameOf(t.playerId)}` : ''}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.icon} onPress={() => setTags((list) => list.filter((x) => x.id !== t.id))} accessibilityRole="button" accessibilityLabel={`Delete ${tagButtonFor(t.statField)!.label} at ${formatFilmClock(t.videoTimestampMs)}`}>
                <Ionicons name="close" size={20} color={colors.mutedForeground} />
              </TouchableOpacity>
            </View>
          ))}
        </ScrollView>
      </View>

      <Modal visible={saveOpen} transparent animationType="fade" onRequestClose={() => { if (!saving) setSaveOpen(false); }}>
        <KeyboardAvoidingView style={styles.shade} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={[styles.sheet, { paddingBottom: insets.bottom + 20 }]} keyboardShouldPersistTaps="handled">
            <Text style={styles.sheetTitle}>FINAL SCORE</Text>
            <View style={styles.scores}>
              <View style={{ flex: 1 }}>
                <Text style={styles.soft} numberOfLines={1}>{teamName || 'Your team'}</Text>
                <TextInput style={[styles.input, styles.score]} value={ourScore} onChangeText={(v) => setOurScore(v.replace(/\D/g, '').slice(0, 3))} keyboardType="number-pad" selectTextOnFocus accessibilityLabel="Your team's score" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.soft} numberOfLines={1}>{opponent}</Text>
                <TextInput style={[styles.input, styles.score]} value={theirScore} onChangeText={(v) => setTheirScore(v.replace(/\D/g, '').slice(0, 3))} keyboardType="number-pad" selectTextOnFocus accessibilityLabel="Opponent's score" />
              </View>
            </View>
            {saving ? (
              <View style={styles.saving}>
                <ActivityIndicator color={colors.primary} />
                <Text style={styles.strong}>{saving === 'film' ? 'Saving your stats and getting the film ready. A long film can take a minute or two.' : 'Saving your stats'}</Text>
              </View>
            ) : canKeepFilm ? (
              <>
                <TouchableOpacity style={styles.primary} onPress={() => void save(true)} accessibilityRole="button" testID="film-save-with-film">
                  <Text style={styles.primaryText}>Save stats and film</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.textButton} onPress={() => void save(false)} accessibilityRole="button">
                  <Text style={styles.strong}>Save stats only</Text>
                </TouchableOpacity>
              </>
            ) : (
              <>
                <TouchableOpacity style={styles.primary} onPress={() => void save(false)} accessibilityRole="button" testID="film-save-stats">
                  <Text style={styles.primaryText}>Save stats</Text>
                </TouchableOpacity>
                <Text style={[styles.soft, { textAlign: 'center', marginTop: 16 }]}>Want the film, clips and a highlight reel too? That needs Pro.</Text>
                <TouchableOpacity style={styles.textButton} onPress={() => { setSaveOpen(false); router.push('/paywall'); }} accessibilityRole="button" testID="film-see-pro">
                  <Text style={[styles.strong, { color: colors.primary }]}>See Pro. Your taps will be here when you're back.</Text>
                </TouchableOpacity>
              </>
            )}
            {!saving ? (
              <TouchableOpacity style={styles.textButton} onPress={() => setSaveOpen(false)} accessibilityRole="button">
                <Text style={styles.soft}>Keep tapping</Text>
              </TouchableOpacity>
            ) : null}
          </ScrollView>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

function Chip({ label, on, onPress, styles }: { label: string; on: boolean; onPress: () => void; styles: ReturnType<typeof makeStyles> }) {
  return (
    <TouchableOpacity style={[styles.chip, on && styles.chipOn]} onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: on }}>
      {on ? <Ionicons name="checkmark" size={16} color="#fff" /> : null}
      <Text style={[styles.chipText, on && { color: '#fff' }]} numberOfLines={1}>{label}</Text>
    </TouchableOpacity>
  );
}

function makeStyles(colors: ReturnType<typeof useColors>) {
  const text = (size: number, family: string, color = colors.foreground) => ({ fontSize: size, lineHeight: Math.round(size * 1.4), fontFamily: family, color });
  const box = { borderWidth: 1, borderColor: colors.border, borderRadius: 12 };
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.background },
    bar: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingBottom: 6 },
    icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    title: { ...tekoStyle(40), color: colors.foreground },
    lead: { ...text(16, 'Inter_400Regular', colors.mutedForeground), marginBottom: 20 },
    card: { ...box, backgroundColor: colors.card, padding: 16, marginBottom: 14, gap: 4 },
    cardTitle: text(16, 'Inter_600SemiBold'),
    soft: text(14, 'Inter_400Regular', colors.mutedForeground),
    strong: text(14, 'Inter_600SemiBold'),
    pick: { ...box, borderStyle: 'dashed', borderColor: colors.primary, backgroundColor: colors.card, minHeight: 92, padding: 18, flexDirection: 'row', alignItems: 'center', gap: 14 },
    picked: { borderStyle: 'solid', borderColor: colors.border },
    error: { ...text(14, 'Inter_500Medium', colors.destructive), marginTop: 8 },
    label: { ...text(14, 'Inter_600SemiBold'), marginTop: 20, marginBottom: 8 },
    input: { ...box, height: 50, paddingHorizontal: 14, backgroundColor: colors.input, color: colors.foreground, fontSize: 16, fontFamily: 'Inter_400Regular' },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    chip: { ...box, borderRadius: 22, minHeight: 44, maxWidth: '100%', paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 6 },
    chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
    chipText: { ...text(15, 'Inter_500Medium'), flexShrink: 1 },
    dateRow: { flexDirection: 'row', gap: 8 },
    dateInput: { flex: 1, textAlign: 'center' },
    step: { ...box, width: 50, height: 50, alignItems: 'center', justifyContent: 'center' },
    addRow: { flexDirection: 'row', gap: 8, marginTop: 10 },
    add: { ...box, height: 50, paddingHorizontal: 20, justifyContent: 'center' },
    keep: { marginTop: 22, gap: 4 },
    primary: { minHeight: 54, borderRadius: 14, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20, marginTop: 16 },
    primaryText: { fontSize: 17, fontFamily: 'Inter_700Bold', color: '#fff' },
    off: { opacity: 0.4 },
    blocker: { ...text(14, 'Inter_400Regular', colors.mutedForeground), textAlign: 'center', marginTop: 10 },
    textButton: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
    save: { minHeight: 44, borderRadius: 10, paddingHorizontal: 20, justifyContent: 'center', backgroundColor: colors.primary, marginRight: 4 },
    videoLoading: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', gap: 10, paddingHorizontal: 24 },
    videoLoadingText: { ...text(15, 'Inter_500Medium', '#fff'), textAlign: 'center' },
    video: { width: '100%', aspectRatio: 16 / 9, backgroundColor: '#000', justifyContent: 'center' },
    videoError: { ...text(15, 'Inter_500Medium', '#fff'), textAlign: 'center', padding: 24 },
    clock: { position: 'absolute', left: 10, bottom: 8, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 4, overflow: 'hidden', backgroundColor: 'rgba(0,0,0,0.7)', color: '#fff', fontSize: 14, fontFamily: 'Inter_600SemiBold', fontVariant: ['tabular-nums'] },
    scrub: { height: 44, marginHorizontal: 12, justifyContent: 'center' },
    track: { position: 'absolute', left: 0, width: '100%', height: 5, borderRadius: 3, backgroundColor: colors.border },
    mark: { position: 'absolute', width: 4, height: 18, marginLeft: -2, borderRadius: 2 },
    controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12 },
    skip: { ...box, minWidth: 64, height: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 },
    play: { width: 58, height: 58, borderRadius: 29, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    stat: { width: '31.6%', flexGrow: 1, minHeight: 54, borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
    statText: { fontSize: 15, fontFamily: 'Inter_600SemiBold', color: '#fff' },
    undo: { ...box, borderRadius: 10, flexDirection: 'row', gap: 6 },
    lineText: { ...text(15, 'Inter_600SemiBold'), textAlign: 'center', marginVertical: 12 },
    tagRow: { flexDirection: 'row', alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
    tagJump: { flex: 1, minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 10 },
    dot: { width: 9, height: 9, borderRadius: 5 },
    shade: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.65)' },
    sheet: { backgroundColor: colors.card, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20 },
    sheetTitle: { ...tekoStyle(30), color: colors.foreground },
    scores: { flexDirection: 'row', gap: 12, marginTop: 6 },
    score: { ...tekoStyle(34), height: 62, textAlign: 'center', marginTop: 6 },
    saving: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 24, paddingRight: 24 },
  });
}
