import { File } from "@google-cloud/storage";
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";

/**
 * Reads stored files over a connection of their own.
 *
 * The storage library keeps one pool of connections, and when any reader stops
 * early (a viewer closes a video, ffmpeg jumps to another moment) it destroys
 * that whole pool. Every other read under way then goes silent without an
 * error, and uploads break off with "socket hang up". Clips and streaming
 * copies of long games hung on this until they ran into their time limits.
 *
 * A read here closes only its own connection, goes on where it was when the
 * connection drops or goes quiet, and fails out loud when that doesn't help.
 */
const QUIET_MS = 30_000;
const MAX_TRIES = 5;

type ReadOptions = { start?: number; end?: number };
type Limits = { quietMs?: number; retryMs?: number };

class StorageReadError extends Error {
  constructor(message: string, readonly code?: number | string) { super(message); this.name = "StorageReadError"; }
}

export function readStored(file: File, options: ReadOptions = {}, limits: Limits = {}): Readable {
  const { quietMs = QUIET_MS, retryMs = 500 } = limits;
  const from = options.start ?? 0;
  const ranged = options.start != null || options.end != null;
  let request: http.ClientRequest | null = null;
  let stopped = false;
  let generation = file.generation == null ? null : String(file.generation);
  let last = options.end ?? null; // the last byte wanted, known for sure after the first answer
  let received = 0;

  const open = async (): Promise<http.IncomingMessage> => {
    const base = file.storage.apiEndpoint.replace(/\/$/, "");
    const url = new URL(`${base}/storage/v1/b/${encodeURIComponent(file.bucket.name)}/o/${encodeURIComponent(file.name)}`);
    url.searchParams.set("alt", "media");
    if (generation) url.searchParams.set("generation", generation);
    const auth = new Headers(await file.storage.authClient.getRequestHeaders(url.href) as Record<string, string>);
    if (stopped) throw new StorageReadError("The read was stopped");
    const headers: Record<string, string> = { ...Object.fromEntries(auth), "cache-control": "no-store" };
    if (ranged || received > 0) headers.range = `bytes=${from + received}-${last ?? ""}`;
    return new Promise((resolve, reject) => {
      // agent: false gives this request a connection that nothing else uses.
      request = (url.protocol === "http:" ? http : https).get(url, { headers, agent: false }, resolve);
      const timer = setTimeout(() => request?.destroy(new StorageReadError("Storage did not answer")), quietMs);
      request.once("response", () => clearTimeout(timer));
      request.on("error", (err) => { clearTimeout(timer); reject(err); });
    });
  };

  const nextOrQuiet = <T>(next: Promise<T>): Promise<T> => {
    let timer: NodeJS.Timeout | undefined;
    // Only runs while a reader is waiting, so a slow reader is never cut off.
    const quiet = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new StorageReadError("Storage went quiet")), quietMs); });
    return Promise.race([next, quiet]).finally(() => clearTimeout(timer));
  };

  async function* bytes(): AsyncGenerator<Buffer> {
    for (let tries = 1; ; tries++) {
      let answer: http.IncomingMessage | null = null;
      try {
        answer = await open();
        const status = answer.statusCode ?? 0;
        if (status === 416 && from + received > 0 && received > 0) return;
        if (status !== 200 && status !== 206) {
          answer.resume();
          throw new StorageReadError(`Storage answered ${status}`, status);
        }
        if (status === 200 && from + received > 0) throw new StorageReadError("Storage ignored the requested range");
        generation ??= (answer.headers["x-goog-generation"] as string | undefined) ?? null;
        const length = Number(answer.headers["content-length"]);
        // Storage may have less than was asked for: the end of the file.
        if (Number.isFinite(length)) last = from + received + length - 1;
        const chunks = answer[Symbol.asyncIterator]();
        while (true) {
          const { value, done } = await nextOrQuiet(chunks.next() as Promise<IteratorResult<Buffer>>);
          if (done) break;
          received += value.length;
          tries = 1;
          yield value;
        }
        if (last == null || from + received > last) return;
        throw new StorageReadError("The connection to storage ended early");
      } catch (err) {
        const status = err instanceof StorageReadError && typeof err.code === "number" ? err.code : null;
        const pointless = status != null && status < 500 && status !== 408 && status !== 429;
        if (stopped || pointless || tries >= MAX_TRIES) throw err;
        await new Promise((done) => setTimeout(done, retryMs * 2 ** (tries - 1)));
        if (stopped) throw err;
      } finally {
        answer?.destroy();
        request?.destroy();
      }
    }
  }

  const stream = Readable.from(bytes(), { objectMode: false, highWaterMark: 256 * 1024 });
  stream.once("close", () => { stopped = true; request?.destroy(); });
  return stream;
}

/** Makes every read of a stored file, `download()` included, use readStored. */
export function giveReadsTheirOwnConnection(): void {
  File.prototype.createReadStream = function (this: File, options?: ReadOptions) {
    return readStored(this, options);
  };
}
