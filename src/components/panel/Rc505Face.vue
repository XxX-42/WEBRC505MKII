<template>
  <section
    ref="faceplate"
    class="rc505-face"
    :class="{ 'wired-face': wiring }"
    data-testid="rc505-physical-face"
    :data-boot-frame="bootFrame"
    :data-preview="preview ? 'true' : undefined"
    aria-label="OnlineRC RC-505mkII top control panel"
    @pointerdown.capture="setPointerModality"
    @pointermove.passive="updatePointerLight"
    @pointerleave="resetPointerLight"
    @pointercancel="resetPointerLight"
  >
    <Rc505RearPanel :wiring="wiring" :supplied="dcConnected" v-model:power-on="powerOn" />
    <header class="face-branding" aria-label="OnlineRC RC-505mkII">
      <div v-if="wiring" class="connection-legends wired-legends" aria-hidden="true">
        <span v-for="mark in wiredMarks" :key="mark.label" class="port-legend"
          :style="{ left: mark.center, width: mark.span }">
          <template v-if="mark.span"><span>L</span><span>{{ mark.label }}</span><span>R</span></template>
          <template v-else>{{ mark.label }}</template>
        </span>
        <span v-for="line in wiredGroups" :key="line.label" class="port-group"
          :style="{ left: line.left, right: line.right }">
          <span>{{ line.label }}</span>
        </span>
        <span class="model-rule" :style="{ left: inputLine.left, right: dcInset }"></span>
      </div>
      <div v-else class="connection-legends" aria-hidden="true">
        <span v-for="[label, x] in portLegends" :key="label" class="port-legend" :data-port="label" :style="{ left: x + 'px' }">{{ label }}</span>
        <span v-for="group in portGroups" :key="group.label" class="port-group" :style="{ left: group.x + 'px', width: group.width + 'px' }">{{ group.label }}</span>
      </div>
      <div class="boss-mark">OnlineRC</div>
      <div class="model-mark">
        <span class="model-name">RC-505mkII</span>
        <span class="model-subtitle">LOOP STATION</span>
      </div>
    </header>

    <div class="face-upper" data-panel="hardware-top" :inert="panelLocked">
      <FxBankControls
        :preview="preview"
        :key="`input:${audioStatus.mode}`"
        location="input"
        title="INPUT FX"
        color="red"
        :model-value="inputFxValue"
        @update:model-value="setInputFxValue"
        @edit="openFxEditor('input-fx')"
      />

      <CenterMainPanel
        :preview="preview"
        :input-fx-value="inputFxValue"
        :track-fx-value="trackFxValue"
        :input-fx-disabled="inputFxDisabled"
        :input-fx-reason="inputFxReason"
        :track-fx-disabled="trackFxDisabled"
        :track-fx-reason="trackFxReason"
        :set-input-parameter="setInputFxParameter"
        :set-track-parameter="setTrackFxParameter"
        @update:input-fx-value="setInputFxValue"
        @update:track-fx-value="setTrackFxValue"
      />

      <FxBankControls
        :preview="preview"
        :key="`track:${audioStatus.mode}`"
        location="track"
        title="TRACK FX"
        color="red"
        :model-value="trackFxValue"
        @update:model-value="setTrackFxValue"
        @edit="openFxEditor('track-fx')"
      />
    </div>

    <TrackBay :key="trackOwnerIdentity" :inert="panelLocked" :preview="preview" />
    <div hidden aria-hidden="true" class="lcd-fx-controllers">
      <InputFxPanel ref="inputFxEditor" />
      <TrackFxPanel ref="trackFxEditor" />
    </div>
  </section>

</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { AudioEngine } from '../../audio/AudioEngine';
import { useFxPanelState } from '../../composables/useFxPanelState';
import { useTrackFxTargetState } from '../../composables/useTrackFxTargetState';
import { useDevicePanel } from '../../composables/useDevicePanel';
import { provideClassicPanelPreview } from '../../composables/useClassicPanelPreview';
import CenterMainPanel from './CenterMainPanel.vue';
import Rc505RearPanel from './Rc505RearPanel.vue';
import { BOOT_READY_FRAME, provideWiringBoot } from './wiringBoot';
import rearLayers from './rc505RearLayers.json';
import FxBankControls from './FxBankControls.vue';
import InputFxPanel from './InputFxPanel.vue';
import TrackBay from './TrackBay.vue';
import TrackFxPanel from './TrackFxPanel.vue';

