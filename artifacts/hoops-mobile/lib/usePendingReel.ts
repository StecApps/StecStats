import { useEffect, useState } from 'react';
import { loadPendingMasterUploads, type PendingUpload } from './pendingMasterUpload';

/** Local queue state is independent of the server's reel-generation status. */
export function usePendingReel(gameId: number): PendingUpload | null {
  const [pending, setPending] = useState<PendingUpload | null>(null);
  useEffect(() => {
    let active = true;
    const refresh = () => {
      void loadPendingMasterUploads().then((items) => {
        if (active) setPending(items.find((item) => item.gameId === gameId) ?? null);
      }).catch((error) => console.warn('[ReelStatus] Queue read failed:', error));
    };
    refresh();
    const timer = setInterval(refresh, 2000);
    return () => { active = false; clearInterval(timer); };
  }, [gameId]);
  return pending;
}
