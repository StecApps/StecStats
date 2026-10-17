import './_group.css';
import type { ComponentProps, ReactNode } from 'react';
const Link = ({href, ...props}: ComponentProps<'a'>) => <a href={href} {...props} onClick={e => e.preventDefault()} />;
const Show = ({when, children}: {when: string; children: ReactNode}) => when === 'signed-out' ? <>{children}</> : null;




function MarketingHeader({ onSignupClick }: { onSignupClick?: () => void }) {
  return (
    <header className="sticky top-0 z-50 w-full border-b border-border/40 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      <div className="container flex h-20 sm:h-24 max-w-screen-xl items-center justify-between mx-auto px-4 md:px-8">
        <Link href="/" className="flex items-center gap-3">
          <img src="/__mockup/logo.png" alt="StecStats" className="h-10 sm:h-16 w-auto max-w-[130px] sm:max-w-none object-contain flex-shrink-0 drop-shadow-[0_0_12px_rgba(249,115,22,0.5)]" />
          <span className="hidden sm:block text-xs font-medium uppercase tracking-widest text-primary/70 leading-none">Your all-in-one app</span>
        </Link>

        <nav className="flex shrink-0 items-center gap-1 sm:gap-4">
          <Link
            href="/pricing"
            className="text-xs sm:text-sm whitespace-nowrap font-medium text-foreground/70 hover:text-foreground transition-colors px-1 sm:px-2 py-1.5"
          >
            Pricing
          </Link>

          <Show when="signed-in">
            <Link
              href="/dashboard"
              className="inline-flex items-center justify-center rounded-md bg-primary text-primary-foreground px-2.5 sm:px-4 py-2 text-xs sm:text-sm whitespace-nowrap font-semibold hover:bg-primary/90 transition-colors"
            >
              Go to Dashboard
            </Link>
          </Show>

          <Show when="signed-out">
            <Link
              href="/sign-in"
              className="text-xs sm:text-sm whitespace-nowrap font-medium text-foreground/70 hover:text-foreground transition-colors px-1 sm:px-2 py-1.5"
            >
              Sign In
            </Link>
            <Link
              href="/sign-up"
              onClick={onSignupClick}
              className="inline-flex items-center justify-center rounded-md bg-primary text-primary-foreground px-2.5 sm:px-4 py-2 text-xs sm:text-sm whitespace-nowrap font-semibold hover:bg-primary/90 transition-colors"
            >
              Get Started
            </Link>
          </Show>
        </nav>
      </div>
    </header>
  );
}


import { Trophy, Radio, BarChart3, Sparkles, ArrowRight, Users, Film } from "lucide-react";