interface FxEditorHandle { updateActiveValue(value: number): void; setLcdParameter(group: string, key: string, value: number): void }

const props = defineProps<{ wiring?: boolean; dcConnected?: boolean }>();
const powerOn = ref(true);
const bootFrame = props.wiring ? provideWiringBoot(powerOn, () => !!props.dcConnected) : undefined;
const panelLocked = computed(() => !!bootFrame && bootFrame.value < BOOT_READY_FRAME);

// Use the rear artwork's own coordinate system so the print follows the sockets at every zoom.
const rearWidth = 1576;
function centerOf(id: string) {
  const layer = rearLayers.find(item => item.id === id)!;
  return layer.x + layer.width / 2;
}
function mark(label: string, left: string, right = left) {
  const start = centerOf(left);
  const end = centerOf(right);
  return {
    label, center: (start + end) * 50 / rearWidth + '%',
    span: left.startsWith('inst-') ? (end - start) * 100 / rearWidth + '%' : undefined,
  };
}
const wiredMarks = [
  mark('MIC 1', 'mic-1'), mark('MIC 2', 'mic-2'),
  mark('INST 1', 'inst-1-l', 'inst-1-r'), mark('INST 2', 'inst-2-l', 'inst-2-r'),
  mark('MAIN', 'main-l', 'main-r'), mark('SUB 1', 'sub-1-l', 'sub-1-r'), mark('SUB 2', 'sub-2-l', 'sub-2-r'),
  mark('PHONES', 'phones'), mark('CTL/EXP', 'ctl-exp'), mark('IN', 'midi-in'), mark('OUT', 'midi-out'),
  mark('USB', 'usb'), mark('POWER', 'power'), mark('DC IN', 'dc-in'),
];
function groupLine(label: string, start: number, end: number) {
  return { label, left: start * 100 / rearWidth + '%', right: (rearWidth - end) * 100 / rearWidth + '%' };
}
const inputLine = groupLine('INPUT', centerOf('mic-1') - 11, centerOf('inst-2-r') + 11);
// Half widths of the printed legends in rear artwork units (8.5px bold Arial).
const mainCenter = (centerOf('main-l') + centerOf('main-r')) / 2;
const dcInset = (rearWidth - centerOf('dc-in') - 12) * 100 / rearWidth + '%';
const wiredGroups = [
  inputLine,
  groupLine('OUTPUT', mainCenter - 11.3, centerOf('phones') + 18.64),
  groupLine('MIDI', centerOf('midi-in') - 11, centerOf('midi-out') + 11),
];

// Printed positions on the 1520 × 846 face.
const portLegends = [
  ['MIC 1', 165], ['MIC 2', 275], ['L—INST 1—R', 430], ['L—INST 2—R', 553],
  ['MAIN', 645], ['SUB 1', 709], ['SUB 2', 773], ['PHONES', 838], ['CTL/EXP', 903],
  ['IN', 1033], ['OUT', 1127], ['USB', 1245], ['POWER', 1315], ['DC IN', 1384],
] as const;
const portGroups = [
  { label: 'INPUT', x: 154, width: 432 },
  { label: 'OUTPUT', x: 634, width: 223 },
  { label: 'MIDI', x: 1028, width: 108 },
];
const device = useDevicePanel();
const engine = AudioEngine.getInstance();
const audioStatus = ref(engine.getUiStatus());
const trackOwnerIdentity = computed(() => {
  void audioStatus.value;
  return engine.getTrackControlIdentity();
});
const preview = computed(() => !audioStatus.value.ready && !audioStatus.value.engineRunning);
provideClassicPanelPreview(() => preview.value, () => audioStatus.value.mode);
let unsubscribeStatus: (() => void) | undefined;
const faceplate = ref<HTMLElement | null>(null);
let reducedMotion: MediaQueryList | undefined;
let pointerFrame: number | null = null;
let pointerX = 0;
let pointerY = 0;

