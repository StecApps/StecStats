import fs from 'node:fs';
import path from 'node:path';
import {
  TAG_BUTTONS, dateFieldFromIso, eventsFromTags, formatFilmClock, isoFromDateField, pointsFromTags, shiftIsoDate,
  statsFromTags, type FilmTag,
} from '../lib/filmTagging';

const tag = (statField: FilmTag['statField'], at: number, playerId = 7): FilmTag => ({ id: `${statField}${at}`, playerId, statField, videoTimestampMs: at });

test('phone and website score film with the same buttons and points', () => {
  const web = fs.readFileSync(path.join(__dirname, '../../hoops-stats/src/lib/filmTagging.ts'), 'utf8');
  const webButtons = [...web.matchAll(/\{ statField: "(\w+)", label: "([^"]+)", kind: "(\w+)", points: (\d) \}/g)]
    .map(([, statField, label, kind, points]) => ({ statField, label, kind, points: Number(points) }));
  expect(webButtons).toHaveLength(11);
  expect(TAG_BUTTONS).toEqual(webButtons);
});

test('a make counts as an attempt, a miss only as an attempt, and players stay apart', () => {
  const tags = [tag('threeMade', 1), tag('threeAttempted', 2), tag('ftMade', 3), tag('rebounds', 4), tag('twoMade', 5, 9)];
  const stats = statsFromTags(tags, [7, 9, 11]);
  expect(stats[7]).toMatchObject({ threeMade: 1, threeAttempted: 2, ftMade: 1, ftAttempted: 1, rebounds: 1, twoMade: 0 });
  expect(stats[9]).toMatchObject({ twoMade: 1, twoAttempted: 1 });
  expect(Object.values(stats[11]).every((n) => n === 0)).toBe(true);
  expect(pointsFromTags(tags)).toBe(6);
  expect(pointsFromTags(tags, 7)).toBe(4);
});

test('plays go to the server in film order with whole, positive times', () => {
  expect(eventsFromTags([tag('steals', 9000.7), tag('assists', -3)])).toEqual([
    { playerId: 7, statField: 'assists', delta: 1, videoTimestampMs: 0 },
    { playerId: 7, statField: 'steals', delta: 1, videoTimestampMs: 9001 },
  ]);
  expect(formatFilmClock(3_725_000)).toBe('1:02:05');
});

test('reads the game date the way people type it and refuses days that do not exist', () => {
  const today = new Date(2026, 11, 26);
  expect(isoFromDateField('12/6/2026', today)).toBe('2026-12-06');
  expect(isoFromDateField(' 12-06-26 ', today)).toBe('2026-12-06');
  for (const bad of ['2/30/2026', '13/1/2026', '12/27/2026', 'Dec 6', '']) expect(isoFromDateField(bad, today)).toBeNull();
  expect(shiftIsoDate('2026-03-01', -1)).toBe('2026-02-28');
  expect(dateFieldFromIso('2026-12-06')).toBe('12/06/2026');
});
