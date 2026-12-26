import { useEffect, useRef, useState, useCallback, Component } from "react";
import type { ReactNode, ErrorInfo } from "react";
import { Switch, Route, Redirect, useLocation, Router as WouterRouter } from "wouter";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { ClerkProvider, SignIn, SignUp, useAuth, useClerk, useUser } from "@clerk/react";
import { publishableKeyFromHost } from "@clerk/react/internal";
import { shadcn } from "@clerk/themes";
import { Loader2, RefreshCw } from "lucide-react";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import Home from "@/pages/home";
import { trackSignupStarted } from "@/lib/marketingFunnel";
import { captureAdsAttributionFromUrl, getPendingAdsAttribution, submitPendingAdsAttribution } from "@/lib/adsAttribution";
import { hasSessionHint, isInstalledApp } from "@/lib/installedApp";
import { lazyPage, PageFallback, PageSpinner } from "@/lib/lazyPage";

// Only the home page ships in the first download. Everything else arrives when
// it's opened, so an ad click or a shared link isn't held up by the recorder.
const loadSignedInApp = () => import("@/signed-in-app");
const SignedInApp = lazyPage(loadSignedInApp);
const FeedbackButton = lazyPage(() => import("@/components/feedback-button"));
const BasketballStatsTemplate = lazyPage(() => import("@/pages/basketball-stats-template"));
const MarketLab = import.meta.env.DEV ? lazyPage(() => import("@/pages/market-lab")) : null;
const Pricing = lazyPage(() => import("@/pages/pricing"));
const PrintCards = lazyPage(() => import("@/pages/print-cards"));
const CardRender = lazyPage(() => import("@/pages/card-render"));
const PrivacyPolicy = lazyPage(() => import("@/pages/privacy"));
const TermsOfService = lazyPage(() => import("@/pages/terms"));
const AccountDeletion = lazyPage(() => import("@/pages/account-deletion"));
const WatchStream = lazyPage(() => import("@/pages/watch"));
const GamePublic = lazyPage(() => import("@/pages/game-public"));
const AdminFeedback = lazyPage(() => import("@/pages/admin"));
const PlayerProfile = lazyPage(() => import("@/pages/player-profile"));
const HighlightPublic = lazyPage(() => import("@/pages/highlight-public"));
const LowlightPublic = lazyPage(() => import("@/pages/highlight-public").then((m) => ({ default: m.LowlightPublic })));
const FilmPublic = lazyPage(() => import("@/pages/highlight-public").then((m) => ({ default: m.FilmPublic })));

// Pages that say the same thing to everyone. They never wait for the server.
const STATIC_PATHS = new Set(["/", "/pricing", "/privacy", "/terms", "/account-deletion", "/basketball-stats-template"]);

const queryClient = new QueryClient();

// Run during initial module evaluation so the landing URL is captured before
// Clerk can route a visitor into sign-up or another authentication redirect.
if (typeof window !== "undefined") {
  captureAdsAttributionFromUrl(window.location.href);
  // Someone who is already signed in is headed for their dashboard.
  if (hasSessionHint()) void loadSignedInApp().catch(() => {});
}

// Shared logo mark used by all full-screen fallback screens
function LogoMark() {
  return (
    <img
      src="/logo.png"
      alt="StecStats"
      style={{ height: 52, width: "auto", objectFit: "contain" }}
    />
  );
}

// Shown while we're doing the initial connectivity check
function AppLoadingScreen() {
  return (
    <div style={{
      minHeight: "100dvh", display: "flex", flexDirection: "column",
      alignItems: "center", justifyContent: "center",
      background: "hsl(20,12%,7%)", gap: 16,
    }}>
      <LogoMark />
      <Loader2 style={{ width: 24, height: 24, color: "hsl(15,100%,55%)", animation: "spin 1s linear infinite" }} />
    </div>
  );
}

