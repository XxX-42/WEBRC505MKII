<template>
  <section class="classic-shell" :aria-label="t('RC-505mkII replica view')">
    <Teleport defer to="#rc505-view-controls">
      <div class="viewport-toolbar" role="toolbar" :aria-label="t('Faceplate zoom and pan')">
        <div v-if="zoomPercent === 100 && !draggingZoom" class="viewport-actions">
          <select class="zoom-compact" :value="zoomPercent" :aria-label="t('Faceplate zoom')" :title="t('Faceplate zoom')" @change="chooseZoom">
            <option v-for="percent in [80, 85, 90, 95, 100, 105, 110, 115, 120]" :key="percent" :value="percent">{{ percent }}%</option>
            <option value="fit">{{ t('FIT') }}</option>
          </select>
        </div>
        <div v-else class="viewport-actions">
          <button type="button" :aria-label="t('Zoom out')" :title="t('Zoom out')" @click="adjustZoom(-0.1)">−</button>
          <label class="zoom-slider-label">
            <span>{{ t('ZOOM') }}</span>
            <input v-model.number="zoom" type="range" min="0.8" max="1.2" step="0.05" :aria-label="t('Faceplate zoom')"
              @input="markUserZoomed" @pointerdown="beginZoomDrag" @lostpointercapture="draggingZoom = false">
            <output>{{ zoomPercent }}%</output>
          </label>
          <button type="button" :aria-label="t('Zoom in')" :title="t('Zoom in')" @click="adjustZoom(0.1)">+</button>
          <button type="button" class="fit-button" @click="fitFace">{{ t('FIT') }}</button>
          <span class="pan-separator" aria-hidden="true"></span>
          <button type="button" :aria-label="t('Pan left')" :title="t('Pan left')" @click="pan(-260, 0)">←</button>
          <button type="button" :aria-label="t('Pan right')" :title="t('Pan right')" @click="pan(260, 0)">→</button>
          <button type="button" :aria-label="t('Pan up')" :title="t('Pan up')" @click="pan(0, -180)">↑</button>
          <button type="button" :aria-label="t('Pan down')" :title="t('Pan down')" @click="pan(0, 180)">↓</button>
        </div>
      </div>
    </Teleport>

    <div ref="viewportRef" class="classic-viewport" :class="{ 'wiring-viewport': wiringPreview }" tabindex="0" :aria-label="t('Scrollable RC-505mkII faceplate')">
      <div class="classic-fit" :style="fitStyle">
        <div ref="stageRef" class="classic-stage" :style="stageStyle">
          <Rc505CableDesk v-if="routing" :collapsed="deskCollapsed" :endpoint-state="devices"
            @configure="showDesk" @links="routing.receiveLinks" @toggle="toggleDesk" v-slot="{ dcConnected }">
            <Rc505Face wiring :dc-connected="dcConnected" />
          </Rc505CableDesk>
          <Rc505Face v-else />
        </div>
      </div>
    </div>
    <DeskAudioRouting v-if="routing" :session="routing" :mode="mode" />
    <Rc505MidiDesk v-if="routing" :mode="mode" :open="deskPanel==='midi'" :patch-mode="deskMode"
      :connected-ctl="routing.connectedCtl.value" :connected-din="routing.connectedDin.value" :connected-usb="routing.connectedUsb.value" @close="deskPanel=''" />
    <p v-if="tooNarrow" class="viewport-warning" role="status" aria-live="polite">
      {{ t('The window is too narrow or too short. Enlarge it or hide the sidebar (the faceplate uses 80% scale or higher).') }}
    </p>
  </section>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, provide, ref } from 'vue';
import { rc505LcdDisplaySettings } from '../../ui/rc505/Rc505LcdResolution';
import { readPanelZoom, savePanelZoom } from '../../composables/panelPreferences';
import Rc505Face from '../panel/Rc505Face.vue';
import { useUiLanguage } from '../../composables/useUiLanguage';

import { AudioEngine } from '../../audio/AudioEngine';
import { deskEnabled, deskMode, deskPanel, showDesk, useDeskRouting } from '../../composables/useDeskRouting';
import { deskMidiStatus } from '../../composables/useMidiDesk';
import DeskAudioRouting from '../panel/DeskAudioRouting.vue';
import Rc505MidiDesk from '../panel/Rc505MidiDesk.vue';

