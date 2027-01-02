import { useState, useSyncExternalStore } from "react";
import { trackEvent } from "@/lib/analytics";
import { installPrompt, isChromium, isComputer, isInstalledApp, isMacSafari, phoneInstallWay } from "@/lib/installedApp";

/**
 * How this browser can install StecStats: "button" where Chrome or Edge lets
 * the page ask, "mac-safari" or one of the phone ways where only the browser's
 * own menu can, "menu" on a computer where Chrome or Edge has not offered it
 * (often because it is installed already), and null inside the installed app
 * or elsewhere.
 */
export function useInstall() {
  const prompt = useSyncExternalStore(installPrompt.subscribe, installPrompt.getSnapshot, () => null);
  const justInstalled = useSyncExternalStore(installPrompt.subscribe, installPrompt.wasInstalled, () => false);
  const [{ installed, phone, macSafari, computer, chromium }] = useState(() => ({
    installed: isInstalledApp(), phone: phoneInstallWay(), macSafari: isMacSafari(), computer: isComputer() && phoneInstallWay() === null, chromium: isChromium(),
  }));
  const way = installed || justInstalled ? null : prompt ? "button" as const : phone ?? (macSafari ? "mac-safari" as const
    : computer && chromium ? "menu" as const : null);

  const install = async (): Promise<boolean> => {
    if (!prompt) return false;
    await prompt.prompt();
    const { outcome } = await prompt.userChoice;
    installPrompt.answered(outcome === "accepted");
    trackEvent("install_prompt_answered", { outcome, device: computer ? "computer" : "phone" });
    return outcome === "accepted";
  };

  return { way, computer, install };
}

export type InstallWay = NonNullable<ReturnType<typeof useInstall>["way"]>;
