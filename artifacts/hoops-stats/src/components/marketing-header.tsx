import { Link } from "wouter";
import { useAuth } from "@clerk/react";
import { clearPendingCheckoutIntent } from "@/lib/checkout-intent";

export default function MarketingHeader({ onSignupClick }: { onSignupClick?: () => void }) {
  // Until sign-in has loaded, show the visitor links instead of an empty header.
  const { isSignedIn } = useAuth();
  return (
    <header className="sticky top-0 z-50 w-full border-b border-border/40 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      <div className="container flex h-20 sm:h-24 max-w-screen-xl items-center justify-between mx-auto px-4 md:px-8">
        <Link href="/" className="flex items-center gap-3">
          <img src="/logo.png" alt="StecStats" className="h-10 sm:h-16 w-auto max-w-[130px] sm:max-w-none object-contain flex-shrink-0 drop-shadow-[0_0_12px_rgba(249,115,22,0.5)]" />
          <span className="hidden sm:block text-xs font-medium uppercase tracking-widest text-primary/70 leading-none">Your all-in-one app</span>
        </Link>

        <nav className="flex shrink-0 items-center gap-1 sm:gap-4">
          <Link
            href="/pricing"
            className="text-xs sm:text-sm whitespace-nowrap font-medium text-foreground/70 hover:text-foreground transition-colors px-1 sm:px-2 py-1.5"
          >
            Pricing
          </Link>

          {isSignedIn ? (
            <Link
              href="/dashboard"
              className="inline-flex items-center justify-center rounded-md bg-primary text-primary-foreground px-2.5 sm:px-4 py-2 text-xs sm:text-sm whitespace-nowrap font-semibold hover:bg-primary/90 transition-colors"
            >
              Go to Dashboard
            </Link>
          ) : (<>
            <Link
              href="/sign-in"
              className="text-xs sm:text-sm whitespace-nowrap font-medium text-foreground/70 hover:text-foreground transition-colors px-1 sm:px-2 py-1.5"
            >
              Sign In
            </Link>
            <Link
              href="/sign-up"
              onClick={() => { clearPendingCheckoutIntent(); onSignupClick?.(); }}
              className="inline-flex items-center justify-center rounded-md bg-primary text-primary-foreground px-2.5 sm:px-4 py-2 text-xs sm:text-sm whitespace-nowrap font-semibold hover:bg-primary/90 transition-colors"
            >
              Get Started
            </Link>
          </>)}
        </nav>
      </div>
    </header>
  );
}
