/**
 * iOS may change the app container UUID when installing a TestFlight update.
 * Persisted absolute paths must not be mistaken for lost recordings. Rebase
 * only our own recording filenames, never arbitrary library/cache selections.
 */
export function currentRecordingUri(uri: string, directory: string): string | null {
  let pathname: string;
  try { pathname = decodeURIComponent(new URL(uri).pathname); } catch { return null; }
  const match = pathname.match(/\/(?:Library\/Application Support\/HoopsRecordings|Documents\/recordings)\/([\w.-]+)$/);
  if (!uri.startsWith('file:') || !match) return null;
  return `${directory}${match[1]}`;
}
