import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const { verifyCloudNativeInputs } = require('../scripts/verify-cloud-native-inputs.cjs');
const root = path.join(__dirname, '..');

describe('next native build inputs', () => {
  it('uses the new build number and isolated runtime with all native modules available', () => {
    expect(verifyCloudNativeInputs(root)).toEqual({
      buildNumber: '20260967',
      runtimeVersion: '1.0.0-daily-20260967',
      androidVersionCode: 20260967,
    });
  });
  it('runs its input safeguard before cloud dependencies/native generation', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    expect(pkg.scripts['eas-build-pre-install']).toBe('node scripts/verify-cloud-native-inputs.cjs');
  });
  it('uses slashless directory rules in both upload roots', () => {
    const appRules = fs.readFileSync(path.join(root, '.easignore'), 'utf8').split(/\r?\n/);
    const repoRules = fs.readFileSync(path.join(root, '../../.easignore'), 'utf8').split(/\r?\n/);
    expect(appRules).toEqual(expect.arrayContaining(['/ios', '/android']));
    expect(appRules).not.toContain('/ios/');
    expect(appRules).not.toContain('/android/');
    expect(repoRules).toEqual(expect.arrayContaining([
      'artifacts/hoops-mobile/ios', 'artifacts/hoops-mobile/android',
    ]));
    expect(repoRules).not.toContain('artifacts/hoops-mobile/ios/');
    expect(repoRules).not.toContain('artifacts/hoops-mobile/android/');
  });
  it('excludes generated directory paths but retains the nested camera module under Git-ignore semantics', () => {
    // A separate temporary repository avoids the working tree's existing
    // .gitignore and never moves or modifies either local native project.
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'stec-ignore-filter-'));
    try {
      const init = spawnSync('git', ['init', '--quiet', temp], { encoding: 'utf8' });
      expect(init.status).toBe(0);
      for (const [ignoreFile, prefix] of [
        [path.join(root, '.easignore'), ''],
        [path.join(root, '../../.easignore'), 'artifacts/hoops-mobile/'],
      ]) {
        fs.copyFileSync(ignoreFile, path.join(temp, '.gitignore'));
        const ignored = (relative: string) => {
          const result = spawnSync('git', [
            '-c', 'core.excludesFile=/dev/null', 'check-ignore', '--no-index', '--quiet', relative,
          ], { cwd: temp, encoding: 'utf8' });
          if (result.status !== 0 && result.status !== 1) throw new Error(result.stderr);
          return result.status === 0;
        };
        for (const platform of ['ios', 'android']) {
          expect(ignored(`${prefix}${platform}`)).toBe(true);
          expect(ignored(`${prefix}${platform}/generated-file`)).toBe(true);
        }
        expect(ignored(`${prefix}modules/hoops-camera/ios`)).toBe(false);
        expect(ignored(`${prefix}modules/hoops-camera/ios/HoopsCameraModule.swift`)).toBe(false);
        expect(ignored(`${prefix}modules/hoops-camera/ios/HoopsCamera.podspec`)).toBe(false);
      }
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
  it.each(['ios', 'ios/', 'android', 'android/'])('rejects the nested-source exclusion %s', rule => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'stec-broad-ignore-'));
    try {
      for (const name of ['app.json', 'package.json', 'eas.json', '.easignore', 'modules']) {
        fs.cpSync(path.join(root, name), path.join(temp, name), { recursive: true });
      }
      fs.appendFileSync(path.join(temp, '.easignore'), `\n${rule}\n`);
      expect(() => verifyCloudNativeInputs(temp)).toThrow('Do not exclude nested native module sources.');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
  it.each(['ios', 'android'])('rejects the old anchored trailing-slash rule for %s', platform => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'stec-old-ignore-'));
    try {
      for (const name of ['app.json', 'package.json', 'eas.json', '.easignore', 'modules']) {
        fs.cpSync(path.join(root, name), path.join(temp, name), { recursive: true });
      }
      const file = path.join(temp, '.easignore');
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(`/${platform}\n`, `/${platform}/\n`));
      expect(() => verifyCloudNativeInputs(temp)).toThrow('no trailing slash');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
  it('accepts clean cloud inputs and rejects uploaded stale native projects', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'stec-cloud-inputs-'));
    try {
      for (const name of ['app.json', 'package.json', 'eas.json', '.easignore', 'modules']) {
        fs.cpSync(path.join(root, name), path.join(temp, name), { recursive: true });
      }
      expect(() => verifyCloudNativeInputs(temp, { cloud: true })).not.toThrow();
      fs.mkdirSync(path.join(temp, 'ios'));
      expect(() => verifyCloudNativeInputs(temp, { cloud: true })).toThrow('Stale ios/');
      fs.rmSync(path.join(temp, 'ios'), { recursive: true });
      fs.mkdirSync(path.join(temp, 'android'));
      expect(() => verifyCloudNativeInputs(temp, { cloud: true })).toThrow('Stale android/');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
});
