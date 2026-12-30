import { describe, expect, it } from "vitest";
import { MediaJobQueue, type MediaJobLane } from "../mediaJobQueue";

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function harness(maxWait = 1000) {
  let clock = 1_000_000;
  const order: string[] = [];
  const releases: Array<() => void> = [];
  const queue = new MediaJobQueue(maxWait, () => clock);
  return {
    order,
    tick: (ms: number) => { clock += ms; },
    add: (name: string, lane?: MediaJobLane) => {
      void queue.acquire(lane).then((release) => { order.push(name); releases.push(release); });
    },
    finish: async () => { releases.shift()!(); await settle(); },
  };
}

describe("MediaJobQueue", () => {
  it("runs one job at a time in order", async () => {
    const h = harness();
    h.add("a"); h.add("b");
    await settle();
    expect(h.order).toEqual(["a"]);
    await h.finish();
    expect(h.order).toEqual(["a", "b"]);
  });

  it("puts requested work ahead of waiting background copies", async () => {
    const h = harness();
    h.add("copy 1", "background");
    h.add("copy 2", "background");
    h.add("clip 1");
    h.add("clip 2");
    await settle();
    await h.finish(); await h.finish(); await h.finish();
    expect(h.order).toEqual(["copy 1", "clip 1", "clip 2", "copy 2"]);
  });

  it("gives one overdue background copy a turn, not all of them", async () => {
    const h = harness(1000);
    h.add("clip 1");
    h.add("copy 1", "background");
    h.add("copy 2", "background");
    h.add("clip 2"); h.add("clip 3");
    await settle();
    h.tick(1500);
    await h.finish(); await h.finish(); await h.finish(); await h.finish();
    expect(h.order).toEqual(["clip 1", "copy 1", "clip 2", "clip 3", "copy 2"]);
  });

  it("ignores a second release", async () => {
    const queue = new MediaJobQueue(1000);
    const release = await queue.acquire();
    let second = false; let third = false;
    void queue.acquire().then(() => { second = true; });
    void queue.acquire().then(() => { third = true; });
    release(); release();
    await settle();
    expect([second, third]).toEqual([true, false]);
  });
});
