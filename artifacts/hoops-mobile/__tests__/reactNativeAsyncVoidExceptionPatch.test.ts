import fs from 'node:fs';
import path from 'node:path';

const turboModuleSource = fs.readFileSync(
  path.resolve(
    __dirname,
    '../node_modules/react-native/ReactCommon/react/nativemodule/core/platform/ios/ReactCommon/RCTTurboModule.mm',
  ),
  'utf8',
);
const workspaceConfig = fs.readFileSync(path.resolve(__dirname, '../../../pnpm-workspace.yaml'), 'utf8');
const lockfile = fs.readFileSync(path.resolve(__dirname, '../../../pnpm-lock.yaml'), 'utf8');

describe('React Native async void exception safety patch', () => {
  test('registers the patch in the workspace install and lock configuration', () => {
    expect(workspaceConfig).toContain('react-native@0.81.5: patches/react-native@0.81.5.patch');
    expect(lockfile).toContain('path: patches/react-native@0.81.5.patch');
  });

  test('logs and swallows background void-method exceptions without touching JSI', () => {
    const asyncVoidCatch = turboModuleSource.match(
      /if \(shouldVoidMethodsExecuteSync_\) \{\s*\/\/ Synchronous void methods[\s\S]*?throw convertNSExceptionToJSError\([\s\S]*?\);\s*\}\s*([\s\S]*?)\} @finally/,
    );
    expect(asyncVoidCatch).not.toBeNull();
    expect(asyncVoidCatch?.[1]).toContain('RCTLogError');
    expect(asyncVoidCatch?.[1]).toContain('exception.name');
    expect(asyncVoidCatch?.[1]).toContain('exception.reason');
    expect(asyncVoidCatch?.[1]).not.toContain('convertNSExceptionToJSError');
  });
});
