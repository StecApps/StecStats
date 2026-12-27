const mockStore = new Map<string, string>();
const mockFiles = new Map<string, number>();
let mockFree = 50e9;
let mockCopyBytes: number | null = null;
jest.mock('react-native', () => ({ Platform: { OS: 'android' }, AppState: { addEventListener: jest.fn(), currentState: 'active' } }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (k: string) => mockStore.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => void mockStore.set(k, v)),
    removeItem: jest.fn(async (k: string) => void mockStore.delete(k)),
  },
}));
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///app/',
  makeDirectoryAsync: jest.fn(async () => {}),
  getFreeDiskStorageAsync: jest.fn(async () => mockFree),
  deleteAsync: jest.fn(async (uri: string) => void mockFiles.delete(uri)),
  copyAsync: jest.fn(async ({ from, to }: any) => void mockFiles.set(to, mockCopyBytes ?? mockFiles.get(from)!)),
  moveAsync: jest.fn(async ({ from, to }: any) => { mockFiles.set(to, mockFiles.get(from)!); mockFiles.delete(from); }),
  getInfoAsync: jest.fn(async (uri: string) => ({ exists: mockFiles.has(uri), size: mockFiles.get(uri), isDirectory: false })),
  readDirectoryAsync: jest.fn(async (dir: string) => [...mockFiles.keys()].filter((k) => k.startsWith(dir)).map((k) => k.slice(dir.length))),
}));

const mockTypes: Record<string, string> = {};
jest.mock('expo-file-system', () => ({
  File: jest.fn((mockUri: string) => ({ exists: true, size: 5, modificationTime: 0, type: mockTypes[mockUri] ?? '' })),
}));

import {
  FILM_DRAFT_KEY, FilmSpaceError, clearFilmDraft, describeFilm, readFilmDraft, removeUnusedFilmCopies, saveFilmDraft, saveFilmGame, type FilmGame,
} from '../lib/filmStorage';
import { PENDING_UPLOAD_KEY } from '../lib/pendingMasterUpload';
import { OFFLINE_GAME_QUEUE_KEY } from '../lib/offlineQueue';

const SOURCE = 'content://com.android.providers.media.documents/document/video%3A42';
const COPY = 'file:///app/recordings/film-c1.mp4';
const game: FilmGame = {
  clientId: 'c1', film: { uri: SOURCE, size: 2e9, mov: false, filmedAt: null }, durationMs: 1_900_000.4,
  teamId: 3, teamName: 'Westside', opponent: 'Tigers', date: '2026-12-06', teamScore: 40, opponentScore: 31, playerIds: [7],
  tags: [{ id: 'a', playerId: 7, statField: 'twoMade', videoTimestampMs: 61_000 }],
};
const queue = (key: string) => JSON.parse(mockStore.get(key) ?? '[]');

