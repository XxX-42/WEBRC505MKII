<template>
  <div ref="panel" class="rear-panel" role="group" aria-label="RC-505mkII rear connectors">
    <div class="rear-reference-plane" :class="{ wiring }">
      <img class="rear-backing" :src="assetPath + 'satin-backing.png'" alt="" draggable="false">
      <img class="rear-backing" :src="assetPath + 'faceplate.png'" alt="" draggable="false">
      <template v-for="layer in layers" :key="layer.id">
        <button v-if="layer.kind === 'switch'" type="button" class="rear-layer rear-power"
          role="switch" :aria-checked="powerOn" aria-label="POWER"
          :data-rear-layer="layer.id" :data-rear-kind="layer.kind"
          :style="{ left: layer.x + 'px', top: layer.y + 'px', width: layer.width + 'px', height: layer.height + 'px' }"
          @click="powerOn = !powerOn">
          <span v-if="wiring" class="rocker-frame" aria-hidden="true">
            <span class="rocker-key">
              <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
                <path d="M10 2v8M5.6 5a7 7 0 1 0 8.8 0"/>
              </svg>
            </span>
          </span>
          <template v-else>
            <img v-show="powerOn" :src="assetPath + layer.id + '.png'" alt="" draggable="false">
            <img v-show="!powerOn" :src="assetPath + layer.id + '-off.png'" alt="" draggable="false">
          </template>
        </button>
        <span v-else-if="wiring && (layer.kind === 'port' || layer.kind === 'screw')"
          class="rear-layer hd-part" :data-rear-layer="layer.id" :data-rear-kind="layer.kind"
          :style="{ left: layer.x + 'px', top: layer.y + 'px', width: layer.width + 'px', height: layer.height + 'px' }">
          <img :src="hdAsset(layer.id, layer.kind)" alt="" draggable="false" @load="scheduleSampling">
        </span>
        <img v-else class="rear-layer" :data-rear-layer="layer.id" :data-rear-kind="layer.kind"
          :src="assetPath + layer.id + '.png'" alt="" draggable="false" :width="layer.width" :height="layer.height"
          :style="{ left: layer.x + 'px', top: layer.y + 'px' }">
      </template>
    </div>
    <canvas v-if="wiring" ref="artwork" class="rear-artwork" aria-hidden="true" />
  </div>
</template>

