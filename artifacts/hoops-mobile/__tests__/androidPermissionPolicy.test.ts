import fs from 'node:fs';
import path from 'node:path';
import { playerPhotoPickerNeedsLibraryPermission } from '@/lib/playerPhotoPickerPermissions';

const root = path.join(__dirname, '..');
const appConfig = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8')).expo;
const permissionCleanup = require('../plugins/withAndroidPermissionCleanup');

describe('Android permission policy', () => {
  it('blocks broad media reads and camera/microphone foreground-service permissions', () => {
    expect(appConfig.android.blockedPermissions).toEqual(expect.arrayContaining([
      'android.permission.READ_MEDIA_IMAGES',
      'android.permission.READ_MEDIA_VIDEO',
      'android.permission.READ_MEDIA_VISUAL_USER_SELECTED',
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.FOREGROUND_SERVICE_CAMERA',
      'android.permission.FOREGROUND_SERVICE_MICROPHONE',
    ]));
    expect(appConfig.android.versionCode).toBe(20260967);
    const mediaLibrary = appConfig.plugins.find(
      (plugin: unknown) => Array.isArray(plugin) && plugin[0] === 'expo-media-library',
    );
    expect(mediaLibrary[1].granularPermissions).toEqual([]);
  });

  it('removes only Daily’s ongoing foreground service from Android', () => {
    const manifest = {
      manifest: {
        application: [{
          service: [
            { $: { 'android:name': 'com.daily.reactlibrary.DailyOngoingMeetingForegroundService' } },
            { $: { 'android:name': 'com.example.OtherService' } },
          ],
        }],
      },
    };

    expect(permissionCleanup.removeDailyForegroundService(manifest).manifest.application[0].service)
      .toEqual([{ $: { 'android:name': 'com.example.OtherService' } }]);
  });

  it('uses the Android system photo picker without a library permission request, while retaining iOS permission flow', () => {
    expect(playerPhotoPickerNeedsLibraryPermission('android')).toBe(false);
    expect(playerPhotoPickerNeedsLibraryPermission('ios')).toBe(true);
  });
});
