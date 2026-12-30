import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useUser } from "@clerk/react";
import { MessageCircle, X, Send, Loader2, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useLocation } from "wouter";
import { getFeedbackState, subscribeFeedback } from "@/lib/feedbackLauncher";

export default function FeedbackButton() {
  const [location] = useLocation();
  const { user } = useUser();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [failed, setFailed] = useState(false);

  const displayName = user?.fullName ?? user?.firstName ?? "";
  const displayEmail = user?.primaryEmailAddress?.emailAddress ?? "";
  const isWatchPage = location.startsWith("/watch/");
  const isRecordPage = location === "/record" || location.startsWith("/record/");

  function handleOpen() {
    setDone(false);
    setFailed(false);
    setMessage("");
    setName(displayName);
    setEmail(displayEmail);
    setOpen(true);
  }

  // A page can show its own button instead of the floating one.
  const { hosts, requests } = useSyncExternalStore(subscribeFeedback, getFeedbackState, getFeedbackState);
  const seenRequests = useRef(requests);
  useEffect(() => {
    if (requests === seenRequests.current) return;
    seenRequests.current = requests;
    handleOpen();
  }, [requests]); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!message.trim()) return;
    setSubmitting(true);
    setFailed(false);
    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: message.trim(),
          name: name.trim() || undefined,
          email: email.trim() || undefined,
          userId: user ? undefined : undefined,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setDone(true);
    } catch {
      // Keep what they wrote and say it didn't go through.
      setFailed(true);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      {hosts === 0 && <button
        onClick={handleOpen}
        aria-label="Report an issue"
        className={`z-40 flex items-center gap-2 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-300 hover:text-white rounded-full px-3 py-2 text-xs font-medium shadow-lg transition-colors ${
          isWatchPage
            ? "fixed top-[calc(env(safe-area-inset-top)+4.5rem)] right-3"
            : isRecordPage
              ? "absolute right-4 top-[calc(env(safe-area-inset-top)+4.5rem)] lg:right-8 lg:top-28"
            : "fixed bottom-20 left-4 md:bottom-6 md:left-6"
        }`}
      >
        <MessageCircle className="w-3.5 h-3.5" />
        <span className={isWatchPage ? "sr-only" : isRecordPage ? "sr-only lg:not-sr-only" : "hidden sm:inline"}>Report an issue</span>
      </button>}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="font-display text-xl uppercase tracking-wide">
              Report an Issue
            </DialogTitle>
          </DialogHeader>

          {done ? (
            <div className="flex flex-col items-center gap-4 py-6 text-center">
              <CheckCircle2 className="w-10 h-10 text-green-500" />
              <div>
                <p className="font-semibold text-foreground">Got it — thank you!</p>
                <p className="text-sm text-muted-foreground mt-1">
                  We'll look into it and get back to you if needed.
                </p>
              </div>
              <Button variant="outline" onClick={() => setOpen(false)}>
                Close
              </Button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="fb-message">What's going on?</Label>
                <Textarea
                  id="fb-message"
                  placeholder="Describe the issue or anything that seems off…"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  rows={4}
                  required
                  className="resize-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="fb-name">Your name <span className="text-muted-foreground font-normal">(optional)</span></Label>
                  <Input
                    id="fb-name"
                    placeholder="Your name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="fb-email">Email <span className="text-muted-foreground font-normal">(optional)</span></Label>
                  <Input
                    id="fb-email"
                    type="email"
                    placeholder="you@email.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
              </div>

              {failed && <p role="alert" className="text-sm text-destructive">That didn't send. Your message is still here, so try again in a moment.</p>}

              <div className="flex justify-end gap-2 pt-1">
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={submitting || !message.trim()}>
                  {submitting ? (
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  ) : (
                    <Send className="w-4 h-4 mr-2" />
                  )}
                  Send Report
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
