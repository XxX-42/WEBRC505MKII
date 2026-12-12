<template>
  <section
    class="track-strip"
    :class="{ selected: panelReady && isCurrentTrack, disabled: !trackTransportReady, 'lights-off': !panelReady }"
    :data-track-id="trackId"
    :data-pending-stop="preview ? undefined : pendingStopMode ?? undefined"
  >
    <header class="track-strip-header">
      <span class="track-label">{{ trackId }}</span>
      <span class="track-state">{{ stateLabel }}</span>
      <span v-if="disabledReason" class="track-note">{{ disabledReason }}</span>
      <span v-if="captureWarmupBlocksAction" class="track-note" data-testid="track-capture-warming" role="status">
        Shared input pre-roll is warming; record and overdub are temporarily unavailable.
      </span>
      <span v-if="trackFxDisabledReason" class="track-note" data-testid="track-fx-unavailable">{{ trackFxDisabledReason }}</span>
      <span v-if="trackLevelUnavailableReason" class="track-note" data-testid="track-level-unavailable">{{ trackLevelUnavailableReason }}</span>
      <span v-if="overdubDiagnostic" class="track-note track-warning" role="status" aria-live="polite">
        {{ overdubDiagnostic }}
      </span>
      <span v-if="recordingDiagnostic" class="track-note track-warning" data-testid="track-recording-diagnostic" role="status" aria-live="polite">
        {{ recordingDiagnostic }}
      </span>
    </header>

    <div class="track-top">
      <div class="track-button-stack">
        <HardwareButton
          shape="rect"
          size="sm"
          :led-color="lightsAvailable ? resolvedControls.fx.ledColor : 'off'"
          :led-on="lightsAvailable && resolvedControls.fx.ledOn"
          :disabled="!heldPanelKeys.fx && !resolvedControls.fx.enabled"
          :busy="waitControls?.fx && !resolvedControls.fx.enabled"
          :disabled-reason="resolvedControls.fx.unavailableReason"
          label="FX"
          class="track-function-button"
          appearance="classic"
          data-track-control="fx"
          :aria-label="`Track ${trackId} ${resolvedControls.fx.hardwareRole}: ${resolvedControls.fx.unavailableReason}`"
          data-hardware-control="button"
          :data-hardware-role="resolvedControls.fx.hardwareRole"
          @press="pressPanelKey('fx')"
          @release="releasePanelKey('fx')"
          @cancel="releasePanelKey('fx')"
        />
        <HardwareButton
          shape="rect"
          size="sm"
          :led-color="lightsAvailable ? resolvedControls.track.ledColor : 'off'"
          :led-on="lightsAvailable && resolvedControls.track.ledOn"
          :selected="lightsAvailable && resolvedControls.track.selected"
          :disabled="!heldPanelKeys.track && !resolvedControls.track.enabled"
          :disabled-reason="resolvedControls.track.unavailableReason"
          label="TRACK"
          class="track-function-button"
          appearance="classic"
          data-track-control="select"
          :data-phrase-status="hasDisplayedPhrase === null ? 'unknown' : hasDisplayedPhrase ? 'present' : 'empty'"
          :data-hardware-role="resolvedControls.track.hardwareRole"
          :aria-label="undoLayer || resolvedControls.track.hardwareRole !== 'TRACK_EDIT' ? `Track ${trackId} ${resolvedControls.track.hardwareRole}: ${resolvedControls.track.unavailableReason}` : trackButtonAriaLabel"
          data-hardware-control="button"
          @press="pressPanelKey('track')"
          @release="releasePanelKey('track')"
          @cancel="releasePanelKey('track')"
        />
        <div class="clear-note">CLEAR: HOLD</div>
        <button
          class="stop-disc"
          :class="{ 'is-pressed': stopPressActive, 'is-busy': stopOperationBusy, 'locate-track': panelReady && controls.state.locateTrack === trackId }"
          type="button"
          :disabled="!preview && !resolvedControls.stop.enabled && !canQueueQuickClear"
          :aria-busy="stopOperationBusy ? 'true' : undefined"
          :data-hardware-role="resolvedControls.stop.hardwareRole"
          :title="canQueueQuickClear ? 'Double-click to clear this track after STOP' : resolvedControls.stop.unavailableReason || trackInteractionDisabledReason || (controls.state.quickClear ? 'Double-click or hold to clear this track' : 'Hold to clear this track')"
          :aria-label="undoLayer ? `Track ${trackId} MARK BACK unavailable` : 'Stop track (hold to clear)'"
          data-hardware-control="button"
          @pointerdown="handleStopPointerDown"
          @mousedown="handleStopMouseDown"
          @pointerup="handleStopPointerUp"
          @pointercancel="handleStopPointerCancel"
          @lostpointercapture="handleStopLostPointerCapture"
          @click="handleStopClick"
          @dblclick="handleStopDoubleClick"
          @keydown.space.prevent="handleStopKeyDown"
          @keyup.space.prevent="handleStopKeyUp"
          @keydown.enter.prevent="handleStopKeyDown"
          @keyup.enter.prevent="handleStopKeyUp"
          @blur="cancelStopPress('keyboard')"
        >
          <span class="stop-square"></span>
        </button>
      </div>

      <div class="slider-column" :title="!preview && !faderControlEnabled ? faderUnavailableReason : undefined">
        <HardwareFader
          appearance="classic"
          :model-value="faderPosition"
          :confirmed-only="nativeLevelDisplay"
          :aria-busy="waitControls?.level ? 'true' : undefined"
          :led-color="faderLedColor"
          :disabled="(!preview && !faderControlEnabled) || semanticMemory.state.busy"
          :preview-only="preview"
          :max="100"
          :disabled-reason="faderUnavailableReason"
          :aria-label="language === 'zh-CN' ? `轨道 ${trackId} 推子` : `Track ${trackId} fader`"
          data-testid="track-level-fader"
          data-hardware-control="fader"
          label=""
          @update:model-value="handleFaderChange"
        />
      </div>
    </div>

    <div class="main-button-column">
      <div class="halo-wrapper">
        <BootRing v-if="!panelReady" :track-id="trackId" class="halo-layer" />
        <LoopHalo v-else :track-id="trackId" appearance="classic" :indicator-mode="loopIndicatorMode"
          :status="clearFlashPhase === null ? indicatorState : TrackState.EMPTY" :has-phrase="clearFlashPhase === null && hasDisplayedPhrase === true"
          :read-position="readLoopIndicatorPosition" :level="loopIndicatorLevel"
          :read-level="preview ? readPreviewLoopLevel : undefined" :simulated="preview" class="halo-layer" />
        <HardwareButton
          shape="circle"
          size="lg"
          :led-color="recordLed.ledColor"
          :led-on="recordLed.ledOn"
          :led-blink-period-ms="recordLed.ledBlinkPeriodMs ?? 0"
          :data-led-blink-period-ms="recordLed.ledBlinkPeriodMs ?? 0"
          :disabled="!preview && !resolvedControls.record.enabled"
          :busy="recordOperationBusy"
          :disabled-reason="resolvedControls.record.unavailableReason || recordActionDisabledReason"
          :aria-label="undoLayer ? `Track ${trackId} ${resolvedControls.record.hardwareRole}` : 'Record or play track'"
          :data-hardware-role="resolvedControls.record.hardwareRole"
          appearance="classic"
          label="▶ / ●"
          data-panel-control="record-play"
          :data-startup-pulse="startupPulse"
          :style="startupPulse ? { '--pulse-strength': (startupPulse * 100) + '%' } : undefined"
          data-hardware-control="button"
          :class="{ 'rec-play-pointer-focus': recPlayPointerFocus, 'clear-flashing': clearFlashPhase !== null }"
          @pointerdown.capture="recPlayPointerFocus = true"
          @keydown.capture="recPlayPointerFocus = false"
          @blur="recPlayPointerFocus = false"
          @press="handleTrackRecPlay"
        >
          <template #label>
            <span class="rec-play-symbols" aria-hidden="true">
              <span class="play-symbol"></span>
              <span class="slash-symbol"></span>
              <span class="record-symbol"></span>
            </span>
          </template>
        </HardwareButton>
      </div>
      <div class="loop-indicator-row">
        <span class="indicator-chip" :class="{ active: lightsAvailable && trackState === TrackState.RECORDING }">REC</span>
        <span class="indicator-chip" :class="{ active: lightsAvailable && trackState === TrackState.PLAYING }">PLAY</span>
        <span class="indicator-chip" :class="{ active: lightsAvailable && trackState === TrackState.OVERDUBBING }">DUB</span>
      </div>
    </div>

  </section>


