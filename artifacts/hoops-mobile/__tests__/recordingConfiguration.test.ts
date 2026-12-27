import fs from 'node:fs';
import path from 'node:path';
const root = path.join(__dirname, '..');
test('prebuild plugin preserves enabled updates, isolated runtime, production channel and backup exclusions', () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8')).expo;
  const plugin = fs.readFileSync(path.join(root, 'plugins/withRecordingSafety.js'), 'utf8');
  expect(config.updates.enabled).toBe(true);
  expect(config.runtimeVersion).toBe(`1.0.0-daily-${config.ios.buildNumber}`);
  expect(config.plugins).toContain('./plugins/withRecordingSafety');
  expect(plugin).toContain("const channel = 'production'");
  expect(plugin).toContain('EXUpdatesEnabled: true');
  expect(plugin).toContain('EXUpdatesRuntimeVersion: config.runtimeVersion');
  expect(plugin).toContain("'expo.modules.updates.ENABLED': 'true'");
  expect(plugin).toContain('<exclude domain="file" path="recordings/"/>');
});
test('iOS build compiles React Native from source so the native safety patch is included', () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8')).expo;
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const buildProperties = config.plugins.find(
    (plugin: unknown) => Array.isArray(plugin) && plugin[0] === 'expo-build-properties',
  );
  expect(pkg.devDependencies['expo-build-properties'] || pkg.dependencies['expo-build-properties']).toBeTruthy();
  expect(buildProperties?.[1]?.ios?.buildReactNativeFromSource).toBe(true);
});
test('native recording module sources are not excluded by the generated project ignore rules', () => {
  const ignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
  expect(ignore.split('\n')).toContain('/ios/');
  expect(ignore.split('\n')).not.toContain('ios/');
});
test('notifications open the game only after sign-in and registration errors are checked', () => {
  const source = fs.readFileSync(path.join(root, 'app/_layout.tsx'), 'utf8');
  expect(source).toContain('if (!lastResponse || !isSignedIn) return');
  // Where each notification goes is covered by notificationRoute.test.ts.
  expect(source).toContain('const route = notificationRoute(lastResponse);\n    if (route) router.replace(route as never);');
  expect(source).toContain('if (!registered.ok)');
});
