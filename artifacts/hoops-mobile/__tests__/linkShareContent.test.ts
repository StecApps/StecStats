import { Platform } from 'react-native';
import { linkShareContent } from '../lib/linkShareContent';
import fs from 'node:fs';
import path from 'node:path';

jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));

describe.each(['ios', 'android'])('%s link sharing', platform => {
  beforeEach(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
  });
  it.each([
    ['/highlight/game-token', 'Watch our game highlights:'],
    ['/lowlight/game-token', 'Watch our game lowlights:'],
    ['/film/film-token', undefined],
    ['/game/game-token', undefined],
    ['/player/player-token', "Check out Taylor's stats:"],
    ['/watch/live-code', 'Watch our team live:'],
    ['/video/reel.mp4', undefined],
  ])('includes %s once, with its caption preserved', (route, caption) => {
    const url = `https://stecstats.com${route}`;
    const content = linkShareContent(url, caption, 'Game Video');
    expect(content).toEqual(platform === 'ios'
      ? { title: 'Game Video', ...(caption ? { message: caption } : {}), url }
      : { title: 'Game Video', message: caption ? `${caption} ${url}` : url });
    expect(JSON.stringify(content).split(url)).toHaveLength(2);
  });
  it('keeps file sharing to a single activity item too', () => {
    const url = 'file:///documents/reels/lowlight.webm';
    expect(linkShareContent(url)).toEqual(platform === 'ios' ? { url } : { message: url });
  });
});

it.each([
  'lib/reelSharing.ts',
  'lib/saveReviewVideo.ts',
  'components/FullFilmActions.tsx',
  'app/game/[id].tsx',
  'app/(tabs)/index.tsx',
  'app/scorekeeper.tsx',
])('%s routes link shares through the platform-safe payload', file => {
  const source = fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');
  expect(source).toContain('Share.share(linkShareContent(');
  expect(source).not.toMatch(/Share\.share\(\s*\{[^}]*\burl\b/s);
});
