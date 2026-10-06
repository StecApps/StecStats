import type { Readable } from "node:stream";
import { brandedInitHeader } from "./brandedFilmInitHeader";

/** Rewrite only the tiny HLS initialization movie, never frames or the stored movie.
 * Legacy VFR copies advertise a 15360fps SPS clock. Normalize that declaration
 * to 30fps while keeping the ORIGINAL track timescales used by every fragment. */
export async function normalizeBrandedInit(header: Buffer): Promise<Buffer> {
  return brandedInitHeader(header);
}

const cache = new Map<string, { expires: number; init: Promise<Buffer> }>();
export async function getBrandedInit(key: string, size: number, read: (start: number, end: number) => Readable): Promise<Buffer> {
  const prior = cache.get(key);
  if (prior && prior.expires > Date.now()) return prior.init;
  const init = (async () => {
    const chunks: Buffer[] = []; let length = 0;
    for await (const chunk of read(0, Math.min(size - 1, 65_535))) {
      length += chunk.length;
      if (length > 65_536) throw new Error("Initialization read exceeded its bound");
      chunks.push(Buffer.from(chunk));
    }
    return normalizeBrandedInit(Buffer.concat(chunks));
  })();
  if (cache.size >= 64) cache.delete(cache.keys().next().value!);
  const entry = { expires: Date.now() + 300_000, init };
  cache.set(key, entry);
  try { return await init; }
  catch (err) { if (cache.get(key) === entry) cache.delete(key); throw err; }
}
