import { undoTaggedPlay } from '@/lib/undoTaggedPlay';
import type { GameEvent } from '@/lib/saveGame';

const event = (statField: string, time: number, playerId = 7): GameEvent =>
  ({ statField, playerId, delta: 1, videoTimestampMs: time });

test.each(['twoMade', 'threeMade', 'ftMade', 'twoAttempted', 'threeAttempted', 'ftAttempted',
  'rebounds', 'assists', 'steals', 'blocks', 'turnovers'])('undo removes only the latest matching %s tag', (field) => {
  const events = [event(field, 1), event('assists', 2, 8), event(field, 3), event(field, 4, 9)];
  expect(undoTaggedPlay(events, 7, field)).toEqual([events[0], events[1], events[3]]);
  expect(events).toHaveLength(4);
});
test('undo miss does not remove a made shot or a different player tag', () => {
  const events = [event('twoMade', 1), event('twoAttempted', 2), event('twoAttempted', 3, 8)];
  expect(undoTaggedPlay(events, 7, 'twoAttempted')).toEqual([events[0], events[2]]);
});
test('legacy totals without tags leave unrelated events intact', () => {
  const events = [event('blocks', 10)];
  expect(undoTaggedPlay(events, 7, 'ftMade')).toBe(events);
});
