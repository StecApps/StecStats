import { describe, expect, it, vi } from "vitest";
import {
  EarlyFilmUpload,
  FILM_DRAFT_KEY,
  canReadFilm,
  clipWindowMs,
  draftMatchesFile,
  eventsFromTags,
  formatFilmClock,
  pointsFromTags,
  readFilmDraft,
  saveFilmDraft,
  statLinesFromTags,
  type FilmTag,
} from "./filmTagging";

const tag = (statField: string, ms: number, playerId = 1): FilmTag => ({ id: `${statField}-${ms}`, playerId, statField, videoTimestampMs: ms });

class MemoryStorage {
  private data = new Map<string, string>();
  get length() { return this.data.size; }
  clear() { this.data.clear(); }
  getItem(k: string) { return this.data.get(k) ?? null; }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  removeItem(k: string) { this.data.delete(k); }
  setItem(k: string, v: string) { this.data.set(k, v); }
}

describe("statLinesFromTags", () => {
  it("counts a made shot as an attempt and a miss as an attempt only", () => {
    const [line] = statLinesFromTags([
      tag("twoMade", 1000), tag("twoAttempted", 2000), tag("threeMade", 3000),
      tag("ftMade", 4000), tag("ftAttempted", 5000), tag("rebounds", 6000), tag("assists", 7000),
    ], [1]);
    expect(line).toMatchObject({
      playerId: 1, twoMade: 1, twoAttempted: 2, threeMade: 1, threeAttempted: 1,
      ftMade: 1, ftAttempted: 2, rebounds: 1, assists: 1, steals: 0,
    });
  });

  it("keeps a zero line for a tracked player with no tags", () => {
    const lines = statLinesFromTags([tag("steals", 1000, 2)], [1, 2]);
    expect(lines.map(l => [l.playerId, l.steals])).toEqual([[1, 0], [2, 1]]);
  });
});

describe("points and events", () => {
  const tags = [tag("threeMade", 9000), tag("twoMade", 2000), tag("ftMade", 5000, 2), tag("twoAttempted", 1000)];

  it("adds points per player or for everyone", () => {
    expect(pointsFromTags(tags)).toBe(6);
    expect(pointsFromTags(tags, 1)).toBe(5);
  });

  it("sends events in film order with delta 1", () => {
    expect(eventsFromTags(tags).map(e => [e.statField, e.videoTimestampMs, e.delta])).toEqual([
      ["twoAttempted", 1000, 1], ["twoMade", 2000, 1], ["ftMade", 5000, 1], ["threeMade", 9000, 1],
    ]);
  });
});

describe("clip windows and clock", () => {
  it("uses 9 s before and 2 s after, 3 and 1 for free throws", () => {
    expect(clipWindowMs("twoMade", 20000)).toEqual({ startMs: 11000, endMs: 22000 });
    expect(clipWindowMs("ftAttempted", 20000)).toEqual({ startMs: 17000, endMs: 21000 });
    expect(clipWindowMs("threeMade", 4000).startMs).toBe(0);
  });

  it("formats minutes and hours", () => {
    expect(formatFilmClock(0)).toBe("0:00");
    expect(formatFilmClock(65_400)).toBe("1:05");
    expect(formatFilmClock(3_725_000)).toBe("1:02:05");
  });
});

describe("film draft", () => {
  it("round-trips and matches only the same file", () => {
    const storage = new MemoryStorage() as unknown as Storage;
    saveFilmDraft({ fileName: "game.mp4", fileSize: 42, teamId: "3", opponent: "Lions", date: "2026-12-20", playerIds: [1], tags: [tag("twoMade", 1000)] }, storage);
    const draft = readFilmDraft(storage);
    expect(draft?.opponent).toBe("Lions");
    expect(draftMatchesFile(draft, { name: "game.mp4", size: 42 })).toBe(true);
    expect(draftMatchesFile(draft, { name: "game.mp4", size: 43 })).toBe(false);
  });

  it("drops a draft older than a week", () => {
    const storage = new MemoryStorage() as unknown as Storage;
    saveFilmDraft({ fileName: "a.mp4", fileSize: 1, teamId: "1", opponent: "x", date: "2026-12-01", playerIds: [1], tags: [tag("twoMade", 1)] }, storage);
    expect(readFilmDraft(storage, Date.now() + 8 * 24 * 60 * 60 * 1000)).toBeNull();
    expect(storage.getItem(FILM_DRAFT_KEY)).toBeNull();
  });
});

describe("EarlyFilmUpload", () => {
  it("hands the running transfer to the saved game instead of uploading twice", async () => {
    let finish!: (path: string) => void;
    const upload = vi.fn((_blob: Blob, onProgress?: (pct: number) => void) => {
      onProgress?.(40);
      return new Promise<string>(resolve => { finish = resolve; });
    });
    const early = new EarlyFilmUpload(new Blob(["film"]), upload as any);
    early.start();
    const seen: number[] = [];
    const pending = early.doUpload(pct => seen.push(pct), new AbortController().signal);
    finish("/objects/uploads/1/film");
    await expect(pending).resolves.toBe("/objects/uploads/1/film");
    expect(upload).toHaveBeenCalledTimes(1);
    expect(seen[0]).toBe(40);
  });

  it("starts a fresh upload when the early one failed", async () => {
    const upload = vi.fn()
      .mockRejectedValueOnce(new Error("Network error"))
      .mockResolvedValueOnce("/objects/uploads/1/retry");
    const early = new EarlyFilmUpload(new Blob(["film"]), upload as any);
    early.start();
    await new Promise(r => setTimeout(r, 0));
    await expect(early.doUpload(() => {}, new AbortController().signal)).resolves.toBe("/objects/uploads/1/retry");
    expect(upload).toHaveBeenCalledTimes(2);
  });

  it("uploads on demand when tagging never started one", async () => {
    const upload = vi.fn().mockResolvedValue("/objects/uploads/1/late");
    const early = new EarlyFilmUpload(new Blob(["film"]), upload as any);
    await expect(early.doUpload(() => {}, new AbortController().signal)).resolves.toBe("/objects/uploads/1/late");
    expect(upload).toHaveBeenCalledTimes(1);
  });
});

describe("canReadFilm", () => {
  it("tells a film the computer won't open from one in a format the browser can't play", async () => {
    await expect(canReadFilm(new Blob(["film"]))).resolves.toBe(true);
    const refused = { slice: () => ({ arrayBuffer: () => Promise.reject(new DOMException("denied", "NotReadableError")) }) };
    await expect(canReadFilm(refused as unknown as Blob)).resolves.toBe(false);
  });
});
