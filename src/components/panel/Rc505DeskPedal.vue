<template>
  <button v-for="id in keys" :key="id" type="button" :data-pedal="id"
    :aria-label="id" :title="id" :aria-pressed="held.has(id)"
    @pointerdown.left="press($event,id)" @pointerup="release(id)"
    @pointercancel="release(id)" @lostpointercapture="release(id)"
    @keydown.space.prevent="hold(id)" @keydown.enter.prevent="hold(id)"
    @keyup.space.prevent="release(id)" @keyup.enter.prevent="release(id)" @blur="release(id)"
    @click="activate($event,id)" />
  <label class="expression">
    <span>EXP</span>
    <input type="range" min="0" max="127" step="1" data-pedal="EXP1" aria-label="EXP1"
      :title="'EXP1 · ' + value" :value="value" aria-orientation="vertical" @input="adjust" />
    <output>{{ value }}</output>
  </label>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { sendPedal } from '../../composables/deskPedal';

const props = defineProps<{ active: boolean }>();
const keys = ['CTL1','CTL2'] as const;
type Key = typeof keys[number];
const held = reactive(new Set<Key>());
const value = ref(0);
function hold(id: Key) {
  if (held.has(id) || !props.active) return;
  held.add(id);
  sendPedal(id,127);
}
function press(event: PointerEvent, id: Key) {
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  hold(id);
}
function release(id: Key) {
  if (held.delete(id)) sendPedal(id,0);
}
function activate(event: MouseEvent, id: Key) {
  // Screen readers may synthesize a click without dispatching key events.
  if (!event.detail) { hold(id); release(id); }
}
function adjust(event: Event) {
  value.value = (event.currentTarget as HTMLInputElement).valueAsNumber;
  sendPedal('EXP1',value.value);
}
const releaseAll = () => keys.forEach(release);
watch(() => props.active, active => { if (!active) releaseAll(); });
onMounted(() => window.addEventListener('blur',releaseAll));
onBeforeUnmount(() => {
  window.removeEventListener('blur',releaseAll);
  releaseAll();
});
</script>

<style scoped>
button {
  position:absolute; left:-29px; top:122px; width:26px; height:26px;
  background:transparent; border:1px solid #b8e5ff70; border-radius:50%;
  cursor:pointer; padding:0; touch-action:none;
}
button[data-pedal="CTL2"] { left:3px; }
button:is(:hover,:focus-visible) { border-color:#b8e5ff; }
button[aria-pressed="true"] { box-shadow:inset 0 0 8px #71efae,0 0 6px #5cdd92; border-color:#8cffb9; }
.expression {
  position:absolute; top:90px; left:35px; width:26px; text-align:center;
  color:#dce9f6; font:600 10px/12px var(--font-hardware);
}
input {
  display:block; margin:3px auto; width:22px; height:44px;
  writing-mode:vertical-lr; direction:rtl; cursor:ns-resize;
  accent-color:#87c9f8; touch-action:none;
}
</style>
