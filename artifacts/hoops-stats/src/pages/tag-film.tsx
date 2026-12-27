import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useLocation } from "wouter";
import { useUser } from "@clerk/react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useCreateGame,
  useCreatePlayer,
  useCreateTeam,
  useGetBillingStatus,
  useListPlayers,
  useListTeams,
  getGetGameQueryKey,
  getGetPlayerSummaryQueryKey,
  getListPlayerTeamGroupsQueryKey,
  getListPlayersQueryKey,
  getListTeamGamesQueryKey,
  getListTeamsQueryKey,
} from "@workspace/api-client-react";
import { ArrowLeft, Check, Film, Loader2, Pause, Play, Plus, RotateCcw, RotateCw, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { backgroundUpload } from "@/lib/backgroundUpload";
import { trackActivationMilestone, trackEvent } from "@/lib/analytics";
import {
  EarlyFilmUpload,
  canReadFilm,
  MAX_FILM_BYTES,
  TAG_BUTTONS,
  clearFilmDraft,
  clipWindowMs,
  draftMatchesFile,
  eventsFromTags,
  filmSizeLabel,
  formatFilmClock,
  pointsFromTags,
  readFilmDraft,
  saveFilmDraft,
  statLinesFromTags,
  tagButtonFor,
  type FilmTag,
  type TagKind,
} from "@/lib/filmTagging";

const SPEEDS = [0.5, 1, 1.5, 2] as const;

const KIND_BUTTON: Record<TagKind, string> = {
  made: "bg-green-700 text-white hover:bg-green-600 active:bg-green-800",
  miss: "bg-red-600 text-white hover:bg-red-500 active:bg-red-700",
  other: "bg-muted text-foreground hover:bg-muted/70 active:bg-muted/50",
};
const TAG_BUTTON_ROWS = [
  { className: "grid-cols-2", buttonClassName: "min-h-14 text-base", buttons: TAG_BUTTONS.filter(b => b.kind !== "other") },
  { className: "grid-cols-5", buttonClassName: "min-h-12 text-xs", buttons: TAG_BUTTONS.filter(b => b.kind === "other") },
];
const KIND_DOT: Record<TagKind, string> = {
  made: "bg-green-500",
  miss: "bg-red-500",
  other: "bg-sky-400",
};

function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function newTagId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function errorText(err: unknown, fallback: string) {
  return err instanceof Error ? err.message.replace(/^HTTP \d+ [^:]*:\s*/, "") : fallback;
}

export default function TagFilm() {
  const [, navigate] = useLocation();
  const { user } = useUser();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: billingStatus } = useGetBillingStatus();
  const isPro = billingStatus?.plan === "pro" || billingStatus?.plan === "premium";
  const { data: teams } = useListTeams();
  const { data: players } = useListPlayers();
  const createTeam = useCreateTeam();
  const createPlayer = useCreatePlayer();
  const createGame = useCreateGame();

  const basketballTeams = useMemo(
    () => (teams ?? []).filter(t => !t.sport || t.sport === "basketball"),
    [teams],
  );

  // ── Setup ──────────────────────────────────────────────────────────────────
  const [stage, setStage] = useState<"setup" | "tag">("setup");
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [teamId, setTeamId] = useState("");
  const [newTeamName, setNewTeamName] = useState("");
  const [opponent, setOpponent] = useState("");
  const [date, setDate] = useState(todayIso);
  const [playerIds, setPlayerIds] = useState<number[]>([]);
  const [newPlayerName, setNewPlayerName] = useState("");
  const [startingTag, setStartingTag] = useState(false);

  useEffect(() => {
    if (!teamId && basketballTeams.length === 1) setTeamId(String(basketballTeams[0].id));
  }, [basketballTeams, teamId]);

  // ── Film playback ──────────────────────────────────────────────────────────
  const videoRef = useRef<HTMLVideoElement>(null);
  const [filmUrl, setFilmUrl] = useState<string | null>(null);
  const [durationMs, setDurationMs] = useState(0);
  const [currentMs, setCurrentMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(1);
  const [playbackError, setPlaybackError] = useState(false);
  // Why the film won't play: still finding out, the computer won't hand the
  // file over (macOS asks first for OneDrive and iCloud folders), or the format.
  const [errorCause, setErrorCause] = useState<"checking" | "blocked" | "format">("checking");
  const autoRetriedRef = useRef(false);

  useEffect(() => {
    if (!file) { setFilmUrl(null); return; }
    const url = URL.createObjectURL(file);
    setFilmUrl(url);
    setPlaybackError(false);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  // A new File object over the same film gives the player and the upload a fresh start.
  const reopenFilm = useCallback(() => {
    setFile(f => (f ? new File([f], f.name, { type: f.type, lastModified: f.lastModified }) : f));
  }, []);

  const onFilmError = async () => {
    const failed = file;
    setPlaying(false);
    setErrorCause("checking");
    setPlaybackError(true);
    if (!failed) return;
    const readable = await canReadFilm(failed);
    if (readable && !autoRetriedRef.current) {
      // The first try can fail while the "Allow" question is still on screen.
      autoRetriedRef.current = true;
      reopenFilm();
      return;
    }
    setErrorCause(readable ? "format" : "blocked");
  };

  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = speed;
  }, [speed, filmUrl, stage]);

  // ── Tags ───────────────────────────────────────────────────────────────────
  const [tags, setTags] = useState<FilmTag[]>([]);
  const [activePlayerId, setActivePlayerId] = useState<number | null>(null);
  const [lastTagId, setLastTagId] = useState<string | null>(null);
  const savedRef = useRef(false);

  useEffect(() => {
    if (stage !== "tag" || !file || savedRef.current) return;
    saveFilmDraft({ fileName: file.name, fileSize: file.size, teamId, opponent, date, playerIds, tags });
  }, [stage, file, teamId, opponent, date, playerIds, tags]);

  // Warn before closing the tab with unsaved tags or a film still uploading.
  useEffect(() => {
    if (stage !== "tag") return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (savedRef.current && !backgroundUpload.getSnapshot()) return;
      if (!savedRef.current && tags.length === 0) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [stage, tags.length]);

  // ── Early upload (Pro only: free film never leaves the device) ─────────────
  const earlyUpload = useMemo(() => (file ? new EarlyFilmUpload(file) : null), [file]);
  const earlyProgress = useSyncExternalStore(
    useCallback((cb: () => void) => earlyUpload?.subscribe(cb) ?? (() => {}), [earlyUpload]),
    () => earlyUpload?.progress ?? 0,
    () => 0,
  );

  useEffect(() => {
    if (stage === "tag" && isPro && earlyUpload && !earlyUpload.started && !playbackError) {
      earlyUpload.start();
    }
  }, [stage, isPro, earlyUpload, playbackError]);

  useEffect(() => {
    if (playbackError) earlyUpload?.cancel();
  }, [playbackError, earlyUpload]);

  useEffect(() => () => {
    // Leaving without saving: stop the transfer so no orphan film is stored.
    if (!savedRef.current) earlyUpload?.cancel();
  }, [earlyUpload]);

  // ── Setup handlers ─────────────────────────────────────────────────────────
  const onPickFile = (picked: File | undefined) => {
    setFileError(null);
    if (!picked) return;
    if (!picked.type.startsWith("video/") && !/\.(mp4|mov|m4v|webm)$/i.test(picked.name)) {
      setFileError("That file isn't a video. Pick an MP4 or MOV file.");
      return;
    }
    if (picked.size > MAX_FILM_BYTES) {
      setFileError(`This film is ${filmSizeLabel(picked.size)}. The limit is 4 GB, so trim it or export it at 1080p first.`);
      return;
    }
    autoRetriedRef.current = false;
    setFile(picked);
    const draft = readFilmDraft();
    if (draftMatchesFile(draft, picked) && draft) {
      setTeamId(draft.teamId);
      setOpponent(draft.opponent);
      setDate(draft.date);
      setPlayerIds(draft.playerIds);
      setTags(draft.tags);
      toast({
        title: "Your tags are back",
        description: `Found ${draft.tags.length} tags saved for this film. Pick up where you left off.`,
      });
    }
  };

  const togglePlayer = (id: number) => {
    setPlayerIds(prev => (prev.includes(id) ? prev.filter(p => p !== id) : [...prev, id]));
  };

  const addPlayer = async () => {
    const name = newPlayerName.trim();
    if (!name) return;
    try {
      const p = await createPlayer.mutateAsync({ data: { name } });
      if ((players?.length ?? 0) === 0) {
        trackActivationMilestone("first_player_added", user?.id, user?.createdAt?.getTime(), "record");
      }
      await queryClient.invalidateQueries({ queryKey: getListPlayersQueryKey() });
      setPlayerIds(prev => [...prev, p.id]);
      setNewPlayerName("");
    } catch (err) {
      toast({ title: "Couldn't add the player", description: errorText(err, "Try again."), variant: "destructive" });
    }
  };

  const needsNewTeam = basketballTeams.length === 0;
  const canStart = !!file && !fileError && !!opponent.trim() && !!date && playerIds.length > 0 &&
    (needsNewTeam ? !!newTeamName.trim() : !!teamId);

  const startTagging = async () => {
    if (!canStart) return;
    setStartingTag(true);
    try {
      if (needsNewTeam) {
        const t = await createTeam.mutateAsync({ data: { name: newTeamName.trim(), sport: "basketball" } });
        trackEvent("team_created", { flow: "tag_film", sport: "basketball", has_existing_teams: false });
        await queryClient.invalidateQueries({ queryKey: getListTeamsQueryKey() });
        setTeamId(String(t.id));
      }
      setActivePlayerId(prev => (prev && playerIds.includes(prev) ? prev : playerIds[0]));
      setStage("tag");
      trackEvent("film_tagging_started", { is_pro: isPro, size_mb: Math.round((file?.size ?? 0) / 1048576) });
    } catch (err) {
      toast({ title: "Couldn't create the team", description: errorText(err, "Try again."), variant: "destructive" });
    } finally {
      setStartingTag(false);
    }
  };

  // ── Playback handlers ──────────────────────────────────────────────────────
  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) void v.play().catch(() => {});
    else v.pause();
  }, []);

  const seekBy = useCallback((deltaMs: number) => {
    const v = videoRef.current;
    if (!v) return;
    const max = Number.isFinite(v.duration) ? v.duration : Number.MAX_SAFE_INTEGER;
    v.currentTime = Math.min(max, Math.max(0, v.currentTime + deltaMs / 1000));
    setCurrentMs(v.currentTime * 1000);
  }, []);

  const seekTo = (ms: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = Math.max(0, ms / 1000);
    setCurrentMs(ms);
  };

  const addTag = useCallback((statField: string) => {
    const v = videoRef.current;
    if (!v || activePlayerId == null) return;
    const tag: FilmTag = {
      id: newTagId(),
      playerId: activePlayerId,
      statField,
      videoTimestampMs: Math.round(v.currentTime * 1000),
    };
    setTags(prev => [...prev, tag]);
    setLastTagId(tag.id);
  }, [activePlayerId]);

  const removeTag = (id: string) => setTags(prev => prev.filter(t => t.id !== id));

  // Desktop shortcuts: Space plays/pauses, arrows skip 5 seconds.
  useEffect(() => {
    if (stage !== "tag") return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(el.tagName))) return;
      if (e.key === " ") { e.preventDefault(); togglePlay(); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); seekBy(-5000); }
      else if (e.key === "ArrowRight") { e.preventDefault(); seekBy(5000); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stage, togglePlay, seekBy]);

  // ── Save ───────────────────────────────────────────────────────────────────
  const [saveOpen, setSaveOpen] = useState(false);
  const [teamScoreInput, setTeamScoreInput] = useState("");
  const [opponentScoreInput, setOpponentScoreInput] = useState("");
  const [saving, setSaving] = useState(false);
  const taggedPoints = pointsFromTags(tags);

  const openSave = () => {
    videoRef.current?.pause();
    setTeamScoreInput(prev => prev || String(taggedPoints));
    setSaveOpen(true);
  };

  const saveGame = async ({ withFilm }: { withFilm: boolean }) => {
    const teamScore = Math.max(0, parseInt(teamScoreInput, 10) || 0);
    const opponentScore = Math.max(0, parseInt(opponentScoreInput, 10) || 0);
    const numericTeamId = parseInt(teamId, 10);
    if (!numericTeamId || !file) return;
    setSaving(true);
    const expectedRecordingDurationMs = durationMs > 0 ? Math.round(durationMs) : undefined;
    let gameId: number;
    try {
      const created = await createGame.mutateAsync({
        data: {
          teamId: numericTeamId,
          opponent: opponent.trim(),
          date,
          result: teamScore > opponentScore ? "W" : "L",
          teamScore,
          opponentScore,
          videoObjectPath: null,
          expectedRecordingDurationMs: withFilm ? expectedRecordingDurationMs : undefined,
          stats: statLinesFromTags(tags, playerIds),
          events: eventsFromTags(tags),
        },
      });
      gameId = created.id;
    } catch (err) {
      setSaving(false);
      toast({ title: "Error saving game", description: errorText(err, "Try again."), variant: "destructive" });
      return;
    }

    savedRef.current = true;
    clearFilmDraft();
    trackActivationMilestone("first_game_created", user?.id, user?.createdAt?.getTime(), "record");
    trackEvent("film_tagging_saved", { tags: tags.length, with_film: withFilm });
    playerIds.forEach(pid => {
      queryClient.invalidateQueries({ queryKey: getGetPlayerSummaryQueryKey(pid) });
      queryClient.invalidateQueries({ queryKey: getListPlayerTeamGroupsQueryKey(pid) });
    });
    queryClient.invalidateQueries({ queryKey: getListTeamGamesQueryKey(numericTeamId) });

    if (withFilm && earlyUpload) {
      const opponentName = opponent.trim();
      void backgroundUpload.start(gameId, opponentName, earlyUpload.doUpload, async objectPath => {
        const res = await fetch(`/api/games/${gameId}/video`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ videoObjectPath: objectPath, expectedRecordingDurationMs }),
        });
        if (!res.ok) throw new Error("Failed to attach the film to the game");
        const result = await res.json();
        queryClient.invalidateQueries({ queryKey: getGetGameQueryKey(gameId) });
        queryClient.invalidateQueries({ queryKey: getListTeamGamesQueryKey(numericTeamId) });
        return result;
      });
      toast({
        title: "Stats saved. Your film is still uploading.",
        description: "Keep this tab open until the upload finishes. Clips and the highlight reel are made after that.",
        duration: 20000,
      });
    } else {
      earlyUpload?.cancel();
      toast({ title: "Stats saved", description: "The box score is on your games list." });
    }
    setSaving(false);
    setSaveOpen(false);
    navigate("/games");
  };

  // ── Derived view data ──────────────────────────────────────────────────────
  const playerName = (id: number) => players?.find(p => p.id === id)?.name ?? "Player";
  const recentTags = useMemo(() => [...tags].reverse(), [tags]);
  const activeLine = activePlayerId != null ? statLinesFromTags(tags, [activePlayerId])[0] : null;
  const progressPct = durationMs > 0 ? Math.min(100, (currentMs / durationMs) * 100) : 0;

  // ── Render: setup ──────────────────────────────────────────────────────────
  if (stage === "setup") {
    return (
      <div className="mx-auto w-full max-w-xl space-y-6 pb-24" data-testid="tag-film-setup">
        <div className="space-y-2">
          <h1 className="font-display text-4xl font-bold uppercase leading-none tracking-tight sm:text-5xl">
            Upload game film<span className="text-primary">.</span>
          </h1>
          <p className="text-sm text-muted-foreground sm:text-base">
            Play it back and tap stats as they happen. We cut a clip around every tap, just like a live game.
          </p>
        </div>

        <div className="space-y-3 rounded-xl border bg-card p-4">
          <Label htmlFor="film-file" className="text-sm font-semibold">Game film</Label>
          {file ? (
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-primary/10">
                <Film className="h-5 w-5 text-primary" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold">{file.name}</p>
                <p className="text-xs text-muted-foreground">{filmSizeLabel(file.size)}</p>
              </div>
              <label htmlFor="film-file" className="ml-auto inline-flex min-h-11 cursor-pointer items-center rounded-md border px-3 text-sm hover:bg-muted">
                Change
              </label>
            </div>
          ) : (
            <label htmlFor="film-file" className="flex min-h-24 cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed p-4 text-center hover:bg-muted/40">
              <Upload className="h-6 w-6 text-primary" aria-hidden="true" />
              <span className="text-sm font-semibold">Choose a video file</span>
              <span className="text-xs text-muted-foreground">Phone video, a camcorder file, or film the team shares. MP4 or MOV, up to 4 GB.</span>
            </label>
          )}
          <input
            id="film-file"
            type="file"
            accept="video/*,.mp4,.mov,.m4v"
            className="sr-only"
            onChange={e => { onPickFile(e.target.files?.[0]); e.target.value = ""; }}
            data-testid="input-film-file"
          />
          {fileError && <p className="text-sm text-destructive" role="alert">{fileError}</p>}
        </div>

        <div className="space-y-4 rounded-xl border bg-card p-4">
          {needsNewTeam ? (
            <div className="space-y-1.5">
              <Label htmlFor="film-new-team">Team name</Label>
              <Input id="film-new-team" value={newTeamName} onChange={e => setNewTeamName(e.target.value)} placeholder="Your team" />
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor="film-team">Team</Label>
              <select
                id="film-team"
                value={teamId}
                onChange={e => setTeamId(e.target.value)}
                className="h-11 w-full rounded-md border bg-background px-3 text-sm"
              >
                <option value="">Pick a team</option>
                {basketballTeams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="film-opponent">Opponent</Label>
              <Input id="film-opponent" value={opponent} onChange={e => setOpponent(e.target.value)} placeholder="Opponent" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="film-date">Game date</Label>
              <Input id="film-date" type="date" value={date} onChange={e => setDate(e.target.value)} />
            </div>
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Who are you tracking?</legend>
            <div className="flex flex-wrap gap-2">
              {(players ?? []).map(p => {
                const on = playerIds.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => togglePlayer(p.id)}
                    className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border px-4 text-sm ${on ? "border-primary bg-primary/15 text-foreground" : "hover:bg-muted"}`}
                  >
                    {on && <Check className="h-4 w-4 text-primary" aria-hidden="true" />}
                    {p.name}
                  </button>
                );
              })}
            </div>
            <div className="flex gap-2">
              <Input
                aria-label="New player name"
                value={newPlayerName}
                onChange={e => setNewPlayerName(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void addPlayer(); } }}
                placeholder="Add a player"
              />
              <Button type="button" variant="outline" className="min-h-11 [border-color:rgb(255_255_255/0.2)]" onClick={() => void addPlayer()} disabled={!newPlayerName.trim() || createPlayer.isPending}>
                <Plus className="mr-1 h-4 w-4" aria-hidden="true" /> Add
              </Button>
            </div>
          </fieldset>
        </div>

        <div className="space-y-2 rounded-xl border bg-card p-4 text-sm">
          <p className="font-semibold">What you keep</p>
          <p className="text-muted-foreground"><span className="font-semibold text-foreground">Free:</span> the box score and stats for the game.</p>
          <p className="text-muted-foreground"><span className="font-semibold text-primary">Pro:</span> the film, a clip of every play, and a highlight reel to share.</p>
        </div>

        <Button
          size="lg"
          className="h-14 w-full font-display text-xl uppercase tracking-wider"
          onClick={() => void startTagging()}
          disabled={!canStart || startingTag}
          data-testid="button-start-tagging"
        >
          {startingTag && <Loader2 className="mr-2 h-5 w-5 animate-spin" aria-hidden="true" />}
          Start tagging
        </Button>
      </div>
    );
  }

  // ── Render: tagging ────────────────────────────────────────────────────────
  return (
    <div className="mx-auto w-full max-w-6xl pb-28" data-testid="tag-film-tagging">
      <div className="mb-3 flex items-center gap-2">
        <Button variant="ghost" size="icon" className="h-11 w-11" aria-label="Back to game details" onClick={() => { videoRef.current?.pause(); setStage("setup"); }}>
          <ArrowLeft className="h-5 w-5" aria-hidden="true" />
        </Button>
        <div className="min-w-0">
          <p className="truncate font-semibold">vs. {opponent}</p>
          <p className="text-xs text-muted-foreground">
            {isPro
              ? playbackError ? "Film not opened yet" : earlyProgress >= 100 ? "Film uploaded" : `Film uploading ${earlyProgress}%`
              : "Free plan: stats only, the film stays on this device"}
          </p>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-2">
          <div className="relative overflow-hidden rounded-xl bg-black">
            {filmUrl && (
              <video
                ref={videoRef}
                src={filmUrl}
                className="aspect-video w-full bg-black"
                playsInline
                preload="metadata"
                onClick={togglePlay}
                onLoadedMetadata={e => {
                  const d = e.currentTarget.duration;
                  if (Number.isFinite(d)) setDurationMs(d * 1000);
                  e.currentTarget.playbackRate = speed;
                }}
                onTimeUpdate={e => setCurrentMs(e.currentTarget.currentTime * 1000)}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onError={() => void onFilmError()}
                data-testid="tag-film-video"
              />
            )}
            {playbackError && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/85 p-6 text-center text-sm text-white" role="alert">
                {errorCause === "checking" ? <p>Opening your film.</p> : (
                  <>
                    <p className="max-w-md">
                      {errorCause === "blocked"
                        ? "Your computer didn't let this browser open the film. If it asked for permission, choose Allow and try again. If not, move the film to your Downloads folder and choose it from there."
                        : "This browser can't play this film. Try Safari on a Mac or iPhone, or save the film as an MP4 and choose that."}
                    </p>
                    <div className="flex flex-wrap justify-center gap-2">
                      {errorCause === "blocked" && <Button className="h-11" onClick={reopenFilm}>Try again</Button>}
                      <Button variant="outline" className="h-11 [border-color:rgb(255_255_255/0.4)]" onClick={() => setStage("setup")}>Choose another film</Button>
                    </div>
                  </>
                )}
              </div>
            )}
            <span className="absolute bottom-2 left-2 rounded bg-black/70 px-2 py-1 text-xs font-semibold text-white">
              {formatFilmClock(currentMs)}{durationMs > 0 ? ` / ${formatFilmClock(durationMs)}` : ""}
            </span>
          </div>

          <div className="relative h-6">
            <div className="pointer-events-none absolute inset-x-0 top-2.5 h-1 rounded-full bg-muted" />
            <div className="pointer-events-none absolute left-0 top-2.5 h-1 rounded-full bg-primary" style={{ width: `${progressPct}%` }} />
            {durationMs > 0 && tags.map(t => (
              <div
                key={t.id}
                className={`pointer-events-none absolute top-1 h-4 w-[3px] rounded ${KIND_DOT[tagButtonFor(t.statField)?.kind ?? "other"]}`}
                style={{ left: `${Math.min(100, (t.videoTimestampMs / durationMs) * 100)}%` }}
              />
            ))}
            <input
              type="range"
              min={0}
              max={Math.max(1, Math.round(durationMs))}
              step={100}
              value={Math.round(currentMs)}
              onChange={e => seekTo(Number(e.target.value))}
              aria-label="Film position"
              className="absolute inset-0 h-6 w-full cursor-pointer opacity-0"
            />
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button variant="outline" className="h-11 min-w-20 [border-color:rgb(255_255_255/0.2)]" onClick={() => seekBy(-10000)}>
              <RotateCcw className="mr-1 h-4 w-4" aria-hidden="true" /> 10s
            </Button>
            <Button className="h-14 w-14 rounded-full" onClick={togglePlay} aria-label={playing ? "Pause film" : "Play film"} data-testid="button-play-film">
              {playing ? <Pause className="h-6 w-6" aria-hidden="true" /> : <Play className="h-6 w-6" aria-hidden="true" />}
            </Button>
            <Button variant="outline" className="h-11 min-w-20 [border-color:rgb(255_255_255/0.2)]" onClick={() => seekBy(10000)}>
              10s <RotateCw className="ml-1 h-4 w-4" aria-hidden="true" />
            </Button>
            <div className="flex overflow-hidden rounded-md border border-white/20" role="group" aria-label="Playback speed">
              {SPEEDS.map(s => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={speed === s}
                  onClick={() => setSpeed(s)}
                  className={`h-11 min-w-11 px-2 text-sm ${speed === s ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}
                >
                  {s}x
                </button>
              ))}
            </div>
          </div>
          <p className="hidden text-center text-xs text-muted-foreground lg:block">Space plays or pauses. Arrow keys skip 5 seconds.</p>
        </div>

        <div className="space-y-3">
          {playerIds.length > 1 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Player you are tagging">
              {playerIds.map(id => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={activePlayerId === id}
                  onClick={() => setActivePlayerId(id)}
                  className={`min-h-11 rounded-full border px-4 text-sm ${activePlayerId === id ? "border-primary bg-primary/15" : "hover:bg-muted"}`}
                >
                  {playerName(id)}
                </button>
              ))}
            </div>
          )}

          {/* Made beside Miss for each shot, then everything else in one row. */}
          <div className="space-y-2" data-testid="tag-buttons">
            {TAG_BUTTON_ROWS.map(row => (
              <div key={row.className} className={`grid gap-2 ${row.className}`}>
                {row.buttons.map(b => (
                  <button
                    key={b.statField}
                    type="button"
                    onClick={() => addTag(b.statField)}
                    disabled={playbackError || activePlayerId == null}
                    className={`min-w-0 rounded-lg px-1 font-semibold transition-colors disabled:opacity-40 ${row.buttonClassName} ${KIND_BUTTON[b.kind]}`}
                  >
                    {b.label}
                  </button>
                ))}
              </div>
            ))}
          </div>

          <div className="rounded-xl border bg-card p-3">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {tags.length ? `Tagged (${tags.length})` : "Tagged"}
            </p>
            {tags.length === 0 ? (
              <p className="py-2 text-sm text-muted-foreground">Tap a stat when it happens on the film.</p>
            ) : (
              <ul className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                {recentTags.map(t => {
                  const button = tagButtonFor(t.statField);
                  const clip = clipWindowMs(t.statField, t.videoTimestampMs);
                  return (
                    <li key={t.id} className={`flex items-center gap-2 rounded-lg border px-2 py-1 ${t.id === lastTagId ? "border-primary/50" : ""}`}>
                      <span className={`h-2 w-2 shrink-0 rounded-full ${KIND_DOT[button?.kind ?? "other"]}`} aria-hidden="true" />
                      <button type="button" className="min-h-11 min-w-0 flex-1 text-left" onClick={() => seekTo(clip.startMs)}>
                        <span className="block truncate text-sm font-semibold">
                          {button?.label ?? t.statField} at {formatFilmClock(t.videoTimestampMs)}
                          {playerIds.length > 1 ? ` · ${playerName(t.playerId)}` : ""}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          Clip {formatFilmClock(clip.startMs)} to {formatFilmClock(clip.endMs)}
                        </span>
                      </button>
                      <Button variant="ghost" size="icon" className="h-11 w-11 shrink-0" aria-label={`Remove ${button?.label ?? "tag"} at ${formatFilmClock(t.videoTimestampMs)}`} onClick={() => removeTag(t.id)}>
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>

      <div className="fixed left-0 right-0 z-40 border-t bg-background/95 p-3 backdrop-blur-md bottom-[calc(4rem+env(safe-area-inset-bottom))] md:bottom-0">
        <div className="mx-auto flex max-w-6xl items-center gap-4">
          {activeLine && (
            <div className="flex gap-4 text-xs text-muted-foreground">
              <span><b className="font-display text-2xl text-foreground">{pointsFromTags(tags, activePlayerId ?? undefined)}</b> PTS</span>
              <span><b className="font-display text-2xl text-foreground">{activeLine.rebounds}</b> REB</span>
              <span><b className="font-display text-2xl text-foreground">{activeLine.assists}</b> AST</span>
            </div>
          )}
          <Button size="lg" className="ml-auto h-12 font-display text-lg uppercase tracking-wider" onClick={openSave} data-testid="button-save-film-game">
            Save game
          </Button>
        </div>
      </div>

      <Dialog open={saveOpen} onOpenChange={open => { if (!saving) setSaveOpen(open); }}>
        <DialogContent data-testid="tag-film-save-dialog">
          <DialogHeader>
            <DialogTitle>Save this game</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="film-team-score">Your team's final score</Label>
              <Input id="film-team-score" inputMode="numeric" value={teamScoreInput} onChange={e => setTeamScoreInput(e.target.value.replace(/\D/g, ""))} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="film-opponent-score">{opponent || "Opponent"}</Label>
              <Input id="film-opponent-score" inputMode="numeric" value={opponentScoreInput} onChange={e => setOpponentScoreInput(e.target.value.replace(/\D/g, ""))} />
            </div>
          </div>
          {isPro ? (
            <p className="text-sm text-muted-foreground">
              Your {tags.length} tags save now. The film keeps uploading in the background, so keep this tab open until it finishes.
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              Your {tags.length} tags save as stats. Keeping the film, the clips and the highlight reel is a Pro feature.
            </p>
          )}
          <DialogFooter className="gap-2 sm:gap-2">
            {isPro ? (
              <Button onClick={() => void saveGame({ withFilm: true })} disabled={saving || !teamScoreInput} data-testid="button-confirm-save-film">
                {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                Save game and film
              </Button>
            ) : (
              <>
                <Button
                  variant="outline"
                  onClick={() => window.open("/pricing", "_blank", "noopener")}
                  data-testid="button-film-start-trial"
                >
                  Start free trial
                </Button>
                <Button onClick={() => void saveGame({ withFilm: false })} disabled={saving || !teamScoreInput} data-testid="button-film-save-stats-only">
                  {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                  Save stats only
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
