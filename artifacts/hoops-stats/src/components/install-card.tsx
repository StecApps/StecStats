import { useState, useSyncExternalStore } from "react";
import { Share, Smartphone, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { trackEvent } from "@/lib/analytics";
import { dismissInstall, installDismissed, installPrompt, isInstalledApp, isIosSafari } from "@/lib/installedApp";

/** Offers the home-screen version once there is a player to come back for. */
export default function InstallCard() {
  const prompt = useSyncExternalStore(installPrompt.subscribe, installPrompt.getSnapshot, () => null);
  const [hidden, setHidden] = useState(() => isInstalledApp() || installDismissed());
  const [ios] = useState(() => isIosSafari());

  if (hidden || (!prompt && !ios)) return null;

  const dismiss = () => {
    dismissInstall();
    setHidden(true);
    trackEvent("install_card_dismissed", { platform: ios ? "ios" : "chrome" });
  };

  const install = async () => {
    if (!prompt) return;
    await prompt.prompt();
    const { outcome } = await prompt.userChoice;
    installPrompt.clear();
    trackEvent("install_prompt_answered", { outcome });
    if (outcome === "accepted") setHidden(true);
  };

  return (
    <section
      aria-label="Put StecStats on your home screen"
      data-testid="install-card"
      className="flex items-start gap-3 rounded-xl border border-primary/30 bg-card p-4 md:hidden"
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
        <Smartphone className="h-5 w-5" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-foreground">Put StecStats on your home screen</p>
        {ios ? (
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
            Tap <Share className="mx-0.5 inline h-4 w-4 align-[-2px] text-primary" aria-label="Share" /> in Safari, then <strong className="text-foreground">Add to Home Screen</strong>. It opens full screen, one tap from tip-off.
          </p>
        ) : (
          <>
            <p className="mt-1 text-sm leading-relaxed text-muted-foreground">It opens full screen, one tap from tip-off.</p>
            <Button size="sm" className="mt-3 min-h-11" onClick={() => void install()}>Add it</Button>
          </>
        )}
      </div>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Not now"
        className="-mr-2 -mt-2 flex h-11 w-11 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
      >
        <X className="h-4 w-4" />
      </button>
    </section>
  );
}