<script setup lang="ts">
import { inject, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { rc505LcdDisplaySettings } from '../../ui/rc505/Rc505LcdResolution';
import { sampleRearPart } from './rc505RearSampling';
import layers from './rc505RearLayers.json';

const props = defineProps<{ wiring?: boolean }>();
const assetPath = import.meta.env.BASE_URL + 'rc505-ports/satin-reference/';
const powerOn = defineModel<boolean>('powerOn', { default: true });
const panel = ref<HTMLElement>();
const artwork = ref<HTMLCanvasElement>();
const display = inject(rc505LcdDisplaySettings, null);
let frame = 0;
let resolution: MediaQueryList | undefined;
let deskResize: ResizeObserver | undefined;
let scale = 0;
const samples = new Map<string, HTMLCanvasElement>();

function renderParts() {
  frame = 0;
  const root = panel.value;
  const canvas = artwork.value;
  const ctx = canvas?.getContext('2d');
  if (!root || !canvas || !ctx) return;
  const bounds = root.getBoundingClientRect();
  const dpr = window.devicePixelRatio;
  const ratio = bounds.width / root.offsetWidth * dpr;
  if (!ratio) return;
  if (Math.abs(scale - ratio) > 0.00001) samples.clear();
  scale = ratio;
  // Composite once at physical resolution. Individual transformed canvases
  // are otherwise filtered again when the stage is zoomed or centered.
  const left = Math.round(bounds.left * dpr);
  const top = Math.round(bounds.top * dpr);
  const w = Math.ceil(bounds.width * dpr);
  const h = Math.ceil(bounds.height * dpr);
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  ctx.clearRect(0, 0, w, h);
  const dx = (left - bounds.left * dpr) / ratio;
  const dy = (top - bounds.top * dpr) / ratio;
  canvas.style.transform = `translate(${dx}px, ${dy}px) scale(${1 / ratio})`;
  ctx.imageSmoothingEnabled = false;
  for (const part of root.querySelectorAll<HTMLElement>('.hd-part')) {
    const img = part.querySelector('img');
    if (!img?.naturalWidth || !img.complete) continue;
    const id = part.dataset.rearLayer;
    const box = img.getBoundingClientRect();
    const fit = Math.min(box.width / img.naturalWidth, box.height / img.naturalHeight) * dpr;
    const width = Math.max(1, Math.round(img.naturalWidth * fit));
    const height = Math.max(1, Math.round(img.naturalHeight * fit));
    const key = img.src + '@' + width + 'x' + height;
    let sprite = samples.get(key);
    if (!sprite) {
      sprite = sampleRearPart(img, width, height);
      if (!sprite) continue;
      samples.set(key, sprite);
    }
    const x = (box.x + box.width / 2) * dpr - left;
    const y = (box.y + box.height / 2) * dpr - top;
    ctx.save();
    if (id?.startsWith('mic-') || id === 'dc-in') {
      const mount = part.getBoundingClientRect();
      const unit = mount.width * dpr / part.offsetWidth;
      ctx.beginPath();
      ctx.arc((mount.x + mount.width / 2) * dpr - left,
        id === 'dc-in' ? mount.y * dpr - top + 25 * unit : (mount.y + mount.height / 2) * dpr - top,
        id === 'dc-in' ? 16 * unit : mount.width * dpr / 2, 0, 2 * Math.PI);
      ctx.clip();
    }
    const imageTop = id === 'dc-in' ? (box.y + 2.4 * box.height / img.offsetHeight) * dpr - top : y - height / 2;
    ctx.drawImage(sprite, Math.round(x - width / 2), Math.round(imageTop));
    ctx.restore();
    img.style.visibility = 'hidden';
  }
}

function scheduleSampling() {
  if (props.wiring && !frame) frame = requestAnimationFrame(renderParts);
}
function watchDensity() {
  resolution = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  resolution.addEventListener('change', watchDensity, { once: true });
  scheduleSampling();
}
if (display) watch(display.faceplateZoom, scheduleSampling, { flush: 'post' });
onMounted(() => {
  if (!props.wiring) return;
  watchDensity();
  // Folding the desk can shift the panel by a fractional pixel at fixed zoom.
  const desk = panel.value?.closest('.cable-scene');
  if (desk) {
    deskResize = new ResizeObserver(scheduleSampling);
    deskResize.observe(desk);
  }
  window.addEventListener('resize', scheduleSampling);
});
onBeforeUnmount(() => {
  window.removeEventListener('resize', scheduleSampling);
  deskResize?.disconnect();
  resolution?.removeEventListener('change', watchDensity);
  cancelAnimationFrame(frame);
});

function hdAsset(id: string, kind: string) {
  const root = import.meta.env.BASE_URL + 'rc505-ports/single-row/';
  if (kind === 'screw') return root + 'panel-screw.png';
  if (id.startsWith('mic-')) return root + 'mic-1-xlr.png';
  if (id.startsWith('midi-')) return root + 'midi-in.png';
  if (id === 'usb') return root + 'usb-b.png';
  if (id === 'dc-in') return root + 'dc-in.png';
  return root + 'inst-1-l-mono.png';
}
</script>

<style scoped>
.rear-panel {
  position: relative;
  height: 138px;
  overflow: hidden;
}
.rear-reference-plane {
  position: absolute;
  inset: 0 auto auto 0;
  width: 1576px;
  height: 143px;
  /* The Classic face has 1518 CSS pixels inside its side borders. */
  transform: scale(var(--rear-panel-scale, calc(1518 / 1576)));
  transform-origin: top left;
  isolation: isolate;
  user-select: none;
}
.rear-backing, .rear-layer {
  position: absolute;
  display: block;
  pointer-events: none;
}
.rear-backing {
  inset: 0;
  width: 100%;
  height: 100%;
}
.hd-part img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.rear-artwork {
  position: absolute;
  pointer-events: none;
  inset: 0 auto auto 0;
  transform-origin: top left;
  image-rendering: pixelated;
}
/* Crop the XLR's baked-in screws. The existing eight screw positions stay fixed. */
.hd-part[data-rear-layer^="mic-"] {
  overflow: hidden;
  border-radius: 50%;
}
.hd-part[data-rear-layer^="mic-"] img {
  width: 96px;
  height: 96px;
  transform: translate(-5px, -8px);
}
/* Retain the tall DC mounting plate and its original contact at y=25. */
.hd-part[data-rear-layer="dc-in"] {
  background: url('/rc505-ports/satin-reference/dc-in.png') center / contain no-repeat;
}
.hd-part[data-rear-layer="dc-in"] img {
  object-position: center 2.4px;
  clip-path: circle(16px at 50% 25px);
}
.rear-power {
  z-index: 1;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  pointer-events: auto;
}
.rear-power img {
  display: block;
  width: 100%;
  height: 100%;
}
.rear-power:focus-visible {
  outline: 2px solid #76c8ff;
  outline-offset: 2px;
}
.wiring [data-rear-layer="legend-power"] {
  /* Align the original printed legend (center 1369.5) with the rocker (1376). */
  transform: translateX(6.5px);
}
.rocker-frame {
  position: absolute;
  inset: 3px 2px 6px;
  border-radius: 5px;
  background: linear-gradient(#494a50, #25262b 9%, #16171b 80%, #101114);
  box-shadow: inset 0 1px 1px #91929a, inset 1px 0 1px #505157,
    0 0 0 2px #08090b, 0 2px 1px 2px #0009, 0 4px 7px #000b;
  pointer-events: none;
}
.rocker-frame::before {
  content: '';
  position: absolute;
  inset: 5px;
  border-radius: 3px;
  background: #050608;
  box-shadow: 0 1px 0 #393a40, 0 -1px 0 #090a0b;
}
.rocker-key {
  position: absolute;
  inset: 9px 7px;
  display: grid;
  place-items: center;
  border-radius: 3px;
  background: #202125 url('/rc505-wiring/rocker-cap.png') center / 124% 105% no-repeat;
  transform: perspective(115px) translateY(3px) rotateX(-20deg);
  box-shadow: inset 0 2px 2px #ffffff60, inset 0 -14px 14px -6px #000d,
    0 -4px 0 #38393e, 0 -6px 0 #17181c;
  transition: transform 95ms ease-out, box-shadow 95ms ease-out;
}
.rocker-key svg {
  width: 18px;
  height: 18px;
  color: #e2e3e7;
}
.rear-power[aria-checked="true"] .rocker-key {
  transform: perspective(115px) translateY(-3px) rotateX(20deg);
  box-shadow: inset 0 14px 14px -6px #000e, inset 0 -8px 10px -4px #ffffff47,
    0 5px 0 #111216, 0 7px 1px #050608;
}
@media (prefers-reduced-motion: reduce) {
  .rocker-key { transition: none; }
}
</style>
