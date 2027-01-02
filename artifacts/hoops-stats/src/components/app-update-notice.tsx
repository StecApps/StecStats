import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLocation } from "wouter";
import { RefreshCw } from "lucide-react";
import { isUpdateAvailable, UPDATE_CHECK_MS } from "@/lib/appUpdate";
import { backgroundUpload } from "@/lib/backgroundUpload";
import { hasActiveUpload } from "@/lib/lazyPage";

/**
 * A browser can open its own saved copy of an older page, and the home-screen
 * app can stay open for days. Offer the new version when the page opens or they
 * come back to it, but never during a game, a film session or a video upload.
 */
export default function AppUpdateNotice() {
  const [location] = useLocation();
  const [ready, setReady] = useState(false);
  const lastCheck = useRef(0);
  useSyncExternalStore(backgroundUpload.subscribe, backgroundUpload.getSnapshot);

  useEffect(() => {
    if (ready) return;
    const check = async () => {
      if (document.visibilityState !== "visible" || Date.now() - lastCheck.current < UPDATE_CHECK_MS) return;
      lastCheck.current = Date.now();
      if (await isUpdateAvailable()) setReady(true);
    };
    const onReturn = () => { void check(); };
    onReturn();
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [ready]);

  const busy = location.startsWith("/record") || location.startsWith("/tag-film") || hasActiveUpload();
  if (!ready || busy) return null;

  return (
    <div role="status" className="fixed inset-x-4 bottom-20 z-50 mx-auto flex max-w-sm items-center gap-3 rounded-xl border border-primary/40 bg-card p-3 shadow-2xl md:bottom-6">
      <RefreshCw className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
      <p className="flex-1 text-sm font-medium text-foreground">A new version of StecStats is ready.</p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="min-h-11 rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground"
      >
        Update
      </button>
    </div>
  );
}
