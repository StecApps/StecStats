import {
  isHoopsCameraDailyLocalRecordingAvailable,
  startHoopsCameraDailyLocalCopyRecordingAsync,
  stopHoopsCameraDailyLocalCopyRecordingAsync,
  type HoopsCameraRecording,
} from '@/modules/hoops-camera/src';

/**
 * Release guard contract marker. Keep all Daily-specific native recorder
 * access behind this capability check so an OTA to old store binaries stays
 * on Daily's cloud-only recording path.
 */
export const LIVE_LOCAL_COPY_OTA_FALLBACK = 'daily-cloud-fallback-v1';

export type DailyLocalCopyStart =
  | { supported: false; reason: 'native-capability-missing' }
  | { supported: true; completion: Promise<HoopsCameraRecording> };

export function isDailyLocalCopySupported(): boolean {
  try {
    return isHoopsCameraDailyLocalRecordingAvailable();
  } catch {
    // Native module lookup must never prevent scorekeeping or Live startup.
    return false;
  }
}

export function beginLiveLocalCopyIfAvailable(muted: boolean): DailyLocalCopyStart {
  if (!isDailyLocalCopySupported()) {
    return { supported: false, reason: 'native-capability-missing' };
  }

  // Native start resolves only after the local movie is finalized. The caller
  // owns that completion promise alongside its normal recovery journal.
  return {
    supported: true,
    completion: startHoopsCameraDailyLocalCopyRecordingAsync(muted),
  };
}

export async function endLiveLocalCopyIfAvailable(): Promise<HoopsCameraRecording> {
  if (!isDailyLocalCopySupported()) {
    throw new Error('Daily local recording is unavailable in this native build.');
  }
  return stopHoopsCameraDailyLocalCopyRecordingAsync();
}
