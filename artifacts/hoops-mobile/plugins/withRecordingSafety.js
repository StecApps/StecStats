const { withAndroidManifest, withDangerousMod, withExpoPlist } = require('expo/config-plugins');
const fs = require('fs');
const path = require('path');

const backupRules = '<?xml version="1.0" encoding="utf-8"?>\n<full-backup-content><exclude domain="file" path="recordings/"/></full-backup-content>\n';
const extractionRules = '<?xml version="1.0" encoding="utf-8"?>\n<data-extraction-rules><cloud-backup><exclude domain="file" path="recordings/"/></cloud-backup><device-transfer><exclude domain="file" path="recordings/"/></device-transfer></data-extraction-rules>\n';

function withRecordingSafety(config) {
  const channel = 'production';
  config = withExpoPlist(config, (mod) => {
    Object.assign(mod.modResults, {
      EXUpdatesEnabled: true,
      EXUpdatesURL: config.updates.url,
      EXUpdatesRuntimeVersion: config.runtimeVersion,
      EXUpdatesCheckOnLaunch: 'ALWAYS',
      EXUpdatesLaunchWaitMs: 0,
      EXUpdatesRequestHeaders: { 'expo-channel-name': channel },
    });
    return mod;
  });
  config = withAndroidManifest(config, (mod) => {
    const application = mod.modResults.manifest.application[0];
    application.$['android:fullBackupContent'] = '@xml/recording_backup_rules';
    application.$['android:dataExtractionRules'] = '@xml/recording_extraction_rules';
    const entries = application['meta-data'] ??= [];
    const values = {
      'expo.modules.updates.ENABLED': 'true',
      'expo.modules.updates.EXPO_UPDATE_URL': config.updates.url,
      'expo.modules.updates.EXPO_RUNTIME_VERSION': config.runtimeVersion,
      'expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY': JSON.stringify({ 'expo-channel-name': channel }),
    };
    for (const [name, value] of Object.entries(values)) {
      const entry = entries.find((item) => item.$['android:name'] === name);
      if (entry) entry.$['android:value'] = value;
      else entries.push({ $: { 'android:name': name, 'android:value': value } });
    }
    return mod;
  });
  return withDangerousMod(config, ['android', async (mod) => {
    const directory = path.join(mod.modRequest.platformProjectRoot, 'app/src/main/res/xml');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'recording_backup_rules.xml'), backupRules);
    fs.writeFileSync(path.join(directory, 'recording_extraction_rules.xml'), extractionRules);
    return mod;
  }]);
}
module.exports = withRecordingSafety;
module.exports.backupRules = backupRules;
module.exports.extractionRules = extractionRules;
