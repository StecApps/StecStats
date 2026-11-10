import { Platform } from 'react-native';
import type { PendingUpload } from './pendingMasterUpload';
import { currentRecordingUri } from './recordingFileLocation';

type RecordingStorageModule = {
  getRecordingDirectoryAsync(): Promise<string>;
  setRecordingContextAsync(json: string): Promise<void>;
};
function nativeStorage(): RecordingStorageModule | null {
  const { requireOptionalNativeModule } = require('expo') as typeof import('expo');
  return requireOptionalNativeModule<RecordingStorageModule>('HoopsCamera');
}
function fileSystem(): typeof import('expo-file-system/legacy') {
  return require('expo-file-system/legacy');
}
type FallbackCapture = PendingUpload & { startedAt: number; endedAt?: number; filesBefore: string[] };
let contextWrites: Promise<void> = Promise.resolve();

async function writeAtomic(uri: string, value: unknown): Promise<void> {
  const fs = fileSystem();
  await fs.writeAsStringAsync(`${uri}.tmp`, JSON.stringify(value));
  // Android moveAsync replaces the old destination. Both paths are on the
  // same app filesystem; a crash retains either the old or the new context.
  await fs.moveAsync({ from: `${uri}.tmp`, to: uri });
}

export async function recordingDirectory(): Promise<string> {
  if (Platform.OS === 'ios') {
    const native = nativeStorage();
    if (!native?.getRecordingDirectoryAsync) {
      throw new Error('Safe recording storage requires the next native app build. No recording was deleted.');
    }
    return native.getRecordingDirectoryAsync();
  }
  const FileSystem = fileSystem();
  if (!FileSystem.documentDirectory) throw new Error('Durable app storage is unavailable.');
  const directory = `${FileSystem.documentDirectory}recordings/`;
  await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
  return directory;
}

export async function setNativeRecordingContext(pending: PendingUpload): Promise<void> {
  if (Platform.OS === 'ios') {
    const native = nativeStorage();
    if (!native?.setRecordingContextAsync) throw new Error('The safe-recording native module requires a new app build.');
    await native.setRecordingContextAsync(JSON.stringify(pending));
  } else if (Platform.OS === 'android') {
    // Expo Camera's completion callback is JS-owned. A pre-capture intent also
    // lets launch recovery find a finalized cache movie if JS died before that
    // callback could move it. Never rely on an in-memory URI alone.
    const next = contextWrites.then(async () => {
      const fs = fileSystem();
      const directory = await recordingDirectory();
      const uri = `${directory}${pending.clientId}.capture.json`;
      const previous = (await fs.getInfoAsync(uri)).exists
        ? JSON.parse(await fs.readAsStringAsync(uri)) as FallbackCapture
        : null;
      const cache = `${fs.cacheDirectory}Camera/`;
      const filesBefore = previous?.filesBefore ?? ((await fs.getInfoAsync(cache)).exists ? await fs.readDirectoryAsync(cache) : []);
      await writeAtomic(uri, {
        ...pending, startedAt: previous?.startedAt ?? Date.now(),
        filesBefore, ...(previous?.endedAt ? { endedAt: previous.endedAt } : {}),
      });
    });
    contextWrites = next.catch(() => {});
    await next;
  }
}

export async function finishFallbackRecording(pending: PendingUpload): Promise<void> {
  if (Platform.OS !== 'android') return;
  await contextWrites;
  const fs = fileSystem();
  const uri = `${await recordingDirectory()}${pending.clientId}.capture.json`;
  if (!(await fs.getInfoAsync(uri)).exists) return;
  const previous = JSON.parse(await fs.readAsStringAsync(uri)) as FallbackCapture;
  await writeAtomic(uri, { ...previous, ...pending, endedAt: Date.now() });
}

