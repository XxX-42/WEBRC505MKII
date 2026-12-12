import { onMounted, onUnmounted, ref, watch } from 'vue';
import { autoOffEnabled } from './useRc505Setup';

// Parameter Guide p.30: 10 hours without playing or operating the unit.
// The app has no ownership of the host's power or audio session.
export const STANDBY_MS = 10 * 60 * 60 * 1000;

export function createStandbyClock(now = Date.now()) {
  let lastActivity = now;
  return {
    touch(time = Date.now()) { lastActivity = time; },
    shouldRest(enabled: boolean, active: boolean, time = Date.now()) {
      if (!enabled || active || time < lastActivity) lastActivity = time;
      return time - lastActivity >= STANDBY_MS;
    },
  };
}

export function useRc505Standby(active: () => boolean) {
  const sleeping = ref(false);
  const clock = createStandbyClock();
  const wake = () => { clock.touch(); sleeping.value = false; };
  const touch = (event: Event) => {
    clock.touch();
    // Consume wake keys before document-level transport shortcuts can fire.
    if (sleeping.value && event.type === 'keydown') {
      event.preventDefault();
      event.stopImmediatePropagation();
      wake();
    }
  };
  let timer: number | undefined;
  const events = ['pointerdown', 'keydown', 'wheel', 'input', 'click'] as const;
  onMounted(() => {
    for (const name of events) window.addEventListener(name, touch, { capture: true, passive: name !== 'keydown' });
    timer = window.setInterval(() => {
      if (!autoOffEnabled.value) return;
      if (active()) wake();
      else if (clock.shouldRest(true, false)) sleeping.value = true;
    }, 5000);
  });
  watch(autoOffEnabled, wake);
  onUnmounted(() => {
    window.clearInterval(timer);
    for (const name of events) window.removeEventListener(name, touch, true);
  });
  return { sleeping, wake };
}
