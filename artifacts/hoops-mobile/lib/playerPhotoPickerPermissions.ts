import type { Platform } from 'react-native';

export function playerPhotoPickerNeedsLibraryPermission(
  platform: typeof Platform.OS,
): boolean {
  return platform !== 'android';
}
