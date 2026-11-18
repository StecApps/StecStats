/**
 * EAS runs this before dependency installation/native generation. Fail closed
 * if a publishing uploader includes stale native projects despite .easignore.
 * This script never deletes projects or starts a build.
 */
const fs = require('node:fs');
const path = require('node:path');

function verifyCloudNativeInputs(root, { cloud = false } = {}) {
  const read = name => fs.readFileSync(path.join(root, name), 'utf8');
  const app = JSON.parse(read('app.json')).expo;
  const pkg = JSON.parse(read('package.json'));
  const eas = JSON.parse(read('eas.json'));
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const build = app.ios.buildNumber;
  assert(/^\d{8}$/.test(build), 'Use the explicit eight-digit iOS build sequence.');
  assert(app.runtimeVersion === `1.0.0-daily-${build}`, 'Build number and native runtime must match.');
  assert(Number.isInteger(app.android.versionCode) &&
    app.android.versionCode >= 10000000 && app.android.versionCode <= 99999999,
  'Android versionCode must be an explicit eight-digit build number.');
  assert(app.updates.enabled && app.updates.checkAutomatically === 'ON_LOAD', 'Updates must be enabled at launch.');
  assert(eas.build.production.channel === 'production', 'Production update channel is required.');
  assert(eas.cli.appVersionSource === 'local' && eas.build.production.autoIncrement === false,
    'Preserve explicit local build numbering.');
  assert(app.plugins.includes('./plugins/withRecordingSafety'), 'Recording-safety plugin is required.');
  assert(app.plugins.includes('expo-screen-orientation'), 'Screen-orientation plugin is required.');
  const buildProperties = app.plugins.find(
    plugin => Array.isArray(plugin) && plugin[0] === 'expo-build-properties',
  );
  assert(pkg.devDependencies['expo-build-properties'] || pkg.dependencies['expo-build-properties'],
    'expo-build-properties must be installed for the configured SDK.');
  assert(buildProperties?.[1]?.ios?.buildReactNativeFromSource === true,
    'iOS must build React Native from source so the registered native patch is compiled.');
  assert(pkg.dependencies['expo-keep-awake'] && pkg.dependencies['expo-screen-orientation'],
    'Courtside native dependencies are missing.');
  assert(pkg.expo.autolinking.nativeModulesDir === './modules', 'Local module autolinking must be enabled.');
  const module = JSON.parse(read('modules/hoops-camera/expo-module.config.json'));
  assert(module.apple.modules.includes('HoopsCameraModule'), 'HoopsCamera module registration is missing.');
  assert(read('modules/hoops-camera/ios/HoopsCamera.podspec').includes('source_files'), 'HoopsCamera podspec is missing.');
  assert(read('modules/hoops-camera/ios/HoopsCameraModule.swift').includes('setRecordingOrientationAsync'),
    'New HoopsCamera orientation bridge is missing.');
  const ignore = read('.easignore').split(/\r?\n/).map(line => line.trim());
  // The uploader checks directories without a trailing slash. Anchored,
  // slashless patterns exclude the directory itself, not only its contents.
  assert(ignore.includes('/ios') && ignore.includes('/android'),
    'Generated projects must be excluded with /ios and /android (no trailing slash).');
  assert(!ignore.some(line => ['ios', 'ios/', 'android', 'android/'].includes(line)),
    'Do not exclude nested native module sources.');
  if (cloud) {
    for (const platform of ['ios', 'android']) {
      assert(!fs.existsSync(path.join(root, platform)),
        `Stale ${platform}/ was uploaded. Exclude generated projects before retrying; cloud prebuild must generate them from app.json.`);
    }
  }
  return {
    buildNumber: build,
    runtimeVersion: app.runtimeVersion,
    androidVersionCode: app.android.versionCode,
  };
}

module.exports = { verifyCloudNativeInputs };
if (require.main === module) {
  const result = verifyCloudNativeInputs(path.resolve(__dirname, '..'), {
    cloud: process.env.EAS_BUILD === 'true' || Boolean(process.env.EAS_BUILD_PLATFORM),
  });
  console.log('Native build inputs verified:', result);
}
