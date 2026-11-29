export const WEAK_POLLS_TO_SHOW = 3;
export const HEALTHY_POLLS_TO_CLEAR = 4;

export type WeakConnectionState = {
  weakStreak: number;
  healthyStreak: number;
  visible: boolean;
};

export function initialWeakConnectionState(): WeakConnectionState {
  return { weakStreak: 0, healthyStreak: 0, visible: false };
}

export function observeWeakConnection(
  state: WeakConnectionState,
  weak: boolean,
): WeakConnectionState {
  if (weak) {
    const weakStreak = state.weakStreak + 1;
    return {
      weakStreak,
      healthyStreak: 0,
      visible: state.visible || weakStreak >= WEAK_POLLS_TO_SHOW,
    };
  }

  const healthyStreak = state.healthyStreak + 1;
  return {
    weakStreak: 0,
    healthyStreak,
    visible: state.visible && healthyStreak < HEALTHY_POLLS_TO_CLEAR,
  };
}

export function isDailyQualityWeak(value: unknown): boolean | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value <= 1;
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return null;
  if (/^(poor|very poor|bad|low|critical|1|0)$/.test(normalized)) return true;
  if (/^(excellent|good|fair|healthy|high|2|3|4|5)$/.test(normalized)) return false;
  return null;
}