</template>

<script setup lang="ts">
import { consumeBeforeLoop } from '../../composables/rc505RhythmPolicy';
import { activeAssignments, defaultPanelLayout, panelMapping, panelSource, pressAssignments,
  type BindingRuntime, type PanelKey } from '../../composables/useRc505PanelBindings';
import { usePanelFocus } from '../../composables/usePanelFocus';
import { assertTrackFxApplyConfirmed } from '../../audio/TrackFxApplyStatus';
import { computed, inject, onMounted, onUnmounted, ref, watch } from 'vue';
import { getDeviceTrackController, registerDeviceTrackController } from '../../composables/deviceTrackControllers';
import { AudioEngine } from '../../audio/AudioEngine';
import { TrackState } from '../../core/types';
import { useDevicePanel } from '../../composables/useDevicePanel';
import { useRc505Controls } from '../../composables/useRc505Controls';
import { useRc505Memory } from '../../composables/useRc505Memory';
import { latestMixerWrites } from '../../composables/latestMixerWrites';
import { useClassicPanelLoopIndicator, useClassicPanelLoopStatusColors, useClassicPanelPreview } from '../../composables/useClassicPanelPreview';
import { resolveRc505TrackControls } from '../../ui/rc505/Rc505ControlStateResolver';
import { useTrackStripState } from '../../composables/useTrackStripState';
import { useUiLanguage } from '../../composables/useUiLanguage';
import HardwareButton from '../ui/HardwareButton.vue';
import HardwareFader from '../ui/HardwareFader.vue';
import LoopHalo from '../LoopHalo.vue';
import BootRing from './BootRing.vue';
import { useStartupPulse, useWiringLocked, wiringBootFrameKey } from './wiringBoot';
import { readPanel } from '../../composables/useRc505Preferences';

const props = defineProps<{
  trackId: number;
  preview: boolean;
}>();

const wiringLocked = useWiringLocked();
const wiring = !!inject(wiringBootFrameKey, null);
const startupPulse = useStartupPulse();
const panelReady = computed(() => !wiringLocked.value);
const device = useDevicePanel();
const controls = useRc505Controls();
const semanticMemory = useRc505Memory();
const panelPreview = useClassicPanelPreview();
const previewTrack = computed(() => panelPreview.track(props.trackId));
const undoLayer = computed(() => props.preview ? panelPreview.undoLayerActive.value : controls.state.controlLayer === 'UNDO_REDO');
const audioEngine = AudioEngine.getInstance();
const { mode: loopIndicatorMode } = useClassicPanelLoopIndicator(() => props.preview);
const { colors: loopStatusColors } = useClassicPanelLoopStatusColors(() => props.preview);
const audioStatusRevision = ref(0);
const recPlayPointerFocus = ref(false);
const CLEAR_FLASH_STEP_MS = 120;
const clearFlashPhase = ref<number | null>(null);
let clearFlashTimers: number[] = [];
let clearFlashRequest: symbol | null = null;

function cancelClearFlash(): void {
  for (const timer of clearFlashTimers) window.clearTimeout(timer);
  clearFlashTimers = [];
  clearFlashRequest = null;
  clearFlashPhase.value = null;
}

function startClearFlash(request: symbol): void {
  if (!panelReady.value) return;
  cancelClearFlash();
  clearFlashRequest = request;
  clearFlashPhase.value = 0;
  clearFlashTimers = [
    window.setTimeout(() => { clearFlashPhase.value = 1; }, CLEAR_FLASH_STEP_MS),
    window.setTimeout(() => { clearFlashPhase.value = 2; }, CLEAR_FLASH_STEP_MS * 2),
    window.setTimeout(cancelClearFlash, CLEAR_FLASH_STEP_MS * 3),
  ];
}
const nativeLevelDisplay = computed(() => { audioStatusRevision.value; return audioEngine.getMode() === 'native'; });
const controlOperationPending = ref(false);
const audioStatus = computed(() => {
  audioStatusRevision.value;
  return audioEngine.getUiStatus();
});
const audioReady = computed(() => audioStatus.value.ready);
const waitingForTransport = computed(() => !props.preview && !audioReady.value && audioStatus.value.nativeTransportPending === true);
const lightsAvailable = computed(() => panelReady.value && (props.preview || audioReady.value || waitingForTransport.value));
const trackDrawerOpen = computed(() => device.state.page === 'track' && device.currentTrackId.value === props.trackId);

watch(() => semanticMemory.state.busy, busy => { if (busy) latestMixerWrites.invalidate(); }, { flush: 'sync' });
const trackController = useTrackStripState(props.trackId, () => semanticMemory.state.busy, () => props.preview, {
  readState: () => previewTrack.value.state,
  canStop: () => !undoLayer.value && !semanticMemory.state.busy,
  apply: (clear) => panelPreview.stopTrack(props.trackId, clear),
});
const {
  trackState,
  pendingStopMode,
  stopAwaitingAck,
  autoRecArmed,
  runtimeRevision,
  faderPosition,
  trackTransportEnabled,
  recordActionPending,
  trackAvailable,
  disabledReason,
  overdubDiagnostic,
  recordingDiagnostic,
  isHqExporting,
  hqExportError,
  livePitchError,
  isCurrentTrack,
  faderLedColor,
  faderControlEnabled,
  faderSupported,
  trackLevelUnavailableReason,
  trackButtonAriaLabel,
  handleRecPlay,
  handleFaderChange,
  handleTrackSelect,
  cancelStopPress,
  stopPressActive,
  handleStopPointerDown,
  handleStopPointerUp,
  handleStopPointerCancel,
  handleStopLostPointerCapture,
  handleStopKeyDown,
  handleStopKeyUp,
} = trackController;

