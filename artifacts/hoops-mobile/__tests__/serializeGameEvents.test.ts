import { serializeGameEvents } from '../lib/serializeGameEvents';
import fs from 'node:fs';
import path from 'node:path';

test('serializes the fractional native clock values observed in failed saves as integer milliseconds', () => {
  const events = [
    { playerId: 5, statField: 'threeMade', delta: 1, videoTimestampMs: 1195889.814453125 },
    { playerId: 5, statField: 'ftMade', delta: 1, videoTimestampMs: 1197956.814453125 },
  ];
  expect(serializeGameEvents(events).map(event => event.videoTimestampMs)).toEqual([1195890, 1197957]);
  expect(events[0].videoTimestampMs).toBe(1195889.814453125);
});
test('retains existing integer timestamps and all other event fields', () => {
  const event = { playerId: 7, statField: 'rebounds', delta: 1, videoTimestampMs: 1500 };
  expect(serializeGameEvents([event])).toEqual([event]);
});
test('retains and normalizes the alternate Daily-film timestamp', () => {
  const event = {
    playerId: 7,
    statField: 'threeMade',
    delta: 1,
    videoTimestampMs: 1500.4,
    dailyVideoTimestampMs: 195000.6,
  };
  expect(serializeGameEvents([event])).toEqual([{
    ...event,
    videoTimestampMs: 1500,
    dailyVideoTimestampMs: 195001,
  }]);
});
test.each([NaN, Infinity])('invalid timestamps fail explicitly instead of dropping tagged plays', timestamp => {
  expect(() => serializeGameEvents([
    { playerId: 5, statField: 'ftMade', delta: 1, videoTimestampMs: timestamp },
  ])).toThrow('invalid video timestamp');
});
test.each(['saveGame.ts', 'pendingMasterUpload.ts', 'useOfflineQueueSync.ts'])(
  'normalizes the actual %s send path, including legacy pending games', file => {
    expect(fs.readFileSync(path.resolve(__dirname, '../lib', file), 'utf8'))
      .toMatch(/events: serializeGameEvents\((?:events|pending\.events|game\.events)\)/);
  },
);
