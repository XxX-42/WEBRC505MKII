import { computed, readonly, ref, watch, type Ref } from 'vue';
import type { Rc505FxKnob } from '../ui/rc505/rc505FxKnob';

export type Rc505FxKnobMode = 'IMMEDIATE' | 'HOOK';
const key = 'webrc505_classic_fx_knob_mode';
function readMode(): Rc505FxKnobMode {
  try { return localStorage.getItem(key) === 'HOOK' ? 'HOOK' : 'IMMEDIATE'; }
  catch { return 'IMMEDIATE'; }
}

const saved = ref<Rc505FxKnobMode>(readMode());
const previewMode = ref<Rc505FxKnobMode>();
const mode = computed(() => previewMode.value ?? saved.value);
export const fxKnobMode = readonly(mode);
export function clearFxKnobPreview() { previewMode.value = undefined; }
export function setFxKnobMode(next: string, preview = false): boolean {
  if (next !== 'IMMEDIATE' && next !== 'HOOK') return false;
  if (preview) { previewMode.value = next; return true; }
  clearFxKnobPreview();
  saved.value = next;
  try { localStorage.setItem(key, next); } catch { /* Session only if private storage is unavailable. */ }
  return true;
}

// Parameter Guide p.30. The two physical caps keep independent angular
// positions. A slot change can give the same angle a different unit or range.
export function useRc505FxKnobPickup(
  target: Readonly<Ref<number>>,
  binding: Readonly<Ref<Rc505FxKnob | null>>,
  enabled: Readonly<Ref<boolean>>,
) {
  const fraction = ref<number | null>(null);
  const range = computed(() => binding.value ?? { min: 0, max: 100, step: 1 });
  function normalize(value: number) {
    const { min, max } = range.value;
    return max <= min ? 0 : Math.max(0, Math.min(1, (value - min) / (max - min)));
  }
  watch([mode, enabled], () => {
    if (mode.value === 'IMMEDIATE') fraction.value = null;
    else if (enabled.value && fraction.value === null) fraction.value = normalize(target.value);
  }, { immediate: true, flush: 'sync' });

  const position = computed(() => {
    if (fraction.value === null) return target.value;
    const { min, max, step } = range.value;
    return Math.min(max, min + Math.round(fraction.value * (max - min) / step) * step);
  });
  const waiting = computed(() => enabled.value && mode.value === 'HOOK' && position.value !== target.value);
  const targetAngle = computed(() => (normalize(target.value) * 270 - 135) + 'deg');

  // Multiple moves can arrive before Vue forwards a Browser edit. Once the
  // hand crosses the target, keep forwarding the rest of that burst.
  let crossed = false;
  watch(() => [fraction.value], () => { crossed = false; }, { flush: 'post' });
  watch([mode, enabled, target], () => { crossed = false; }, { flush: 'sync' });
  function move(next: number): boolean {
    if (!enabled.value || !Number.isFinite(next)) return false;
    if (mode.value === 'IMMEDIATE') return true;
    const previous = position.value;
    fraction.value = normalize(next);
    if (!crossed) crossed = (previous - target.value) * (next - target.value) <= 0;
    return crossed;
  }
  return { position, waiting, targetAngle, move };
}
