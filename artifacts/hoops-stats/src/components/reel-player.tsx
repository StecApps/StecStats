import { useEffect, useRef, useState, type CSSProperties, type VideoHTMLAttributes } from "react";
import { StallClock } from "@/lib/stallClock";

interface ReelPlayerProps extends Omit<VideoHTMLAttributes<HTMLVideoElement>, "src"> {
  src: string;
  /** Address of the lighter copy, or null when this reel has none. */
  getLightSrc: () => Promise<string | null>;
}

/** A reel saved with your account keeps its lighter copy next to it. Older reels have none. */
export async function savedLightReelSrc(reelObjectPath: string): Promise<string | null> {
  const res = await fetch(`/api/storage/objects-signed-url/${reelObjectPath.replace(/^\/objects\//, "")}.hls/light.mp4`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("Could not look up the lighter copy");
  return ((await res.json()) as { url: string }).url;
}

/**
 * Plays a reel in full quality. When the connection can't keep up, it carries
 * on from the same spot in the lighter copy, and the viewer can switch back.
 */
export default function ReelPlayer(props: ReelPlayerProps) {
  return <Player key={props.src} {...props} />;
}

function Player({ src, getLightSrc, onError, style, ...video }: ReelPlayerProps) {
  const ref = useRef<HTMLVideoElement>(null);
  const [lightSrc, setLightSrc] = useState<string | null>(null);
  // Keeps the page still while the other copy opens.
  const [heldHeight, setHeldHeight] = useState<number>();
  const resume = useRef<{ time: number; play: boolean; rate: number } | null>(null);
  const settled = useRef(false);
  /**
   * The page is starting the video by itself. Browsers hold it back until they
   * expect to play it through, which on a slow connection can take a minute.
   */
  const opening = useRef(false);
  const lastData = useRef(0);
  const switchTo = (next: string | null) => {
    const v = ref.current;
    if (!v) return;
    // A copy that never opened has no position of its own.
    resume.current ??= { time: v.currentTime, play: !v.paused || opening.current, rate: v.playbackRate };
    opening.current = false;
    setHeldHeight(v.clientHeight);
    setLightSrc(next);
  };
  const goLight = async () => {
    // A phone that is waiting for a tap before it loads anything isn't slow.
    if (settled.current || (ref.current?.paused && Date.now() - lastData.current > 1500)) return;
    settled.current = true;
    try {
      const next = await getLightSrc();
      if (next && ref.current) switchTo(next);
    } catch {
      settled.current = false; // No answer: ask again if it keeps stopping.
    }
  };
  const latest = useRef(goLight);
  latest.current = goLight;
  const [clock] = useState(() => new StallClock(() => void latest.current()));
  useEffect(() => () => clock.reset(), [clock]);
  // Changing the address stops the video, and some browsers load nothing until it plays.
  useEffect(() => {
    if (resume.current?.play) ref.current?.play().catch(() => { /* the viewer can press Play */ });
  }, [lightSrc]);

  const held: CSSProperties | undefined = heldHeight ? { ...style, height: heldHeight } : style;
  return (
    <>
      <video
        {...video}
        ref={ref}
        src={lightSrc ?? src}
        preload={lightSrc || heldHeight ? "auto" : video.preload}
        style={held}
        onPlay={(e) => { if (e.currentTarget.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) clock.waiting(); }}
        onWaiting={(e) => { if (!e.currentTarget.paused) clock.waiting(); }}
        onProgress={(e) => {
          const v = e.currentTarget;
          lastData.current = Date.now();
          if (v.autoplay && v.paused && v.played.length === 0 && v.readyState < HTMLMediaElement.HAVE_ENOUGH_DATA) {
            opening.current = true;
            clock.waiting();
          }
        }}
        onCanPlay={() => { if (!opening.current) clock.flowing(); }}
        onCanPlayThrough={() => { opening.current = false; clock.flowing(); }}
        onPlaying={() => { opening.current = false; clock.flowing(); }}
        onPause={() => clock.flowing()}
        onEnded={() => clock.flowing()}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          const from = resume.current;
          resume.current = null;
          setHeldHeight(undefined);
          if (!from) return;
          v.currentTime = from.time;
          v.playbackRate = from.rate;
        }}
        onError={(e) => {
          clock.reset();
          if (lightSrc) switchTo(null);
          else onError?.(e);
        }}
      />
      {lightSrc && (
        <p className="px-1 py-2 text-xs text-muted-foreground" role="status">
          Your connection is slow, so this is a lighter copy.{" "}
          <button type="button" className="font-semibold text-primary underline underline-offset-2" onClick={() => switchTo(null)}>
            Play full quality
          </button>
        </p>
      )}
    </>
  );
}
