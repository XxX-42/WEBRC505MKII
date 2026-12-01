<template>
  <svg class="lcd-root-symbol" :data-lcd-icon="icon" viewBox="0 0 24 24"
    width="25" height="25" aria-hidden="true" focusable="false">
    <g v-if="icon === 'track'">
      <path d="M10 20a8 8 0 1 1 6.4-2" fill="none" stroke="currentColor" stroke-width="2.6" />
      <path d="m12 17 7-2-3.1 6.3z" fill="currentColor" />
    </g>
    <g v-else-if="icon === 'rec'">
      <circle cx="7.6" cy="9" r="5.6" fill="currentColor" />
      <path d="m13.8 10.6 7.7 4.5-8.4 4.5v-4.1" fill="none" stroke="currentColor"
        stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
    </g>
    <g v-else-if="icon === 'play'">
      <path d="M11.2 15.6a6 6 0 1 1 3.7-6.7" fill="none" stroke="currentColor" stroke-width="2.3" />
      <path d="m12 9 10.2 5.5L12 20z" fill="currentColor" />
    </g>
    <g v-else-if="icon === 'input-fx' || icon === 'track-fx'" fill="none"
      stroke="currentColor" stroke-width="2" stroke-linejoin="round">
      <path d="M17 8h4v13H8v-4" />
      <rect x="3" y="3" width="13" height="14" rx="1.5" />
      <path d="M3 10h13" />
      <path d="M6.5 6.5h1.6m2.6 0h1.6" stroke-linecap="round" />
      <path v-if="icon === 'track-fx'" d="M17 13h4" />
    </g>
    <g v-else-if="icon === 'rhythm'" fill="none" stroke="currentColor" stroke-width="2"
      stroke-linecap="round" stroke-linejoin="round">
      <ellipse cx="12" cy="10.3" rx="8" ry="3.3" />
      <path d="M4 10.3v6.8a8 3.1 0 0 0 16 0v-6.8M9 13.4v6m6-6v6M2 4l7.5 6m12.5-6-7.5 6" />
    </g>
    <g v-else-if="icon === 'name'" fill="none" stroke="currentColor"
      stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
      <rect x="2" y="4.5" width="20" height="15" rx="2" />
      <circle cx="8.7" cy="9.5" r="2.2" />
      <path d="M4.8 16.6a4 3.2 0 0 1 7.8 0M15.5 8.6h3.8m-3.8 4.1h3.8" />
    </g>
  </svg>
</template>

<script setup lang="ts">
defineProps<{ icon: string }>();
</script>
