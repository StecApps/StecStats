/** Finalized capture must stay stopped, but its save must remain retryable. */
export async function runScorekeeperSave(actions: {
  saving: boolean;
  finalized: boolean;
  save: () => Promise<void>;
  retry: () => Promise<void>;
  busy: () => void;
}): Promise<void> {
  if (actions.saving) { actions.busy(); return; }
  await (actions.finalized ? actions.retry() : actions.save());
}

/** Leaving is not cancellation. Only navigate after durable recovery is known. */
export async function leaveScorekeeperUpload(actions: {
  persist: () => Promise<void>;
  leave: () => void;
}): Promise<void> {
  await actions.persist();
  actions.leave();
}

/** Hold recovery before cancelling; drain the old save before offering retry. */
export async function cancelScorekeeperUpload(actions: {
  holdRecovery: () => void;
  cancel: () => void;
  settled: Promise<unknown> | null;
}): Promise<void> {
  actions.holdRecovery();
  actions.cancel();
  // The save handler owns its error feedback; cancellation only waits for it.
  await actions.settled?.catch(() => {});
}
