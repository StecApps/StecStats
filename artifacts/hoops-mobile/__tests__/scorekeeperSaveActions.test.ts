import { cancelScorekeeperUpload, leaveScorekeeperUpload, runScorekeeperSave } from '../lib/scorekeeperSaveActions';
import fs from 'node:fs';
import path from 'node:path';

const actions = () => ({
  saving: false, finalized: false,
  save: jest.fn().mockResolvedValue(undefined),
  retry: jest.fn().mockResolvedValue(undefined),
  busy: jest.fn(),
});

test('Save Game starts the normal save before finalization', async () => {
  const a = actions();
  await runScorekeeperSave(a);
  expect(a.save).toHaveBeenCalledTimes(1);
  expect(a.retry).not.toHaveBeenCalled();
});
test('Save Game actually retries after an upload error leaves capture finalized', async () => {
  const a = { ...actions(), finalized: true };
  await runScorekeeperSave(a);
  expect(a.retry).toHaveBeenCalledTimes(1);
  expect(a.save).not.toHaveBeenCalled();
});
test('Save Game reports busy rather than silently doing nothing or starting a duplicate', async () => {
  const a = { ...actions(), saving: true };
  await runScorekeeperSave(a);
  expect(a.busy).toHaveBeenCalled();
  expect(a.save).not.toHaveBeenCalled();
});
test('a save failure reaches the screen error handler and can be retried', async () => {
  const a = { ...actions(), finalized: true };
  a.retry.mockRejectedValueOnce(new Error('Storage unavailable'));
  await expect(runScorekeeperSave(a)).rejects.toThrow('Storage unavailable');
  await runScorekeeperSave(a);
  expect(a.retry).toHaveBeenCalledTimes(2);
});
test('Exit waits for durable state, then leaves without waiting for or cancelling upload', async () => {
  let persist!: () => void;
  const leave = jest.fn();
  const work = leaveScorekeeperUpload({
    persist: () => new Promise<void>(resolve => { persist = resolve; }),
    leave,
  });
  expect(leave).not.toHaveBeenCalled();
  persist();
  await work;
  expect(leave).toHaveBeenCalledTimes(1);
});
test('Exit stays on screen if recovery persistence fails', async () => {
  const leave = jest.fn();
  await expect(leaveScorekeeperUpload({
    persist: async () => { throw new Error('Disk full'); }, leave,
  })).rejects.toThrow('Disk full');
  expect(leave).not.toHaveBeenCalled();
});

const screen = fs.readFileSync(path.resolve(__dirname, '../app/scorekeeper.tsx'), 'utf8');
test('actual buttons call the tested save and exit handlers; leaving does not abort', () => {
  expect(screen).toContain('testID="save-game"');
  expect(screen).toContain('onPress={confirmSave}');
  expect(screen).toContain("onPress: handleSave");
  expect(screen).toContain('const work = runScorekeeperSave(');
  expect(screen).toContain('retry: retryFinalizedSave');
  expect(screen).toContain('testID="exit-during-upload"');
  const exit = screen.slice(screen.indexOf('async function exitWhileUploading()'), screen.indexOf('async function doMergeAndSave('));
  expect(exit).toContain('await queueCurrentGame(');
  expect(exit).toContain('uploadScreenDetachedRef.current = true');
  expect(exit).not.toContain('.abort(');
  expect(exit).not.toContain('cancelled = true');
  expect(screen).toContain("if (!uploadScreenDetachedRef.current) router.replace(path as any)");
  expect(screen).toContain("setSaving(false);\n          if (uploadScreenDetachedRef.current)");
  expect(screen).toContain("text: 'Save Game', style: 'default', onPress: () => void doSaveGame(null)");
  expect(screen).toContain('flexShrink: 0, minHeight: primaryTarget + 14');
  expect(screen).toContain("{!saving && cameraToolbar}");
});

test('Cancel holds automatic recovery before abort and waits before exposing Retry', async () => {
  const order: string[] = [];
  let settle!: () => void;
  const work = cancelScorekeeperUpload({
    holdRecovery: () => { order.push('hold'); },
    cancel: () => { order.push('cancel'); },
    settled: new Promise<void>(resolve => { settle = resolve; }),
  }).then(() => { order.push('retry-ready'); });
  expect(order).toEqual(['hold', 'cancel']);
  settle();
  await work;
  expect(order).toEqual(['hold', 'cancel', 'retry-ready']);
  expect(screen).toContain('await cancelScorekeeperUpload(');
  const retry = screen.slice(screen.indexOf('async function retryFinalizedSave()'), screen.indexOf('async function saveWithPendingMasterLease()'));
  expect(retry.indexOf('tryAcquirePendingMasterLease(')).toBeLessThan(retry.indexOf('setPendingUploadRetryHeld(pendingClientId, false)'));
});