/** Sidecars survive a crash between moving a clip and updating AsyncStorage. */
export async function preserveFinishedClip(uri: string, pending: PendingUpload): Promise<string> {
  const FileSystem = fileSystem();
  const directory = await recordingDirectory();
  const filename = uri.split('/').pop();
  if (!filename || !/^[\w.-]+$/.test(filename)) throw new Error('Invalid recording filename.');
  const target = `${directory}${filename}`;
  const journal = `${target}.recovery.json`;
  // Write intent FIRST. Recovery can complete an interrupted move using source.
  if (!(await FileSystem.getInfoAsync(journal)).exists) {
    await FileSystem.writeAsStringAsync(`${journal}.tmp`, JSON.stringify({
      ...pending, uris: [target], sourceUri: uri,
    }));
    await FileSystem.moveAsync({ from: `${journal}.tmp`, to: journal });
  }
  const existing = await FileSystem.getInfoAsync(target);
  if (!existing.exists) await FileSystem.moveAsync({ from: uri, to: target });
  return target;
}

export async function readRecordingJournals(activeIds: ReadonlySet<string> = new Set()): Promise<PendingUpload[]> {
  const FileSystem = fileSystem();
  const directory = await recordingDirectory();
  if (Platform.OS === 'android') {
    const captures: FallbackCapture[] = [];
    for (const name of await FileSystem.readDirectoryAsync(directory)) {
      if (!name.endsWith('.capture.json')) continue;
      try {
        const capture = JSON.parse(await FileSystem.readAsStringAsync(`${directory}${name}`)) as FallbackCapture;
        captures.push(capture);
      } catch (error) { console.warn('[RecordingRecovery] Capture intent kept for inspection:', name, error); }
    }
    captures.sort((a, b) => b.startedAt - a.startedAt);
    const cache = `${FileSystem.cacheDirectory}Camera/`;
    if ((await FileSystem.getInfoAsync(cache)).exists) {
      for (const name of await FileSystem.readDirectoryAsync(cache)) {
        if (!/^[\w.-]+\.mp4$/i.test(name)) continue;
        const info = await FileSystem.getInfoAsync(`${cache}${name}`);
        if (!info.exists || info.isDirectory || !info.size) continue;
        const modified = (info.modificationTime ?? 0) * 1000;
        const capture = captures.find((item) =>
          !item.filesBefore.includes(name) && modified >= item.startedAt - 2000 &&
          (!item.endedAt || modified <= item.endedAt + 2000));
        if (capture && !activeIds.has(capture.clientId)) await preserveFinishedClip(`${cache}${name}`, capture);
      }
    }
  }
  const names = (await FileSystem.readDirectoryAsync(directory))
    .filter((name) => name.endsWith('.recovery.json')).sort();
  const records: PendingUpload[] = [];
  for (const name of names) {
    try {
      const record = JSON.parse(await FileSystem.readAsStringAsync(`${directory}${name}`)) as PendingUpload & { sourceUri?: string };
      const savedTarget = record.uris?.[0];
      const target = savedTarget && (currentRecordingUri(savedTarget, directory) ?? savedTarget);
      if (!record.clientId || !target || !target.startsWith(directory)) throw new Error('Invalid saved recording recovery record.');
      record.uris = [target];
      if (!(await FileSystem.getInfoAsync(target)).exists) {
        if (record.sourceUri && (await FileSystem.getInfoAsync(record.sourceUri)).exists) {
          await FileSystem.moveAsync({ from: record.sourceUri, to: target });
        } else {
          // May be a crash during acknowledged-attachment cleanup. Preserve the
          // journal for inspection, but do not resurrect a deleted local file.
          console.warn('[RecordingRecovery] Local clip unavailable:', name);
          continue;
        }
      }
      records.push(record);
    } catch (error) {
      console.warn('[RecordingRecovery] Could not read one clip; keeping it:', name, error);
    }
  }
  return records.sort((a, b) => Date.parse(a.savedAt) - Date.parse(b.savedAt));
}

/** Called only after an acknowledged server attachment and accepted reel jobs. */
export async function deleteAttachedRecordings(pending: PendingUpload): Promise<void> {
  const FileSystem = fileSystem();
  const directory = await recordingDirectory();
  for (const uri of pending.uris) {
    const currentUri = currentRecordingUri(uri, directory) ?? uri;
    // Never delete library selections, server media, or files outside our folder.
    if (!currentUri.startsWith(directory)) continue;
    await FileSystem.deleteAsync(currentUri, { idempotent: true });
    await FileSystem.deleteAsync(`${currentUri}.recovery.json`, { idempotent: true });
  }
  await FileSystem.deleteAsync(`${directory}${pending.clientId}.capture.json`, { idempotent: true });
}
