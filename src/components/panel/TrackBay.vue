<template>
  <section class="track-bay" data-panel="track-bay">
    <TrackStrip v-for="trackId in 5" :key="trackId" :track-id="trackId" :preview="preview" />
  </section>
</template>

<script setup lang="ts">
import TrackStrip from './TrackStrip.vue';

defineProps<{ preview: boolean }>();
</script>

<style scoped>
.track-bay {
  position: relative;
  display: grid;
  box-sizing: border-box;
  grid-template-columns: 288px repeat(3, 276px) 288px;
  width: max-content;
  height: 524px;
  margin-inline: auto;
  padding-top: 3px;
}
</style>
