/** Expected encoder-active time only. Not proof that frames were captured. */
export class RecordingCaptureClock {
  private startedAt: number | null = null;
  private total = 0;
  reset() { this.startedAt = null; this.total = 0; }
  start(now = Date.now()) { if (this.startedAt === null) this.startedAt = now; }
  stop(now = Date.now()) {
    if (this.startedAt !== null) this.total += Math.max(0, now - this.startedAt);
    this.startedAt = null;
  }
  duration(now = Date.now()) {
    return Math.min(2147483647, Math.round(this.total + (this.startedAt === null ? 0 : Math.max(0, now - this.startedAt))));
  }
}