// Shown when the API is unreachable: either the phone is offline or the server
// isn't ready yet.
function ServerWaitScreen({ onRetry }: { onRetry: () => void }) {
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  return (
    <div style={{
      minHeight: "100dvh", display: "flex", flexDirection: "column",
      alignItems: "center", justifyContent: "center",
      background: "hsl(20,12%,7%)", gap: 20, padding: "0 24px",
      textAlign: "center",
    }}>
      <LogoMark />
      <div>
        <p style={{ color: "hsl(0,0%,98%)", fontWeight: 700, fontSize: 18, margin: "0 0 6px" }}>
          {offline ? "You're offline" : "Connecting to StecStats"}
        </p>
        <p style={{ color: "hsl(24,6%,70%)", fontSize: 14, margin: 0, maxWidth: 320 }}>
          {offline
            ? "Game video saved on this device is still here. It uploads after you're back online."
            : "This usually takes a few seconds."}
        </p>
      </div>
      <Loader2 style={{ width: 28, height: 28, color: "hsl(15,100%,55%)", animation: "spin 1s linear infinite" }} />
      <button
        onClick={onRetry}
        style={{
          marginTop: 8, display: "flex", alignItems: "center", gap: 8,
          background: "hsl(15,100%,55%)", color: "#fff",
          border: "none", borderRadius: 10, padding: "12px 28px",
          fontWeight: 700, fontSize: 16, cursor: "pointer",
        }}
      >
        <RefreshCw style={{ width: 18, height: 18 }} />
        Try again
      </button>
      <p style={{ color: "hsl(24,6%,62%)", fontSize: 12, margin: 0 }}>
        Trying again every few seconds
      </p>
    </div>
  );
}

// Shown when the React tree crashes — error boundary screen
function AppCrashScreen({ onRetry, errorMsg }: { onRetry: () => void; errorMsg?: string | null }) {
  return (
    <div style={{
      minHeight: "100dvh", display: "flex", flexDirection: "column",
      alignItems: "center", justifyContent: "center",
      background: "hsl(20,12%,7%)", gap: 20, padding: "0 24px",
      textAlign: "center",
    }}>
      <LogoMark />
      <div>
        <p style={{ color: "hsl(0,0%,98%)", fontWeight: 700, fontSize: 18, margin: "0 0 6px" }}>
          Something went wrong
        </p>
        <p style={{ color: "hsl(24,6%,70%)", fontSize: 14, margin: 0 }}>
          Tap below to try again
        </p>
        {errorMsg && (
          <p style={{
            color: "hsl(24,6%,45%)", fontSize: 11, margin: "10px 0 0",
            fontFamily: "monospace", wordBreak: "break-all", maxWidth: 300,
          }}>
            {errorMsg}
          </p>
        )}
      </div>
      <button
        onClick={onRetry}
        style={{
          marginTop: 8, display: "flex", alignItems: "center", gap: 8,
          background: "hsl(15,100%,55%)", color: "#fff",
          border: "none", borderRadius: 10, padding: "12px 28px",
          fontWeight: 700, fontSize: 16, cursor: "pointer",
        }}
      >
        <RefreshCw style={{ width: 18, height: 18 }} />
        Try again
      </button>
    </div>
  );
}

class AppErrorBoundary extends Component<
  { children: ReactNode },
  { crashMsg: string | null; needsReload: boolean }
> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { crashMsg: null, needsReload: false };
  }
  static getDerivedStateFromError(err: Error) {
    const needsReload = err.name === "PageLoadError";
    return { crashMsg: needsReload ? err.message : `${err.name}: ${err.message}`, needsReload };
  }
  componentDidCatch(err: Error, _info: ErrorInfo) {
    try { localStorage.setItem("__stec_last_crash", `${err.name}: ${err.message}`); } catch {}
  }
  handleRetry = () => {
    // React keeps a failed page download failed until the page is loaded again.
    if (this.state.needsReload) { window.location.reload(); return; }
    this.setState({ crashMsg: null });
  };
  render() {
    if (this.state.crashMsg) {
      return <AppCrashScreen onRetry={this.handleRetry} errorMsg={this.state.crashMsg} />;
    }
    return this.props.children;
  }
}

