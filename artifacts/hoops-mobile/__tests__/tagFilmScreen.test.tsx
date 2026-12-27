jest.mock('react-native', () => {
  const mockHost = (type: string) => ({ children, ...props }: any) => require('react').createElement(type, props, children ?? null);
  return {
  ...Object.fromEntries(['View', 'Text', 'TextInput', 'TouchableOpacity', 'ScrollView', 'KeyboardAvoidingView', 'ActivityIndicator'].map((n) => [n, mockHost(n)])),
  Modal: ({ visible, children }: any) => (visible ? children : null),
  Alert: { alert: jest.fn() },
  StyleSheet: { create: (s: any) => s, absoluteFill: {}, absoluteFillObject: {}, hairlineWidth: 1 },
  Platform: { OS: 'android' },
  useWindowDimensions: () => ({ width: 390, height: 800 }),
  };
});
const mockRouter = { back: jest.fn(), push: jest.fn(), dismissTo: jest.fn() };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter }));
jest.mock('@clerk/expo', () => ({ useAuth: () => ({ userId: 'u1' }) }));
jest.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: jest.fn() }) }));
const mockListeners: Record<string, (event?: any) => void> = {};
const mockPlayer: any = {
  currentTime: 0, duration: 1800, status: 'readyToPlay', play: jest.fn(), pause: jest.fn(), replay: jest.fn(),
  addListener: (name: string, run: any) => { mockListeners[name] = run; return { remove() {} }; },
};
jest.mock('expo-video', () => ({ VideoView: () => null, useVideoPlayer: () => mockPlayer }));
jest.mock('expo-haptics', () => ({ impactAsync: jest.fn().mockResolvedValue(undefined), ImpactFeedbackStyle: { Light: 'light' } }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/hooks/useColors', () => ({ useColors: () => ({ background: '#000', primary: '#f50' }) }));
jest.mock('@/lib/notificationTiming', () => ({ noteSavedGame: jest.fn() }));
let mockBilling: any = { plan: 'free' };
const mockCreateGame = jest.fn();
const mockTeams = [{ id: 3, name: 'Westside', sport: 'basketball' }];
const mockPlayers = [{ id: 7, name: 'Jordan Lee' }];
jest.mock('@workspace/api-client-react', () => ({
  useGetBillingStatus: () => ({ data: mockBilling, refetch: jest.fn() }),
  useListTeams: () => ({ data: mockTeams }),
  useListPlayers: () => ({ data: mockPlayers }),
  useCreateTeam: () => ({}), useCreatePlayer: () => ({}), useCreateGame: () => ({ mutateAsync: mockCreateGame }),
  getListAllGamesQueryKey: () => [], getListPlayersQueryKey: () => [], getListTeamGamesQueryKey: () => [], getListTeamsQueryKey: () => [],
}));
const mockSaveFilmGame = jest.fn();
const mockPickFilm = jest.fn();
let mockDraft: any = null;
jest.mock('@/lib/filmStorage', () => ({
  FilmSpaceError: class extends Error {}, clearFilmDraft: jest.fn(), describeFilm: (uri: string) => ({ uri }),
  pickFilm: () => mockPickFilm(), readFilmDraft: async () => mockDraft, removeUnusedFilmCopies: jest.fn(), saveFilmDraft: jest.fn(),
  saveFilmGame: (...args: any[]) => mockSaveFilmGame(...args),
}));

import React from 'react';
import renderer, { act } from 'react-test-renderer';
import TagFilm from '../app/tag-film';

let screen: renderer.ReactTestRenderer;
const byId = (id: string) => screen.root.findAll((n) => typeof n.type === 'string' && n.props.testID === id);
const press = (id: string) => act(async () => { await byId(id)[0].props.onPress(); });
const text = () => JSON.stringify(screen.toJSON());

async function startTagging() {
  await act(async () => { screen = renderer.create(<TagFilm />); });
  expect(byId('film-start')[0].props.disabled).toBe(true);
  await press('film-choose');
  await act(async () => { byId('film-opponent')[0].props.onChangeText('Tigers'); });
  expect(byId('film-start')[0].props.disabled).toBe(false);
  await press('film-start');
}

beforeEach(() => {
  mockBilling = { plan: 'free' };
  mockDraft = null;
  mockPlayer.status = 'readyToPlay';
  mockPlayer.replay.mockClear();
  mockPickFilm.mockReset().mockResolvedValue({ uri: 'content://film', size: 2e9, mov: false, filmedAt: new Date(2026, 10, 7, 12).getTime() });
  mockSaveFilmGame.mockReset().mockResolvedValue({ gameId: 88, film: 'not-kept' });
});
afterEach(() => act(() => screen.unmount()));

test('taps are stamped with the film position and can be undone', async () => {
  await startTagging();
  mockPlayer.currentTime = 61.25;
  await press('film-twoMade');
  mockPlayer.currentTime = 90;
  await press('film-rebounds');
  await press('film-undo');
  await press('film-save-open');
  await press('film-save-stats');
  const [saved, withFilm] = mockSaveFilmGame.mock.calls[0];
  expect(withFilm).toBe(false);
  expect(saved).toMatchObject({ teamId: 3, opponent: 'Tigers', date: '2026-11-07', teamScore: 2, playerIds: [7] });
  expect(saved.tags).toEqual([expect.objectContaining({ statField: 'twoMade', playerId: 7, videoTimestampMs: 61_250 })]);
});

test('Free is told what Pro keeps; Pro can save the film', async () => {
  await startTagging();
  await press('film-steals');
  await press('film-save-open');
  expect(byId('film-save-with-film')).toHaveLength(0);
  expect(byId('film-see-pro')).toHaveLength(1);
  act(() => screen.unmount());
  mockBilling = { plan: 'pro' };
  mockSaveFilmGame.mockResolvedValue({ gameId: 88, film: 'uploading' });
  await startTagging();
  await press('film-steals');
  await press('film-save-open');
  await press('film-save-with-film');
  expect(mockSaveFilmGame.mock.calls[0][1]).toBe(true);
});

test('a film over 4 GB is refused before any tapping', async () => {
  mockPickFilm.mockResolvedValue({ uri: 'content://big', size: 5 * 1024 ** 3, mov: false, filmedAt: null });
  await act(async () => { screen = renderer.create(<TagFilm />); });
  await press('film-choose');
  expect(text()).toContain('The limit is 4 GB');
  expect(byId('film-start')[0].props.disabled).toBe(true);
});

test('an interrupted game picks up with its taps', async () => {
  mockDraft = {
    clientId: 'c9', film: { uri: 'content://film', size: 2e9 }, durationMs: 1_800_000, positionMs: 600_000, teamId: 3,
    opponent: 'Tigers', date: '2026-11-07', playerIds: [7], tags: [{ id: 'a', playerId: 7, statField: 'threeMade', videoTimestampMs: 5000 }],
  };
  await act(async () => { screen = renderer.create(<TagFilm />); });
  await press('film-resume');
  await press('film-save-open');
  await press('film-save-stats');
  expect(mockSaveFilmGame.mock.calls[0][0]).toMatchObject({ clientId: 'c9', teamScore: 3 });
});

test('a film still opening says so, and takes no taps until it can play', async () => {
  mockPlayer.status = 'loading';
  await startTagging();
  expect(byId('film-loading')).toHaveLength(1);
  expect(byId('film-twoMade')[0].props.disabled).toBe(true);
  await act(async () => { mockListeners.statusChange({ status: 'readyToPlay' }); });
  expect(byId('film-loading')).toHaveLength(0);
  expect(byId('film-twoMade')[0].props.disabled).toBe(false);
});

test('a film that failed before the screen was listening still says it cannot play', async () => {
  mockPlayer.status = 'error';
  await act(async () => { screen = renderer.create(<TagFilm />); });
  expect(text()).toMatch(/play that file/);
});

test('play starts the film over once it has ended', async () => {
  await startTagging();
  await act(async () => { mockListeners.playToEnd(); });
  await press('film-play');
  expect(mockPlayer.replay).toHaveBeenCalledTimes(1);
});

test('a web recording is explained before any waiting or tapping', async () => {
  mockPickFilm.mockResolvedValue({ uri: 'content://web', size: 2e9, mov: false, filmedAt: null, webRecording: true });
  await act(async () => { screen = renderer.create(<TagFilm />); });
  await press('film-choose');
  expect(text()).toContain('(.webm)');
  expect(byId('film-start')[0].props.disabled).toBe(true);
});

test('a full phone offers to save the stats alone and keeps the taps', async () => {
  const { FilmSpaceError } = require('@/lib/filmStorage');
  const { Alert } = require('react-native');
  mockBilling = { plan: 'pro' };
  mockSaveFilmGame.mockRejectedValueOnce(Object.assign(new FilmSpaceError(), { neededBytes: 1.5 * 1024 ** 3 }));
  await startTagging();
  await press('film-steals');
  await press('film-save-open');
  Alert.alert.mockClear();
  await press('film-save-with-film');
  const [title, message, buttons] = Alert.alert.mock.calls[0];
  expect(title).toBe('Not enough space for the film');
  expect(message).toContain('1.5 GB');
  await act(async () => { buttons[0].onPress(); });
  expect(mockSaveFilmGame.mock.calls.map((call) => call[1])).toEqual([true, false]);
  expect(mockSaveFilmGame.mock.calls[1][0].tags).toHaveLength(1);
});
