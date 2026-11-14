import fs from 'node:fs';
import path from 'node:path';

const readAppFile = (relativePath: string) =>
  fs.readFileSync(path.join(__dirname, '..', relativePath), 'utf8');

describe('App Review customer-facing copy', () => {
  const profile = readAppFile('app/(tabs)/profile.tsx');
  const game = readAppFile('app/game/[id].tsx');

  test('shows the app version instead of build channel details', () => {
    expect(profile).toContain('label="Version"');
    expect(profile).toContain('Constants.expoConfig?.version');
    expect(profile).not.toContain('label="Bundle"');
    expect(profile).not.toContain('dev build');
  });

  test('uses customer wording for highlight and lowlight playback', () => {
    expect(game).toContain('Watch every highlight from this game in one smooth video.');
    expect(game).toContain('Watch every lowlight from this game in one smooth video.');
    expect(game.match(/>Play in App</g)).toHaveLength(2);
    expect(game).not.toContain('unreliable iOS native video path');
    expect(game).not.toContain('Try Native Player');
  });
});