function updatePointerLight(event: PointerEvent): void {
  if (event.pointerType !== 'mouse' || reducedMotion?.matches) return;
  pointerX = event.clientX;
  pointerY = event.clientY;
  if (pointerFrame !== null) return;

  pointerFrame = window.requestAnimationFrame(() => {
    pointerFrame = null;
    const face = faceplate.value;
    if (!face) return;
    const bounds = face.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const x = Math.min(1, Math.max(0, (pointerX - bounds.left) / bounds.width));
    const y = Math.min(1, Math.max(0, (pointerY - bounds.top) / bounds.height));
    // Keep the reflection closer to its resting position than to the pointer.
    face.style.setProperty('--face-light-x', (33 + 24 * x).toFixed(1) + '%');
    face.style.setProperty('--face-light-y', (18 + 16 * y).toFixed(1) + '%');
  });
}

function resetPointerLight(): void {
  if (pointerFrame !== null) {
    window.cancelAnimationFrame(pointerFrame);
    pointerFrame = null;
  }
  faceplate.value?.style.removeProperty('--face-light-x');
  faceplate.value?.style.removeProperty('--face-light-y');
}

// Explicit focus in pointerdown can inherit :focus-visible from the last Tab.
// Keep focus for editor return, but only draw the outline for keyboard users.
function setPointerModality() { faceplate.value?.setAttribute('data-pointer-focus', ''); }
function setKeyboardModality() { faceplate.value?.removeAttribute('data-pointer-focus'); }

onMounted(() => {
  window.addEventListener('keydown', setKeyboardModality, true);
  unsubscribeStatus = engine.onStatusChange(status => { audioStatus.value = status; });
  reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  reducedMotion?.addEventListener('change', resetPointerLight);
  window.addEventListener('blur', resetPointerLight);
});

onUnmounted(() => {
  window.removeEventListener('keydown', setKeyboardModality, true);
  unsubscribeStatus?.();
  reducedMotion?.removeEventListener('change', resetPointerLight);
  window.removeEventListener('blur', resetPointerLight);
  resetPointerLight();
});
const inputBank = useFxPanelState('input');
const trackBank = useTrackFxTargetState();
const inputFxEditor = ref<FxEditorHandle | null>(null);
const trackFxEditor = ref<FxEditorHandle | null>(null);
const inputActiveSlot = computed(() => inputBank.slots.value.find((slot) => slot.id === inputBank.activeSlot.value) ?? inputBank.slots.value[0]);
const trackSharedBank = useFxPanelState('track');
const trackActiveSlot = computed(() => trackSharedBank.slots.value.find((slot) => slot.id === trackSharedBank.activeSlot.value) ?? trackSharedBank.slots.value[0]);
const inputFxValue = computed(() => inputActiveSlot.value?.value ?? 0);
const trackFxValue = computed(() => trackActiveSlot.value?.value ?? 0);
const inputFxEmpty = computed(() => !inputActiveSlot.value?.type || inputActiveSlot.value.type === 'NONE');
const trackFxEmpty = computed(() => !trackActiveSlot.value?.type || trackActiveSlot.value.type === 'NONE');
const inputFxDisabled = computed(() => inputBank.fxDisabled.value || inputFxEmpty.value);
const trackFxDisabled = computed(() => trackSharedBank.fxDisabled.value || trackFxEmpty.value);
const inputFxReason = computed(() => inputBank.fxUnavailableReason.value || (inputFxEmpty.value ? 'Select an effect first to edit its value.' : 'Input FX is unavailable on this audio runtime.'));
const trackFxReason = computed(() => trackSharedBank.fxUnavailableReason.value || (trackFxEmpty.value ? 'Select an effect first to edit its value.' : 'Track FX is unavailable on this audio runtime.'));

