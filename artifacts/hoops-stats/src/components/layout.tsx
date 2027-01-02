import { Link, useLocation } from "wouter";
import { Trophy, FileUp, Activity, LogOut, Crown, CreditCard, Sparkles, Zap, List, Film } from "lucide-react";
import { useUser, useClerk } from "@clerk/react";
import { useGetBillingStatus, useGetMe } from "@workspace/api-client-react";
import { Badge } from "@/components/ui/badge";
import InstallButton from "@/components/install-button";
import { useInstall } from "@/hooks/use-install";
import { cn } from "@/lib/utils";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

function PlanBadge() {
  const { data: status } = useGetBillingStatus();
  const isPro = status?.plan === "pro";
  const isPremium = status?.plan === "premium";

  return (
    <Link href="/billing">
      <Badge
        data-testid="badge-plan-status"
        variant={(isPro || isPremium) ? "default" : "secondary"}
        className="cursor-pointer flex items-center gap-1"
      >
        {isPremium ? <Zap className="w-3 h-3" /> : isPro ? <Crown className="w-3 h-3" /> : null}
        {isPremium ? "Premium" : isPro ? "Pro" : "Free"}
      </Badge>
    </Link>
  );
}

function UserMenu() {
  const { user, isLoaded } = useUser();
  const { signOut } = useClerk();
  const { data: meData } = useGetMe();
  const canInstall = useInstall().way !== null;

  if (!isLoaded || !user) return null;

  // Prefer name saved in our DB (set via mobile Profile screen); fall back to
  // Clerk full name, then email address so something always shows.
  const dbName = [meData?.firstName, meData?.lastName].filter(Boolean).join(" ");
  const label = dbName || user.fullName || (user.primaryEmailAddress?.emailAddress ?? user.username ?? "Account");

  return (
    <div className="flex shrink-0 items-center gap-2 xl:gap-3">
      <InstallButton />
      <PlanBadge />
      {/* On one row there is space for the install button or the name, not both. */}
      <span
        data-testid="user-email-display"
        className={cn("hidden max-w-[120px] truncate text-xs text-foreground/60 2xl:max-w-[160px]", canInstall ? "xl:max-[1480px]:inline" : "xl:inline")}
      >
        {label}
      </span>
      {/* Desktop: full "Log out" button; Mobile: icon only */}
      <button
        type="button"
        onClick={() => signOut({ redirectUrl: basePath || "/" })}
        className="inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1.5 text-xs font-medium text-foreground/70 hover:text-foreground hover:bg-accent transition-colors xl:px-3"
        aria-label="Log out"
      >
        <LogOut className="w-3.5 h-3.5" />
        <span className="hidden xl:inline">Log out</span>
      </button>
    </div>
  );
}

export default function Layout({ children }: { children: React.ReactNode }) {
  const [location] = useLocation();

  const navItems = [
    { href: "/dashboard", label: "Dashboard", icon: Trophy },
    { href: "/games", label: "Games", icon: List },
    { href: "/record", label: "Record Game", icon: Activity },
    { href: "/tag-film", label: "Upload Film", icon: Film },
    { href: "/import", label: "Import", icon: FileUp },
    { href: "/billing", label: "Billing", icon: CreditCard },
    { href: "/pricing", label: "Pricing", icon: Sparkles },
  ];
  // The phone bar has room for five; Upload Film is reached from Games there.
  const mobileNavItems = navItems.filter(item => item.href !== "/pricing" && item.href !== "/tag-film");

  return (
    <div className={cn("min-h-[100dvh] flex flex-col w-full", location.startsWith("/record") && "record-layout")}>
      <header className="sticky top-0 z-50 w-full border-b border-border/40 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
        <div className="container mx-auto flex h-14 max-w-screen-2xl items-center px-4 md:min-h-24 md:h-auto md:py-3 xl:px-8 min-[1480px]:h-24 min-[1480px]:py-0">
          {/* Desktop nav. One row needs about 1360px of room; below 1480px the links
              take their own row so nothing runs past the edge of the page. */}
          <div className="hidden w-full flex-wrap items-center justify-between gap-y-2 md:flex min-[1480px]:flex-nowrap min-[1480px]:gap-x-4">
            <Link href="/dashboard" className="order-1 flex shrink-0 items-center gap-3">
              <img src="/logo.png" alt="StecStats" className="h-12 w-auto shrink-0 object-contain drop-shadow-[0_0_12px_rgba(249,115,22,0.5)] min-[1480px]:h-16" />
            </Link>
            <nav className="order-3 flex w-full items-center justify-center gap-5 text-xs font-medium xl:gap-6 xl:text-sm min-[1480px]:order-2 min-[1480px]:w-auto">
              {navItems.map((item) => {
                const isActive = location === item.href;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={cn(
                      "flex items-center gap-1 whitespace-nowrap transition-colors hover:text-foreground/80 xl:gap-2",
                      isActive ? "text-foreground font-bold" : "text-foreground/60"
                    )}
                  >
                    <item.icon className="w-4 h-4" />
                    {item.href === "/record" ? <><span className="xl:hidden">Record</span><span className="hidden xl:inline">Record Game</span></> : item.label}
                  </Link>
                );
              })}
            </nav>
            <div className="order-2 shrink-0 min-[1480px]:order-3"><UserMenu /></div>
          </div>

          {/* Mobile nav — logo left; install button, plan badge + icon-only log out right.
              The logo gives up width first, so the buttons fit on a narrow phone. */}
          <div className="flex w-full items-center justify-between gap-3 md:hidden">
            <Link href="/dashboard" className="min-w-0">
              <img
                src="/logo.png"
                alt="StecStats"
                className="h-8 w-auto max-w-full object-contain object-left drop-shadow-[0_0_8px_rgba(249,115,22,0.5)]"
              />
            </Link>
            <UserMenu />
          </div>
        </div>
      </header>

      <main className="flex-1 flex flex-col container max-w-screen-2xl mx-auto px-4 md:px-8 py-4 md:py-6 pb-24 md:pb-6">
        {children}
      </main>

      {/* Mobile bottom nav */}
      <div className="fixed bottom-0 left-0 right-0 z-50 border-t border-border bg-background md:hidden" style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
        <nav className="flex h-16 items-center justify-around px-2">
          {mobileNavItems.map((item) => {
            const isActive = location === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={cn(
                  "flex flex-col items-center justify-center gap-1 flex-1 h-full",
                  isActive ? "text-primary" : "text-muted-foreground"
                )}
              >
                <item.icon className="w-5 h-5" />
                <span className="text-[10px] font-medium">{item.href === "/record" ? "Record" : item.label}</span>
              </Link>
            );
          })}
        </nav>
      </div>
    </div>
  );
}