// A take's tempo confirmation can briefly lock transport between the clicks.
// Only this strip's own STOP may accept a queued CLEAR during that lock.
const canQueueQuickClear = computed(() => stopAwaitingAck.value && waitingForTransport.value
  && controls.state.quickClear && !undoLayer.value && !semanticMemory.state.busy && !controlOperationPending.value);
const { language } = useUiLanguage();
const faderUnavailableReason = computed(() => {
  if (nativeLevelDisplay.value && !faderSupported.value && audioReady.value) {
    return language.value === 'zh-CN'
      ? '当前本机音频引擎不支持独立推子，请更新本机程序。'
      : 'Update the Native host to use independent track faders.';
  }
  return disabledReason.value || trackLevelUnavailableReason.value;
});

function handleStopMouseDown(event: MouseEvent): void {
  // The click count is on mousedown, not pointerup. Leave the first STOP
  // immediate and reserve the second click for the browser's dblclick.
  if (event.detail === 2 && event.button === 0 && controls.state.quickClear) cancelStopPress('pointer');
}

function handleStopDoubleClick(): void {
  if (!controls.state.quickClear || stopPressActive.value || (!resolvedControls.value.stop.enabled && !canQueueQuickClear.value)) return;
  if (displayedTrackState.value === TrackState.EMPTY && hasDisplayedPhrase.value === false) {
    return;
  }
  const request = Symbol();
  trackController.clearTrackFromStop({
    start: () => {
      if (hasDisplayedPhrase.value === true) startClearFlash(request);
    },
    cancel: () => { if (clearFlashRequest === request) cancelClearFlash(); },
  });
}

function handleStopClick(event: MouseEvent): void {
  // Pointer releases already stop the track; key handlers prevent native clicks.
  // Assistive technology and HTMLElement.click() activate without a press sequence.
  if (event.detail !== 0 || stopPressActive.value || !resolvedControls.value.stop.enabled) return;
  trackController.startStopPress('keyboard');
  trackController.endStopPress('keyboard');
}

const trackTransportReady = computed(() => trackTransportEnabled.value && audioReady.value);
const displayedTrackState = computed(() => props.preview ? previewTrack.value.state : trackState.value);
const indicatorState = computed(() => lightsAvailable.value && (props.preview || trackAvailable.value) ? displayedTrackState.value : null);
const hasDisplayedPhrase = computed(() => {
  runtimeRevision.value;
  return props.preview ? previewTrack.value.hasPhrase : audioEngine.getTrackHasPhrase?.(props.trackId) ?? null;
});
function readLoopIndicatorPosition() {
  const measureOnly = loopIndicatorMode.value === 'STATUS';
  if (props.preview) return panelPreview.readPosition(props.trackId, measureOnly);
  return measureOnly ? audioEngine.getTrackPlaybackMeasurePosition(props.trackId) : audioEngine.getTrackPlaybackProgress(props.trackId);
}
const readPreviewLoopLevel = () => panelPreview.readLevel(props.trackId);
const loopIndicatorLevel = computed(() => {
  runtimeRevision.value;
  if (props.preview || loopIndicatorMode.value !== 'LEVEL') return null;
  const meter = audioEngine.getTrackMeter(props.trackId);
  return meter.available && Number.isFinite(meter.peak) ? Math.max(0, Math.min(1, meter.peak)) : null;
});
const captureWarmupBlocksAction = computed(() => {
  audioStatusRevision.value;
  const status = audioEngine.getUiStatus();
  return audioEngine.getMode() === 'browser' && status.inputCaptureWarming === true
    && (trackState.value === TrackState.EMPTY || trackState.value === TrackState.PLAYING);
});
const recordActionReady = computed(() => trackTransportReady.value && !captureWarmupBlocksAction.value
  && !recordActionPending.value && !pendingStopMode.value);
const trackInteractionDisabledReason = computed(() => audioReady.value
  ? disabledReason.value
  : audioEngine.getUiStatus().message || 'Start audio before using track transport.');
const recordActionDisabledReason = computed(() => {
  if (pendingStopMode.value) return 'Overdub is unavailable during a pending stop. Press STOP again to stop immediately.';
  if (recordActionPending.value) return 'Waiting for the Native REC acknowledgement.';
  if (captureWarmupBlocksAction.value) return 'Shared input capture pre-roll is warming. Recording and overdubbing are disabled until the input timeline is ready.';
  return trackInteractionDisabledReason.value;
});

