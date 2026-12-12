<template>
  <canvas ref="canvas" class="lcd-pixel-canvas" width="128" height="64" :data-lcd-font="font"
    :data-painted="painted || undefined" aria-hidden="true" />
</template>

<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RC505_LCD_WIDTH, RC505_LCD_HEIGHT, Rc505LcdRaster } from '../../ui/rc505/Rc505LcdRaster';
import { Rc505LcdProjection } from '../../ui/rc505/Rc505LcdProjection';
import { drawRc505Lcd, type Rc505LcdScene } from '../../ui/rc505/Rc505LcdScene';
import { rc505LcdDisplaySettings } from '../../ui/rc505/Rc505LcdResolution';
import { getLcdManualFont, type LcdManualFontWidth } from '../../ui/rc505/lcdManualFont';

const props = defineProps<{ scene: Rc505LcdScene }>();
const canvas = ref<HTMLCanvasElement | null>(null);
const painted = ref(false);
const settings = inject(rc505LcdDisplaySettings, null);
const resolution = computed(() => settings?.resolution.value ?? 1);
const renderWidth = computed(() => RC505_LCD_WIDTH * resolution.value);
const renderHeight = computed(() => RC505_LCD_HEIGHT * resolution.value);
const font = computed(() => getLcdManualFont(renderWidth.value as LcdManualFontWidth).name);
const off = [39, 39, 106] as const;
const on = [238, 240, 255] as const;
const strokeCoverage = .22;
let frame: number | undefined;
let context: CanvasRenderingContext2D | null = null;
let raster: Rc505LcdRaster | undefined;
let projection: Rc505LcdProjection | undefined;
let image: ImageData | undefined;
let observer: ResizeObserver | undefined;
let measure = true;
let lastSignature: string | undefined;

function paint(): void {
  frame = undefined;
  const target = canvas.value;
  if (!target || !context) return;

  let recreateProjection = false;
  if (!raster || raster.width !== renderWidth.value || raster.height !== renderHeight.value) {
    raster = new Rc505LcdRaster(renderWidth.value, renderHeight.value);
    lastSignature = undefined;
    recreateProjection = true;
  }
  if (measure) {
    measure = false;
    // Snap the outside edges once in device pixels, including fractional faceplate FIT.
    // Always measure the unsnapped canvas so zoom changes cannot accumulate offsets.
    target.style.transform = '';
    const rect = target.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(rect.width * dpr));
    const height = Math.max(1, Math.round(rect.height * dpr));
    const dx = (Math.round(rect.left * dpr) / dpr - rect.left) * target.offsetWidth / rect.width;
    const dy = (Math.round(rect.top * dpr) / dpr - rect.top) * target.offsetHeight / rect.height;
    target.style.transform = 'translate(' + dx + 'px,' + dy + 'px) scale('
      + width / (rect.width * dpr) + ',' + height / (rect.height * dpr) + ')';
    if (image?.width !== width || image?.height !== height) {
      target.width = width;
      target.height = height;
      image = context.createImageData(width, height);
      recreateProjection = true;
    }
  }
  if (!image) return;
  if (recreateProjection || !projection) {
    projection = new Rc505LcdProjection(raster.width, raster.height, image.width, image.height, strokeCoverage);
  }

  const signature = JSON.stringify(props.scene);
  if (signature !== lastSignature) {
    drawRc505Lcd(raster, props.scene, resolution.value);
    lastSignature = signature;
  } else if (!recreateProjection) return;

  projection.writeRgba(raster.pixels, image.data, off, on, raster.inversions);
  context.putImageData(image, 0, 0);
  target.dataset.renderWidth = String(raster.width);
  target.dataset.renderHeight = String(raster.height);
  if (!painted.value) painted.value = true;
}

function schedule(): void {
  if (context && frame === undefined) frame = requestAnimationFrame(paint);
}
function scheduleMeasurement(): void {
  measure = true;
  schedule();
}

onMounted(() => {
  const target = canvas.value;
  if (!target || typeof CanvasRenderingContext2D === 'undefined') return;
  context = target.getContext('2d', { alpha: false });
  if (!context) return;
  paint();
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(scheduleMeasurement);
    observer.observe(target);
  }
  window.addEventListener('resize', scheduleMeasurement);
});

watch([resolution, () => props.scene], schedule, { flush: 'post' });
watch(() => settings?.faceplateZoom.value, scheduleMeasurement, { flush: 'post' });

onBeforeUnmount(() => {
  observer?.disconnect();
  window.removeEventListener('resize', scheduleMeasurement);
  if (frame !== undefined) cancelAnimationFrame(frame);
});
</script>

<style scoped>
.lcd-pixel-canvas {
  position: absolute;
  z-index: 12;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  transform-origin: 0 0;
  image-rendering: pixelated;
  pointer-events: none;
}
</style>
