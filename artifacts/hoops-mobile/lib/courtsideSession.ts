/**
 * One orientation for the whole game, not one per interruption/camera segment.
 * Native dependencies are lazy so cold-open/auth never initialize camera APIs.
 */
export type RecordingOrientation = 'portrait' | 'portraitUpsideDown' | 'landscapeLeft' | 'landscapeRight';

type SessionDependencies = {
  getOrientation(): Promise<number>;
  lock(orientation: RecordingOrientation): Promise<void>;
  unlock(tablet: boolean): Promise<void>;
  nativeOrientation(orientation: RecordingOrientation | null): Promise<void>;
  awake(active: boolean): Promise<void>;
};

export function resolveRecordingOrientation(value: number, tablet: boolean, landscape: boolean): RecordingOrientation {
  if (value === 3) return 'landscapeLeft';
  if (value === 4) return 'landscapeRight';
  if (tablet || landscape && value === 0) return 'landscapeLeft';
  // Portrait-down is unsupported by many iPhones. Rotate the interface upright.
  return 'portrait';
}

export function createCourtsideSession(deps: SessionDependencies) {
  let orientation: RecordingOrientation | null = null;
  let preparing: Promise<RecordingOrientation | null> | null = null;
  let disposed = false;
  let tablet = false;
  let waking: Promise<void> | null = null;
  let releasePromise: Promise<void> | null = null;
  let awakeActive = false;
  let awakeDeactivated = false;
  const deactivateAwake = async () => {
    if (awakeDeactivated) return;
    awakeDeactivated = true;
    awakeActive = false;
    await deps.awake(false);
  };
  return {
    close() { disposed = true; },
    async prepare(isTablet: boolean, landscape: boolean, confirmPortrait?: () => Promise<boolean>) {
      if (disposed) throw new Error('This game screen has closed.');
      if (orientation) return orientation;
      if (preparing) return preparing;
      tablet = isTablet;
      preparing = (async () => {
        const next = resolveRecordingOrientation(await deps.getOrientation(), isTablet, landscape);
        if (!isTablet && next === 'portrait' && confirmPortrait && !(await confirmPortrait())) return null;
        if (disposed) throw new Error('This game screen has closed.');
        await deps.lock(next);
        if (disposed) {
          throw new Error('This game screen has closed.');
        }
        try {
          await deps.nativeOrientation(next);
          if (disposed) throw new Error('This game screen has closed.');
          orientation = next;
          return next;
        } catch (error) {
          // release() owns native cleanup once it has started; otherwise a
          // failed preparation must restore the screen lock itself.
          if (!releasePromise) await deps.unlock(tablet);
          throw error;
        }
      })().finally(() => { preparing = null; });
      return preparing;
    },
    async wake() {
      if (disposed) return;
      if (awakeActive) return;
      if (!waking) {
        const activation = deps.awake(true).then(() => {
          awakeActive = true;
          // A release started while activation was in flight will deactivate
          // after awaiting this promise. Avoid a second native stop here.
          if (disposed && !releasePromise && awakeActive) {
            return deactivateAwake();
          }
        });
        waking = activation.finally(() => { waking = null; });
      }
      await waking;
    },
    async release(isTablet = tablet) {
      if (releasePromise) return releasePromise;
      disposed = true;
      releasePromise = (async () => {
        // Wait for pending native operations before resetting orientation and
        // wake state. Repeated release/exit signals share this same cleanup.
        await preparing?.catch(() => undefined);
        await waking?.catch(() => undefined);
        orientation = null;
        try { await deps.nativeOrientation(null); }
        finally {
          try { await deps.unlock(isTablet); }
          finally {
            await deactivateAwake();
          }
        }
      })();
      return releasePromise;
    },
  };
}

export function nativeCourtsideDependencies(customCamera: boolean): SessionDependencies {
  const { Platform } = require('react-native') as typeof import('react-native');
  const screen = () => require('expo-screen-orientation') as typeof import('expo-screen-orientation');
  return {
    async getOrientation() {
      if (Platform.OS === 'web') return 0;
      if (customCamera) {
        const { requireOptionalNativeModule } = require('expo') as typeof import('expo');
        const camera = requireOptionalNativeModule<{ getDeviceOrientationAsync?: () => Promise<number> }>('HoopsCamera');
        if (camera?.getDeviceOrientationAsync) return camera.getDeviceOrientationAsync();
      }
      return screen().getOrientationAsync();
    },
    async lock(orientation) {
      if (Platform.OS === 'web') return;
      const api = screen();
      const policies = {
        portrait: api.OrientationLock.PORTRAIT_UP,
        portraitUpsideDown: api.OrientationLock.PORTRAIT_DOWN,
        landscapeLeft: api.OrientationLock.LANDSCAPE_LEFT,
        landscapeRight: api.OrientationLock.LANDSCAPE_RIGHT,
      };
      await api.lockAsync(policies[orientation]);
    },
    async unlock(tablet) {
      if (Platform.OS === 'web') return;
      const api = screen();
      if (tablet) await api.lockAsync(api.OrientationLock.LANDSCAPE);
      else await api.unlockAsync();
    },
    async nativeOrientation(orientation) {
      if (!customCamera) return;
      const { requireOptionalNativeModule } = require('expo') as typeof import('expo');
      const camera = requireOptionalNativeModule<{ setRecordingOrientationAsync?: (value: string | null) => Promise<void> }>('HoopsCamera');
      if (!camera?.setRecordingOrientationAsync) {
        // Cleanup on an older binary is safe; starting capture isn't.
        if (orientation === null) return;
        throw new Error('Safe recording orientation needs the next native app build.');
      }
      await camera.setRecordingOrientationAsync(orientation);
    },
    async awake(active) {
      const api = require('expo-keep-awake') as typeof import('expo-keep-awake');
      if (active) await api.activateKeepAwakeAsync('stecstats-courtside');
      else await api.deactivateKeepAwake('stecstats-courtside');
    },
  };
}
