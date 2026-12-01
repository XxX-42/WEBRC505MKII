<template>
  <svg class="play-icon" :data-state="state" :data-current="current"
    viewBox="0 0 24 24" width="37" height="37" fill="none" aria-hidden="true" focusable="false">
    <path v-if="state === 'empty'" d="M3.7 18.6h16.6a2 2 0 0 1 0 4H3.7a2 2 0 0 1 0-4z"
      stroke="currentColor" stroke-width="1.1" />
    <g v-else>
      <path :d="trackOutline" :fill="solid ? 'currentColor' : 'none'" stroke="currentColor"
        stroke-width="1.1" :stroke-dasharray="state === 'unknown' ? '2 2' : undefined" />
      <template v-if="progressValue !== null">
        <defs><clipPath :id="clipId"><path :d="trackOutline" /></clipPath></defs>
        <path class="play-progress" :data-progress="progressValue" :d="progressPath"
          :clip-path="'url(#' + clipId + ')'" fill="currentColor" />
      </template>
      <path v-else-if="progressUnavailable" d="M8 12h8" stroke="currentColor" stroke-width="1.5" />
      <template v-else-if="state === 'unknown'">
        <path d="M9 9a3 3 0 0 1 6 .5c0 1.5-3 2-3 4" stroke="currentColor" stroke-width="1.6" />
        <circle cx="12" cy="16.5" r="1" fill="currentColor" />
      </template>
      <circle v-if="current && state !== 'unknown'" cx="12" cy="12" r="2.7"
        :fill="solid || progressValue !== null ? 'var(--lcd-dark)' : 'currentColor'"
        :stroke="progressValue !== null ? 'currentColor' : undefined" stroke-width=".8" />
    </g>
  </svg>
</template>

<script setup lang="ts">
import { computed, useId } from 'vue';

const props = defineProps<{
  state: 'active' | 'stopped' | 'empty' | 'unknown';
  current: boolean;
  progress: number | null;
  progressUnavailable: boolean;
}>();

const clipId = useId();
const trackOutline = 'M6 1.4h12L22.6 6v12L18 22.6H6L1.4 18V6z';
const progressValue = computed(() => props.state === 'active' && props.progress !== null && Number.isFinite(props.progress)
  ? Math.max(0, Math.min(1, props.progress))
  : null);
const solid = computed(() => props.state === 'active' && progressValue.value === null && !props.progressUnavailable);
const progressPath = computed(() => {
  const progress = progressValue.value;
  if (progress === null || progress === 0) return '';
  if (progress === 1) return trackOutline;
  const angle = progress * Math.PI * 2;
  const x = 12 + 16 * Math.sin(angle);
  const y = 12 - 16 * Math.cos(angle);
  return 'M12 12V-4A16 16 0 ' + (progress > .5 ? 1 : 0) + ' 1 ' + x + ' ' + y + 'Z';
});
</script>
