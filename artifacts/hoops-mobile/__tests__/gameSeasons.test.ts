import {
  formatSeasonLabel,
  gameMatchesSeason,
  getAvailableSeasonYears,
  getCurrentSeasonStartYear,
  getDefaultSeasonYear,
  getSeasonStartYear,
} from '../lib/gameSeasons';

describe('game season navigation helpers', () => {
  test('starts the new season on August 1 and keeps July 31 in the prior season', () => {
    expect(getSeasonStartYear('2025-08-01')).toBe(2025);
    expect(getSeasonStartYear('2026-07-31')).toBe(2025);
  });

  test('labels seasons using the website format', () => {
    expect(formatSeasonLabel(2025)).toBe('25′–26′');
  });

  test('reads the date prefix without allowing a timezone conversion to shift seasons', () => {
    expect(getSeasonStartYear('2025-08-01T00:30:00-07:00')).toBe(2025);
    expect(getSeasonStartYear('2026-07-31T23:30:00Z')).toBe(2025);
  });

  test('lists available seasons newest first and ignores invalid date strings', () => {
    expect(getAvailableSeasonYears([
      { date: '2024-09-10' },
      { date: '2026-01-10' },
      { date: '2025-08-01' },
      { date: 'not-a-date' },
    ])).toEqual([2025, 2024]);
  });

  test('defaults to the current season when present, otherwise the newest season with games', () => {
    const july = new Date(2026, 6, 31, 23, 59);
    expect(getCurrentSeasonStartYear(july)).toBe(2025);
    expect(getDefaultSeasonYear([2024, 2025], july)).toBe(2025);
    expect(getDefaultSeasonYear([2023, 2024], july)).toBe(2024);
    expect(getDefaultSeasonYear([], july)).toBeNull();
  });

  test('matches one selected season or all seasons', () => {
    expect(gameMatchesSeason('2026-02-05', 2025)).toBe(true);
    expect(gameMatchesSeason('2025-07-31', 2025)).toBe(false);
    expect(gameMatchesSeason('2025-07-31', 'all')).toBe(true);
  });
});
