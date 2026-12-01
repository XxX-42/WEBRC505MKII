<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{
  kind: 'switch' | 'unknown-switch' | 'previous-page' | 'next-page' | 'tempo-note';
  checked?: boolean;
}>();

const page = computed(() => props.kind === 'previous-page' || props.kind === 'next-page');
const viewBox = computed(() => page.value || props.kind === 'tempo-note' ? '0 0 8 10' : '0 0 10 20');
const switchBody = 'M3 1h4l2 2v14l-2 2H3l-2-2V3z';
const checkedMark = computed(() => props.checked ? 'M5 3l2.5 2.5L5 8 2.5 5.5z' : 'M5 12l2.5 2.5L5 17l-2.5-2.5z');
</script>

<template>
  <svg class="lcd-editor-glyph" :class="{ 'lcd-page-glyph': page }" :data-lcd-glyph="kind"
    :viewBox="viewBox" aria-hidden="true" focusable="false" fill="currentColor">
    <path v-if="kind === 'previous-page'" d="M7 0v10L1 5z" />
    <path v-else-if="kind === 'next-page'" d="M1 0v10l6-5z" />
    <path v-else-if="kind === 'tempo-note'" d="M5 0h2v7c0 2-2 3-4 3-1.4 0-2.5-.7-2.5-1.8C.5 6.9 2 6 3.7 6c.5 0 .9.1 1.3.2z" />
    <path v-else-if="kind === 'unknown-switch'" :d="switchBody + ' M4 3h2l1 1v12l-1 1H4l-1-1V4z M3 9h4v2H3z'"
      fill-rule="evenodd" />
    <path v-else :d="switchBody + ' ' + checkedMark" fill-rule="evenodd" />
  </svg>
</template>

<style scoped>
.lcd-editor-glyph { display: block; width: 11px; height: 22px; flex: none; }
.lcd-page-glyph { width: 7px; height: 9px; }
.lcd-editor-glyph[data-lcd-glyph="tempo-note"] { width: 8px; height: 10px; }
</style>