function openFxEditor(target: 'input-fx' | 'track-fx'): void {
  if (target === 'track-fx' && !preview.value) trackBank.selectTarget('shared');
  const { view } = device.classicDispatch({ type: 'OPEN_EDITOR', target, category: target });
  if (view.kind !== 'editor') return;
  device.openPage(target);
  device.setEditorPageIndex(view.pageIndex);
}

function setInputFxValue(value: number): void { inputFxEditor.value?.updateActiveValue(value); }
function setTrackFxValue(value: number): void { trackBank.selectTarget('shared'); trackFxEditor.value?.updateActiveValue(value); }
function setInputFxParameter(group: string, key: string, value: number): void {
  if (!inputFxEditor.value) throw new Error('Input FX controller is not ready.');
  inputFxEditor.value.setLcdParameter(group, key, value);
}
function setTrackFxParameter(group: string, key: string, value: number): void {
  if (!trackFxEditor.value) throw new Error('Track FX controller is not ready.');
  trackBank.selectTarget('shared');
  trackFxEditor.value.setLcdParameter(group, key, value);
}
</script>

<style scoped>
.rc505-face {
  --header-trim: 0px;
  --face-light-x: 45%;
  --face-light-y: 26%;
  --face-sheen: radial-gradient(ellipse 85% 76% at var(--face-light-x) var(--face-light-y),
    rgb(184 195 221 / 5%) 0%, rgb(184 195 221 / 2%) 42%, transparent 90%);
  position: relative;
  width: 1520px;
  min-width: 1520px;
  height: calc(984px - var(--header-trim));
  min-height: calc(984px - var(--header-trim));
  overflow: hidden;
  border: 1px solid transparent;
  border-radius: 24px 24px 0 0;
  color: #e6e8ec;
}

.wired-face { --header-trim: 10px; }

.rc505-face::before {
  content: '';
  position: absolute;
  inset: 0 0 auto;
  height: calc(600px - var(--header-trim));
  border-radius: 23px 23px 25px 25px;
  background: var(--face-sheen), linear-gradient(90deg, #43464d 0%, #202126 2% 98%, #43464d 100%);
  box-shadow: inset 0 0 0 2px #4d5058, inset 0 -4px 0 #2c2e34;
  pointer-events: none;
}

/* Memory transactions temporarily lock controls. Keep their physical material
   stable so lock/unlock does not flash the whole panel; native disabled/ARIA
   semantics and the not-allowed cursor still prevent activation. */
.rc505-face :deep(.hardware-button.appearance-classic.is-disabled),
.rc505-face :deep(.hardware-knob-wrapper.appearance-classic.is-disabled) {
  opacity: 1;
  filter: none;
}

.face-branding {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  min-height: calc(51px - var(--header-trim));
  padding: 0 28px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.07);
  background: linear-gradient(180deg, rgba(71,69,77,.72), rgba(29,28,34,.3));
  font-family: var(--font-hardware);
  text-transform: uppercase;
}


