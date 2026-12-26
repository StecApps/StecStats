/** What the background upload is doing right now, for the note on Games. */
export interface MasterUploadProgress { clientId: string; opponent: string; percent: number }

let current: MasterUploadProgress | null = null;
const listeners = new Set<() => void>();

export const masterUploadProgress = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  getSnapshot: () => current,
  set(next: MasterUploadProgress | null) {
    if (current?.clientId === next?.clientId && current?.percent === next?.percent) return;
    current = next;
    listeners.forEach((listener) => listener());
  },
};
