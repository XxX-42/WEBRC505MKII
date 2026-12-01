import { readonly, shallowRef } from 'vue';
import {
  DEFAULT_RC505_LOOP_STATUS_COLORS, RC505_LOOP_STATUS_PALETTE,
  type Rc505LoopStatusColor, type Rc505LoopStatusColors, type Rc505LoopStatusState,
} from '../ui/rc505/rc505ControlTypes';

const STORAGE_KEY = 'webrc505_classic_loop_status_colors_v1';
const STATES = Object.keys(DEFAULT_RC505_LOOP_STATUS_COLORS) as Rc505LoopStatusState[];

function readProfile(): Rc505LoopStatusColors {
  const profile = { ...DEFAULT_RC505_LOOP_STATUS_COLORS };
  try {
    if (typeof localStorage === 'undefined') return profile;
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (saved === null || typeof saved !== 'object') return profile;
    const values = saved as Partial<Record<Rc505LoopStatusState, unknown>>;
    for (const state of STATES) {
      const option = RC505_LOOP_STATUS_PALETTE.find(({ color }) => color === values[state]);
      if (option) profile[state] = option.color;
    }
  } catch {
    // Use the defaults when storage is unavailable or invalid.
  }
  return profile;
}

const colors = shallowRef(readProfile());

function setColor(state: Rc505LoopStatusState, color: Rc505LoopStatusColor): void {
  if (colors.value[state] === color) return;
  const next = { ...colors.value, [state]: color };
  colors.value = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Keep the active session usable without storage.
  }
}

export function useRc505LoopStatusColors() {
  return { colors: readonly(colors), setColor };
}