beforeEach(() => {
  mockStore.clear(); mockFiles.clear(); mockFiles.set(SOURCE, 2e9); mockFree = 50e9; mockCopyBytes = null;
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

test('Free saves the box score only: the film is not copied or queued', async () => {
  const create = jest.fn().mockResolvedValue({ id: 88 });
  await expect(saveFilmGame(game, false, create)).resolves.toEqual({ gameId: 88, film: 'not-kept' });
  expect(create.mock.calls[0][0]).toMatchObject({ clientId: 'c1', result: 'W', stats: [{ playerId: 7, twoMade: 1, twoAttempted: 1 }], events: [{ videoTimestampMs: 61_000 }] });
  expect(create.mock.calls[0][0]).not.toHaveProperty('expectedRecordingDurationMs');
  expect(mockFiles.has(COPY)).toBe(false);
  expect(mockStore.has(PENDING_UPLOAD_KEY)).toBe(false);
});

test('Pro queues one whole file for the saved game, so no pieces need joining', async () => {
  await expect(saveFilmGame(game, true, async () => ({ id: 88 }))).resolves.toEqual({ gameId: 88, film: 'uploading' });
  expect(queue(PENDING_UPLOAD_KEY)).toEqual([expect.objectContaining({ uris: [COPY], gameId: 88, clientId: 'c1', expectedRecordingDurationMs: 1_900_000, capturing: false })]);
  expect(mockFiles.has(SOURCE)).toBe(true);
});

test('a full phone is caught before the game is saved, so the film can still go with it', async () => {
  mockFree = 1e9;
  const create = jest.fn().mockResolvedValue({ id: 88 });
  await expect(saveFilmGame(game, true, create)).rejects.toBeInstanceOf(FilmSpaceError);
  expect(create).not.toHaveBeenCalled();
  expect(mockStore.has(PENDING_UPLOAD_KEY)).toBe(false);
  await expect(saveFilmGame(game, false, create)).resolves.toEqual({ gameId: 88, film: 'not-kept' });
});

test('a half-copied film is thrown away, never uploaded', async () => {
  mockCopyBytes = 5e8;
  await expect(saveFilmGame(game, true, async () => ({ id: 88 }))).resolves.toMatchObject({ film: 'failed' });
  expect([...mockFiles.keys()]).toEqual([SOURCE]);
});

test('no signal: the game waits on the phone, once, with or without its film', async () => {
  const offline = async () => { throw new TypeError('Network request failed'); };
  await expect(saveFilmGame(game, false, offline)).resolves.toEqual({ gameId: undefined, film: 'not-kept' });
  expect(queue(OFFLINE_GAME_QUEUE_KEY)).toHaveLength(1);
  mockStore.clear();
  await expect(saveFilmGame(game, true, offline)).resolves.toMatchObject({ film: 'uploading' });
  expect(queue(PENDING_UPLOAD_KEY)[0]).not.toHaveProperty('gameId');
  expect(mockStore.has(OFFLINE_GAME_QUEUE_KEY)).toBe(false);
});

test('a refusal from the server reaches the parent and queues nothing', async () => {
  await expect(saveFilmGame(game, true, async () => { throw new Error('Team not found'); })).rejects.toThrow('Team not found');
  expect(mockStore.size).toBe(0);
  expect(mockFiles.has(COPY)).toBe(false);
});

test('tidying removes stray copies but never one waiting to upload or a recording', async () => {
  await saveFilmGame(game, true, async () => ({ id: 88 }));
  mockFiles.set('file:///app/recordings/film-old.mp4', 1);
  mockFiles.set('file:///app/recordings/film-old2.mov.partial', 1);
  mockFiles.set('file:///app/recordings/game-recording.mp4', 1);
  await removeUnusedFilmCopies();
  expect([...mockFiles.keys()].sort()).toEqual([SOURCE, COPY, 'file:///app/recordings/game-recording.mp4'].sort());
});

test('taps come back only for the same account and only while fresh', async () => {
  const { teamScore, opponentScore, ...rest } = game;
  await saveFilmDraft({ ...rest, userId: 'u1', positionMs: 61_000 });
  expect((await readFilmDraft('u1'))?.tags).toHaveLength(1);
  expect(await readFilmDraft('u2')).toBeNull();
  expect(await readFilmDraft('u1', Date.now() + 31 * 86_400_000)).toBeNull();
  await clearFilmDraft();
  expect(mockStore.has(FILM_DRAFT_KEY)).toBe(false);
});

test('web recordings are spotted by type or name; phone videos are not', () => {
  mockTypes['content://downloads/document/msf%3A9'] = 'video/webm';
  mockTypes['content://media/document/video%3A42'] = 'video/quicktime';
  expect(describeFilm('content://downloads/document/msf%3A9')?.webRecording).toBe(true);
  expect(describeFilm('content://downloads/document/raw%3A%2FDownload%2Fgame.webm')?.webRecording).toBe(true);
  expect(describeFilm('content://media/document/video%3A42')).toMatchObject({ webRecording: false, mov: true });
});