export default function Current() {
  return (
    <div className="dark stec-home min-h-[100dvh] flex flex-col bg-background text-foreground">
      <MarketingHeader />

      <main className="flex-1 flex flex-col items-center">
        {/* HERO */}
        <section className="w-full relative overflow-hidden">
          <div className="pointer-events-none absolute inset-0 [background:radial-gradient(ellipse_60%_60%_at_50%_0%,hsl(var(--primary)/0.18),transparent_65%)]" />
          <div className="relative max-w-4xl mx-auto px-4 py-16 md:py-24 flex flex-col items-center text-center gap-6">
            <span className="inline-flex items-center gap-2 rounded-full border border-border/60 bg-card/60 px-4 py-1.5 text-[0.65rem] font-bold uppercase tracking-[0.25em] text-primary">
              <Sparkles className="w-3 h-3" /> Built for youth basketball families
            </span>

            <h1 className="font-display font-bold uppercase leading-[0.95] tracking-tight text-5xl md:text-7xl text-secondary max-w-3xl">
              Track your player's basketball stats — free.
            </h1>

            <p className="max-w-xl text-lg text-muted-foreground">
              Enter points, rebounds, assists, steals, blocks, turnovers, and shooting results
              during games. Review game-by-game results and current-season totals.
            </p>

            <div className="flex flex-col sm:flex-row items-center gap-3 pt-2">
              <Link
                href="/sign-up"
                className="inline-flex items-center justify-center gap-2 rounded-md bg-primary text-primary-foreground px-8 py-3 text-sm font-bold uppercase tracking-wide hover:bg-primary/90 transition-colors"
              >
                Create Your Free Account <ArrowRight className="w-4 h-4" />
              </Link>
              <Link
                href="/pricing"
                className="inline-flex items-center justify-center rounded-md border border-border bg-card px-8 py-3 text-sm font-bold uppercase tracking-wide hover:bg-accent transition-colors"
              >
                See Pricing
              </Link>
            </div>
            <p className="max-w-lg text-xs leading-relaxed text-muted-foreground">
              Free includes one player, one team, and current-season stats. No credit card required.
              {" "}Works in your phone, tablet, or computer browser — no app store download.
            </p>
            <Link href="/basketball-stats-template" className="text-sm font-medium text-primary underline underline-offset-4 hover:text-primary/80">
              Already use a spreadsheet? Explore free Excel and CSV templates
            </Link>
          </div>
        </section>

        {/* WEDGE / VALUE PROP */}
        <section className="w-full max-w-5xl mx-auto px-4 py-10">
          <div className="grid md:grid-cols-3 gap-4">
            <div className="rounded-lg border border-border bg-card p-6 flex flex-col gap-3">
              <Trophy className="w-6 h-6 text-primary" />
              <h3 className="font-display text-xl font-bold uppercase">Your current season — free</h3>
              <p className="text-sm text-muted-foreground">
                Keep one player's game history, basic box scores, and current-season totals together.
              </p>
            </div>
            <div className="rounded-lg border border-border bg-card p-6 flex flex-col gap-3">
              <BarChart3 className="w-6 h-6 text-primary" />
              <h3 className="font-display text-xl font-bold uppercase">Enter stats during games</h3>
              <p className="text-sm text-muted-foreground">
                Tap to enter made and missed shots, rebounds, assists, steals, blocks, and turnovers.
                You enter the stats; StecStats calculates the totals.
              </p>
            </div>
            <div className="rounded-lg border border-border bg-card p-6 flex flex-col gap-3">
              <Radio className="w-6 h-6 text-primary" />
              <h3 className="font-display text-xl font-bold uppercase">Live streaming — Pro</h3>
              <p className="text-sm text-muted-foreground">
                Share a live game link with family and fans. Viewers don't need an account;
                anyone with the link can open it.
              </p>
            </div>
            <div className="rounded-lg border border-border bg-card p-6 flex flex-col gap-3">
              <Film className="w-6 h-6 text-primary" />
              <h3 className="font-display text-xl font-bold uppercase">Video & highlights — Pro</h3>
              <p className="text-sm text-muted-foreground">
                Save game video and generate highlight reels from the plays you mark while tracking stats.
              </p>
            </div>
            <div className="rounded-lg border border-border bg-card p-6 flex flex-col gap-3">
              <Users className="w-6 h-6 text-primary" />
              <h3 className="font-display text-xl font-bold uppercase">Teams & career history — Pro</h3>
              <p className="text-sm text-muted-foreground">
                Import existing CSV or Excel (.xlsx) game stats. Pro brings multiple players,
                teams, and seasons together in a career dashboard.
              </p>
            </div>
            <div className="rounded-lg border border-border bg-card p-6 flex flex-col gap-3">
              <Sparkles className="w-6 h-6 text-primary" />
              <h3 className="font-display text-xl font-bold uppercase">Private by design</h3>
              <p className="text-sm text-muted-foreground">
                Your dashboard requires an account. Game and player-profile links you choose
                to share can be opened by anyone who has the link.
              </p>
            </div>
          </div>
        </section>

        {/* CTA FOOTER */}
        <section className="w-full border-t border-border/60 bg-card/30">
          <div className="max-w-3xl mx-auto px-4 py-14 flex flex-col items-center text-center gap-4">
            <h2 className="font-display font-bold uppercase text-3xl md:text-4xl text-secondary">
              Ready to track your player's next game?
            </h2>
            <Link
              href="/sign-up"
              className="inline-flex items-center justify-center gap-2 rounded-md bg-primary text-primary-foreground px-8 py-3 text-sm font-bold uppercase tracking-wide hover:bg-primary/90 transition-colors"
            >
              Create Your Free Account <ArrowRight className="w-4 h-4" />
            </Link>
            <p className="text-xs text-muted-foreground">
              One player. One team. Current-season stats. No credit card required.
            </p>
          </div>
        </section>
      </main>

      <footer className="border-t border-border/60 bg-background">
        <div className="max-w-5xl mx-auto px-4 py-8 flex flex-col md:flex-row items-center justify-between gap-5">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <span>Basketball stat tracking for youth basketball families.</span>
          </div>
          <nav aria-label="Legal" className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-sm">
            <Link href="/privacy" className="text-muted-foreground hover:text-foreground transition-colors">
              Privacy Policy
            </Link>
            <Link href="/terms" className="text-muted-foreground hover:text-foreground transition-colors">
              Terms of Service
            </Link>
            <Link href="/account-deletion" className="text-muted-foreground hover:text-foreground transition-colors">
              Account Deletion
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