/**
 * Holds pages that need our data until the server answers. The check also runs
 * behind the static pages, so the server is awake by the time someone signs up.
 */
function ServerReadinessGate({ children }: { children: React.ReactNode }) {
  const [location] = useLocation();
  const [status, setStatus] = useState<"checking" | "ready" | "unreachable">("checking");

  const check = useCallback(async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const res = await fetch("/api", { signal: ctrl.signal });
      // Treat 5xx as not-yet-ready (server booting / migration race).
      // fetch() only throws on network errors, NOT on HTTP errors, so we
      // must check the status manually. 404 from Fastify = server is up.
      if (res.status < 500) {
        setStatus("ready");
      } else {
        setStatus("unreachable");
      }
    } catch {
      setStatus("unreachable");
    } finally {
      clearTimeout(timer);
    }
  }, []);

  // Initial check on mount
  useEffect(() => { check(); }, [check]);

  // Auto-retry every 4 s while unreachable
  useEffect(() => {
    if (status !== "unreachable") return;
    const t = setInterval(check, 4000);
    return () => clearInterval(t);
  }, [status, check]);

  // Soft retry: reset to "checking" and immediately re-ping.
  // Do NOT hard-reload (window.location.reload) — that replays the full
  // cold-start race and keeps the user stuck in a loop.
  const softRetry = useCallback(() => {
    setStatus("checking");
    check();
  }, [check]);

  if (STATIC_PATHS.has(location)) return <>{children}</>;
  if (status === "checking") return <AppLoadingScreen />;
  if (status === "unreachable") return <ServerWaitScreen onRetry={softRetry} />;
  return <>{children}</>;
}

// REQUIRED — copy verbatim. Resolves the key from window.location.hostname so the
// same build serves multiple Clerk custom domains. Do not inline the env var, leave
// publishableKey undefined, or replace publishableKeyFromHost with anything else.
const clerkPubKey = publishableKeyFromHost(
  window.location.hostname,
  import.meta.env.VITE_CLERK_PUBLISHABLE_KEY,
);

// REQUIRED — copy verbatim. Empty in dev (Clerk hits dev FAPI directly), auto-set
// in prod. Do NOT gate on import.meta.env.PROD / NODE_ENV — the empty dev value
// is intentional, and any branching breaks the prod proxy.
const clerkProxyUrl = import.meta.env.VITE_CLERK_PROXY_URL;

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

// Clerk passes full paths to routerPush/routerReplace, but wouter's
// setLocation prepends the base — strip it to avoid doubling.
function stripBase(path: string): string {
  return basePath && path.startsWith(basePath)
    ? path.slice(basePath.length) || "/"
    : path;
}

if (!clerkPubKey) {
  throw new Error("Missing VITE_CLERK_PUBLISHABLE_KEY in .env file");
}

const clerkAppearance = {
  theme: shadcn,
  cssLayerName: "clerk",
  options: {
    // The page already shows the logo above the form.
    logoPlacement: "none" as const,
  },
  variables: {
    colorPrimary: "hsl(15, 100%, 55%)",
    colorForeground: "hsl(0, 0%, 98%)",
    colorMutedForeground: "hsl(24, 6%, 70%)",
    colorDanger: "hsl(0, 84%, 60%)",
    colorBackground: "hsl(20, 12%, 7%)",
    colorInput: "hsl(20, 8%, 12%)",
    colorInputForeground: "hsl(0, 0%, 98%)",
    colorNeutral: "hsl(22, 8%, 16%)",
    fontFamily: "'Inter', sans-serif",
    borderRadius: "0.25rem",
  },
  elements: {
    rootBox: "w-full flex justify-center",
    cardBox: "bg-card rounded-2xl w-[440px] max-w-full overflow-hidden border border-border",
    card: "!shadow-none !border-0 !bg-transparent !rounded-none",
    footer: "!shadow-none !border-0 !bg-transparent !rounded-none",
    headerTitle: "text-foreground font-display text-3xl",
    headerSubtitle: "text-muted-foreground",
    socialButtonsBlockButtonText: "text-foreground",
    // Apple's mark is black by default and disappears on our dark card.
    socialButtonsProviderIcon__apple: "invert",
    formFieldLabel: "text-foreground",
    footerActionLink: "text-primary hover:text-primary/90",
    footerActionText: "text-muted-foreground",
    dividerText: "text-muted-foreground",
    identityPreviewEditButton: "text-primary",
    formFieldSuccessText: "text-foreground",
    alertText: "text-foreground",
    socialButtonsBlockButton: "border-border hover:bg-accent",
    formButtonPrimary: "bg-primary hover:bg-primary/90 text-primary-foreground",
    formFieldInput: "bg-input text-foreground border-border",
    footerAction: "text-muted-foreground",
    dividerLine: "bg-border",
    alert: "bg-destructive/10 border-destructive/40",
    otpCodeFieldInput: "bg-input text-foreground border-border",
    formFieldRow: "",
    main: "",
  },
};

