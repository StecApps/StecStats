// Compare only persisted scoring/timeline inputs, not row IDs, display names,
// timestamps of database writes, or the order the form returned the rows in.
const statFields = [
  "ftMade", "ftAttempted", "twoMade", "twoAttempted", "threeMade", "threeAttempted",
  "assists", "rebounds", "steals", "turnovers", "blocks", "goals", "shots",
  "shotsOffTarget", "saves", "yellowCards", "redCards",
] as const;

type StatInput = { playerId: number } & Partial<Record<typeof statFields[number], number>>;
type EventInput = {
  playerId: number;
  statField: string;
  delta: number;
  videoTimestampMs: number;
};
type ReelInputs = {
  videoObjectPath: string | null;
  videoOffsetMs?: number | null;
  stats: StatInput[];
  events: EventInput[];
};

function canonicalRows<T>(rows: T[], project: (row: T) => unknown[]): string {
  // Sort the entire projected row, retaining duplicates and their counts.
  return JSON.stringify(rows.map(row => JSON.stringify(project(row))).sort());
}

export function reelInputsChanged(before: ReelInputs, after: ReelInputs): boolean {
  return before.videoObjectPath !== after.videoObjectPath
    || (before.videoOffsetMs ?? 0) !== (after.videoOffsetMs ?? 0)
    || canonicalRows(before.stats, row => [row.playerId, ...statFields.map(key => row[key] ?? 0)])
      !== canonicalRows(after.stats, row => [row.playerId, ...statFields.map(key => row[key] ?? 0)])
    || canonicalRows(before.events, row => [row.playerId, row.statField, row.delta, row.videoTimestampMs])
      !== canonicalRows(after.events, row => [row.playerId, row.statField, row.delta, row.videoTimestampMs]);
}
