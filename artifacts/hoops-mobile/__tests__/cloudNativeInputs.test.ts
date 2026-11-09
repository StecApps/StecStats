import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const { verifyCloudNativeInputs } = require('../scripts/verify-cloud-native-inputs.cjs');
const root = path.join(__dirname, '..');

describe('next native build inputs', () => {
  it('uses the new build number and isolated runtime with all native modules available', () => {
    expect(verifyCloudNativeInputs(root)).toEqual({
      buildNumber: '20260961', runtimeVersion: '1.0.0-daily-20260961',
    });
  });
  it('runs its input safeguard before cloud dependencies/native generation', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    expect(pkg.scripts['eas-build-pre-install']).toBe('node scripts/verify-cloud-native-inputs.cjs');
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
