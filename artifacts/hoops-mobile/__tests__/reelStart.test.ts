import { startGameReels } from '@/lib/reelStart';
const response = (status: number, error = '') => ({
  status, ok: status >= 200 && status < 300, json: async () => ({ error }),
}) as Response;

test('accepts both jobs and records each acknowledgement', async () => {
  const request = jest.fn().mockResolvedValue(response(202));
  const accepted = jest.fn().mockResolvedValue(undefined);
  await startGameReels(4, request, {}, accepted);
  expect(request.mock.calls.map(([kind]) => kind)).toEqual(['highlight', 'lowlight']);
  expect(accepted.mock.calls.map(([kind]) => kind)).toEqual(['highlight', 'lowlight']);
});
test.each([
  'No highlight-worthy moments were tagged in this game',
  'No lowlight moments (missed shots/turnovers) were tagged in this game',
])('only the actual no-eligible-plays response is terminal: %s', async (message) => {
  await expect(startGameReels(4, async () => response(400, message))).resolves.toBeUndefined();
});
test('unrelated 400 remains a real failure and uses backoff', async () => {
  const sleep = jest.fn().mockResolvedValue(undefined);
  const request = jest.fn().mockResolvedValue(response(400, 'This game has no recorded video'));
  await expect(startGameReels(4, request, { lowlight: true }, undefined, sleep)).rejects.toThrow('HTTP 400');
  expect(sleep.mock.calls).toEqual([[1000], [2000]]);
});
test('retries only the unaccepted reel across a relaunch', async () => {
  const request = jest.fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(response(503))
    .mockResolvedValueOnce(response(202));
  const sleep = jest.fn().mockResolvedValue(undefined);
  const accepted = jest.fn().mockResolvedValue(undefined);
  await startGameReels(4, request, { highlight: true }, accepted, sleep);
  expect(request.mock.calls).toEqual([['lowlight'], ['lowlight'], ['lowlight']]);
  expect(accepted).toHaveBeenCalledWith('lowlight');
});
