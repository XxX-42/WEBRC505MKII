<template>
  <div class="boot-ring" aria-hidden="true" :data-boot-frame="frame" :data-boot-lit="!!profile" :style="{ '--boot-light': light }">
    <LoopHalo appearance="classic" :status="TrackState.EMPTY" />
  </div>
</template>

<script setup lang="ts">
import { computed, inject } from 'vue';
import { TrackState } from '../../core/types';
import LoopHalo from '../LoopHalo.vue';
import { bootRingProfile } from './bootRingProfile';
import { wiringBootFrameKey } from './wiringBoot';

const props = defineProps<{ trackId: number }>();
const frame = inject(wiringBootFrameKey, null);
const profile = computed(() => bootRingProfile(props.trackId, frame?.value ?? -1));
const light = computed(() => {
  if (!profile.value) return 'none';
  // CSS measures clockwise from 12 o'clock, LoopHalo from 3 o'clock.
  const stops = Array.from(profile.value, (value, i) => {
    const opacity = value === '.' ? 0 : Number(value) / 9;
    return `rgb(255 54 91 / ${opacity}) ${3 + i * 6}deg`;
  });
  return `conic-gradient(from 213deg, ${stops.join(',')}, transparent 294deg)`;
});
</script>

<style scoped>
.boot-ring :deep(.loop-halo-container) { width: 100%; height: 100%; }
.boot-ring[data-boot-lit="true"]::after {
  content: '';
  position: absolute;
  inset: 0;
  background: var(--boot-light);
  /* Match the unlit LoopHalo lens at r=49 with a 10px stroke in 128px. */
  mask-image: radial-gradient(circle closest-side, transparent 68%, #000 72% 81%, transparent 85%);
}
</style>
