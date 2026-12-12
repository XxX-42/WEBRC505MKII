<template>
  <section class="classic-shell" :aria-label="t('RC-505mkII replica view')">
    <Teleport defer to="#rc505-view-controls">
      <div class="viewport-toolbar" role="toolbar" :aria-label="t('Faceplate zoom and pan')">
        <div class="lcd-scale-tools" role="group" :aria-label="t('LCD resolution')">
          <span>{{ t('LCD resolution') }}</span>
          <button v-for="resolution in RC505_LCD_RESOLUTIONS" :key="resolution" type="button" :aria-pressed="lcdResolution === resolution"
            :data-testid="'lcd-scale-' + resolution" @click="lcdResolution = resolution">
            {{ RC505_LCD_WIDTH * resolution }} × {{ RC505_LCD_HEIGHT * resolution }}
          </button>
        </div>
        <div class="viewport-actions">
          <button type="button" :aria-label="t('Zoom out')" :title="t('Zoom out')" @click="adjustZoom(-0.1)">−</button>
          <label class="zoom-slider-label">
            <span>{{ t('ZOOM') }}</span>
            <input v-model.number="zoom" type="range" min="0.8" max="1.2" step="0.05" :aria-label="t('Faceplate zoom')" @input="markUserZoomed">
            <output>{{ Math.round(zoom * 100) }}%</output>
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
          <Rc505CableDesk v-if="wiringPreview" :collapsed="deskCollapsed" @toggle="toggleDesk" v-slot="{ dcConnected }">
            <Rc505Face wiring :dc-connected="dcConnected" />
          </Rc505CableDesk>
          <Rc505Face v-else />
        </div>
      </div>
    </div>
    <p v-if="tooNarrow" class="viewport-warning" role="status" aria-live="polite">
      {{ t('The window is too narrow or too short. Enlarge it or hide the sidebar (the faceplate uses 80% scale or higher).') }}
    </p>
  </section>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, provide, ref } from 'vue';
import { RC505_LCD_WIDTH, RC505_LCD_HEIGHT } from '../../ui/rc505/Rc505LcdRaster';
import { RC505_LCD_RESOLUTIONS, rc505LcdDisplaySettings, type Rc505LcdResolution } from '../../ui/rc505/Rc505LcdResolution';
import Rc505Face from '../panel/Rc505Face.vue';
import { useUiLanguage } from '../../composables/useUiLanguage';

const { t } = useUiLanguage();
const wiringPreview = new URLSearchParams(window.location.search).get('wiring') === '1';
const Rc505CableDesk = defineAsyncComponent(() => import('../panel/Rc505CableDesk.vue'));

const viewportRef = ref<HTMLElement | null>(null);
const stageRef = ref<HTMLElement | null>(null);
const wiringStageHeight = ref(984);
const wiringFitHeight = ref(984);
const deskCollapsed = ref(false);

function toggleDesk(): void {
  deskCollapsed.value = !deskCollapsed.value;
}

const lcdResolution = ref<Rc505LcdResolution>(1);
const zoom = ref(0.8);
provide('rc505-panel-feedback', true);
provide(rc505LcdDisplaySettings, { resolution: lcdResolution, faceplateZoom: zoom });
const availableSize = ref({ width: 0, height: 0 });
const faceplateInset = ref(24);
let resizeObserver: ResizeObserver | null = null;
let userZoomed = false;
const tooNarrow = computed(() => {
  const { width, height } = availableSize.value;
  return width < 1520 * 0.8 + faceplateInset.value || height < (wiringPreview ? wiringFitHeight.value : (stageRef.value?.scrollHeight ?? 984)) * 0.8 + faceplateInset.value;
});

function markUserZoomed(): void {
  userZoomed = true;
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
  userZoomed = true;
  viewportRef.value?.scrollTo({ left: 0, top: 0, behavior: 'smooth' });
}

function adjustZoom(delta: number): void {
  userZoomed = true;
  zoom.value = Math.max(0.8, Math.min(1.2, Math.round((zoom.value + delta) * 100) / 100));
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

.viewport-actions { display: flex; flex: 0 0 auto; align-items: center; gap: 5px; }
.viewport-actions button {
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
.viewport-actions button:hover { border-color: #79caff; background: #353b44; }
.viewport-actions button:focus-visible { outline: 2px solid #79caff; outline-offset: 2px; }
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
.lcd-scale-tools {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 6px;
  margin-inline-end: auto;
  color: #e1e5ee;
  font-size: 12px;
}
.lcd-scale-tools button {
  min-width: 36px;
  padding: 3px 5px;
  border: 1px solid #687585;
  border-radius: 4px;
  background: #242a33;
  color: #e1e5ee;
  font: inherit;
  cursor: pointer;
}
.lcd-scale-tools button[aria-pressed="true"] { border-color: #b9d4ef; background: #364b63; }
.lcd-scale-tools button:focus-visible { outline: 2px solid #b9d4ef; outline-offset: 1px; }
.classic-fit { position: relative; flex: 0 0 auto; overflow: clip; }
.classic-stage { position: absolute; top: 0; left: 0; transform-origin: top left; }

@media (max-height: 800px) {
  .classic-shell { padding-block: 3px; }
  .classic-viewport { --faceplate-gutter: 4px; }
}

@media (max-width: 1550px) {
  .viewport-toolbar { gap: 8px; letter-spacing: normal; }
  .viewport-actions, .lcd-scale-tools { gap: 4px; }
  .viewport-actions button { min-width: 27px; padding-inline: 5px; }
  .lcd-scale-tools button { padding-inline: 4px; }
  .zoom-slider-label { gap: 4px; padding-inline: 2px; }
  .zoom-slider-label input { width: clamp(65px, calc(100vw - 1180px), 128px); }
}
@media (max-width: 1260px) {
  .lcd-scale-tools > span, .zoom-slider-label > span { display: none; }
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
