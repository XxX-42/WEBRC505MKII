import { computed, inject, provide, ref, watch, type InjectionKey, type Ref } from 'vue';

const FPS = 30;
const OFF_FRAME = -1;
export const SHUTDOWN_FRAME = -2;
const SHUTDOWN_MS = 500;
// Eight-second presentation. The model occupies the last 52.5% of the boot.
export const BOOT_MODEL_FRAME = 114;
export const BOOT_READY_FRAME = 8 * FPS;
// BV1yr4y1M7Eh, 30 fps from 225.100 s. Play = 142, red = 144–147, off = 148.
// Average positive R - max(G, B) over the five centre discs (radius 46 px,
// same centres as bootRingProfile), subtract frames 142–143 and scale to peak.
// Keep the four relative levels of the original 400 ms panel pulse.
const PULSE_LEVELS = [0.78, 0.8024, 0.8458, 1] as const;
const PULSE_START = BOOT_READY_FRAME + 2;
const FRAMES_PER_LEVEL = 3; // 100 ms per level at 30 fps.
const PULSE_END = PULSE_START + PULSE_LEVELS.length * FRAMES_PER_LEVEL;
// Paint one frame of the restored LEDs without the normal 100 ms transition.
const LAST_FRAME = PULSE_END + 1;
export const wiringBootFrameKey: InjectionKey<Readonly<Ref<number>>> = Symbol('wiringBootFrame');

export const wiringFadeKey: InjectionKey<Readonly<Ref<number>>> = Symbol('wiringFade');

export function provideWiringBoot(powerOn: Readonly<Ref<boolean>>, dcConnected: () => boolean) {
  const frame = ref(OFF_FRAME);
  const fade = ref(0);
  provide(wiringFadeKey, fade);
  provide(wiringBootFrameKey, frame);
  watch([powerOn, dcConnected], ([on, dc], _, onCleanup) => {
    // Removing the supply must also cancel an in-progress soft shutdown.
    if (!dc) {
      frame.value = OFF_FRAME;
      return;
    }
    if (!on) {
      if (frame.value === OFF_FRAME) return;
      fade.value = 0;
      frame.value = SHUTDOWN_FRAME;
      const started = performance.now();
      let animation = requestAnimationFrame(dim);
      function dim() {
        fade.value = Math.min(1, (performance.now() - started) / SHUTDOWN_MS);
        if (fade.value < 1) animation = requestAnimationFrame(dim);
      }
      const timer = window.setTimeout(() => { frame.value = OFF_FRAME; }, SHUTDOWN_MS);
      onCleanup(() => {
        cancelAnimationFrame(animation);
        window.clearTimeout(timer);
      });
      return;
    }
    const start = performance.now();
    frame.value = 0;
    let request = requestAnimationFrame(tick);
    function tick() {
      frame.value = Math.min(LAST_FRAME, Math.floor((performance.now() - start) * FPS / 1000));
      if (frame.value < LAST_FRAME) request = requestAnimationFrame(tick);
    }
    onCleanup(() => cancelAnimationFrame(request));
  }, { immediate: true, flush: 'sync' });
  return frame;
}

export function useWiringLocked() {
  const frame = inject(wiringBootFrameKey, null);
  return computed(() => frame !== null && frame.value < BOOT_READY_FRAME);
}

export function useStartupPulse() {
  const frame = inject(wiringBootFrameKey, null);
  return computed(() => {
    const n = frame?.value ?? -1;
    if (n < PULSE_START || n > PULSE_END) return undefined;
    if (n === PULSE_END) return 0;
    return PULSE_LEVELS[Math.floor((n - PULSE_START) / FRAMES_PER_LEVEL)];
  });
}
