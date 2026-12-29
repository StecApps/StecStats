import { Readable, Writable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectStorageService } from "../objectStorage";

type Stored = { data: Buffer; generation: number; contentType: string };
const stored = new Map<string, Stored>();
let combine: "works" | "refused" | "answer lost" = "works";
let cutShort = false;
let copies = 0;

const file = (name: string): any => ({
  name, bucket, metadata: {},
  getMetadata: async () => { const f = stored.get(name)!; return [{ size: String(f.data.length), generation: String(f.generation), contentType: f.contentType }]; },
  save: async (data: Buffer) => { put(name, data, "application/octet-stream"); },
  delete: async () => { stored.delete(name); },
  createReadStream: () => Readable.from([stored.get(name)!.data.subarray(0, cutShort ? 3 : undefined)]),
  createWriteStream: (o: any) => {
    copies++;
    const chunks: Buffer[] = [];
    return new Writable({
      write(c, _e, cb) { chunks.push(c); cb(); },
      final(cb) { if (stored.get(name)!.generation !== o.preconditionOpts.ifGenerationMatch) return cb(new Error("changed")); put(name, Buffer.concat(chunks), o.metadata.contentType); cb(); },
    });
  },
});
const put = (name: string, data: Buffer, contentType: string) => stored.set(name, { data, contentType, generation: (stored.get(name)?.generation ?? 0) + 1 });
const bucket: any = {
  file,
  combine: async (sources: any[], target: any, o: any) => {
    if (combine === "refused") throw new Error("403");
    expect(o.ifGenerationMatch).toBe(stored.get(target.name)!.generation);
    put(target.name, Buffer.concat(sources.map((s) => stored.get(s.name)!.data)), target.metadata.contentType);
    if (combine === "answer lost") throw new Error("socket hang up");
  },
};

describe("putting bytes around a stored film", () => {
  const storage = new ObjectStorageService() as any;
  const wrap = () => storage.wrapObjectEntity("/objects/film", 1, Buffer.from("head-"), Buffer.from("-tail"));
  const film = () => ({ text: stored.get("film")!.data.toString(), type: stored.get("film")!.contentType });
  beforeEach(() => {
    stored.clear(); put("film", Buffer.from("film"), "video/mp4");
    combine = "works"; cutShort = false; copies = 0;
    vi.spyOn(storage, "assertOwnerUploadWritable").mockResolvedValue(undefined);
    vi.spyOn(storage, "getObjectEntityFile").mockResolvedValue(file("film"));
  });

  it("lets storage do it, and also when only the answer gets lost", async () => {
    for (combine of ["works", "answer lost"] as const) {
      put("film", Buffer.from("film"), "video/mp4");
      await wrap();
      expect(film()).toEqual({ text: "head-film-tail", type: "video/mp4" });
    }
    expect(copies).toBe(0);
    expect([...stored.keys()]).toEqual(["film"]);
  });

  it("copies when storage refuses", async () => {
    combine = "refused";
    await wrap();
    expect(film()).toEqual({ text: "head-film-tail", type: "video/mp4" });
    expect([...stored.keys()]).toEqual(["film"]);
  });

  it("keeps the film as it was when the copy is cut short", async () => {
    combine = "refused"; cutShort = true;
    await expect(wrap()).rejects.toThrow("cut short");
    expect(film()).toEqual({ text: "film", type: "video/mp4" });
    expect([...stored.keys()]).toEqual(["film"]);
  });
});
