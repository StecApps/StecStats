import type { GameEvent } from './saveGame';

/** Undo exactly one most-recent matching tag, never another player's play. */
export function undoTaggedPlay(events: GameEvent[], playerId: number, statField: string): GameEvent[] {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (event.playerId === playerId && event.statField === statField && event.delta > 0) {
      return [...events.slice(0, index), ...events.slice(index + 1)];
    }
  }
  return events;
}