// Shown while sign-in loads. If it never does (blocked script, dropped signal),
// say so instead of leaving a blank screen.
function AuthPendingScreen() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 10_000);
    return () => clearTimeout(timer);
  }, []);
  return slow ? <ServerWaitScreen onRetry={() => window.location.reload()} /> : <AppLoadingScreen />;
}

// A visitor sees the home page straight away. Only someone who looks signed in
// waits for sign-in to load before going to their dashboard.
function HomeRedirect() {
  const { isLoaded, isSignedIn } = useAuth();
  const [expectSignedIn] = useState(() => hasSessionHint());
  if (isLoaded && isSignedIn) return <Redirect to="/dashboard" />;
  if (!isLoaded && expectSignedIn) return <AuthPendingScreen />;
  return <Home />;
}

function AdsAttributionSubmitter() {
  const { user, isLoaded } = useUser();
  const { getToken } = useAuth();
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;

  useEffect(() => {
    const userId = user?.id;
    if (!isLoaded || !userId) return;

    let active = true;
    let submissionInProgress = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retryDelay = 15_000;

    const submit = async () => {
      const pending = getPendingAdsAttribution();
      if (
        !active ||
        submissionInProgress ||
        !pending ||
        (pending.ownerId && pending.ownerId !== userId)
      ) return;
      submissionInProgress = true;
      let sent = false;
      try {
        sent = await submitPendingAdsAttribution(userId, () => getTokenRef.current());
      } finally {
        submissionInProgress = false;
      }
      if (!active || sent) return;
      retryTimer = setTimeout(() => {
        retryDelay = Math.min(retryDelay * 2, 5 * 60_000);
        void submit();
      }, retryDelay);
    };

    const retryNow = () => {
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = undefined;
      void submit();
    };

    void submit();
    window.addEventListener("online", retryNow);
    window.addEventListener("focus", retryNow);
    return () => {
      active = false;
      if (retryTimer) clearTimeout(retryTimer);
      window.removeEventListener("online", retryNow);
      window.removeEventListener("focus", retryNow);
    };
  }, [isLoaded, user?.id]);

  return null;
}

function ProtectedApp() {
  const { isLoaded, isSignedIn } = useAuth();
  if (!isLoaded) return <AuthPendingScreen />;
  // The home-screen app goes to sign-in; a browser visitor goes to the home page.
  if (!isSignedIn) return <Redirect to={isInstalledApp() ? "/sign-in" : "/"} />;
  return <SignedInApp />;
}

// The home page has its own contact link, and the button used to cover its demo.
function FeedbackButtonSlot() {
  const [location] = useLocation();
  if (location === "/") return null;
  return <PageFallback fallback={null}><FeedbackButton /></PageFallback>;
}

function SignInPage() {
  return (
    <div className="flex min-h-[100dvh] flex-col items-center justify-center bg-background px-4 gap-6">
      <div className="flex flex-col items-center">
        <img src="/logo.png" alt="StecStats" className="h-12 w-auto object-contain drop-shadow-[0_0_12px_rgba(249,115,22,0.5)]" />
        <p className="mt-1 text-xs text-muted-foreground">StecStats by Stecco LLC</p>
      </div>
      <SignIn routing="path" path={`${basePath}/sign-in`} signUpUrl={`${basePath}/sign-up`} fallback={<PageSpinner />} />
    </div>
  );
}

