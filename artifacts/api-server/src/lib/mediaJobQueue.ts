/**
 * One-at-a-time queue for ffmpeg work with two lanes.
 *
 * Only one encode may run at once (memory and a single CPU). A reel is about
 * twenty short jobs, so with a plain first-come queue the background website
 * copies of other games took a turn between every one of them and a reel took
 * hours. Requested work now goes first. A background job that has waited longer
 * than `maxBackgroundWaitMs` still gets one turn, so playback copies keep moving.
 */
export type MediaJobLane = "requested" | "background";

type Waiting = { start: () => void; since: number };

export class MediaJobQueue {
  private running = false;
  private readonly requested: Waiting[] = [];
  private readonly background: Waiting[] = [];
  private lastBackgroundTurn = 0;

  constructor(
    private readonly maxBackgroundWaitMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Resolves with a release function once it is this job's turn. */
  acquire(lane: MediaJobLane = "requested"): Promise<() => void> {
    return new Promise((resolve) => {
      const start = () => {
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          this.running = false;
          this.next();
        });
      };
      (lane === "background" ? this.background : this.requested).push({ start, since: this.now() });
      this.next();
    });
  }

  private next(): void {
    if (this.running) return;
    const waiting = this.background[0];
    // Measured from the last background turn as well, so several overdue
    // copies cannot run back to back in front of a requested reel.
    const overdue = waiting !== undefined
      && this.now() - Math.max(waiting.since, this.lastBackgroundTurn) >= this.maxBackgroundWaitMs;
    const fromBackground = waiting !== undefined && (overdue || this.requested.length === 0);
    const job = fromBackground ? this.background.shift() : this.requested.shift();
    if (!job) return;
    this.running = true;
    if (fromBackground) this.lastBackgroundTurn = this.now();
    job.start();
  }
}
