<template>
  <svg class="lcd-mixer-strip" viewBox="0 0 28 34" width="28" height="34"
    fill="none" aria-hidden="true" focusable="false">
    <g class="lcd-mixer-fader" stroke="currentColor" stroke-width="1.3">
      <path v-if="thumbY === null" d="M6 2v30" opacity=".55" />
      <template v-else>
        <path :d="'M6 2V' + (thumbY - 2) + 'm0 4V32'" />
        <rect x="2" :y="thumbY - 2" width="8" height="4" rx="1.2" />
      </template>
    </g>
    <g class="lcd-mixer-meter" :data-meter-available="meterLevel !== null">
      <path d="M21 2h4v30h-4m2-24h2m-2 6h2m-2 6h2m-2 6h2"
        stroke="currentColor" stroke-width="1.1" />
      <template v-if="meterLevel !== null">
        <rect v-for="segment in 7" :key="segment" x="17" :y="30 - segment * 4"
          width="4" height="2.7" fill="currentColor"
          :style="{ opacity: Math.max(0, Math.min(1, meterLevel * 7 - segment + 1)) }" />
      </template>
      <template v-else>
        <desc>--</desc>
        <path d="M16 21h2m1 0h2" stroke="currentColor" stroke-width="1.3" opacity=".7" />
      </template>
    </g>
  </svg>
</template>

<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{ gain: number | undefined; meter: number | undefined }>();

const thumbY = computed(() => props.gain === undefined || !Number.isFinite(props.gain)
  ? null
  : 30 - Math.max(0, Math.min(200, props.gain)) * .13);
const meterLevel = computed(() => props.meter === undefined || !Number.isFinite(props.meter)
  ? null
  : Math.max(0, Math.min(1, props.meter)));
</script>
