import { useState, useSyncExternalStore } from "react";
import { trackEvent } from "@/lib/analytics";
import { installPrompt, isComputer, isInstalledApp, isIosSafari, isMacSafari } from "@/lib/installedApp";

/**
 * How this browser can install StecStats: "button" where Chrome or Edge lets
 * the page ask, "ios" or "mac-safari" where only the browser's own menu can,
 * and null where it is installed already or cannot be.
 */
export function useInstall() {
  const prompt = useSyncExternalStore(installPrompt.subscribe, installPrompt.getSnapshot, () => null);
  const [{ installed, ios, macSafari, computer }] = useState(() => ({
    installed: isInstalledApp(), ios: isIosSafari(), macSafari: isMacSafari(), computer: isComputer(),
  }));
  const way = installed ? null : prompt ? "button" as const : ios ? "ios" as const : macSafari ? "mac-safari" as const : null;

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
