import fs from 'node:fs';
import path from 'node:path';
import { isWatchingReel, streamBreakPosition } from '../lib/reelPlayback';

const STREAM = 'https://stecstats.com/api/games/9/stream/highlight?t=x';
const SAVED = 'file:///reels/9.mp4';

describe('a reel keeps its source while someone is watching', () => {
  test('a finished download does not replace a reel that is playing or paused part-way', () => {
    expect(isWatchingReel(STREAM, { playing: true, currentTime: 0.1 })).toBe(true);
    expect(isWatchingReel(STREAM, { playing: false, currentTime: 11 })).toBe(true);
  });

  test('the saved copy is used when nothing is attached or the reel has not started', () => {
    expect(isWatchingReel(null, { playing: false, currentTime: 0 })).toBe(false);
    expect(isWatchingReel(STREAM, { playing: false, currentTime: 0 })).toBe(false);
  });

  test('a broken stream carries on from the same moment in the saved copy', () => {
    expect(streamBreakPosition(STREAM, 14.5, 'downloaded')).toBe(14.5);
    expect(streamBreakPosition(STREAM, 14.5, 'downloading')).toBe(14.5);
    expect(streamBreakPosition(STREAM, 14.5, 'failed')).toBeNull();
    expect(streamBreakPosition(STREAM, 0, 'downloaded')).toBeNull();
    expect(streamBreakPosition(SAVED, 14.5, 'downloaded')).toBeNull();
    expect(streamBreakPosition(null, 14.5, 'downloaded')).toBeNull();
  });

  test('both reel tabs check before loading and again before swapping the source', () => {
    const screen = fs.readFileSync(path.resolve(__dirname, '../app/game/[id].tsx'), 'utf8');
    const split = screen.indexOf('function HighlightSection');
    for (const section of [screen.slice(screen.indexOf('function LowlightSection'), split), screen.slice(split)]) {
      expect(section).toContain('if (!forceFresh && isWatchingReel(attachedSourceRef.current, player)) return;');
      expect(section.indexOf('if (isWatchingReel(attachedSourceRef.current, player)) {'))
        .toBeLessThan(section.indexOf('await player.replaceAsync('));
      expect(section).toContain('streamBreakPosition(attachedSourceRef.current');
    }
  });
});
