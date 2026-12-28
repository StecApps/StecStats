import { PassThrough, Readable, pipeline } from "node:stream";
import { describe, expect, it } from "vitest";
import { isAbortedStorageRead } from "../abortedStorageRead";

function lateAnswerError(from: string): Error {
  const closed = new PassThrough();
  closed.destroy();
  try { pipeline(Readable.from(["video"]), closed, () => {}); } catch (err) {
    (err as Error).stack = `${(err as Error).stack}\n    at onResponse (/app/node_modules/${from}/file.js:1079:13)`;
    return err as Error;
  }
  const err = Object.assign(new Error("Cannot pipe to a closed or destroyed stream"), { code: "ERR_STREAM_UNABLE_TO_PIPE" });
  err.stack = `Error: ${err.message}\n    at onResponse (/app/node_modules/${from}/file.js:1079:13)`;
  return err;
}

describe("closing a video early", () => {
  it("is recognised when it comes from the storage client", () => {
    expect(isAbortedStorageRead(lateAnswerError("@google-cloud/storage"))).toBe(true);
  });
  it("does not hide any other crash", () => {
    expect(isAbortedStorageRead(lateAnswerError("something-else"))).toBe(false);
    expect(isAbortedStorageRead(new Error("@google-cloud/storage failed"))).toBe(false);
    expect(isAbortedStorageRead(null)).toBe(false);
  });
});
