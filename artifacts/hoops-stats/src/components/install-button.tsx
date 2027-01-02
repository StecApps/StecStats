import { MonitorDown, Smartphone } from "lucide-react";
import InstallSteps from "@/components/install-steps";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useInstall } from "@/hooks/use-install";
import { cn } from "@/lib/utils";

const look = "items-center gap-1.5 whitespace-nowrap rounded-md border border-primary/50 px-2 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-primary/15 xl:px-3";

/** Stays in the top bar, on a phone or a computer, until StecStats is installed there. */
export default function InstallButton() {
  const { way, computer, install } = useInstall();
  if (way === null) return null;

  const props = {
    "aria-label": computer ? "Install on this computer" : "Add app to your home screen",
    className: cn(look, computer ? "hidden md:inline-flex" : "inline-flex min-h-10"),
  };
  const label = computer ? <>
    <MonitorDown className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
    <span className="min-[1480px]:hidden">Install on this computer</span>
    <span className="hidden min-[1480px]:inline">Install</span>
  </> : <>
    <Smartphone className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
    Add app
  </>;

  if (way === "button") {
    return <button type="button" {...props} onClick={() => void install()}>{label}</button>;
  }
  return (
    <Popover>
      <PopoverTrigger {...props}>{label}</PopoverTrigger>
      <PopoverContent align="end" collisionPadding={12} className="w-72 text-sm">
        <InstallSteps way={way} />
      </PopoverContent>
    </Popover>
  );
}
