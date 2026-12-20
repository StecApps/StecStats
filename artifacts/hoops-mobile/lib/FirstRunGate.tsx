import { useEffect, useRef } from 'react';
import { useAuth } from '@clerk/expo';
import { useRouter, useSegments } from 'expo-router';
import { useListPlayers } from '@workspace/api-client-react';
import { hasSeenFirstRun, shouldAutoOpenFirstRun } from '@/lib/firstRun';

/**
 * Opens the setup guide once for a brand-new account (signed in, on the main
 * tabs, no players yet). Render only while signed in.
 */
export function FirstRunGate() {
  const { userId } = useAuth();
  const segments = useSegments();
  const router = useRouter();
  const { data: players, isSuccess } = useListPlayers();
  const openedRef = useRef<string | null>(null);

  const onTabs = segments[0] === '(tabs)';
  const playerCount = players?.length ?? 0;

  useEffect(() => {
    if (!userId || openedRef.current === userId) return;
    if (!isSuccess || !onTabs || playerCount > 0) return;
    let cancelled = false;
    void hasSeenFirstRun(userId).then((seen) => {
      if (cancelled || openedRef.current === userId) return;
      if (shouldAutoOpenFirstRun({ playersLoaded: isSuccess, playerCount, seen, onTabs })) {
        openedRef.current = userId;
        router.push('/welcome' as any);
      }
    });
    return () => { cancelled = true; };
  }, [userId, isSuccess, onTabs, playerCount, router]);

  return null;
}