.boss-mark { color: #f5f3f6; font-size: 22px; font-weight: 900; font-style: italic; letter-spacing: 0.1em; text-shadow: 0 1px 1px #000; }
.model-mark { display: flex; align-items: baseline; gap: 13px; color: #f5f6f7; }
.model-name { color: #f44f72; font-size: 18px; font-weight: 800; letter-spacing: 0.12em; text-shadow: 0 1px #09090c; }
.model-subtitle { color: #d1d6dd; font-size: 12px; letter-spacing: 0.12em; }
.panel-caption { justify-self: end; color: #c0c6cf; font-size: 11px; letter-spacing: 0.12em; }

.face-upper {
  position: relative;
  display: block;
  width: 100%;
  height: 269px;
  min-height: 269px;
  border-bottom: 1px solid #6a2b40;
  background: var(--face-sheen), linear-gradient(180deg, #202126, #1c1c21);
}
.face-upper::after {
  content: '';
  position: absolute;
  z-index: 5;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 3px;
  border-top: 1px solid rgba(255,134,170,.58);
  background: linear-gradient(90deg, #4e2638, #cf365d 22%, #6f2c48 50%, #e74770 78%, #44243a);
  box-shadow: 0 0 6px rgba(213,42,91,.36);
  pointer-events: none;
}
.face-upper > :deep(.fx-bank-input) { position: absolute; inset: 0 auto 0 0; width: 330px; }
.face-upper > :deep(.center-main-panel) { position: absolute; inset: 0 auto 0 329px; width: 830px; }
.face-upper > :deep(.fx-bank-track) { position: absolute; inset: 0 0 0 auto; width: 360px; }
.face-upper > :deep(.fx-bank) { min-width: 0; min-height: 0; overflow: visible; }
.face-upper > :deep(.fx-bank .bank-status) { display: none; }
.track-header { display: none; }

/* Keep keyboard focus distinct from the hardware LEDs and the blue FX bank ring. */
.rc505-face :deep(:is(.hardware-interactive, .stop-disc, .rear-power):focus-visible),
.rc505-face :deep(.fader-input:focus-visible + .fader-cap) {
  outline: 2px dotted #e5e5e5;
}
.rc505-face[data-pointer-focus] :deep(:is(.hardware-interactive, .stop-disc, .rear-power):focus),
.rc505-face[data-pointer-focus] :deep(.fader-input:focus + .fader-cap) {
  outline: none;
}

/* The cap reflection leaves the edge, lettering and indicator light alone. */
.rc505-face :deep(.hardware-button.appearance-classic::before),
.rc505-face :deep(.stop-disc::before),
.rc505-face :deep(.hardware-knob-wrapper.appearance-classic .knob-cap::before) {
  content: '';
  position: absolute;
  inset: 3px;
  border-radius: inherit;
  background: radial-gradient(ellipse at var(--face-light-x) var(--face-light-y),
    rgb(202 215 243 / 9%), rgb(202 215 243 / 4%) 30%, transparent 62%);
  pointer-events: none;
}
.menu-page { display: grid; gap: 10px; max-width: 760px; margin-inline: auto; font-family: var(--font-hardware); }
.drawer-intro { margin: 0 0 4px; color: #d0d6df; font-size: 14px; line-height: 1.5; }
.menu-action {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  width: 100%;
  min-height: 66px;
  padding: 12px 16px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 9px;
  color: #f4f5f7;
  background: linear-gradient(180deg, #2b3038, #20242a);
  text-align: left;
  cursor: pointer;
}
.menu-action:hover:not(:disabled) { border-color: rgba(105, 199, 255, 0.55); background: #2c333c; }
.menu-action:disabled { opacity: 0.5; cursor: not-allowed; }
.menu-action:focus-visible { outline: 3px solid #6bc5ff; outline-offset: 2px; }
.menu-action > span:first-child { display: grid; gap: 5px; }
.menu-action strong { font-size: 14px; letter-spacing: 0.06em; text-transform: uppercase; }
.menu-action small { color: #d0d6df; font-size: 14px; line-height: 1.45; }
.menu-action > span:last-child { color: #75caff; font-size: 25px; }

.rc505-face :deep(.screen-shell) { top: 25px; left: 296px; width: 268px; height: 123px; padding: 11px 36px 10px; }
.rc505-face :deep(.screen-shell)::before {
  content: ''; position: absolute; left: 30px; top: 4px; width: 203px; height: 109px;
  background: #171a37; box-shadow: inset 1px 2px 3px #0c0d1e; pointer-events: none;
}
/* High-confidence physical silhouettes from the complete frontal photograph. */
.face-upper::after { height: 9px; border-top: 1px solid #d0d1d6; background: linear-gradient(#bebfc8,#8c8e98); box-shadow: 0 1px 2px #090a0d; }
.rc505-face :deep(.fx-slot-button) { width: 48px !important; min-width: 48px !important; height: 48px !important; transform: translate(-6px,-6px); }
.rc505-face :deep(.fx-slot-button .button-label) {
  font-size: 19px;
  letter-spacing: 0;
  transform: scaleX(1.75);
}
/* Keep the alignment offset while depressing the FX cap at 25% of its 1px travel. */
.rc505-face :deep(.fx-slot-button.appearance-classic:active:not(:disabled)),
.rc505-face :deep(.fx-slot-button.appearance-classic.is-pressed:not(:disabled)) {
  transform: translate(-6px, -5.75px);
}
.rc505-face :deep(.bank-heading) { top: 157px; left: 140px; width: 164px; text-align: right; }
.rc505-face :deep(.fx-bank-track .bank-heading) { left: auto; right: 140px; text-align: left; }
.rc505-face :deep(.bank-heading h2) { color: #d84956; font-size: 16px; }
.rc505-face :deep(.bank-kicker) { display: none; }
.face-upper > :deep(.center-main-panel) { z-index: 1; }

/* Static front-panel printing: engineering approximation, not an official logo asset. */
.face-branding { position: relative; z-index: 3; pointer-events: none; background: #202126; border-bottom: 0; }
.connection-legends { position: absolute; inset: 0; pointer-events: none; color: #d6d7dc; font: bold 8.5px/10px Arial, sans-serif; white-space: nowrap; }
.port-legend { position: absolute; top: 21px; transform: translateX(-50%); }
.port-legend[data-port*="INST"] { transform: translateX(-50%) scaleX(1.23); }
.port-legend:is([data-port="MAIN"], [data-port^="SUB"], [data-port="PHONES"]) { letter-spacing: .45px; }
.port-legend[data-port="CTL/EXP"] { letter-spacing: .7px; }
.port-group { position: absolute; top: 29px; display: flex; align-items: center; gap: 3px; }
.port-group::before, .port-group::after { content: ''; flex: 1; height: 1px; background: currentColor; }
.wired-legends .port-legend { top: 9px; }
.wired-legends .port-legend > span { position: absolute; transform: translateX(-50%); }
.wired-legends .port-legend > span:first-child { left: 0; }
.wired-legends .port-legend > span:nth-child(2) { left: 50%; }
.wired-legends .port-legend > span:last-child { left: 100%; }
.wired-legends .port-legend:has(> span)::before {
  content: ''; position: absolute; inset: 5px 5px auto; height: 1px; background: currentColor;
}
.wired-legends .port-group { top: 20px; height: 10px; }
.model-rule { position: absolute; top: calc(43px - var(--header-trim)); height: 2px; background: #df2635; }
.wired-legends .port-legend > span:nth-child(2) {
  background: #202126; padding-inline: 3px;
}
.face-branding::after { content: ''; position: absolute; left: 140px; right: 141px; top: calc(43px - var(--header-trim)); height: 22px; z-index: 1; background: #df2635; clip-path: polygon(0 0,100% 0,100% 9%,73% 9%,69% 100%,31% 100%,27% 9%,0 9%); pointer-events: none; }
.wired-face .face-branding::after { clip-path: polygon(27% 8%,73% 8%,69% 100%,31% 100%); }
.boss-mark { text-transform: none; white-space: nowrap; position: absolute; z-index: 6; top: calc(54px - var(--header-trim)); left: 225px; display: flex; align-items: center; gap: 5px; color: #d4d7df; font: 900 28px/1 Arial,sans-serif; letter-spacing: -.07em; text-shadow: 0 1px #08090b; pointer-events: none; }
.boss-mark::before { content: ''; width: 20px; height: 22px; border: 2px solid #c7cbd4; background: linear-gradient(90deg,transparent 40%,#c7cbd4 41% 51%,transparent 52%),linear-gradient(0deg,transparent 45%,#c7cbd4 46% 55%,transparent 56%); box-shadow: inset 0 0 0 3px #24252a; }
.model-mark { position: absolute; z-index: 2; left: 50%; top: 44px; text-transform: none; transform: translateX(-50%) scaleX(1.38); gap: 7px; white-space: nowrap; line-height: 17px; }
.wired-face .model-mark { position: absolute; z-index: 2; left: 50%; top: calc(46px - var(--header-trim)); text-transform: none; transform: translateX(-50%) scaleX(1.34); gap: 7px; white-space: nowrap; line-height: 17px; }
.model-name,.model-subtitle { color: #17191d; font-family: Arial,sans-serif; font-weight: 900; font-size: 17px; letter-spacing: .015em; text-shadow: none; }

</style>
