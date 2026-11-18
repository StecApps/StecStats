const DAILY_ONGOING_MEETING_SERVICE =
  'com.daily.reactlibrary.DailyOngoingMeetingForegroundService';

function removeDailyForegroundService(manifest) {
  const application = manifest.manifest.application?.[0];
  if (!application?.service) return manifest;

  application.service = application.service.filter(
    (service) => service.$?.['android:name'] !== DAILY_ONGOING_MEETING_SERVICE,
  );
  if (application.service.length === 0) delete application.service;
  return manifest;
}

function withAndroidPermissionCleanup(config) {
  const { withAndroidManifest } = require('expo/config-plugins');
  return withAndroidManifest(config, (mod) => {
    mod.modResults = removeDailyForegroundService(mod.modResults);
    return mod;
  });
}

module.exports = withAndroidPermissionCleanup;
module.exports.removeDailyForegroundService = removeDailyForegroundService;
