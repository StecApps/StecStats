export type ReelKind = 'highlight' | 'lowlight';

/** Persist acceptance separately: retrying one reel must not regenerate another. */
export async function startGameReels(
  gameId: number,
  request: (kind: ReelKind) => Promise<Response>,
  accepted: Partial<Record<ReelKind, boolean>> = {},
  onAccepted: (kind: ReelKind) => Promise<void> = async () => {},
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<void> {
  const results = await Promise.allSettled((['highlight', 'lowlight'] as const).map(async (kind) => {
    if (accepted[kind]) return;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await request(kind);
        let noPlays = false;
        if (res.status === 400) {
          const body = await res.json().catch(() => ({}));
          noPlays = /no (?:eligible |highlight-worthy |highlight |lowlight )?(?:moments|plays|events)|no missed shots|no positive/i
            .test(String(body.error ?? body.message ?? ''));
        }
        if (!res.ok && !noPlays) throw new Error(`${kind} request failed (HTTP ${res.status}) for game ${gameId}`);
        await onAccepted(kind);
        return;
      } catch (error) {
        if (attempt === 2) throw error;
        await sleep(1000 * 2 ** attempt);
      }
    }
  }));
  const failure = results.find((result) => result.status === 'rejected');
  if (failure?.status === 'rejected') throw failure.reason;
}
