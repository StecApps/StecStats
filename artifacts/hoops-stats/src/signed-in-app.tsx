import { useEffect, useRef, useSyncExternalStore } from "react";
import { Switch, Route, Redirect, Link, useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { useUser } from "@clerk/react";
import { useListPlayers, useCreateCheckoutSession } from "@workspace/api-client-react";
import { Loader2, RefreshCw, CheckCircle2, AlertCircle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { backgroundUpload } from "@/lib/backgroundUpload";
import { deleteSession } from "@/lib/recordingStore";
import { pendingRecordingSessions, preparePendingRecording, readPendingQueue, removePendingEntry } from "@/lib/pendingVideoRecovery";
import { uploadRecordingParts } from "@/lib/recordingVideo";
import { PENDING_CHECKOUT_KEY, FAILED_CHECKOUT_KEY, encodeCheckoutIntent, decodeCheckoutIntent } from "@/lib/checkout-intent";
import { rememberTrialCheckoutSelection, trackSignupCompleted } from "@/lib/marketingFunnel";
import { lazyPage, PageFallback } from "@/lib/lazyPage";
import Layout from "@/components/layout";
import AppUpdateNotice from "@/components/app-update-notice";
import NotFound from "@/pages/not-found";

// Everything behind sign-in lives in this file so a first-time visitor on the
// home page never downloads the recorder, the dashboard or the import tools.
const Onboarding = lazyPage(() => import("@/pages/onboarding"));
const Dashboard = lazyPage(() => import("@/pages/dashboard"));
const Games = lazyPage(() => import("@/pages/games"));
const RecordGame = lazyPage(() => import("@/pages/record"));
const ImportData = lazyPage(() => import("@/pages/import"));
const TagFilm = lazyPage(() => import("@/pages/tag-film"));
const Billing = lazyPage(() => import("@/pages/billing"));

// Fired-once checkout resumption for a user who picked a plan on the public
// pricing page while signed out, then completed sign-up. Reads the pending
// interval left in sessionStorage and immediately kicks off Stripe Checkout.
function PendingCheckoutResumer() {
  const { toast } = useToast();
  const checkout = useCreateCheckoutSession();
  const startedRef = useRef(false);

  useEffect(() => {
    if (startedRef.current) return;
    const intent = decodeCheckoutIntent(sessionStorage.getItem(PENDING_CHECKOUT_KEY));
    if (!intent) return;
    startedRef.current = true;
    sessionStorage.removeItem(PENDING_CHECKOUT_KEY);
    checkout
      .mutateAsync({ data: { interval: intent.interval, tier: intent.tier } })
      .then((res) => {
        rememberTrialCheckoutSelection(intent.tier, intent.interval);
        window.location.href = res.url;
      })
      .catch(() => {
        try { localStorage.setItem(FAILED_CHECKOUT_KEY, encodeCheckoutIntent(intent)); } catch {}
        toast({
          title: "Checkout didn't open",
          description: "No worries — head to Billing to start your free trial.",
          variant: "destructive",
        });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return null;
}

// Routes a brand-new signed-in user (no players yet) into the guided
// onboarding flow instead of dropping them straight onto an empty dashboard.
export function OnboardingGate({ children }: { children: React.ReactNode }) {
  const [location] = useLocation();
  const { data: players, isLoading, isError, refetch, isFetching } = useListPlayers();

  if (isLoading) {
    return (
      <div className="flex-1 flex items-center justify-center py-20">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  // A dropped request is not an empty roster. Sending an existing parent back
  // to "Add your first player" because the gym signal blinked looks like their
  // season is gone.
  if (!players && isError) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 py-20 text-center" role="alert">
        <div>
          <p className="text-lg font-semibold text-foreground">Your games didn't load</p>
          <p className="mt-1 max-w-xs text-sm text-muted-foreground">Nothing is lost. Check your connection and try again.</p>
        </div>
        <Button onClick={() => void refetch()} disabled={isFetching} className="min-h-11">
          {isFetching ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
          Try again
        </Button>
      </div>
    );
  }

  const hasPlayers = (players?.length ?? 0) > 0;

  if (!hasPlayers && location !== "/onboarding") {
    return <Redirect to="/onboarding" />;
  }

  return <>{children}</>;
}

function VideoUploadBanner() {
  const state = useSyncExternalStore(
    backgroundUpload.subscribe,
    backgroundUpload.getSnapshot,
  );
  if (!state) return null;

  return (
    <div className="fixed bottom-20 md:bottom-4 right-4 z-50 bg-zinc-900 border border-zinc-700 rounded-xl p-3 shadow-2xl flex items-center gap-3 w-72">
      {state.status === "waiting" && (
        <div>
          <p className="text-sm font-medium text-white">Waiting for internet</p>
          <p className="text-xs text-zinc-400">Your video will upload when Wi-Fi or internet returns. Keep StecStats open, or reopen it to resume.</p>
          <p className="text-xs text-zinc-400 mt-1">Highlights and lowlights start automatically after upload for tagged plays.</p>
        </div>
      )}
      {state.status === "uploading" && (
        <>
          <Loader2 className="w-4 h-4 animate-spin text-orange-500 flex-shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-white">Uploading game video</p>
            <div className="mt-1.5 h-1.5 bg-zinc-700 rounded-full overflow-hidden">
              <div
                className="h-full bg-orange-500 rounded-full transition-all duration-300"
                style={{ width: `${state.progress}%` }}
              />
            </div>
            <p className="text-xs text-zinc-400 mt-0.5">{state.progress}% · vs {state.opponent}</p>
          </div>
          {/* Let the user cancel a stalled upload so they can move somewhere
              with better signal and tap Retry, instead of waiting 10 minutes
              for the timeout. */}
          <button
            onClick={() => backgroundUpload.cancel()}
            className="text-zinc-500 hover:text-white ml-1 shrink-0"
            aria-label="Cancel upload"
            title="Cancel and retry later"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </>
      )}
      {state.status === "attaching" && (
        <>
          <Loader2 className="w-4 h-4 animate-spin text-orange-500 flex-shrink-0" />
          <div>
            <p className="text-sm font-medium text-white">Saving video…</p>
            <p className="text-xs text-zinc-400">vs {state.opponent}</p>
          </div>
        </>
      )}
      {state.status === "done" && (
        <>
          {state.recordingStatus === "verified"
            ? <CheckCircle2 className="w-4 h-4 text-green-500 flex-shrink-0" />
            : <AlertCircle className="w-4 h-4 text-amber-400 flex-shrink-0" />}
          <div>
            <p className="text-sm font-medium text-white">
              {state.recordingStatus === "incomplete" ? "Upload saved — recording incomplete"
                : state.recordingStatus === "verified" ? "Video saved — coverage checked" : "Upload saved — recording unverified"}
            </p>
            <p className="text-xs text-zinc-400">{state.recordingMessage || "Footage coverage matches the expected recording timeline. Reels use the tagged plays on film."}</p>
            <Link href={`/record/${state.gameId}?video=film`} className="text-xs text-orange-400 underline">View saved recording status</Link>
          </div>
          <button onClick={() => backgroundUpload.dismiss()} className="text-zinc-500 hover:text-white ml-1 shrink-0" aria-label="Dismiss upload result">
            <X className="w-3.5 h-3.5" />
          </button>
        </>
      )}
      {state.status === "retrying" && (
        <>
          <RefreshCw className="w-4 h-4 animate-spin text-orange-400 flex-shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-white">Retrying upload…</p>
            <p className="text-xs text-zinc-400">Attempt {(state.retryAttempt ?? 1) + 1} of 3 · vs {state.opponent}</p>
          </div>
        </>
      )}
      {state.status === "failed" && (
        <>
          <AlertCircle className="w-4 h-4 text-red-400 flex-shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-white">Upload failed</p>
            <p className="text-xs text-zinc-400">{state.error ?? "Check your connection and tap Retry"}</p>
            <p className="text-xs text-zinc-400 mt-1">Keep StecStats open. Upload retries when internet returns; reopen StecStats if you leave.</p>
          </div>
          {backgroundUpload.hasRetry() && (
            <button
              onClick={() => backgroundUpload.retry()}
              className="flex items-center gap-1 text-orange-400 hover:text-orange-300 ml-1 text-xs font-semibold whitespace-nowrap"
              aria-label="Retry upload"
            >
              <RefreshCw className="w-3 h-3" />
              Retry
            </button>
          )}
          <button
            onClick={() => backgroundUpload.dismiss()}
            className="text-zinc-500 hover:text-white ml-1"
            aria-label="Dismiss"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </>
      )}
    </div>
  );
}

function SignupConversionTracker() {
  const { user, isLoaded } = useUser();

  useEffect(() => {
    if (!isLoaded || !user) return;
    trackSignupCompleted(user.id, user.createdAt?.getTime());
  }, [isLoaded, user]);

  return null;
}

/**
 * On mount, picks up any game recordings that were saved but whose video
 * upload didn't complete (network drop, page reload, app close). Processes
 * them in sequence so all games from a multi-game session are recovered, not
 * just the most-recently saved one.
 */
export function PendingVideoUploadRecoverer() {
  const queryClient = useQueryClient();
  const startedRef = useRef(false);

  useEffect(() => {
    const recover = () => {
    if (startedRef.current) return;
    if (navigator.onLine === false) return;

    const queue = readPendingQueue();
    if (queue.length === 0) return;

    // Age alone is not permission to delete the only remaining copy.
    const fresh = queue;

    // Don't double-start if backgroundUpload is already running for the first
    // entry in the queue (e.g. this component unmounted and remounted).
    const current = backgroundUpload.getSnapshot();
    if (current && ["waiting", "uploading", "retrying", "attaching"].includes(current.status)) return;
    // Respect an explicit cancellation until Retry is tapped or the app reopens.
    if (current?.status === "failed" && current.error?.startsWith("Upload cancelled")) return;

    startedRef.current = true;

    // Process all pending entries in sequence. Each awaits the previous so
    // the upload banner only shows one game at a time.
    (async () => {
      for (const pending of fresh) {
        try {
          const recording = await preparePendingRecording(pending);
          if (recording.kind === "attached") {
            // Replay attachment so a response lost after linking the video (or
            // a transient queueing failure) still starts its eligible reels.
            const gameRes = await fetch(`/api/games/${pending.gameId}`);
            if (!gameRes.ok) continue;
            const game = await gameRes.json();
            if (game.id !== pending.gameId || !game.videoObjectPath ||
                game.videoObjectPath === pending.previousVideoObjectPath) continue;
            await backgroundUpload.start(pending.gameId, pending.opponent, async () => game.videoObjectPath, async objectPath => {
              const attached = await fetch(`/api/games/${pending.gameId}/video`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ videoObjectPath: objectPath, expectedRecordingDurationMs: pending.expectedRecordingDurationMs }),
              });
              if (!attached.ok) throw new Error("Failed to confirm recovered video");
              const result = await attached.json();
              removePendingEntry(pending.gameId);
              pendingRecordingSessions(pending).forEach(session => { deleteSession(session.sessionId).catch(() => {}); });
              queryClient.invalidateQueries();
              return result;
            });
            continue;
          }

          if (recording.kind !== "ready") continue;
          const { gameId, opponent } = pending;

          // Await so the next game in the queue only starts after this one
          // completes or fails. On network failure the banner shows Retry;
          // once dismissed the loop continues to the next game.
          await backgroundUpload.start(
            gameId,
            opponent,
            (onProgress, signal) => uploadRecordingParts(recording.parts, onProgress, signal),
            async (objectPath) => {
              const patchRes = await fetch(`/api/games/${gameId}/video`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ videoObjectPath: objectPath, expectedRecordingDurationMs: pending.expectedRecordingDurationMs }),
              });
              if (!patchRes.ok) throw new Error("Failed to attach video to game");
              const result = await patchRes.json();
              pendingRecordingSessions(pending).forEach(session => {
                deleteSession(session.sessionId).catch(() => {});
              });
              removePendingEntry(gameId);
              queryClient.invalidateQueries();
              // The server queued eligible reels before confirming attachment.
              return result;
            },
          );
        } catch {
          // Network/parse error on this entry — leave it in localStorage for
          // the next app load to retry.
        }
      }
      startedRef.current = false;
    })();
    };
    recover();
    window.addEventListener("online", recover);
    window.addEventListener("focus", recover);
    window.addEventListener("stec:recording-ready", recover);
    return () => {
      window.removeEventListener("online", recover);
      window.removeEventListener("focus", recover);
      window.removeEventListener("stec:recording-ready", recover);
    };
  }, [queryClient]);

  return null;
}

export default function SignedInApp() {
  return (
    <>
      <PendingCheckoutResumer />
      <PendingVideoUploadRecoverer />
      <SignupConversionTracker />
      <Layout>
        <OnboardingGate>
          <PageFallback>
            <Switch>
              <Route path="/dashboard" component={Dashboard} />
              <Route path="/games" component={Games} />
              <Route path="/onboarding" component={Onboarding} />
              <Route path="/record" component={RecordGame} />
              <Route path="/record/:id" component={RecordGame} />
              <Route path="/tag-film" component={TagFilm} />
              <Route path="/import" component={ImportData} />
              <Route path="/billing" component={Billing} />
              <Route component={NotFound} />
            </Switch>
          </PageFallback>
        </OnboardingGate>
      </Layout>
      <VideoUploadBanner />
      <AppUpdateNotice />
    </>
  );
}
