/**
 * When a viewer closes a video before storage has answered, the storage client
 * tries to pipe its late answer into the closed stream and throws where nobody
 * can catch it. Node then ends the whole server, which cuts off everyone's live
 * viewers and uploads. The request is already over, so nothing is lost
 * by carrying on.
 */
export function isAbortedStorageRead(error: unknown): boolean {
  const { code, stack } = (error ?? {}) as { code?: unknown; stack?: unknown };
  return code === "ERR_STREAM_UNABLE_TO_PIPE" && typeof stack === "string" && stack.includes("@google-cloud/storage");
}

export function installCrashGuard(log: { warn: (o: object, m: string) => void; fatal: (o: object, m: string) => void }): void {
  process.on("uncaughtException", (err) => {
    if (isAbortedStorageRead(err)) {
      log.warn({ err }, "A video request was closed before storage answered");
      return;
    }
    // Anything else keeps Node's normal behaviour: stop, and let the host restart.
    log.fatal({ err }, "Uncaught exception");
    process.exit(1);
  });
}
