/** Combining split recordings from the Games tab. */
import React from 'react';

const mockCustomFetch = jest.fn();
const mockInvalidate = jest.fn();
let mockCombines: unknown;
const mockStored: Record<string, string> = {};

jest.mock('react-native', () => {
  const React = require('react');
  const host = (name: string) => (props: any) => React.createElement(name, props, props.children);
  return {
    ActivityIndicator: host('ActivityIndicator'), Modal: host('Modal'), Pressable: host('Pressable'), ScrollView: host('ScrollView'),
    Text: host('Text'), TouchableOpacity: host('TouchableOpacity'), View: host('View'),
    Alert: { alert: jest.fn() },
    StyleSheet: { create: (s: any) => s, hairlineWidth: 1, absoluteFillObject: {} },
    useColorScheme: () => 'dark',
  };
});
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, MaterialCommunityIcons: () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (k: string) => mockStored[k] ?? null),
    setItem: jest.fn(async (k: string, v: string) => { mockStored[k] = v; }),
  },
}));
jest.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: mockCombines }),
  useQueryClient: () => ({ invalidateQueries: mockInvalidate }),
}));
jest.mock('@workspace/api-client-react', () => {
  class ApiError extends Error { status = 0; data: unknown = null; }
  return { ApiError, customFetch: (...args: unknown[]) => mockCustomFetch(...args) };
});

import { ApiError } from '@workspace/api-client-react';
import { Alert } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { CombinedGameBadge, CombineRecordings, useCombinedGames } from '../components/CombineRecordings';
import { combineErrorText, scoreChoices, suggestParts, type CombinedGame } from '../lib/combineGames';

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);
const date = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
const game = (id: number, savedMinutesAgo: number, extra = {}) => ({
  id, teamId: 1, teamName: 'Northside', opponent: 'East Ridge', date, teamScore: 20, opponentScore: 18, videoObjectPath: '/objects/x',
  createdAt: minutesAgo(savedMinutesAgo), ...extra,
}) as any;
const halves = [game(9, 5, { teamScore: 22, opponentScore: 25 }), game(8, 60, { videoObjectPath: null })];
const full = (extra: Partial<CombinedGame> = {}): CombinedGame => ({
  gameId: 8, status: 'ready', progress: 0, error: null,
  parts: [{ gameId: 8, hasFilm: false, durationMs: null, teamScore: 20, opponentScore: 18 }, { gameId: 9, hasFilm: true, durationMs: 60_000, teamScore: 22, opponentScore: 25 }], ...extra,
});

function Screen({ games }: { games: any[] }) {
  const { combined, refresh } = useCombinedGames();
  return <CombineRecordings games={games} combined={combined} onChanged={refresh} />;
}
const mount = async (games: any[]) => {
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<Screen games={games} />); });
  return tree;
};
const has = (tree: ReactTestRenderer, testID: string) => tree.root.findAllByProps({ testID }).length > 0;
const press = (tree: ReactTestRenderer, testID: string) => act(async () => { tree.root.findAllByProps({ testID })[0].props.onPress(); });

beforeEach(() => { jest.clearAllMocks(); mockCombines = []; for (const k of Object.keys(mockStored)) delete mockStored[k]; mockCustomFetch.mockResolvedValue({}); });

it('stays hidden until the server says it can combine', async () => {
  mockCombines = undefined;
  expect((await mount(halves)).toJSON()).toBeNull();
});

it('offers two halves saved the same day and combines them in playing order', async () => {
  const tree = await mount(halves);
  expect(has(tree, 'combine-suggestion')).toBe(true);
  await press(tree, 'combine-open-suggestion');
  expect(has(tree, 'combine-missing-film')).toBe(true);
  await press(tree, 'combine-confirm');
  expect(mockCustomFetch).toHaveBeenCalledWith('/api/games/merge', expect.objectContaining({ method: 'POST' }));
  expect(JSON.parse(mockCustomFetch.mock.calls[0][1].body)).toEqual({ primaryGameId: 8, secondaryGameIds: [9], partOrder: [8, 9], teamScore: 42, opponentScore: 43 });
  expect(mockInvalidate).toHaveBeenCalled();
  expect(has(tree, 'combine-confirm')).toBe(false);
});

it('keeps the parts picked when combining fails', async () => {
  mockCustomFetch.mockRejectedValue(new Error('offline'));
  const tree = await mount(halves);
  await press(tree, 'combine-open-suggestion');
  await press(tree, 'combine-confirm');
  expect(Alert.alert).toHaveBeenCalledWith('Not combined', expect.stringContaining('Your recordings are safe'));
  expect(has(tree, 'combine-part-2')).toBe(true);
});

it('remembers that two games are different and still leaves the way in', async () => {
  const tree = await mount(halves);
  await press(tree, 'combine-dismiss');
  expect(has(tree, 'combine-suggestion')).toBe(false);
  expect(has(tree, 'combine-invite')).toBe(true);
  expect(has(await mount(halves), 'combine-suggestion')).toBe(false);
});

it('shows joining progress and a way to try again', async () => {
  mockCombines = [full({ status: 'joining', progress: 40 })];
  expect(has(await mount([halves[1]]), 'combine-joining')).toBe(true);
  mockCombines = [full({ status: 'failed' })];
  const tree = await mount([halves[1]]);
  await press(tree, 'combine-retry');
  expect(mockCustomFetch).toHaveBeenCalledWith('/api/games/8/combine/retry', expect.anything());
});

it('separates only after asking', async () => {
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<CombinedGameBadge info={full()} onChanged={mockInvalidate} />); });
  await press(tree, 'combined-badge-8');
  const alert = Alert.alert as jest.Mock;
  expect(alert.mock.calls[0][1]).toContain('Part 1: 20–18, no video yet');
  alert.mock.calls[0][2][0].onPress();
  expect(mockCustomFetch).not.toHaveBeenCalled();
  await act(async () => { alert.mock.calls[1][2][1].onPress(); });
  expect(mockCustomFetch).toHaveBeenCalledWith('/api/games/8/separate', expect.anything());
});

it('does not suggest a rematch hours later, another opponent or a game already combined', () => {
  expect(suggestParts([game(1, 5), game(2, 60 * 4 + 5)], [], [])).toBeNull();
  expect(suggestParts([game(1, 5), game(2, 60, { opponent: 'Lakeside' })], [], [])).toBeNull();
  expect(suggestParts(halves, [full()], [])).toBeNull();
});

it('offers the running score only when the last part has one', () => {
  expect(scoreChoices([halves[1], halves[0]]).last).toEqual({ teamScore: 22, opponentScore: 25 });
  expect(scoreChoices([halves[0], halves[1]]).last).toBeNull();
});

it("passes on the server's reason only when there is something to change", () => {
  const error = Object.assign(Object.create(ApiError.prototype), { status: 409, data: { error: 'Separate it first.' } });
  expect(combineErrorText(error)).toBe('Separate it first.');
  error.status = 500;
  expect(combineErrorText(error)).toContain('Try again in a minute');
});
