import { useState, useSyncExternalStore } from "react";
import { trackEvent } from "@/lib/analytics";
import { installPrompt, isChromium, isComputer, isInstalledApp, isIosSafari, isMacSafari } from "@/lib/installedApp";

/**
 * How this browser can install StecStats: "button" where Chrome or Edge lets
 * the page ask, "ios" or "mac-safari" where only the browser's own menu can,
 * "menu" on a computer where Chrome or Edge has not offered it (often because
 * it is installed already), and null inside the installed app or elsewhere.
 */
export function useInstall() {
  const prompt = useSyncExternalStore(installPrompt.subscribe, installPrompt.getSnapshot, () => null);
  const [{ installed, ios, macSafari, computer, chromium }] = useState(() => ({
    installed: isInstalledApp(), ios: isIosSafari(), macSafari: isMacSafari(), computer: isComputer(), chromium: isChromium(),
  }));
  const way = installed ? null : prompt ? "button" as const : ios ? "ios" as const : macSafari ? "mac-safari" as const
    : computer && chromium ? "menu" as const : null;

  const install = async (): Promise<boolean> => {
    if (!prompt) return false;
    await prompt.prompt();
    const { outcome } = await prompt.userChoice;
    installPrompt.clear();
    trackEvent("install_prompt_answered", { outcome, device: computer ? "computer" : "phone" });
    return outcome === "accepted";
  };

  return { way, computer, install };
}
