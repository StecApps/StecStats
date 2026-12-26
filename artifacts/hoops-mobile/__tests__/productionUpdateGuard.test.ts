/** @jest-environment node */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const guard = require('../scripts/production-update-guard.cjs');
const { main, withTemporaryOtaRuntime } = require('../scripts/publish-production-update.cjs');
const KEY = 'EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY';
const mobileAppConfig = JSON.parse(fs.readFileSync(path.join(guard.MOBILE_ROOT, 'app.json'), 'utf8'));
const currentRuntime = mobileAppConfig.expo.runtimeVersion;
const live = `pk_live_${Buffer.from('clerk.stecstats.stecco.org$').toString('base64')}`;
const app = {
  expo: {
    runtimeVersion: '1.0.0-daily-20260969',
    ios: { buildNumber: '20260969' },
    android: { versionCode: 20260969 },
  },
};
const eas = { build: { production: { environment: 'production', channel: 'production', env: { ...guard.REQUIRED } } } };
const rows = () => [{ name: KEY, value: live, visibility: 'SENSITIVE', type: 'STRING', scope: 'PROJECT' }];
const resolve = (overrides = {}) => guard.resolveProductionEnvironment({ shell: {}, eas, app, variables: rows(), ...overrides });

describe('production update environment guard', () => {
  test('defaults to the app runtime and permits the older runtime only when explicitly selected', () => {
    expect(currentRuntime).toBe(`1.0.0-daily-${mobileAppConfig.expo.ios.buildNumber}`);
    expect(guard.appConfigForOtaRuntime(mobileAppConfig).expo.runtimeVersion).toBe(currentRuntime);
    expect(guard.appConfigForOtaRuntime(mobileAppConfig, guard.LEGACY_RUNTIME).expo.runtimeVersion)
      .toBe(guard.LEGACY_RUNTIME);
    expect(() => guard.appConfigForOtaRuntime(mobileAppConfig, '1.0.0-daily-20260965'))
      .toThrow('unsupported OTA runtime');
    expect(resolve().runtimeVersion).toBe(app.expo.runtimeVersion);
    expect(resolve({ runtimeVersion: guard.LEGACY_RUNTIME }).runtimeVersion).toBe(guard.LEGACY_RUNTIME);
  });
  test('fails closed if the selected release runtime differs from the guarded app config', () => {
    const resolved = resolve();
    expect(() => guard.assertProductionEnvironment(
      { ...resolved.env, [guard.RUNTIME_ENV]: guard.LEGACY_RUNTIME },
      app,
    )).toThrow('runtimeVersion');
  });
  test('parses explicit runtime selection and rejects malformed or unknown flags', () => {
    expect(guard.parseReleaseOptions(['--runtime', guard.LEGACY_RUNTIME]))
      .toEqual({ runtimeVersion: guard.LEGACY_RUNTIME, dryRun: false });
    expect(guard.parseReleaseOptions([`--runtime=${currentRuntime}`, '--dry-run']))
      .toEqual({ runtimeVersion: currentRuntime, dryRun: true });
    expect(() => guard.parseReleaseOptions(['--runtime'])).toThrow('--runtime requires');
    expect(() => guard.parseReleaseOptions(['--other'])).toThrow('unsupported option');
  });
  test('an Android-only update is spelled out and cannot be mistyped into a both-phones update', async () => {
    expect(guard.parseReleaseOptions(['--platform', 'android'])).toEqual({ runtimeVersion: undefined, dryRun: false, platform: 'android' });
    expect(guard.parseReleaseOptions(['--platform=ios'])).toMatchObject({ platform: 'ios' });
    for (const bad of [['--platform'], ['--platform', 'andriod'], ['--platform='], ['--platform', 'android', '--platform', 'all']]) {
      expect(() => guard.parseReleaseOptions(bad)).toThrow('--platform must be');
    }
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'production-platform-'));
    const configPath = path.join(directory, 'app.json');
    fs.writeFileSync(configPath, `${JSON.stringify(mobileAppConfig, null, 2)}\n`);
    const spawn = jest.fn().mockReturnValue({ status: 0 });
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await main({ prepare: async () => resolve(), spawn, configPath, platform: 'android' });
      await main({ prepare: async () => resolve(), spawn, configPath });
      const sentTo = spawn.mock.calls.map(([, args]) => args[args.indexOf('--platform') + 1]);
      expect(sentTo).toEqual(['android', 'all']);
    } finally {
      log.mockRestore();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  test('production release refuses to proceed if the Daily local-copy OTA fallback contract is missing', async () => {
    const validateNativeSafety = jest.fn(() => {
      throw new Error('Production guard stopped: Daily local-copy OTA capability fallback is missing or incomplete.');
    });
    const readVariables = jest.fn();
    await expect(guard.prepareProductionUpdate({ validateNativeSafety, readVariables }))
      .rejects.toThrow('Daily local-copy OTA capability fallback');
    expect(validateNativeSafety).toHaveBeenCalledTimes(1);
    expect(readVariables).not.toHaveBeenCalled();
  });
  test('native local-copy calls are allowed only inside the capability adapter', () => {
    expect(guard.assertLiveLocalRecordingOtaSafety()).toBe(true);
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'live-copy-ota-guard-'));
    try {
      fs.mkdirSync(path.join(directory, 'modules/hoops-camera/src'), { recursive: true });
      fs.mkdirSync(path.join(directory, 'lib'), { recursive: true });
      fs.mkdirSync(path.join(directory, 'app'), { recursive: true });
      fs.writeFileSync(path.join(directory, 'modules/hoops-camera/src/index.ts'), [
        'supportsDailyLocalRecording',
        'nativeModule?.supportsDailyLocalRecording === true',
        'getHoopsCameraWebRTCNativeModule() !== null',
      ].join('\\n'));
      fs.writeFileSync(path.join(directory, 'lib/liveLocalRecordingCapability.ts'), [
        "LIVE_LOCAL_COPY_OTA_FALLBACK = 'daily-cloud-fallback-v1'",
        'if (!isDailyLocalCopySupported())',
        "reason: 'native-capability-missing'",
        'startHoopsCameraDailyLocalCopyRecordingAsync(muted)',
      ].join('\\n'));
      fs.writeFileSync(path.join(directory, 'app/scorekeeper.tsx'), 'startHoopsCameraDailyLocalCopyRecordingAsync(true)');
      expect(() => guard.assertLiveLocalRecordingOtaSafety(directory))
        .toThrow('unguarded Daily local-copy native calls');
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  test('production settings win over dev shell values; EAS provides the key', () => {
    const result = resolve({ shell: { APP_ENV: 'development', EXPO_PUBLIC_DOMAIN: 'dev.example.test', EXPO_PUBLIC_CLERK_PROXY_URL: 'https://dev.example.test', [KEY]: 'pk_test_fixture', NODE_OPTIONS: '--not-a-real-flag' } });
    expect(result.env.APP_ENV).toBe('production');
    expect(result.env.EXPO_PUBLIC_DOMAIN).toBe('stecstats.com');
    expect(result.env.EXPO_PUBLIC_CLERK_PROXY_URL).toBe('https://stecstats.com/api/__clerk');
    expect(result.env[KEY] === live).toBe(true);
    expect(result.sources[KEY]).toContain('EAS production');
    expect(result.env.EXPO_NO_DOTENV).toBe('1');
    expect(result.env.NODE_OPTIONS).not.toContain('--not-a-real-flag');
  });
  test.each(Object.entries(guard.REQUIRED))('checks the actual EAS override for %s, not only eas.json', (name) => {
    expect(() => resolve({ variables: [...rows(), { name, value: 'development-value' }] })).toThrow(`invalid ${name}`);
  });
  test.each(['pk_test_fixture', `pk_live_${Buffer.from('other.example.test$').toString('base64')}`, 'malformed'])('rejects a nonproduction or wrong-host key without logging it', value => {
    let message = '';
    try { resolve({ variables: [{ ...rows()[0], value }] }); } catch (error) { message = (error as Error).message; }
    expect(message).toContain(KEY);
    expect(message.includes(value)).toBe(false);
  });
  test('never substitutes even a live shell key when EAS production is missing it', () => {
    expect(() => resolve({ shell: { [KEY]: live }, variables: [] })).toThrow('never a fallback');
  });
  test.each(['SECRET', 'FILE'])('rejects unavailable secret or file key %s', kind => {
    expect(() => resolve({ variables: [{ ...rows()[0], visibility: kind === 'SECRET' ? kind : 'SENSITIVE', type: kind === 'FILE' ? kind : 'STRING' }] })).toThrow('readable');
  });
  test('rejects another runtime and nonproduction channel/environment', () => {
    expect(() => resolve({ app: { expo: { runtimeVersion: 'old-runtime' } } })).toThrow('runtimeVersion');
    expect(() => resolve({ eas: { build: { production: { ...eas.build.production, channel: 'preview' } } } })).toThrow('production environment and channel');
  });
  test('rejects a future native config whose runtime no longer matches its build number', () => {
    expect(() => resolve({
      app: { expo: { runtimeVersion: '1.0.0-daily-20260966', ios: { buildNumber: '20260967' } } },
    })).toThrow('app runtimeVersion must match its iOS build number');
  });
  test('rejects remote NODE_OPTIONS that could replace the validation preload', () => {
    expect(() => resolve({ variables: [...rows(), { name: 'NODE_OPTIONS', value: '--require unsafe.cjs' }] })).toThrow('NODE_OPTIONS');
  });
  test('finds Expo production dotenv files without loading their contents', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'production-guard-'));
    try {
      fs.writeFileSync(path.join(directory, '.env.production.local'), `${KEY}=pk_test_fixture`);
      expect(guard.findDotenvFiles(directory)).toContain(path.join(directory, '.env.production.local'));
      expect(resolve().env.EXPO_NO_DOTENV).toBe('1');
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });
  test('reads the correct project/production with a read-only GraphQL query', async () => {
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ data: { app: { byId: { environmentVariablesIncludingSensitive: rows() } } } }) });
    await guard.readProductionVariables('project-fixture', 'token-fixture', fetchMock);
    const request = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(request.variables).toEqual({ appId: 'project-fixture', environment: 'PRODUCTION' });
    expect(request.query.trim().startsWith('query')).toBe(true);
    expect(request.query).not.toContain('mutation');
  });
  test('fails closed on credentials, remote/network errors and malformed JSON', async () => {
    await expect(guard.readProductionVariables('p', '', jest.fn())).rejects.toThrow('EXPO_TOKEN');
    await expect(guard.readProductionVariables('p', 't', jest.fn().mockRejectedValue(new Error('private response')))).rejects.not.toThrow('private response');
    await expect(guard.readProductionVariables('p', 't', jest.fn().mockResolvedValue({ ok: false, status: 403 }))).rejects.toThrow('HTTP 403');
    await expect(guard.readProductionVariables('p', 't', jest.fn().mockResolvedValue({ ok: true, json: async () => { throw new Error('private body'); } }))).rejects.toThrow('invalid settings document');
    await expect(guard.readProductionVariables('p', 't', jest.fn().mockResolvedValue({ ok: true, json: async () => ({ errors: [{}] }) }))).rejects.toThrow('EAS rejected');
  });
  test('requires an HTTP-successful Clerk environment document', async () => {
    await expect(guard.verifyProductionProxy(guard.REQUIRED, jest.fn().mockResolvedValue({ ok: true, json: async () => ({ auth_config: {} }) }))).resolves.toBeUndefined();
    await expect(guard.verifyProductionProxy(guard.REQUIRED, jest.fn().mockResolvedValue({ ok: false, status: 502 }))).rejects.toThrow('HTTP 502');
    await expect(guard.verifyProductionProxy(guard.REQUIRED, jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) }))).rejects.toThrow('environment document');
  });
  test('guard-only preparation probes production and only logs key type/source', async () => {
    const log = jest.fn(); const probe = jest.fn();
    await guard.prepareProductionUpdate({ shell: {}, readVariables: async () => rows(), probe, log });
    expect(probe).toHaveBeenCalledTimes(1);
    const output = log.mock.calls.flat().join('\n');
    expect(output.includes(live)).toBe(false);
    expect(output).toContain('valid pk_live');
    expect(output).toContain('EAS production');
  });
  test('dry run and guard rejection can never invoke the release subprocess', async () => {
    const spawn = jest.fn();
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await main({ prepare: async () => resolve(), spawn, dryRun: true })).toBe(0);
      expect(await main({ prepare: async () => { throw new Error('blocked'); }, spawn })).toBe(1);
      expect(spawn).not.toHaveBeenCalled();
    } finally { log.mockRestore(); error.mockRestore(); }
  });
  test('temporarily exports at the configured runtime and restores app.json', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'production-runtime-'));
    const configPath = path.join(directory, 'app.json');
    fs.writeFileSync(configPath, `${JSON.stringify(mobileAppConfig, null, 2)}\n`);
    const original = fs.readFileSync(configPath, 'utf8');
    const spawn = jest.fn(() => {
      const duringRelease = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(duringRelease.expo.runtimeVersion).toBe(currentRuntime);
      return { status: 0 };
    });
    try {
      const result = await main({
        prepare: async () => resolve(),
        spawn,
        configPath,
      });
      expect(result).toBe(0);
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(fs.readFileSync(configPath, 'utf8')).toBe(original);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  test('older runtime 66 is applied only when the release explicitly selects it', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'production-runtime-legacy-'));
    const configPath = path.join(directory, 'app.json');
    fs.writeFileSync(configPath, `${JSON.stringify(mobileAppConfig, null, 2)}\n`);
    const original = fs.readFileSync(configPath, 'utf8');
    const spawn = jest.fn(() => {
      expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).expo.runtimeVersion)
        .toBe(guard.LEGACY_RUNTIME);
      return { status: 0 };
    });
    try {
      const result = await main({
        runtimeVersion: guard.LEGACY_RUNTIME,
        prepare: async ({ runtimeVersion }) => resolve({ runtimeVersion }),
        spawn,
        configPath,
      });
      expect(result).toBe(0);
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(fs.readFileSync(configPath, 'utf8')).toBe(original);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  test('dry run does not change the app runtime config', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'production-runtime-dry-'));
    const configPath = path.join(directory, 'app.json');
    fs.writeFileSync(configPath, `${JSON.stringify(app, null, 2)}\n`);
    const original = fs.readFileSync(configPath, 'utf8');
    try {
      const result = await main({
        prepare: async () => resolve(),
        spawn: jest.fn(),
        dryRun: true,
        configPath,
      });
      expect(result).toBe(0);
      expect(fs.readFileSync(configPath, 'utf8')).toBe(original);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  test('the existing release subprocess receives precisely the guarded env and mobile cwd', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'production-release-env-'));
    const configPath = path.join(directory, 'app.json');
    fs.writeFileSync(configPath, `${JSON.stringify(app, null, 2)}\n`);
    const result = resolve(); const spawn = jest.fn().mockReturnValue({ status: 0 });
    try {
      expect(await main({ prepare: async () => result, spawn, configPath })).toBe(0);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
    // Mock only: no release command is executed by this test.
    expect(spawn.mock.calls[0][2].env === result.env).toBe(true);
    expect(spawn.mock.calls[0][2].cwd).toBe(guard.MOBILE_ROOT);
  });
  test('actual Node export subprocess rejects late overrides and dotenv re-enabling', () => {
    withTemporaryOtaRuntime(path.join(guard.MOBILE_ROOT, 'app.json'), currentRuntime, () => {
      const env = resolve().env;
      const safe = spawnSync(process.execPath, ['-e', "process.stdout.write('safe')"], { env, encoding: 'utf8' });
      expect(safe.status).toBe(0);
      expect(safe.stdout).toBe('safe');
      for (const code of [
        "process.env.EXPO_PUBLIC_DOMAIN='dev.example.test'",
        "delete process.env.EXPO_PUBLIC_CLERK_PROXY_URL",
        "process.env.HOOPS_OTA_TARGET_RUNTIME='1.0.0-daily-20260966'",
        "require('node:child_process').spawnSync(process.execPath,['-e','0'],{env:{...process.env,EXPO_PUBLIC_DOMAIN:'wrong'}})",
        "require('node:child_process').spawnSync(process.execPath,['-e','0'],{env:{...process.env,NODE_OPTIONS:''}})",
      ]) {
        const failed = spawnSync(process.execPath, ['-e', code], { env, encoding: 'utf8' });
        expect(failed.status).not.toBe(0);
        expect(failed.stderr.includes(live)).toBe(false);
        expect(failed.stderr).toContain('Production guard stopped');
      }
      const invalid = spawnSync(process.execPath, ['-e', '0'], { env: { ...env, [KEY]: 'pk_test_fixture' }, encoding: 'utf8' });
      expect(invalid.status).not.toBe(0);
    });
  });
});
