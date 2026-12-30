/**
 * Lets a page offer "Report an issue" with a button of its own, for places
 * where the floating one would be in the way (over a live video). While such a
 * button is on screen the floating one hides.
 */
type State = { hosts: number; requests: number };

let state: State = { hosts: 0, requests: 0 };
const listeners = new Set<() => void>();

function update(next: Partial<State>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

export function getFeedbackState(): State {
  return state;
}

export function subscribeFeedback(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Call while the page shows its own button; returns the clean-up. */
export function hostFeedbackButton(): () => void {
  update({ hosts: state.hosts + 1 });
  let done = false;
  return () => {
    if (done) return;
    done = true;
    update({ hosts: state.hosts - 1 });
  };
}

export function requestFeedback() {
  update({ requests: state.requests + 1 });
}
