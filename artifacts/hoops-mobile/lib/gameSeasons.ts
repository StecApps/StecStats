export type SeasonSelection = number | 'all';

/**
 * Mirrors the website's basketball season rule without parsing a game date
 * through the device's local timezone: August 1 through July 31.
 */
export function getSeasonStartYear(date: string): number | null {
  const match = /^(\d{4})-(\d{2})/.exec(date);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isInteger(year) || month < 1 || month > 12) return null;
  return month >= 8 ? year : year - 1;
}

export function formatSeasonLabel(startYear: number): string {
  return `${String(startYear).slice(-2)}′–${String(startYear + 1).slice(-2)}′`;
}

export function getCurrentSeasonStartYear(now: Date = new Date()): number {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return getSeasonStartYear(`${year}-${month}-01`) ?? year;
}

export function getAvailableSeasonYears(games: Array<{ date: string }>): number[] {
  return [...new Set(
    games
      .map((game) => getSeasonStartYear(game.date))
      .filter((year): year is number => year !== null),
  )].sort((a, b) => b - a);
}

export function getDefaultSeasonYear(
  availableYears: number[],
  now: Date = new Date(),
): number | null {
  if (availableYears.length === 0) return null;
  const currentYear = getCurrentSeasonStartYear(now);
  return availableYears.includes(currentYear) ? currentYear : Math.max(...availableYears);
}

export function gameMatchesSeason(date: string, selection: SeasonSelection): boolean {
  return selection === 'all' || getSeasonStartYear(date) === selection;
}
