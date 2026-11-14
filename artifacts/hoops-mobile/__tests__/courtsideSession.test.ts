import { createCourtsideSession, resolveRecordingOrientation } from '@/lib/courtsideSession';

function setup() {
  const deps = {
    getOrientation: jest.fn().mockResolvedValue(4),
    lock: jest.fn().mockResolvedValue(undefined),
    unlock: jest.fn().mockResolvedValue(undefined),
    nativeOrientation: jest.fn().mockResolvedValue(undefined),
    awake: jest.fn().mockResolvedValue(undefined),
  };
  return { deps, session: createCourtsideSession(deps) };
}

test('locks the exact starting orientation once across interruption segments and physical rotation', async () => {
  const { deps, session } = setup();
  expect(await session.prepare(false, true)).toBe('landscapeRight');
  deps.getOrientation.mockResolvedValue(1);
  expect(await session.prepare(false, false)).toBe('landscapeRight');
  expect(deps.lock).toHaveBeenCalledTimes(1);
  expect(deps.nativeOrientation).toHaveBeenCalledWith('landscapeRight');
  await session.release();
  expect(deps.nativeOrientation).toHaveBeenLastCalledWith(null);
  expect(deps.unlock).toHaveBeenCalledWith(false);
});
test('portrait suggestion can defer capture or explicitly keep portrait', async () => {
  const { deps, session } = setup();
  deps.getOrientation.mockResolvedValue(1);
  expect(await session.prepare(false, false, async () => false)).toBeNull();
  expect(deps.lock).not.toHaveBeenCalled();
  expect(await session.prepare(false, false, async () => true)).toBe('portrait');
  expect(deps.lock).toHaveBeenCalledWith('portrait');
});
test('iPad remains landscape even when device is held portrait and on release', async () => {
  const { deps, session } = setup();
  deps.getOrientation.mockResolvedValue(1);
  const prompt = jest.fn();
  expect(await session.prepare(true, false, prompt)).toBe('landscapeLeft');
  expect(prompt).not.toHaveBeenCalled();
  await session.release(true);
  expect(deps.unlock).toHaveBeenCalledWith(true);
});
test('concurrent start taps serialize orientation preparation', async () => {
  const { deps, session } = setup();
  await Promise.all([session.prepare(false, true), session.prepare(false, true)]);
  expect(deps.lock).toHaveBeenCalledTimes(1);
});
test('a failed native orientation setup restores screen orientation and blocks capture', async () => {
  const { deps, session } = setup();
  deps.nativeOrientation.mockRejectedValueOnce(new Error('Native build required'));
  await expect(session.prepare(false, true)).rejects.toThrow('Native build required');
  expect(deps.unlock).toHaveBeenCalled();
});
test('keep-awake starts for scoring and is released even if orientation cleanup fails', async () => {
  const { deps, session } = setup();
  await session.wake();
  expect(deps.awake).toHaveBeenCalledWith(true);
  deps.nativeOrientation.mockRejectedValueOnce(new Error('cleanup failed'));
  await expect(session.release()).rejects.toThrow('cleanup failed');
  expect(deps.awake).toHaveBeenLastCalledWith(false);
});
test('leaving during an in-flight lock cannot re-lock the screen afterwards', async () => {
  const { deps, session } = setup();
  let finish!: () => void;
  deps.lock.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
  const preparing = session.prepare(false, true);
  const rejected = expect(preparing).rejects.toThrow('closed');
  await Promise.resolve();
  const release = session.release();
  finish();
  await rejected;
  await release;
  expect(deps.nativeOrientation).not.toHaveBeenCalledWith('landscapeRight');
  expect(deps.awake).toHaveBeenLastCalledWith(false);
});
test('repeated release only unlocks orientation and keep-awake once', async () => {
  const { deps, session } = setup();
  await session.prepare(false, true);
  await session.wake();
  await Promise.all([session.release(), session.release(), session.release()]);
  expect(deps.nativeOrientation.mock.calls.filter(([value]) => value === null)).toHaveLength(1);
  expect(deps.unlock).toHaveBeenCalledTimes(1);
  expect(deps.awake.mock.calls.filter(([active]) => active === false)).toHaveLength(1);
  await expect(session.prepare(false, true)).rejects.toThrow('closed');
});
test('release balances an in-flight keep-awake activation exactly once', async () => {
  const { deps, session } = setup();
  let finishActivation!: () => void;
  deps.awake.mockImplementation((active: boolean) =>
    active ? new Promise<void>((resolve) => { finishActivation = resolve; }) : Promise.resolve(),
  );
  const waking = session.wake();
  const releasing = session.release();
  finishActivation();
  await Promise.all([waking, releasing]);
  expect(deps.awake.mock.calls.filter(([active]) => active === false)).toHaveLength(1);
});
test('unknown/flat device uses layout fallback; phones avoid unsupported upside-down lock', () => {
  expect(resolveRecordingOrientation(0, false, true)).toBe('landscapeLeft');
  expect(resolveRecordingOrientation(0, false, false)).toBe('portrait');
  expect(resolveRecordingOrientation(2, false, false)).toBe('portrait');
});
