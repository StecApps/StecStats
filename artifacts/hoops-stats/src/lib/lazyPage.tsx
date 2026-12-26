import { lazy, Suspense, type ComponentType, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { backgroundUpload } from "@/lib/backgroundUpload";

const RELOAD_KEY = "stec:page-reload-at";
const RELOAD_WINDOW_MS = 60_000;

/** A page's code could not be downloaded. Retrying needs a fresh page load. */
export class PageLoadError extends Error {
  constructor(cause: unknown) {
    super("This page didn't finish downloading. Check your connection and try again.");
    this.name = "PageLoadError";
    this.cause = cause;
  }
}

/** Never reload over a game video that is still on its way to the server. */
export function hasActiveUpload(): boolean {
  const upload = backgroundUpload.getSnapshot();
  return !!upload && ["waiting", "uploading", "retrying", "attaching"].includes(upload.status);
}

function mayReload(now: number): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  if (hasActiveUpload()) return false;
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
    if (now - last < RELOAD_WINDOW_MS) return false;
    sessionStorage.setItem(RELOAD_KEY, String(now));
    return true;
  } catch {
    // Without storage a reload could loop, so leave it to the person.
    return false;
  }
}

/**
 * Load one page's code. After a publish, a tab that was already open asks for
 * files that no longer exist: retry once for a weak signal, then reload once to
 * pick up the new version, and otherwise show the "Try again" screen.
 */
export async function loadPage<T>(
  load: () => Promise<T>,
  reload: () => void = () => window.location.reload(),
  retryDelayMs = 800,
): Promise<T> {
  try {
    return await load();
  } catch {
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    try {
      return await load();
    } catch (error) {
      if (mayReload(Date.now())) {
        reload();
        return new Promise<T>(() => {});
      }
      throw new PageLoadError(error);
    }
  }
}

export function lazyPage<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  return lazy(() => loadPage(load));
}

export function PageSpinner() {
  return (
    <div className="flex flex-1 items-center justify-center py-20" role="status" aria-label="Loading">
      <Loader2 className="h-8 w-8 animate-spin text-primary" />
    </div>
  );
}

export function PageFallback({ children, fallback = <PageSpinner /> }: { children: ReactNode; fallback?: ReactNode }) {
  return <Suspense fallback={fallback}>{children}</Suspense>;
}
