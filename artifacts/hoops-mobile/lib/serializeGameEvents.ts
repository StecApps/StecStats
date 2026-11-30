import type { GameEvent } from './saveGame';

/** The server stores whole milliseconds, while the native clock is fractional. */
export function serializeGameEvents(events: GameEvent[]): GameEvent[] {
  return events.map(event => {
    if (!Number.isFinite(event.videoTimestampMs)) {
      throw new Error('A play has an invalid video timestamp. The game remains on this device for recovery.');
    }
    return {
      ...event,
      videoTimestampMs: Math.max(0, Math.round(event.videoTimestampMs)),
      ...(event.dailyVideoTimestampMs == null
        ? {}
        : { dailyVideoTimestampMs: Math.max(0, Math.round(event.dailyVideoTimestampMs)) }),
    };
  });
}
