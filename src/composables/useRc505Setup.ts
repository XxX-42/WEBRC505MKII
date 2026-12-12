import { computed, shallowRef } from 'vue';
import { RC505_PLAY_SCREENS } from '../ui/rc505/rc505DisplayTypes';

// Parameter Guide p.30. These are local Classic display and recall preferences,
// independent of project / Memory contents and physical device settings.
interface ClassicSetup {
  contrast: number;
  displayMode: number;
  memoryMin: number;
  memoryMax: number;
  autoOff: boolean;
}

const storageKey = 'webrc505_classic_setup_v1';
const defaults: ClassicSetup = { contrast: 5, displayMode: 0, memoryMin: 1, memoryMax: 99, autoOff: true };

function valid(setup: ClassicSetup): boolean {
  const between = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;
  return typeof setup.autoOff === 'boolean' && between(setup.contrast, 1, 10) && between(setup.displayMode, 0, RC505_PLAY_SCREENS.length - 1)
    && between(setup.memoryMin, 1, 99) && between(setup.memoryMax, setup.memoryMin, 99);
}

function loadSetup(): ClassicSetup {
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw) {
      const { contrast, displayMode, memoryMin, memoryMax, autoOff = defaults.autoOff } = JSON.parse(raw);
      const saved = { contrast, displayMode, memoryMin, memoryMax, autoOff };
      if (valid(saved)) return saved;
    }
  } catch { /* Missing storage or malformed local preferences. */ }
  return defaults;
}

const saved = shallowRef(loadSetup());
const preview = shallowRef<ClassicSetup>();
export const rc505Setup = computed<Readonly<ClassicSetup>>(() => preview.value ?? saved.value);
export function clearSetupPreview() {
  preview.value = undefined;
}

// Only the persisted setting can put a running session into standby.
export const autoOffEnabled = computed(() => saved.value.autoOff);

export function resetLocalSetup(): void {
  saved.value = defaults;
  clearSetupPreview();
  try { localStorage.removeItem(storageKey); } catch { /* Private storage: current session only. */ }
}

export function updateRc505Setup<K extends keyof ClassicSetup>(key: K, value: ClassicSetup[K], isPreview = false): boolean {
  const next = { ...(isPreview ? rc505Setup.value : saved.value), [key]: value };
  if (!valid(next)) return false;
  if (isPreview) {
    preview.value = next;
  } else {
    saved.value = next;
    clearSetupPreview();
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Session only. */ }
  }
  return true;
}

// Contrast transfer is a software approximation. At the factory midpoint
// the original two-colour canvas is displayed without a compositing filter.
export const lcdContrastFilter = computed(() => {
  const contrast = rc505Setup.value.contrast;
  return contrast === 5 ? 'none' : 'contrast(' + (100 + (contrast - 5) * 8) + '%)';
});

export function clampMemoryRecall(value: number): number {
  const { memoryMin, memoryMax } = rc505Setup.value;
  return Math.max(memoryMin, Math.min(memoryMax, Math.trunc(value)));
}
