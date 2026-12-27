import { MonitorDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useInstall } from "@/hooks/use-install";

const look = "hidden items-center gap-1.5 whitespace-nowrap rounded-md border border-primary/50 px-2 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-primary/15 md:inline-flex xl:px-3";
const label = <>
  <MonitorDown className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
  <span className="min-[1480px]:hidden">Install on this computer</span>
  <span className="hidden min-[1480px]:inline">Install</span>
</>;

/** Stays in the top bar on a computer until StecStats is installed there. */
export default function InstallButton() {
  const { way, computer, install } = useInstall();
  if (!computer || way === null) return null;

  if (way === "button") {
    return <button type="button" aria-label="Install on this computer" className={look} onClick={() => void install()}>{label}</button>;
  }
  return (
    <Popover>
      <PopoverTrigger aria-label="Install on this computer" className={look}>{label}</PopoverTrigger>
      <PopoverContent align="end" className="w-72 text-sm">
        <p className="font-semibold">Put StecStats in your Dock</p>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted-foreground">
          <li>Open the <strong className="text-foreground">File</strong> menu at the top of the screen.</li>
          <li>Choose <strong className="text-foreground">Add to Dock</strong>.</li>
        </ol>
      </PopoverContent>
    </Popover>
  );
}
