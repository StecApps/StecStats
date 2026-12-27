/** Chrome's install prompt event; Safari never sends one. */
export interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const DISMISSED_KEY = "stec:install-dismissed-at";
const DISMISS_MS = 60 * 24 * 60 * 60 * 1000;

let promptEvent: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

/** Start listening before React mounts: Chrome sends the event only once. */
export function watchForInstallPrompt(target: Window = window) {
  target.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    promptEvent = event as InstallPromptEvent;
    notify();
  });
  target.addEventListener("appinstalled", () => {
    promptEvent = null;
    notify();
  });
}

export const installPrompt = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  getSnapshot: () => promptEvent,
  clear() { promptEvent = null; notify(); },
};

/** True when StecStats was opened from the home screen rather than a browser tab. */
export function isInstalledApp(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(display-mode: standalone)").matches === true
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** iPhone and iPad install only from Safari's own Share menu. iPadOS says "Macintosh". */
export function isIosSafari(ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints): boolean {
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
  return ios && /Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS|GSA|FBAN|FBAV|Instagram/.test(ua);
}

/** Safari 17 and later on a Mac installs from its File menu; it has no button for it. */
export function isMacSafari(ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints): boolean {
  if (!/Macintosh/.test(ua) || touchPoints > 1 || /Chrome|Chromium|CriOS|Edg|Firefox|OPR/.test(ua)) return false;
  return Number(/Version\/(\d+).*Safari\//.exec(ua)?.[1] ?? 0) >= 17;
}

export function isChromium(ua = navigator.userAgent): boolean {
  return /Chrome\/|Edg\//.test(ua);
}

/** A laptop or desktop, as opposed to a phone or tablet. */
export function isComputer(ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints): boolean {
  return /Macintosh|Windows NT|CrOS|X11/.test(ua) && !/Android|Mobile/.test(ua) && !(/Macintosh/.test(ua) && touchPoints > 1);
}

export function installDismissed(now = Date.now()): boolean {
  try {
    const at = Number(localStorage.getItem(DISMISSED_KEY) ?? 0);
    return at > 0 && now - at < DISMISS_MS;
  } catch {
    return false;
  }
}

export function dismissInstall(now = Date.now()) {
  try { localStorage.setItem(DISMISSED_KEY, String(now)); } catch { /* It may show again next visit. */ }
}

/**
 * Clerk leaves this cookie at 0 when signed out. It only decides what to draw
 * while sign-in is still loading; it never grants access to anything.
 */
export function hasSessionHint(cookie = typeof document === "undefined" ? "" : document.cookie): boolean {
  return /(?:^|;\s*)__client_uat(?:_[^=;]+)?=[1-9]\d*/.test(cookie);
}
