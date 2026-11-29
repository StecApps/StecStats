import {
  HEALTHY_POLLS_TO_CLEAR,
  initialWeakConnectionState,
  isDailyQualityWeak,
  observeWeakConnection,
  WEAK_POLLS_TO_SHOW,
} from '../lib/weakConnectionWarning';

describe('weak Live connection warning hysteresis', () => {
  test('ignores a brief weak blip and shows only after sustained poor quality', () => {
    let state = initialWeakConnectionState();
    state = observeWeakConnection(state, true);
    expect(state.visible).toBe(false);

    state = observeWeakConnection(state, false);
    expect(state.visible).toBe(false);

    for (let i = 0; i < WEAK_POLLS_TO_SHOW; i += 1) {
      state = observeWeakConnection(state, true);
    }
    expect(state.visible).toBe(true);
  });

  test('keeps the warning through a short recovery and clears after sustained healthy quality', () => {
    let state = initialWeakConnectionState();
    for (let i = 0; i < WEAK_POLLS_TO_SHOW; i += 1) {
      state = observeWeakConnection(state, true);
    }
    state = observeWeakConnection(state, false);
    expect(state.visible).toBe(true);

    for (let i = 1; i < HEALTHY_POLLS_TO_CLEAR - 1; i += 1) {
      state = observeWeakConnection(state, false);
      expect(state.visible).toBe(true);
    }
    state = observeWeakConnection(state, false);
    expect(state.visible).toBe(true);
    state = observeWeakConnection(state, false);
    expect(state.visible).toBe(false);
  });

  test('recognizes Daily quality values while ignoring unknown values', () => {
    expect(isDailyQualityWeak('poor')).toBe(true);
    expect(isDailyQualityWeak(1)).toBe(true);
    expect(isDailyQualityWeak('excellent')).toBe(false);
    expect(isDailyQualityWeak('not-reported')).toBeNull();
  });
});
