jest.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
}));
jest.mock('expo-file-system/legacy', () => ({
  getInfoAsync: jest.fn().mockResolvedValue({ exists: true, size: 3_000_000_000, isDirectory: false }),
  createUploadTask: jest.fn(),
  deleteAsync: jest.fn(),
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
async function start(
  onProgress = jest.fn(),
  onStall = jest.fn(),
  context?: { gameId?: number; liveSessionCode?: string; clientId?: string },
) {
  const ref: { current: { abort(): void } | null } = { current: null };
  const promise = uploadVideoFile('file:///game.mov', request, onProgress, ref, undefined, onStall, context);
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
test('upload URL request includes optional game and Live session correlation IDs', async () => {
  const { promise } = await start(jest.fn(), jest.fn(), {
    gameId: 84,
    liveSessionCode: 'live-session-code',
    clientId: 'phone-game-client-id',
  });
  expect(request).toHaveBeenCalledWith(expect.objectContaining({
    gameId: 84,
    liveSessionCode: 'live-session-code',
    clientId: 'phone-game-client-id',
  }));
  finish({ status: 200 });
  await promise;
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

test('cancel then retry waits for native cancellation, retains the file, and gets a fresh URL', async () => {
  let acknowledgeCancel!: () => void;
  cancel.mockImplementationOnce(() => new Promise<void>(resolve => { acknowledgeCancel = resolve; }));
  request
    .mockResolvedValueOnce({ uploadURL: 'https://storage.test/first', objectPath: '/objects/first' })
    .mockResolvedValueOnce({ uploadURL: 'https://storage.test/retry', objectPath: '/objects/retry' });
  const ref: { current: { abort(): void } | null } = { current: null };
  const firstToken = { cancelled: false };
  const firstProgress = jest.fn();
  const first = uploadVideoFile('file:///game.mov', request, firstProgress, ref, firstToken);
  const rejected = expect(first).rejects.toThrow('Upload cancelled');
  await jest.advanceTimersByTimeAsync(0);
  const oldProgress = progress;
  const oldFinish = finish;
  let settled = false;
  void first.catch(() => {}).finally(() => { settled = true; });
  firstToken.cancelled = true;
  ref.current!.abort();
  await jest.advanceTimersByTimeAsync(0);
  expect(settled).toBe(false);
  expect(ref.current).not.toBeNull();
  acknowledgeCancel();
  await rejected;
  expect(ref.current).toBeNull();

  const retryProgress = jest.fn();
  const retry = uploadVideoFile('file:///game.mov', request, retryProgress, ref, { cancelled: false });
  await jest.advanceTimersByTimeAsync(0);
  const retryHandle = ref.current;
  oldProgress({ totalBytesSent: 3000, totalBytesExpectedToSend: 3000 });
  oldFinish({ status: 200 });
  await jest.advanceTimersByTimeAsync(0);
  expect(ref.current).toBe(retryHandle);
  expect(firstProgress.mock.calls).toEqual([[0]]);
  expect(retryProgress.mock.calls).toEqual([[0]]);
  expect(request).toHaveBeenCalledTimes(2);
  expect(FS.createUploadTask).toHaveBeenNthCalledWith(
    2, 'https://storage.test/retry', 'file:///game.mov', expect.anything(), expect.any(Function),
  );
  expect(FS.getInfoAsync).toHaveBeenNthCalledWith(1, 'file:///game.mov');
  expect(FS.getInfoAsync).toHaveBeenNthCalledWith(2, 'file:///game.mov');
  finish({ status: 200 });
  await expect(retry).resolves.toBe('/objects/retry');
  expect(FS.deleteAsync).not.toHaveBeenCalled();
});