function SignUpPage() {
  useEffect(() => {
    trackSignupStarted();
  }, []);

  return (
    <div className="flex min-h-[100dvh] flex-col items-center justify-center bg-background px-4 gap-6">
      <img src="/logo.png" alt="StecStats" className="h-12 w-auto object-contain drop-shadow-[0_0_12px_rgba(249,115,22,0.5)]" />
      <SignUp routing="path" path={`${basePath}/sign-up`} signInUrl={`${basePath}/sign-in`} fallback={<PageSpinner />} />
    </div>
  );
}

// Helps user's webview stay up-to-date when the signed-in user changes by invalidating the QueryClient cache.
function ClerkQueryClientCacheInvalidator() {
  const { addListener } = useClerk();
  const qc = useQueryClient();
  const prevUserIdRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const unsubscribe = addListener(({ user }) => {
      const userId = user?.id ?? null;
      if (prevUserIdRef.current !== undefined && prevUserIdRef.current !== userId) {
        qc.clear();
      }
      prevUserIdRef.current = userId;
    });
    return unsubscribe;
  }, [addListener, qc]);

  return null;
}

function ClerkProviderWithRoutes() {
  const [, setLocation] = useLocation();

  return (
    <ClerkProvider
      publishableKey={clerkPubKey}
      proxyUrl={clerkProxyUrl}
      appearance={clerkAppearance}
      signInUrl={`${basePath}/sign-in`}
      signUpUrl={`${basePath}/sign-up`}
      localization={{
        signIn: {
          start: {
            title: "Welcome back",
            subtitle: "Sign in to see your player's games and stats",
          },
        },
        signUp: {
          start: {
            title: "Create your account",
            subtitle: "Free for one player. No credit card.",
          },
        },
      }}
      routerPush={(to) => setLocation(stripBase(to))}
      routerReplace={(to) => setLocation(stripBase(to), { replace: true })}
    >
      <QueryClientProvider client={queryClient}>
        <ClerkQueryClientCacheInvalidator />
        <AdsAttributionSubmitter />
        <TooltipProvider>
          <ServerReadinessGate>
            <PageFallback fallback={<AppLoadingScreen />}>
              <Switch>
                <Route path="/watch/:code" component={WatchStream} />
                <Route path="/player/:shareToken" component={PlayerProfile} />
                <Route path="/game/:shareToken" component={GamePublic} />
                <Route path="/film/:shareToken" component={FilmPublic} />
                <Route path="/highlight/:shareToken" component={HighlightPublic} />
                <Route path="/lowlight/:shareToken" component={LowlightPublic} />
                <Route path="/privacy" component={PrivacyPolicy} />
                <Route path="/terms" component={TermsOfService} />
                <Route path="/account-deletion" component={AccountDeletion} />
                <Route path="/pricing" component={Pricing} />
                <Route path="/basketball-stats-template" component={BasketballStatsTemplate} />
                <Route path="/print-cards" component={PrintCards} />
                <Route path="/card-render" component={CardRender} />
                <Route path="/admin" component={AdminFeedback} />
                {MarketLab && <Route path="/market-lab" component={MarketLab} />}
                <Route path="/" component={HomeRedirect} />
                <Route path="/sign-in/*?" component={SignInPage} />
                <Route path="/sign-up/*?" component={SignUpPage} />
                <Route component={ProtectedApp} />
              </Switch>
            </PageFallback>
            <FeedbackButtonSlot />
          </ServerReadinessGate>
          <Toaster />
        </TooltipProvider>
      </QueryClientProvider>
    </ClerkProvider>
  );
}

function App() {
  return (
    <AppErrorBoundary>
      <WouterRouter base={basePath}>
        <ClerkProviderWithRoutes />
      </WouterRouter>
    </AppErrorBoundary>
  );
}

export default App;