const { t } = useUiLanguage();
const wiringPreview = deskEnabled;
const mode = AudioEngine.getInstance().getMode();
const routing = wiringPreview ? useDeskRouting(mode) : null;
const devices = computed(() => ({
  ...routing?.endpointState.value,
  'desk-midi': { label: deskMidiStatus.value.names.join(' / '), level: deskMidiStatus.value.active ? 1 : 0,
    state: deskMidiStatus.value.connected ? 'online' as const : 'idle' as const }
}));
const Rc505CableDesk = defineAsyncComponent(() => import('../panel/Rc505CableDesk.vue'));

const viewportRef = ref<HTMLElement | null>(null);
const stageRef = ref<HTMLElement | null>(null);
const wiringStageHeight = ref(984);
const wiringFitHeight = ref(984);
const deskCollapsed = ref(false);

function toggleDesk(): void {
  deskCollapsed.value = !deskCollapsed.value;
}

const initialZoom = readPanelZoom();
const zoom = ref(initialZoom ?? 0.8);
const zoomPercent = computed(() => Math.round(zoom.value * 100));
const draggingZoom = ref(false);

function beginZoomDrag(event: PointerEvent): void {
  if (event.button !== 0) return;
  // Keep the slider mounted when dragging through 100% in either direction.
  (event.currentTarget as HTMLInputElement).setPointerCapture(event.pointerId);
  draggingZoom.value = true;
}

function chooseZoom(event: Event): void {
  const select = event.currentTarget as HTMLSelectElement;
  const value = select.value;
  if (value === 'fit') {
    select.value = '100';
    fitFace();
    return;
  }
  zoom.value = Number(value) / 100;
  markUserZoomed();
}
provide('rc505-panel-feedback', true);
provide(rc505LcdDisplaySettings, { faceplateZoom: zoom });
const availableSize = ref({ width: 0, height: 0 });
const faceplateInset = ref(24);
let resizeObserver: ResizeObserver | null = null;
let userZoomed = initialZoom !== null;
const tooNarrow = computed(() => {
  const { width, height } = availableSize.value;
  return width < 1520 * 0.8 + faceplateInset.value || height < (wiringPreview ? wiringFitHeight.value : (stageRef.value?.scrollHeight ?? 984)) * 0.8 + faceplateInset.value;
});

function markUserZoomed(): void {
  userZoomed = true;
  savePanelZoom(zoom.value);
}

function measureFit(): number | null {
  const viewport = viewportRef.value;
  const stage = stageRef.value;
  if (!viewport || !stage) return null;
  availableSize.value = { width: viewport.clientWidth, height: viewport.clientHeight };
  // Extra cable rows extend the scroll area, never the instrument's fit bounds.
  if (wiringPreview) {
    wiringStageHeight.value = stage.scrollHeight;
    const face = stage.querySelector<HTMLElement>('.rc505-face');
    const strip = stage.querySelector<HTMLElement>('.desk-reveal');
    if (face && strip) wiringFitHeight.value = face.offsetHeight + strip.offsetHeight;
  }
  faceplateInset.value = 2 * Number.parseFloat(getComputedStyle(viewport).getPropertyValue('--faceplate-gutter'));
  const widthRatio = (viewport.clientWidth - faceplateInset.value) / (wiringPreview ? 1520 : stage.scrollWidth);
  const heightRatio = (viewport.clientHeight - faceplateInset.value) / (wiringPreview ? wiringFitHeight.value : stage.scrollHeight);
  return Math.max(0.8, Math.min(widthRatio, heightRatio, 1));
}

function fitFace(): void {
  const scale = measureFit();
  if (scale === null) return;
  zoom.value = scale;
  userZoomed = false;
  savePanelZoom(null);
  viewportRef.value?.scrollTo({ left: 0, top: 0, behavior: 'smooth' });
}

function adjustZoom(delta: number): void {
  zoom.value = Math.max(0.8, Math.min(1.2, Math.round((zoom.value + delta) * 100) / 100));
  markUserZoomed();
}

function pan(left: number, top: number): void {
  viewportRef.value?.scrollBy({ left, top, behavior: 'smooth' });
}

const fitStyle = computed(() => {
  const width = 1520 * zoom.value;
  const height = (wiringPreview ? wiringStageHeight.value : (stageRef.value?.scrollHeight ?? 984)) * zoom.value;
  const centeredHeight = wiringPreview ? wiringFitHeight.value * zoom.value : height;
  return {
    width: `${width}px`, height: `${height}px`,
    marginLeft: `${Math.max(0, (availableSize.value.width - width) / 2)}px`,
    marginTop: `${Math.max(0, (availableSize.value.height - centeredHeight) / 2)}px`,
  };
});

const stageStyle = computed(() => ({ transform: `scale(${zoom.value})` }));

