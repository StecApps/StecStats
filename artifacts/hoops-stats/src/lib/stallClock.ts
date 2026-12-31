/**
 * Decides when a video is stopping too often for the viewer's connection.
 *
 * It adds up the time spent waiting for the next part of the video. The first
 * second of every wait is free, because a healthy connection also pauses
 * briefly when a video starts or the viewer jumps to another spot.
 */
export class StallClock {
  private waitingSince: number | null = null;
  private waited = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly onSlow: () => void,
    private readonly limitMs = 4000,
    private readonly freeMs = 1000,
  ) {}

  waiting(): void {
    if (this.waitingSince !== null) return;
    this.waitingSince = Date.now();
    this.timer = setTimeout(() => {
      this.reset();
      this.onSlow();
    }, this.freeMs + this.limitMs - this.waited);
  }

  flowing(): void {
    if (this.waitingSince === null) return;
    this.waited += Math.max(0, Date.now() - this.waitingSince - this.freeMs);
    this.waitingSince = null;
    clearTimeout(this.timer);
  }

  reset(): void {
    clearTimeout(this.timer);
    this.waitingSince = null;
    this.waited = 0;
  }
}
