import { useState } from "react";
import { MonitorDown, Smartphone, X } from "lucide-react";
import InstallSteps from "@/components/install-steps";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useInstall } from "@/hooks/use-install";
import { trackEvent } from "@/lib/analytics";
import { dismissInstall, installDismissed } from "@/lib/installedApp";

/** Offers the installed version, on a phone or a computer, once there is a player to come back for. */
export default function InstallCard() {
  const { way, computer, install } = useInstall();
  const [hidden, setHidden] = useState(() => installDismissed());

  // These often mean it is installed already, so only the top bar mentions it.
  if (hidden || way === null || way === "menu" || way === "android-chrome" || way === "android-menu") return null;

  const dismiss = () => {
    dismissInstall();
    setHidden(true);
    trackEvent("install_card_dismissed", { platform: way === "button" ? "chrome" : way });
  };

  const title = computer ? "Put StecStats on your computer" : "Put StecStats on your home screen";
  const why = computer ? "It opens in its own window, one click from your games." : "It opens full screen, one tap from tip-off.";
  const Icon = computer ? MonitorDown : Smartphone;

  return (
    <section
      aria-label={title}
      data-testid="install-card"
      className="flex items-start gap-3 rounded-xl border border-primary/30 bg-card p-4"
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
        <Icon className="h-5 w-5" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1 md:flex md:items-center md:justify-between md:gap-6">
        <div>
          <p className="font-semibold text-foreground">{title}</p>
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
            {way === "mac-safari" && <>In Safari, open the <strong className="text-foreground">File</strong> menu, then choose <strong className="text-foreground">Add to Dock</strong>. </>}
            {why}
          </p>
        </div>
        {way === "button" ? (
          <Button size="sm" className="mt-3 min-h-11 shrink-0 md:mt-0" onClick={() => void install().then((added) => { if (added) setHidden(true); })}>
            {computer ? "Install it" : "Add it"}
          </Button>
        ) : way !== "mac-safari" && (
          <Popover>
            <PopoverTrigger asChild>
              <Button size="sm" className="mt-3 min-h-11 shrink-0 md:mt-0">Show me how</Button>
            </PopoverTrigger>
            <PopoverContent align="start" collisionPadding={12} className="w-72 text-sm">
              <InstallSteps way={way} />
            </PopoverContent>
          </Popover>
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