function resolveLayer(operationPending: boolean, undo: boolean) {
  if (props.preview) {
    return resolveRc505TrackControls({
      state: previewTrack.value.state,
      loopStatusColors: loopStatusColors.value,
      hasPhrase: previewTrack.value.hasPhrase,
      selected: isCurrentTrack.value,
      available: true,
      ready: true,
      layer: undo ? 'UNDO_REDO' : 'NORMAL',
      history: panelPreview.history(props.trackId),
      fxApplied: previewTrack.value.fxOn,
      fxApplySupported: true,
      operationPending,
    });
  }
  audioStatusRevision.value;
  runtimeRevision.value;
  trackState.value;
  const history = audioEngine.getTrackHistoryStatus?.(props.trackId) ?? { canUndo: false, canRedo: false, busy: false };
  return resolveRc505TrackControls({
    state: trackState.value,
    loopStatusColors: loopStatusColors.value,
    autoRecArmed: autoRecArmed.value,
    hasPhrase: audioEngine.getTrackHasPhrase?.(props.trackId) ?? null,
    selected: isCurrentTrack.value, available: trackAvailable.value,
    ready: trackTransportReady.value, recordReady: recordActionReady.value,
    recordUnavailableReason: recordActionDisabledReason.value,
    layer: undo ? 'UNDO_REDO' : 'NORMAL', history,
    mark: audioEngine.getMarkState?.(props.trackId), operationPending,
    fxApplyState: audioEngine.getTrackFxApply?.(props.trackId)[0], fxApplySupported: false, fxApplied: null,
  });
}
function resolveControls(operationPending: boolean) {
  const layer = undoLayer.value;
  const state = resolveLayer(operationPending, layer);
  if (!wiring) return state;
  const assigned = (button: 'track' | 'fx') => {
    const fn = readPanel(audioEngine.getMode(), `${layer ? 'UNDO' : 'PLAY'}-${button === 'track' ? 'TRACK' : 'FX'}-${props.trackId}`);
    switch (fn) {
      case 'OFF': return { ...state[button], enabled: false, selected: false, ledOn: false, hardwareRole: 'OFF', unavailableReason: 'OFF' };
      case 'TRK EDIT': return resolveLayer(operationPending, false).track;
      case 'TRK FX': return resolveLayer(operationPending, false).fx;
      case 'UNDO/REDO': return resolveLayer(operationPending, true).record;
      case 'MARK SET': return resolveLayer(operationPending, true).track;
      case 'MARK CLEAR': return resolveLayer(operationPending, true).fx;
      default: return state[button];
    }
  };
  return { ...state, track: assigned('track'), fx: assigned('fx') };
}
const panelFocus = usePanelFocus();
const defaults = defaultPanelLayout();
const heldPanelKeys = ref<Partial<Record<PanelKey, () => void>>>({});
function panelRuntime(): BindingRuntime { return props.preview ? 'preview' : audioEngine.getMode?.() ?? 'browser'; }
function bindingFor(key: PanelKey) {
  const runtime = panelRuntime();
  const layer = undoLayer.value ? 'undo' : 'play';
  const index = panelSource(key, props.trackId);
  const mapping = panelMapping(runtime, layer, index);
  const initial = defaults[layer][index]!;
  return { runtime, mapping, original: mapping.action === initial.action && mapping.track === initial.track,
    assignments: activeAssignments(runtime, layer, index) };
}
function canDispatch(mapping: ReturnType<typeof panelMapping>) {
  const id = mapping.track;
  if (mapping.action === 'OFF') return false;
  if (mapping.action === 'TRACK EDIT') return true;
  if (props.preview) return mapping.action === 'TRACK FX';
  if (mapping.action === 'TRACK FX') {
    const fx = audioEngine.getTrackFxApply?.(id)[0];
    return !!fx?.available && !fx.pending && !fx.controlFaulted;
  }
  if (mapping.action === 'UNDO/REDO') {
    const history = audioEngine.getTrackHistoryStatus?.(id);
    return !!history && !history.busy && (history.canUndo || history.canRedo);
  }
  const mark = audioEngine.getMarkState?.(id);
  return !!mark?.supported && !mark.busy && (mapping.action === 'MARK SET' ? mark.canSet : mark.canClear);
}
const resolvedControls = computed(() => {
  const busy = controlOperationPending.value || semanticMemory.state.busy;
  const base = resolveControls(busy);
  for (const key of ['track', 'fx'] as const) {
    if (wiring) continue;
    const { original, mapping, assignments } = bindingFor(key);
    if (original && !assignments.length) continue;
    const enabled = !busy && (props.preview || trackTransportReady.value) &&
      (assignments.length > 0 || canDispatch(mapping));
    base[key] = { ...base[key], enabled, hardwareRole: mapping.action === 'OFF' && assignments.length
      ? 'ASSIGN' : mapping.action + ' TRK' + mapping.track, unavailableReason: enabled ? '' : 'Panel function unavailable.' };
  }
  return base;
});
function pressPanelKey(key: PanelKey) {
  if (!resolvedControls.value[key].enabled || semanticMemory.state.busy || heldPanelKeys.value[key]) return;
  if (wiringLocked.value) return;
  if (wiring) { pressAssignedButton(key); return; }
  const { runtime, mapping, assignments } = bindingFor(key);
  const id = mapping.track;
  if (canDispatch(mapping)) switch (mapping.action) {
    case 'TRACK EDIT': openTrackEditor(id); break;
    case 'TRACK FX': void handleTrackFx(id); break;
    case 'MARK SET': void performMark('set', id); break;
    case 'MARK CLEAR': void performMark('clear', id); break;
    case 'UNDO/REDO': void performHistory(id); break;
  }
  if (assignments.length) {
    heldPanelKeys.value[key] = pressAssignments(runtime, assignments, (target, value) => {
      if (runtime !== panelRuntime() || semanticMemory.state.busy) return;
      if (target === 'CUR.TRK NUM') panelFocus.setCurrentTrack(value);
      else if (target !== 'PANEL MODE') {
        if (props.preview) return;
        const track = getDeviceTrackController(Number(target[3]));
        if (track?.levelControlEnabled.value) void track.handleLevelChange(value);
        else controls.reportError('ASSIGN UNAVAILABLE', target);
      } else if (undoLayer.value !== Boolean(value)) {
        if (props.preview) panelPreview.toggleUndoLayer();
        else controls.toggleUndoLayer();
      }
    });
  }
}
function releasePanelKey(key: PanelKey) {
  const release = heldPanelKeys.value[key];
  delete heldPanelKeys.value[key];
  release?.();
}
const recordLed = computed(() => {
  if (!lightsAvailable.value) return { ledColor: 'off', ledOn: false, ledBlinkPeriodMs: 0 } as const;
  if (startupPulse.value) return { ledColor: 'red', ledOn: true, ledBlinkPeriodMs: 0 } as const;
  if (clearFlashPhase.value === null) return resolvedControls.value.record;
  const red = clearFlashPhase.value === 1;
  return { ledColor: red ? 'red' : 'off', ledOn: red, ledBlinkPeriodMs: 0 } as const;
});
const controlsWithoutOperation = computed(() => resolveControls(semanticMemory.state.busy));
// Snapshot only appearance at the lock boundary. All actions still use the live resolver.
const waitControls = ref<{ record: boolean; stop: boolean; fx: boolean; level: boolean } | null>(null);
const recordOperationBusy = computed(() => !resolvedControls.value.record.enabled &&
  (waitControls.value?.record === true || (controlOperationPending.value && controlsWithoutOperation.value.record.enabled)));
const stopOperationBusy = computed(() => !resolvedControls.value.stop.enabled &&
  (waitControls.value?.stop === true || (controlOperationPending.value && controlsWithoutOperation.value.stop.enabled)));
const trackFxDisabledReason = computed(() => resolvedControls.value.fx.unavailableReason);
watch(() => resolvedControls.value.stop.enabled, (enabled) => { if (!enabled && !props.preview) cancelStopPress(); }, { flush: 'sync' });
watch([() => props.preview, undoLayer, displayedTrackState], () => cancelStopPress(), { flush: 'sync' });
watch([() => props.preview, undoLayer, () => semanticMemory.state.busy, panelReady], cancelClearFlash, { flush: 'sync' });
async function handleTrackRecPlay(): Promise<void> {
  if (!resolvedControls.value.record.enabled) return;
  cancelClearFlash();
  if (!props.preview && !undoLayer.value &&
      (displayedTrackState.value === TrackState.EMPTY || displayedTrackState.value === TrackState.STOPPED) &&
      consumeBeforeLoop()) return;
  if (!undoLayer.value && displayedTrackState.value === TrackState.EMPTY) controls.signalEmptyRecordPress();
  if (props.preview) { panelPreview.pressRecord(props.trackId); return; }
  if (!undoLayer.value) { handleRecPlay(); return; }
  await performHistory(props.trackId);
}
async function performHistory(id: number): Promise<void> {
  if (props.preview) { panelPreview.pressRecord(id, true); return; }
  controlOperationPending.value = true;
  try {
    const history = audioEngine.getTrackHistoryStatus(id);
    const success = history.canUndo ? await audioEngine.undoTrack(id) : await audioEngine.redoTrack(id);
    if (!success) controls.reportError('HISTORY UNAVAILABLE');
  } catch (error) { controls.reportError(error instanceof Error ? error.message : 'HISTORY FAILED'); }
  finally { controlOperationPending.value = false; }
  audioStatusRevision.value += 1;
}