async function measureInitialScale(): Promise<void> {
  await nextTick();
  const scale = measureFit();
  if (scale !== null && !userZoomed) zoom.value = scale;
}

onMounted(() => {
  void measureInitialScale();
  resizeObserver = new ResizeObserver(entries => {
    // A wrapping status message changes only the available height. Keep the
    // keys under the pointer. Window resize and explicit Fit still refit.
    if (entries.some(entry => entry.target === stageRef.value)) void measureInitialScale();
  });
  if (stageRef.value) resizeObserver.observe(stageRef.value);
  window.addEventListener('resize', measureInitialScale);
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  window.removeEventListener('resize', measureInitialScale);
});
</script>

<style scoped>
.classic-shell {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  padding: 8px 12px 10px;
  background:
    radial-gradient(ellipse at 50% -20%, rgba(83, 88, 98, 0.35), transparent 70%),
    #101115;
}

.viewport-toolbar {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  gap: clamp(6px, 1vw, 16px);
  min-height: 32px;
  overflow-x: auto;
  scrollbar-width: thin;
  white-space: nowrap;
  padding: 3px;
  color: #afb5bf;
  font: 700 12px/1.2 var(--font-hardware);
  letter-spacing: 0.15em;
}
.viewport-warning {
  flex: 0 0 auto;
  margin: 5px 4px 0;
  color: #ffd487;
  font-size: 12px;
  line-height: 1.35;
  letter-spacing: .02em;
}

.viewport-actions { margin-inline-start: auto; display: flex; flex: 0 0 auto; align-items: center; gap: 5px; }
.viewport-actions :is(button, select) {
  min-width: 30px;
  height: 27px;
  padding: 0 7px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 5px;
  color: #e7eaf0;
  background: linear-gradient(180deg, #30343c, #202329);
  font: 700 13px/1 var(--font-hardware);
  cursor: pointer;
}
.zoom-compact { color-scheme: dark; width: 76px; }
.viewport-actions :is(button, select):hover { border-color: #79caff; background: #353b44; }
.viewport-actions :is(button, select):focus-visible { outline: 2px solid #79caff; outline-offset: 2px; }
.viewport-actions .fit-button { min-width: 48px; font-size: 12px; letter-spacing: 0.08em; }
.zoom-slider-label { display: flex; align-items: center; gap: 7px; padding: 0 6px; letter-spacing: 0.07em; }
.zoom-slider-label input { width: clamp(70px, 12vw, 150px); accent-color: #6ec7ff; }
.zoom-slider-label output { width: 38px; color: #d7dce4; text-align: right; }
.pan-separator { width: 1px; height: 18px; margin-inline: 3px; background: rgba(255, 255, 255, 0.14); }

.classic-viewport {
  --faceplate-gutter: 12px;
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  background: radial-gradient(ellipse at 50% 15%, #282a2e 0%, #151619 80%);
  scrollbar-color: #515761 #1b1d22;
  scrollbar-width: thin;
  touch-action: pan-x pan-y;
}

.wiring-viewport { scrollbar-gutter: stable; overflow-anchor: none; }
.classic-viewport:focus-visible { outline: 2px solid #6ec7ff; outline-offset: -3px; }
.classic-fit { position: relative; flex: 0 0 auto; overflow: clip; }
.classic-stage { position: absolute; top: 0; left: 0; transform-origin: top left; }

@media (max-height: 800px) {
  .classic-shell { padding-block: 3px; }
  .classic-viewport { --faceplate-gutter: 4px; }
}

@media (max-width: 1550px) {
  .viewport-toolbar { gap: 8px; letter-spacing: normal; }
  .viewport-actions { gap: 4px; }
  .viewport-actions button { min-width: 27px; padding-inline: 5px; }
  .zoom-slider-label { gap: 4px; padding-inline: 2px; }
  .zoom-slider-label input { width: clamp(65px, calc(100vw - 1180px), 128px); }
}
@media (max-width: 1260px) {
  .zoom-slider-label > span { display: none; }
}
@media (max-width: 640px) {
  .classic-shell { padding: 6px; }
  .viewport-toolbar { gap: 6px; }
  .viewport-actions { gap: 3px; }
  .viewport-actions button { min-width: 27px; height: 25px; padding-inline: 5px; }
  .zoom-slider-label { gap: 4px; }
  .zoom-slider-label input { width: 72px; }
  .classic-viewport { --faceplate-gutter: 8px; }
  .viewport-warning { flex: 0 0 auto; font-size: 11px; }
}
</style>
