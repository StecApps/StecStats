/** Chrome's install prompt event; Safari never sends one. */
export interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const DISMISSED_KEY = "stec:install-dismissed-at";
const DISMISS_MS = 60 * 24 * 60 * 60 * 1000;

let promptEvent: InstallPromptEvent | null = null;
let justInstalled = false;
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
    justInstalled = true;
    notify();
  });
}

export const installPrompt = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  getSnapshot: () => promptEvent,
  /** True once it is added from this page, so the page stops offering it. */
  wasInstalled: () => justInstalled,
  answered(accepted: boolean) { promptEvent = null; justInstalled ||= accepted; notify(); },
};

/** True when StecStats was opened from the home screen rather than a browser tab. */
export function isInstalledApp(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(display-mode: standalone)").matches === true
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export type PhoneInstallWay = "ios" | "ios-chrome" | "ios-menu" | "android-chrome" | "android-menu" | "other-app";

/**
 * Which browser menu adds StecStats to this phone or tablet's home screen.
 * "other-app" is a page opened inside an app such as Google, Facebook or
 * Instagram, which has no such menu. Null on a computer. An iPad, or an iPhone
 * asking for the desktop site, says "Macintosh".
 */
export function phoneInstallWay(ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints): PhoneInstallWay | null {
  const ios = /iPhone|iPad|iPod|CriOS|FxiOS|EdgiOS/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
  if (!ios && !/Android/.test(ua)) return null;
  if (/GSA\/|FBAN|FBAV|FB_IAB|Instagram|Snapchat|musical_ly|BytedanceWebview|; wv\)/.test(ua)) return "other-app";
  if (ios) {
    if (/CriOS\//.test(ua)) return "ios-chrome";
    if (/FxiOS\/|EdgiOS\/|OPT\//.test(ua)) return "ios-menu";
    return /Safari\//.test(ua) ? "ios" : "other-app";
  }
  return /Chrome\//.test(ua) && !/SamsungBrowser|EdgA|OPR\//.test(ua) ? "android-chrome" : "android-menu";
}

/** Safari 26 moved Share into a menu beside the address, and 27 redrew that menu's button. */
export function safariVersion(ua = navigator.userAgent): number {
  return Number(/Version\/(\d+)/.exec(ua)?.[1] ?? 0);
}

/** Safari 17 and later on a Mac installs from its File menu; it has no button for it. */
export function isMacSafari(ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints): boolean {
  if (!/Macintosh/.test(ua) || touchPoints > 1 || /Chrome|Chromium|CriOS|Edg|Firefox|OPR/.test(ua)) return false;
  return /Safari\//.test(ua) && safariVersion(ua) >= 17;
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