async function performMark(operation: 'set' | 'clear', id: number): Promise<void> {
  if (controlOperationPending.value) return;
  controlOperationPending.value = true;
  try {
    const result = await (operation === 'set' ? audioEngine.setMark(id) : audioEngine.clearMark(id));
    if (!result.ok) controls.reportError('MARK FAILED', result.reason || 'The runtime did not confirm MARK.');
    else controls.clearError('general');
  } catch (error) { controls.reportError('MARK FAILED', error instanceof Error ? error.message : String(error)); }
  finally { controlOperationPending.value = false; audioStatusRevision.value += 1; }
}
function pressAssignedButton(button: 'track' | 'fx') {
  const control = resolvedControls.value[button];
  if (semanticMemory.state.busy || !control.enabled || wiringLocked.value) return;
  switch (control.hardwareRole) {
    case 'TRACK_EDIT': openTrackEditor(props.trackId); break;
    case 'TRACK_FX_APPLY': void handleTrackFx(props.trackId); break;
    case 'UNDO': case 'REDO': void performHistory(props.trackId); break;
    case 'MARK_CLEAR': if (!props.preview) void performMark('clear', props.trackId); break;
    case 'MARK_SET': if (!props.preview) void performMark('set', props.trackId); break;
  }
}
async function handleTrackFx(id: number): Promise<void> {
  if (props.preview) { panelPreview.toggleTrackFx(id); return; }
  controlOperationPending.value = true;
  try {
    const before = audioEngine.getTrackFxApply(id)[0];
    if (!before) throw new Error('Track FX routing is unavailable.');
    const result = await audioEngine.setTrackFxApply(id, !before.applied);
    assertTrackFxApplyConfirmed(result, !before.applied);
    controls.clearError('general');
  } catch (error) { controls.reportError('FX ROUTE FAILED', error instanceof Error ? error.message : String(error)); }
  finally { controlOperationPending.value = false; audioStatusRevision.value += 1; }
}
function openTrackEditor(id: number): void {
  const sameTrack = device.currentTrackId.value === id;
  if (id === props.trackId) handleTrackSelect();
  else panelFocus.setCurrentTrack(id);
  const { view } = device.classicDispatch({ type: 'TRACK_EDIT', sameTrack });
  if (view.kind === 'editor' && view.target === 'track') {
    if (device.state.page !== 'track') device.openPage('track');
    device.setEditorPageIndex(view.pageIndex);
  }
}

watch([trackDrawerOpen, isHqExporting, hqExportError, livePitchError], ([open, exporting, exportError, pitchError]) => {
  if (!open) {
    device.clearPageStatus('track', props.trackId);
    return;
  }
  device.setPageActionStatus('track', {
    trackId: props.trackId,
    pending: exporting ? 'HQ WAV rendering is still running.' : '',
    error: exportError || pitchError || '',
  });
}, { immediate: true });

let unsubscribeAudioStatus: (() => void) | undefined;
let unregisterTrackController: (() => void) | undefined;
onMounted(() => {
  unregisterTrackController = registerDeviceTrackController(props.trackId, trackController);
  unsubscribeAudioStatus = audioEngine.onStatusChange(() => {
    const before = audioReady.value;
    if (before && !props.preview && audioEngine.getUiStatus().nativeTransportPending) {
      const { record, stop, fx } = resolvedControls.value;
      waitControls.value = { record: record.enabled || recordOperationBusy.value, stop: stop.enabled || stopOperationBusy.value,
        fx: fx.enabled, level: faderControlEnabled.value };
    }
    audioStatusRevision.value += 1;
    // Do not leave a disabled frame between the ACK and the next 50 ms track poll.
    if (before !== audioReady.value) trackController.syncTransportAvailability();
    if (!waitingForTransport.value) waitControls.value = null;
  });
});
onUnmounted(() => { releasePanelKey('track'); releasePanelKey('fx'); cancelClearFlash(); unsubscribeAudioStatus?.(); unregisterTrackController?.(); });

const stateLabel = computed(() => {
  if (!props.preview && pendingStopMode.value) return pendingStopMode.value === 'FADE' ? 'FADE OUT' : 'LOOP END';
  switch (displayedTrackState.value) {
    case TrackState.EMPTY:
      return 'EMPTY';
    case TrackState.RECORDING:
      return 'RECORD';
    case TrackState.PLAYING:
      return 'PLAY';
    case TrackState.OVERDUBBING:
      return 'OVERDUB';
    case TrackState.STOPPED:
      return 'STOP';
    case TrackState.REC_STANDBY:
      return 'STANDBY';
    case TrackState.REC_FINISHING:
      return 'FINISH';
    default:
      return displayedTrackState.value;
  }
});
</script>

