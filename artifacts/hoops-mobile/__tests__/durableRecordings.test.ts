jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('expo', () => ({
  requireOptionalNativeModule: () => ({
    getRecordingDirectoryAsync: async () => 'file:///support/HoopsRecordings/',
    setRecordingContextAsync: jest.fn().mockResolvedValue(undefined),
  }),
}));
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///documents/',
  cacheDirectory: 'file:///cache/',
  getInfoAsync: jest.fn(),
  makeDirectoryAsync: jest.fn().mockResolvedValue(undefined),
  writeAsStringAsync: jest.fn(),
  readAsStringAsync: jest.fn(),
  readDirectoryAsync: jest.fn(),
  moveAsync: jest.fn(),
  deleteAsync: jest.fn(),
}));
import * as FS from 'expo-file-system/legacy';
import { Platform } from 'react-native';
import { preserveFinishedClip, readRecordingJournals, deleteAttachedRecordings, recordingDirectory, setNativeRecordingContext } from '@/lib/durableRecordings';
import type { PendingUpload } from '@/lib/pendingMasterUpload';
import fs from 'node:fs';
import path from 'node:path';
const pending: PendingUpload = {
  clientId: 'game-a', uris: [], teamId: 1, teamName: 'Home', opponent: 'Away',
  date: '2026-11-09', teamScore: 12, opponentScore: 10, stats: {}, events: [],
  savedAt: '2026-11-09T12:00:00.000Z',
};
let files: Record<string, string>;
beforeEach(() => {
  jest.clearAllMocks();
  Object.assign(Platform, { OS: 'android' });
  files = { 'file:///cache/clip.mp4': 'movie' };
  (FS.getInfoAsync as jest.Mock).mockImplementation(async (uri) => ({ exists: uri in files }));
  (FS.writeAsStringAsync as jest.Mock).mockImplementation(async (uri, data) => { files[uri] = data; });
  (FS.moveAsync as jest.Mock).mockImplementation(async ({ from, to }) => {
    if (!(from in files)) throw new Error('File missing');
    files[to] = files[from]; delete files[from];
  });
  (FS.readAsStringAsync as jest.Mock).mockImplementation(async (uri) => files[uri]);
  (FS.readDirectoryAsync as jest.Mock).mockImplementation(async (directory) =>
    Object.keys(files).filter((uri) => uri.startsWith(directory)).map((uri) => uri.slice(directory.length)));
  (FS.deleteAsync as jest.Mock).mockImplementation(async (uri) => { delete files[uri]; });
});
test('Android moves out of cache after atomically recording game identity', async () => {
  const uri = await preserveFinishedClip('file:///cache/clip.mp4', pending);
  expect(uri).toBe('file:///documents/recordings/clip.mp4');
  expect(files[uri]).toBe('movie');
  expect(files['file:///cache/clip.mp4']).toBeUndefined();
  expect(JSON.parse(files[`${uri}.recovery.json`])).toMatchObject({ clientId: 'game-a', uris: [uri] });
  const moves = (FS.moveAsync as jest.Mock).mock.calls.map(([move]) => move);
  expect(moves[0].to).toBe(`${uri}.recovery.json`);
  expect(moves[1].to).toBe(uri);
});
test('a journal write failure leaves the original movie untouched', async () => {
  (FS.writeAsStringAsync as jest.Mock).mockRejectedValueOnce(new Error('Disk full'));
  await expect(preserveFinishedClip('file:///cache/clip.mp4', pending)).rejects.toThrow('Disk full');
  expect(files['file:///cache/clip.mp4']).toBe('movie');
  expect(FS.moveAsync).not.toHaveBeenCalled();
});
test('next launch completes a crash-interrupted move using the per-clip journal', async () => {
  const target = 'file:///documents/recordings/clip.mp4';
  files[`${target}.recovery.json`] = JSON.stringify({ ...pending, uris: [target], sourceUri: 'file:///cache/clip.mp4' });
  const recovered = await readRecordingJournals();
  expect(recovered[0]).toMatchObject({ clientId: 'game-a', uris: [target] });
  expect(files[target]).toBe('movie');
});
test('Android pre-capture intent recovers a finished file even if JS never received its completion URI', async () => {
  (FS.getInfoAsync as jest.Mock).mockImplementation(async (uri) => ({
    exists: uri in files, size: uri.endsWith('.mp4') ? 5000 : undefined,
    modificationTime: Date.now() / 1000,
  }));
  await setNativeRecordingContext(pending);
  files['file:///cache/Camera/'] = 'directory';
  files['file:///cache/Camera/finished.mp4'] = 'finished-movie';
  const recovered = await readRecordingJournals();
  expect(recovered).toEqual([expect.objectContaining({
    clientId: 'game-a', uris: ['file:///documents/recordings/finished.mp4'],
  })]);
  expect(files['file:///documents/recordings/finished.mp4']).toBe('finished-movie');
});
test('Android cache discovery never moves files owned by an active capture', async () => {
  await setNativeRecordingContext(pending);
  files['file:///cache/Camera/'] = 'directory';
  files['file:///cache/Camera/active.mp4'] = 'not-finalized';
  const movesBefore = (FS.moveAsync as jest.Mock).mock.calls.length;
  await readRecordingJournals(new Set(['game-a']));
  expect((FS.moveAsync as jest.Mock).mock.calls.length).toBe(movesBefore);
});
test('iOS uses native backup-excluded Application Support, not Caches or Documents', async () => {
  Object.assign(Platform, { OS: 'ios' });
  expect(await recordingDirectory()).toBe('file:///support/HoopsRecordings/');
  const source = fs.readFileSync(path.join(__dirname, '../modules/hoops-camera/ios/HoopsCameraSession.swift'), 'utf8');
  expect(source).toContain('isExcludedFromBackup = true');
  expect(source).toContain('.applicationSupportDirectory');
  const finalizer = source.slice(source.indexOf('didFinishRecordingTo outputFileURL'));
  expect(finalizer.indexOf('options: .atomic')).toBeLessThan(finalizer.indexOf('startPromise?.resolve'));
});
test('cleanup deletes only our durable copies and sidecars, not arbitrary files', async () => {
  const uri = await preserveFinishedClip('file:///cache/clip.mp4', pending);
  await deleteAttachedRecordings({ ...pending, uris: [uri, 'file:///photos/original.mov'] });
  expect(files[uri]).toBeUndefined();
  expect(files[`${uri}.recovery.json`]).toBeUndefined();
  expect(FS.deleteAsync).not.toHaveBeenCalledWith('file:///photos/original.mov', expect.anything());
});

test('recovery finds a native clip after TestFlight changes the app container path', async () => {
  Object.assign(Platform, { OS: 'ios' });
  const target = 'file:///support/HoopsRecordings/game.mov';
  files[target] = 'finished-movie';
  files[`${target}.recovery.json`] = JSON.stringify({
    ...pending,
    uris: ['file:///var/mobile/Containers/Data/Application/OLD/Library/Application%20Support/HoopsRecordings/game.mov'],
  });
  expect(await readRecordingJournals()).toEqual([
    expect.objectContaining({ clientId: pending.clientId, uris: [target] }),
  ]);
  expect(files[target]).toBe('finished-movie');
  expect(FS.deleteAsync).not.toHaveBeenCalled();
});
