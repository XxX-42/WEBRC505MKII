<script setup lang="ts">
defineProps<{ icon: string }>();
</script>

<template>
  <svg class="lcd-root-symbol" :data-lcd-icon="icon" viewBox="0 0 24 24" width="24" height="24"
    aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2"
    stroke-linecap="round" stroke-linejoin="round">
    <g v-if="icon === 'input'">
      <!-- Instrument at upper left, microphone at lower right. -->
      <path d="m3 9 2-2 2 1 5-5 2 2-5 5 1 2-3 3-2-1-2-2z" />
      <path d="m13 18 4-4m0 0 2-2a2 2 0 0 1 3 3l-2 2zm-1 1 3 3-4 4-3-3z" />
    </g>
    <g v-else-if="icon === 'output'">
      <path d="M2 12V9a4 4 0 0 1 8 0v3M2 10h2v4H2zm6 0h2v4H8z" />
      <path d="M13 12h9v8h-9z" />
      <circle cx="15.5" cy="16" r="1" fill="currentColor" stroke="none" />
      <circle cx="19.5" cy="16" r="1" fill="currentColor" stroke="none" />
    </g>
    <g v-else-if="icon === 'mixer'">
      <path d="M5 4v5m0 6v5M12 4v3m0 6v7m7-16v6m0 6v4" />
      <path d="M3 9h4v6H3zm7-2h4v6h-4zm7 3h4v6h-4z" fill="currentColor" />
    </g>
    <g v-else-if="icon === 'ctl-func'">
      <path d="M2 4h8L8 8v7H4V8zM2 16h9V4M14 10h8l-1 11h-6z" />
      <path d="M17 13h2" />
    </g>
    <g v-else-if="icon === 'assign'">
      <path d="M2 8a5 5 0 1 1 8 4l-1 2H5l-1-2a5 5 0 0 1-2-4zm4 9h2M13 12h3v6m2-6h3v6" />
      <path d="m14 17 2 3 2-3zm5 0 2 3 2-3z" fill="currentColor" stroke="none" />
    </g>
    <g v-else-if="icon === 'usb'">
      <path d="M5 12h15M9 12l4-4h3m-4 4 4 4h2" />
      <circle cx="4" cy="12" r="2" fill="currentColor" stroke="none" />
      <circle cx="16.5" cy="8" r="1.5" fill="currentColor" stroke="none" />
      <path d="M17 14.5h3v3h-3zm2-5.5 4 3-4 3z" fill="currentColor" stroke="none" />
    </g>
    <g v-else-if="icon === 'midi'">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M10 4v2m4-2v2" />
      <g fill="currentColor" stroke="none">
        <circle cx="7.5" cy="11" r="1.2" />
        <circle cx="9" cy="14.2" r="1.2" />
        <circle cx="12" cy="15.5" r="1.2" />
        <circle cx="15" cy="14.2" r="1.2" />
        <circle cx="16.5" cy="11" r="1.2" />
      </g>
    </g>
    <path v-else-if="icon === 'setup'"
      d="M21 4l-3 3-2-2 2-3a5 5 0 0 0-6 6l-5 5a4 4 0 0 0-5 5l3-2 2 2-2 3a4 4 0 0 0 5-5l5-5a5 5 0 0 0 6-7z"
      fill="currentColor" stroke="none" />
    <g v-else-if="icon === 'factory-reset'">
      <path d="M2 20v-6l4-4 4 4 4-4 4 4V9h4v11zM19 5l2 1" />
      <path d="M6 17h1m5 0h1m6 0h1" />
    </g>
    <g v-else-if="icon === 'start-here'">
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="m10 8 6 4-6 4z" fill="currentColor" stroke="none" />
    </g>
    <path v-else-if="icon === 'project'" d="M3 7h7l2 3h9v9H3zm0 3h9" />
    <g v-else-if="icon === 'performance'">
      <circle cx="7" cy="12" r="4" fill="currentColor" stroke="none" />
      <path d="M13 12h2l2-5 2 10 2-5h1" />
    </g>
    <g v-else-if="icon === 'native-load'">
      <rect x="6" y="6" width="12" height="12" rx="1" />
      <path d="M9 3v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3M9 18v3m6-3v3m-6-7 2-4 2 4h2" />
    </g>
  </svg>
</template>