<style scoped>
.track-strip {
  --track-button-axis: 74px;
  --transport-rim-width: 7px;
  --track-function-width: 88px;
  box-sizing: border-box;
  border: 1px solid #0b0c0f;
  border-left-color: #383a40;
  border-bottom-color: #464850;
  border-radius: 0 0 4px 4px;
  background:
    linear-gradient(180deg, #414349 0 8px, transparent 12px),
    linear-gradient(180deg, #202127, #17181c 46%, #121317);
  color: #f4f4f7;
}

.track-strip:first-child { --track-button-axis: 71.5px; border-bottom-left-radius: 22px; }
.track-strip:last-child { --track-button-axis: 75px; border-bottom-right-radius: 22px; }

.track-strip + .track-strip {
  border-inline-start-color: #101115;
}

.track-strip + .track-strip::before {
  content: '';
  position: absolute;
  inset: 0 auto 0 0;
  width: 8px;
  background: linear-gradient(90deg, #18191e, #0b0c10 29%, #121319 68%, #34353b 88%, transparent);
  box-shadow: inset 0 2px 2px #090a0c, inset 0 -1px #090a0c;
  pointer-events: none;
}

/* Selected-track outline disabled at user request.
.track-strip.selected {
  box-shadow: inset 0 0 0 1px rgba(255, 72, 115, 0.46), inset 0 1px 0 rgba(255, 255, 255, 0.06);
}
*/

.track-strip.disabled :deep(.hardware-fader.is-disabled:not([aria-busy="true"])) {
  opacity: 0.84;
}
.track-strip :deep(.hardware-fader.appearance-classic.is-disabled[aria-busy="true"] .fader-cap) {
  opacity: 1;
  filter: none;
}

.track-warning {
  color: #ffd166;
}

.track-strip-header {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-height: 40px;
  max-height: 58px;
  overflow: hidden;
}

.track-label,
.track-state,
.track-note,
.indicator-chip,
.clear-note {
  font-family: var(--font-hardware);
  text-transform: uppercase;
}

.track-label {
  font-size: 29px;
  letter-spacing: 1px;
  line-height: 1;
}

.track-state,
.track-note,
.clear-note {
  font-size: 10px;
  letter-spacing: 1.1px;
  color: rgba(255, 255, 255, 0.62);
}

.track-note { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.track-top {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 56px;
  justify-content: space-between;
  gap: 8px;
  align-items: start;
}

.track-button-stack {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: flex-start;
}

:deep(.track-button-stack > .track-function-button.hardware-button) {
  flex: 0 0 80px;
  width: 80px;
  height: 28px;
  min-width: 0;
  padding: 0 12px;
  border-radius: 999px;
  background: linear-gradient(180deg, #5b5e64 0%, #24262b 56%, #101115 100%);
  box-shadow: inset 0 1px rgba(255, 255, 255, 0.14), 0 2px 4px rgba(0, 0, 0, 0.72);
}

:deep(.track-button-stack > .track-function-button .button-label) {
  color: #d6d9de;
  font-size: 9px;
  letter-spacing: 0.12em;
}

.stop-disc {
  width: 48px;
  height: 48px;
  padding: 0;
  border-radius: 50%;
  --stop-cap: radial-gradient(circle at 35% 30%, #30333a, #1c1e23 72%);
  border: 2px solid transparent;
  background: var(--stop-cap) padding-box, linear-gradient(160deg, #ccdef1, #bcd0e5 50%, #a5b6d0) border-box;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16);
  cursor: pointer;
  touch-action: none;
}

.stop-disc.locate-track {
  animation: locate-track-stop 400ms step-end 3;
}
@keyframes locate-track-stop {
  0% { border-color: #69f59a; }
  50% { border-color: transparent; }
}
@media (prefers-reduced-motion: reduce) {
  .stop-disc.locate-track { animation: none; border-color: #69f59a; }
}
.stop-disc:hover:not(:disabled) { --stop-cap: radial-gradient(circle at 35% 30%, #3c4048, #1c1e23 72%); }
.stop-disc:focus-visible { outline: 3px solid #6bc5ff; outline-offset: 3px; }
.stop-disc:disabled { opacity: 0.62; cursor: not-allowed; }
.stop-disc:disabled.is-busy { opacity: 1; }
.stop-disc:active:not(:disabled) { transform: translateY(1px); }

.stop-disc .stop-square {
  width: 12px;
  height: 12px;
}

.stop-square {
  display: block;
  width: 16px;
  height: 16px;
  margin: auto;
  background: #d7dee9;
}

.slider-column {
  height: 112px;
  padding-top: 0;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.05) 0%, rgba(0, 0, 0, 0.28) 100%);
  border: 1px solid rgba(255, 255, 255, 0.06);
  box-shadow: inset 0 0 0 8px rgba(0, 0, 0, 0.18);
}

.main-button-column {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 7px;
  margin-top: 6px;
}

.halo-wrapper {
  position: relative;
  display: grid;
  place-items: center;
  width: 220px;
  height: 220px;
}

.halo-wrapper::before {
  content: '';
  position: absolute;
  inset: 0;
  border: 2px solid #292b30;
  border-radius: 50%;
  background: radial-gradient(circle, #121318 56%, #26282e 57%, #08090c 65%, #1b1d22 69%, #0d0e11 73%);
  box-shadow: inset 0 1px 2px #4b4d53, 0 2px 4px #090a0c;
  pointer-events: none;
}

.halo-layer {
  position: absolute;
  inset: 0;
}

:deep(.halo-layer.loop-halo-container) { width: 100%; height: 100%; }
:deep(.halo-wrapper > .hardware-button.shape-circle.size-lg) { width: 126px; height: 126px; }

.loop-indicator-row {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
  justify-content: center;
}

.indicator-chip {
  min-width: 40px;
  min-height: 20px;
  padding: 3px 6px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.06);
  color: rgba(255, 255, 255, 0.72);
  text-align: center;
  font-size: 9px;
  letter-spacing: 1px;
}

.indicator-chip.active {
  color: var(--led-red-recording);
  box-shadow: 0 0 0 1px rgba(255, 0, 51, 0.18) inset;
}

.keep-pitch-panel {
  display: grid;
  gap: 7px;
  padding: 9px;
  border: 1px solid rgba(77, 191, 255, 0.26);
  border-radius: 8px;
  background: rgba(4, 15, 24, 0.68);
  font-family: var(--font-hardware);
}

.keep-pitch-title {
  color: #8fd7ff;
  font-size: 14px;
  letter-spacing: 0.9px;
}

.keep-pitch-panel label {
  display: grid;
  gap: 3px;
  color: rgba(255, 255, 255, 0.72);
  font-size: 13px;
}

.keep-pitch-panel input,
.keep-pitch-panel select {
  width: 100%;
  min-width: 0;
  padding: 5px 6px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 4px;
  background: #111217;
  color: #f4f4f7;
  font: 14px var(--font-hardware);
}

.keep-pitch-panel input:disabled,
.keep-pitch-panel select:disabled {
  opacity: 0.45;
}

.keep-pitch-status,
.keep-pitch-warning,
.keep-pitch-latency,
.keep-pitch-note,
.keep-pitch-error {
  margin: 0;
  font-size: 12px;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.keep-pitch-status,
.keep-pitch-note,
.keep-pitch-latency {
  color: rgba(255, 255, 255, 0.62);
}

.keep-pitch-warning {
  color: #ffd166;
}

.keep-pitch-error {
  color: #ff9b9b;
}

.hq-export-panel {
  margin-top: 10px;
  border: 1px solid rgba(255, 255, 255, 0.11);
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.28);
  font-family: var(--font-hardware);
}

.hq-export-panel summary {
  padding: 8px 10px;
  color: rgba(255, 255, 255, 0.78);
  font-size: 14px;
  letter-spacing: 0.9px;
  cursor: pointer;
}

.hq-export-controls {
  display: grid;
  gap: 8px;
  padding: 0 9px 10px;
}

.hq-export-note,
.hq-export-status,
.hq-export-error {
  margin: 0;
  font-family: var(--font-hardware);
  font-size: 12px;
  line-height: 1.35;
  color: rgba(255, 255, 255, 0.62);
}

.track-utility-drawer { display: grid; gap: 14px; max-width: 780px; margin-inline: auto; }
.drawer-track-summary {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding: 11px 14px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 7px;
  color: #bdc5cf;
  background: rgba(0, 0, 0, 0.2);
  font: 13px var(--font-hardware);
  letter-spacing: 0.1em;
}
.drawer-track-summary strong { color: #f5f6f7; font-size: 16px; }

.hq-export-controls label {
  display: grid;
  gap: 3px;
  font-size: 13px;
  color: rgba(255, 255, 255, 0.7);
}

.hq-export-controls input,
.hq-export-controls select {
  width: 100%;
  min-width: 0;
  padding: 5px 6px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 4px;
  background: #111217;
  color: #f4f4f7;
  font: 14px var(--font-hardware);
}

.hq-export-controls button {
  min-height: 30px;
  border: 1px solid rgba(77, 191, 255, 0.48);
  border-radius: 5px;
  background: linear-gradient(180deg, #174567 0%, #0e2b43 100%);
  color: white;
  font: 13px var(--font-hardware);
  letter-spacing: 0.4px;
  cursor: pointer;
}

.hq-export-controls button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.hq-export-error {
  color: #ff9b9b;
  overflow-wrap: anywhere;
}

:deep(.slider-column .hardware-fader) {
  gap: 0;
}

:deep(.slider-column .fader-track-container) {
  min-height: 100px;
  gap: 2px;
}

:deep(.slider-column .led-strip) {
  width: 2px;
}

:deep(.slider-column .fader-groove) {
  width: 11px;
  border-radius: 2px;
  background: #06070a;
  box-shadow:
    inset 0 1px 6px rgba(0, 0, 0, 0.94),
    inset 0 0 0 1px rgba(255, 255, 255, 0.04);
}

:deep(.slider-column .fader-cap) {
  width: 28px;
  height: 14px;
  border-radius: 2px;
  background: linear-gradient(180deg, #f8fbff 0%, #7d8494 100%);
  box-shadow:
    0 2px 6px rgba(0, 0, 0, 0.7),
    inset 0 1px 0 rgba(255, 255, 255, 0.85);
}

:deep(.slider-column .cap-ridge) {
  width: 19px;
  background: rgba(0, 0, 0, 0.28);
}

:deep(.slider-column .fader-value) {
  display: none;
}

/* Manual-aligned five-track face geometry: the top section ends at y=321. */
.track-strip {
  position: relative;
  display: block;
  box-sizing: border-box;
  width: 100%;
  height: 520px;
  min-height: 520px;
  padding: 0;
  overflow: hidden;
}
.track-strip-header {
  position: absolute;
  top: 12px;
  left: 32px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  width: 86px;
  min-height: 26px;
  max-height: 34px;
  overflow: hidden;
  text-align: center;
}
.track-strip-header .track-state { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; }
.track-label { font-size: 17px; line-height: 1; }
.track-state { font-size: 12px; line-height: 1; letter-spacing: 0.03em; }
.track-note { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; }
.track-top,
.track-button-stack { position: absolute; inset: 0; display: block; }
.track-top,
.track-button-stack,
.main-button-column,
.halo-wrapper { pointer-events: none; }
.track-strip :deep(button),
.slider-column,
.track-strip :deep(.hardware-fader) { pointer-events: auto; }
.track-button-stack > :deep([data-track-control="fx"]),
.track-button-stack > :deep([data-track-control="select"]) {
  position: absolute !important;
  left: calc(var(--track-button-axis) - var(--track-function-width) / 2);
  box-sizing: border-box;
  width: var(--track-function-width) !important;
  min-width: var(--track-function-width) !important;
  height: 46px !important;
  min-height: 46px !important;
  padding: 0 8px !important;
  border-radius: 5px !important;
  background: linear-gradient(180deg, #5c6067 0%, #30333a 56%, #191b20 100%) !important;
  box-shadow: inset 0 1px rgba(255, 255, 255, 0.18), 0 2px 4px rgba(0, 0, 0, 0.72) !important;
}
.track-button-stack > :deep([data-track-control="fx"]) { top: 41px; }
.track-button-stack > :deep([data-track-control="select"]) { top: 114px; }
.track-button-stack > :deep([data-track-control="fx"] .button-label),
.track-button-stack > :deep([data-track-control="select"] .button-label) {
  color: #d6d9de;
  font-size: 12px;
  letter-spacing: 0.12em;
}
.track-button-stack > :deep(.appearance-classic.is-pressed:not(.is-disabled)) {
  transform: translateY(1px);
  box-shadow: inset 0 3px 6px rgba(0,0,0,.65), 0 1px 2px rgba(0,0,0,.6) !important;
}
.clear-note { position: absolute; top: 183px; left: 35px; width: 80px; color: #e3e6eb; font-size: 11px; line-height: 1; letter-spacing: 0.03em; text-align: center; }
.track-button-stack > .stop-disc { position: absolute; top: 212px; left: 51px; width: 48px; height: 48px; }
.track-button-stack > .stop-disc.is-pressed:not(:disabled) {
  transform: translateY(1px);
  --stop-cap: radial-gradient(circle at 34% 28%, #23262c, #101217 75%);
  box-shadow: inset 0 3px 7px rgba(0,0,0,.8), 0 1px 2px #000;
}
.slider-column {
  position: absolute;
  top: 65px;
  left: 185.5px;
  display: block;
  box-sizing: border-box;
  width: 36px;
  height: 180px;
  padding: 0;
  border: 0;
  background: transparent;
  box-shadow: none;
}
:deep(.slider-column .hardware-fader) { width: 100%; height: 180px; min-height: 180px; gap: 0; }
:deep(.slider-column .fader-track-container) { box-sizing: border-box; width: 100%; height: 180px; min-height: 180px; flex: 0 0 180px; gap: 5px; }
:deep(.slider-column .led-strip) { width: 2px; border-radius: 1px; }
:deep(.slider-column .fader-groove) { width: 10px; border-radius: 2px; }
:deep(.slider-column .fader-cap) { width: 28px; height: 14px; }
.main-button-column { position: absolute; inset: 0; display: block; margin: 0; }
.halo-wrapper {
  position: absolute;
  top: 280px;
  left: 26px;
  display: grid;
  place-items: center;
  width: 203px;
  height: 203px;
}
.halo-layer,
:deep(.halo-layer.loop-halo-container) {
  position: absolute !important;
  inset: 0 !important;
  box-sizing: border-box;
  width: 100% !important;
  height: 100% !important;
  margin: 0 !important;
  pointer-events: none !important;
}
.halo-layer :deep(svg),
.halo-layer :deep(canvas) { position: absolute !important; inset: 0 !important; width: 100% !important; height: 100% !important; pointer-events: none !important; }
.halo-wrapper > :deep([data-panel-control="record-play"]) {
  position: relative;
  z-index: 3;
  width: 129px !important;
  min-width: 129px !important;
  height: 129px !important;
  min-height: 129px !important;
  pointer-events: auto;
}
.halo-wrapper > :deep([data-panel-control="record-play"]:focus-visible) {
  outline: 2px dotted #d3d7df;
}
.halo-wrapper > :deep([data-panel-control="record-play"].rec-play-pointer-focus:focus-visible) {
  outline: none;
}
.halo-wrapper > :deep([data-panel-control="record-play"] .button-label) {
  position: relative;
  z-index: 4;
  margin: 0;
  color: var(--record-ink, #d3d7df);
  pointer-events: none;
}
.rec-play-symbols {
  display: grid;
  grid-template-columns: 28px 18px 21px;
  align-items: center;
  gap: 3px;
}
.rec-play-symbols > span { background: currentColor; }
.play-symbol { height: 22px; clip-path: polygon(0 0, 100% 50%, 0 100%); }
.slash-symbol { height: 25px; clip-path: polygon(68% 0, 100% 0, 32% 100%, 0 100%); }
.record-symbol { height: 21px; border-radius: 50%; }
.loop-indicator-row { position: absolute; top: 267px; left: 44px; display: flex; gap: 7px; width: 170px; justify-content: center; }
.loop-indicator-row { width: 1px !important; height: 1px !important; overflow: hidden !important; clip: rect(0,0,0,0) !important; clip-path: inset(50%); white-space: nowrap; }
.indicator-chip { min-width: auto; min-height: 0; padding: 1px 2px; border: 0; border-radius: 0; background: transparent; font-size: 11px; line-height: 1; letter-spacing: 0.06em; }
.indicator-chip.active { box-shadow: none; text-shadow: 0 0 7px currentColor, 0 0 14px currentColor; }
.indicator-chip:nth-child(1).active { color: #ff596b; }
.indicator-chip:nth-child(2).active { color: #52ef91; }
.indicator-chip:nth-child(3).active { color: #ffc34a; }
/* Complete front reference, normalized to the 1520 x 846 face.
   The photograph is not calibrated; lens colors remain engineering approximations. */
.track-strip-header { top: 279px; left: 32px; align-items: flex-start; }
.track-label {
  font-size: 29px;
  font-weight: 900;
  transform: scaleX(2);
  transform-origin: left center;
}
.track-button-stack > :deep([data-track-control="fx"]),
.track-button-stack > :deep([data-track-control="select"]) { border-radius: 22px !important; background: linear-gradient(#35363c,#17181d) !important; }
.clear-note { top: 179px; left: calc(var(--track-button-axis) - 40px); font-size: 10px; letter-spacing: 0; }
.track-button-stack > .stop-disc { top: 200px; left: calc(var(--track-button-axis) - 42px); width: 84px; height: 84px; border-width: var(--transport-rim-width); }
.stop-disc .stop-square { width: 17px; height: 17px; background: #aebfd7; }
.slider-column { top: 29px; left: 166px; width: 73px; height: 248px; background: linear-gradient(90deg,#292b30,#08090b 15% 85%,#34363c); border-top: 6px solid #0a0b0d; border-bottom: 9px solid #33353b; }
:deep(.slider-column .hardware-fader) { height: 233px; min-height: 233px; }
:deep(.slider-column .fader-track-container) { height: 233px; min-height: 233px; flex: 0 0 233px; }
:deep(.slider-column .led-strip) { opacity: 0; }
:deep(.slider-column .fader-groove) { width: 16px; }
:deep(.slider-column .fader-cap) { width: 73px !important; height: 36px !important; background: linear-gradient(#25272b 0 42%,#d9dde3 43% 54%,#1e2024 55%) !important; border: 1px solid #07080a; border-radius: 2px; }
:deep(.slider-column .cap-ridge) { opacity: 0; }
.halo-wrapper { top: 289px; left: 24px; width: 220px; height: 220px; }
.track-strip:first-child .halo-wrapper { left: 22px; }
.track-strip:first-child .track-top,
.track-strip:first-child .main-button-column,
.track-strip:first-child .track-strip-header { margin-left: 13px; }

.halo-wrapper > :deep([data-panel-control="record-play"][data-led-color="red"]) {
  --record-ink: #d92b2b; /* #ff3333 at 85% RGB intensity */
  --record-glow: color-mix(in srgb, var(--record-ink) var(--pulse-strength, 100%), transparent);
}
.halo-wrapper > :deep([data-panel-control="record-play"][data-led-color="green"]) {
  --record-ink: #b0fce0;
  --record-glow: #1fd98e;
}
.halo-wrapper > :deep([data-panel-control="record-play"][data-led-color="yellow"]) {
  --record-ink: #ffeca8;
  --record-glow: #f5bc2b;
}
.halo-wrapper > :deep([data-panel-control="record-play"][data-led-color="blue"]) {
  --record-ink: #b8e0ff;
  --record-glow: #368cff;
}
.halo-wrapper > :deep([data-panel-control="record-play"][data-led-color="purple"]) {
  --record-ink: #ebd1ff;
  --record-glow: #a96af3;
}
.halo-wrapper > :deep([data-panel-control="record-play"][data-led-color="cyan"]) {
  --record-ink: #b4faff;
  --record-glow: #22cde5;
}
.halo-wrapper > :deep([data-panel-control="record-play"][data-led-color="white"]) {
  --record-ink: #f1f3f6;
  --record-glow: #aebdce;
}
/* Keep the 129px hit target. The illuminated lens is the cap's outer edge. */
.halo-wrapper > :deep(.hardware-button.appearance-classic[data-panel-control="record-play"][data-led-on="true"]) {
  border-color: transparent;
  background: radial-gradient(circle closest-side, #292a30 76%, #222328 82%, transparent 84%);
  box-shadow: none;
}
.halo-wrapper > :deep([data-panel-control="record-play"] .led-ring) {
  inset: 7px;
  border-width: 5px;
  transition-property: border-color, box-shadow;
}
.halo-wrapper > :deep([data-startup-pulse] .led-ring),
.halo-wrapper > :deep(.clear-flashing .led-ring) { transition: none; }
.track-strip.lights-off :deep(.led-ring),
.track-strip.lights-off :deep(.led-dot) { transition: none; }
.halo-wrapper > :deep([data-panel-control="record-play"][data-led-on="true"] .led-ring) {
  inset: 6px;
  border-width: var(--transport-rim-width);
  border-color: var(--record-ink, #d3d7df);
  box-shadow: inset 0 0 4px color-mix(in srgb, var(--record-glow, #8d96a3) 32%, transparent),
    0 0 3px 1px color-mix(in srgb, var(--record-glow, #8d96a3) 65%, transparent),
    0 0 8px color-mix(in srgb, var(--record-glow, #8d96a3) 32%, transparent);
}
.halo-wrapper > :deep([data-panel-control="record-play"][data-led-on="false"] .led-ring) {
  border-color: #30343a;
}
.track-button-stack > :deep(.track-function-button.hardware-button.is-selected:not(:focus-visible)) { outline: none; }
.track-button-stack > :deep(.track-function-button.hardware-button:focus-visible) { outline-offset: -4px; }
.track-button-stack > :deep(.track-function-button[data-led-color="red"]) {
  --track-lens-core: #ffc1cf;
  --track-lens-glow: #e83754;
}
.track-button-stack > :deep(.track-function-button[data-led-color="green"]) {
  --track-lens-core: #aafde0;
  --track-lens-glow: #13c581;
}
.track-button-stack > :deep(.track-function-button .led-dot) {
  position: absolute; inset: 2px; width: auto; height: auto; margin: 0;
  border: 4px solid #a0aaba; border-radius: inherit;
  background: transparent; box-shadow: inset 0 0 1px #15161b; pointer-events: none;
}
.track-button-stack > :deep(.track-function-button[data-led-on="true"] .led-dot) {
  border: 5px solid var(--track-lens-core, #d0d8e4);
  box-shadow: 0 0 3px 1px color-mix(in srgb, var(--track-lens-glow, #9ca6b4) 65%, transparent),
    0 0 8px color-mix(in srgb, var(--track-lens-glow, #9ca6b4) 32%, transparent);
}
.track-button-stack > :deep(.track-function-button .button-label) {
  position: relative; z-index: 1; font-size: 15px; letter-spacing: .09em;
  color: #d6d9de;
}
.track-button-stack > :deep(.track-function-button[data-led-on="true"] .button-label) {
  color: var(--track-lens-core, #d0d8e4);
}
:deep(.slider-column .fader-groove::before) { display: none; }
</style>
