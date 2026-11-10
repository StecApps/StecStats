jest.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
}));
jest.mock('expo-file-system/legacy', () => ({
  getInfoAsync: jest.fn().mockResolvedValue({ exists: true, size: 3_000_000_000, isDirectory: false }),
  createUploadTask: jest.fn(),
  FileSystemUploadType: { BINARY_CONTENT: 0 },
  FileSystemSessionType: { BACKGROUND: 0 },
}));
jest.mock('@/lib/durableRecordings', () => ({
  recordingDirectory: jest.fn().mockResolvedValue('file:///current/Library/Application%20Support/HoopsRecordings/'),
}));
import * as FS from 'expo-file-system/legacy';
import { AppState } from 'react-native';
import { uploadVideoFile, UPLOAD_INACTIVITY_MS, UPLOAD_STALL_MS } from '@/lib/uploadVideoFile';

let finish: (value: { status: number }) => void;
let progress: (event: { totalBytesSent: number; totalBytesExpectedToSend: number }) => void;
const cancel = jest.fn().mockResolvedValue(undefined);
const request = jest.fn().mockResolvedValue({ uploadURL: 'https://storage.test/put', objectPath: '/objects/master' });
async function start(onProgress = jest.fn(), onStall = jest.fn()) {
  const ref: { current: { abort(): void } | null } = { current: null };
  const promise = uploadVideoFile('file:///game.mov', request, onProgress, ref, undefined, onStall);
  await jest.advanceTimersByTimeAsync(0);
  return { promise, ref };
}
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  Object.assign(AppState, { currentState: 'active' });
  (FS.createUploadTask as jest.Mock).mockImplementation((_url, _uri, _options, callback) => {
    progress = callback;
    return {
      cancelAsync: cancel,
      uploadAsync: () => new Promise((resolve) => { finish = resolve; }),
    };
  });
});
afterEach(() => { jest.useRealTimers(); });

test('3 GB file is handed directly to native binary/background upload without fetching a Blob', async () => {
  const fetchSpy = jest.spyOn(global, 'fetch');
  const { promise } = await start();
  expect(FS.createUploadTask).toHaveBeenCalledWith('https://storage.test/put', 'file:///game.mov',
    expect.objectContaining({ httpMethod: 'PUT', uploadType: 0, sessionType: 0 }), expect.any(Function));
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ size: 3_000_000_000 }));
  expect(fetchSpy).not.toHaveBeenCalled();
  finish({ status: 200 });
  await expect(promise).resolves.toBe('/objects/master');
  fetchSpy.mockRestore();
});
test('only real byte events advance progress, and 100% requires successful response', async () => {
  const report = jest.fn();
  const { promise } = await start(report);
  await jest.advanceTimersByTimeAsync(30_000);
  expect(report.mock.calls).toEqual([[0]]);
  progress({ totalBytesSent: 1500, totalBytesExpectedToSend: 3000 });
  expect(report).toHaveBeenLastCalledWith(50);
  progress({ totalBytesSent: 3000, totalBytesExpectedToSend: 3000 });
  expect(report).toHaveBeenLastCalledWith(99);
  finish({ status: 200 });
  await promise;
  expect(report).toHaveBeenLastCalledWith(100);
});
test('active byte progress keeps a whole-file upload alive past ten minutes', async () => {
  const { promise } = await start();
  for (let minute = 1; minute <= 20; minute++) {
    await jest.advanceTimersByTimeAsync(60_000);
    progress({ totalBytesSent: minute * 100, totalBytesExpectedToSend: 3000 });
  }
  expect(cancel).not.toHaveBeenCalled();
  finish({ status: 200 });
  await promise;
});
test('stall warning precedes inactivity cancellation and retains source', async () => {
  const warning = jest.fn();
  const { promise } = await start(jest.fn(), warning);
  const rejected = expect(promise).rejects.toThrow('no bytes sent');
  await jest.advanceTimersByTimeAsync(UPLOAD_STALL_MS);
  expect(warning).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(UPLOAD_INACTIVITY_MS - UPLOAD_STALL_MS);
  await rejected;
  expect(cancel).toHaveBeenCalledTimes(1);
});
test('JS watchdog does not cancel a native transfer while backgrounded', async () => {
  const { promise } = await start();
  Object.assign(AppState, { currentState: 'background' });
  await jest.advanceTimersByTimeAsync(20 * 60_000);
  expect(cancel).not.toHaveBeenCalled();
  finish({ status: 200 });
  await promise;
});
test('cancel aborts native upload and clears the shared handle', async () => {
  const { promise, ref } = await start();
  const rejected = expect(promise).rejects.toThrow('Upload cancelled');
  ref.current!.abort();
  await rejected;
  expect(cancel).toHaveBeenCalled();
  expect(ref.current).toBeNull();
});
test('HTTP failure never reports completion; retry uses a fresh capability and the same local file', async () => {
  const report = jest.fn();
  const first = await start(report);
  finish({ status: 403 });
  await expect(first.promise).rejects.toThrow('403');
  expect(report).not.toHaveBeenCalledWith(100);
  const retry = await start();
  expect(request).toHaveBeenCalledTimes(2);
  finish({ status: 200 });
  await retry.promise;
});

test('a TestFlight container change does not make an existing durable movie fail upload', async () => {
  (FS.getInfoAsync as jest.Mock)
    .mockResolvedValueOnce({ exists: false })
    .mockResolvedValueOnce({ exists: true, size: 3_000_000_000, isDirectory: false });
  const work = uploadVideoFile(
    'file:///old/Library/Application%20Support/HoopsRecordings/game.mov', request,
  );
  await jest.advanceTimersByTimeAsync(0);
  expect(FS.createUploadTask).toHaveBeenLastCalledWith(
    'https://storage.test/put',
    'file:///current/Library/Application%20Support/HoopsRecordings/game.mov',
    expect.anything(), expect.any(Function),
  );
  finish({ status: 200 });
  await expect(work).resolves.toBe('/objects/master');
});
