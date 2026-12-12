<template>
  <section class="center-main-panel" data-panel="center-main" aria-label="RC-505mkII center controls">
    <Teleport defer :disabled="!hasFeedbackHost" to="#rc505-panel-feedback" v-if="panelFeedback">
      <div class="panel-feedback" :title="panelFeedback" data-testid="panel-feedback" :role="panelError ? 'alert' : 'status'">
        {{ panelFeedback }}
      </div>
    </Teleport>
    <div class="transport-bank">
      <div class="center-control-stack">
        <HardwareButton
          shape="rect"
          size="sm"
          appearance="classic"
          color="white"
          label="MENU"
          :selected="menuRootSelected"
          :led-on="false"
          aria-label="Open menu"
          data-panel-control="menu"
          data-hardware-control="button"
          @press="openClassicRoot('menu')"
        />
        <HardwareButton
          shape="rect"
          size="sm"
          appearance="classic"
          color="white"
          label="LOOP"
          :selected="loopRootSelected"
          :led-on="false"
          aria-label="Open loop settings"
          data-testid="physical-loop-button"
          data-panel-control="loop"
          data-hardware-control="button"
          @press="openClassicRoot('loop')"
        />
      </div>
      <div class="center-control-stack transport-buttons">
        <HardwareButton
          shape="rect"
          size="md"
          appearance="classic"
          :color="allTransportActive ? 'green' : 'neutral'"
          :active="allTransportActive"
          led-color="green"
          :led-on="allTransportActive"
          :data-preview-light="preview && allTransportActive"
          :label="'ALL\nSTART/STOP'"
          :aria-label="allTransportActive ? 'Stop all tracks' : 'Start all tracks'"
          class="transport-key"
          data-panel-control="all-transport"
          :disabled="(!preview && !audioReady) || memory.state.busy"
          :busy="transportPending"
          :disabled-reason="transportDisabledReason"
          data-hardware-control="button"
          @press="toggleAllTransport"
        />
        <HardwareButton
          shape="rect"
          size="sm"
          appearance="classic"
          color="neutral"
          :label="historyButtonLabel"
          :aria-label="historyButtonAriaLabel"
          :selected="undoLayerActive"
          led-color="white"
          :led-on="undoLayerActive"
          :data-preview-light="preview && undoLayerActive"
          :disabled="!preview && historyButtonDisabled"
          :busy="transportPending"
          :disabled-reason="historyButtonDisabledReason"
          class="transport-key"
          data-panel-control="undo-redo"
          data-hardware-control="button"
          @press="toggleUndoLayer"
        />
      </div>
    </div>

    <div class="display-cluster">
      <div class="screen-shell" aria-label="RC-505 status display" :class="{ 'boot-overlay': showBootLcd }">
        <div class="lcd-display" :class="{ 'lcd-editor-active': isClassicEditor, 'lcd-parameter-active': isClassicEditor, 'lcd-root-active': classicRoot !== null, 'lcd-mixer-active': classicView.kind === 'mixer', 'lcd-fx-play-active': isFxPlayScreen || isPlayOverview || tempoScreen }" :data-classic-screen="classicScreenId" :data-page-counter="pageCounter" data-testid="rc505-lcd-screen" @keydown.esc.stop.prevent="exitPage" @focusin="syncLcdConfirmationFocus">
          <ClassicLcdPixels :scene="lcdScene" :style="{ filter: lcdContrastFilter }" />
          <div v-if="lcdDetail" ref="lcdDetailElement" class="lcd-detail" tabindex="-1" data-testid="lcd-details-view" @keydown="navigateLcdDetail" @wheel.prevent="turnLcdDetailPage($event.deltaY)"><strong>{{ lcdDetail.label }}</strong><span>{{ lcdDetail.text }}</span><small>EXIT · BACK</small></div>
          <div v-if="!lcdDetail && tempoScreen" class="tempo-overlay" data-testid="tempo-screen">
            <div class="tempo-display"><span>TEMPO</span><strong>{{ bpm.toFixed(1).slice(0, -3) }}<u>{{ bpm.toFixed(1).slice(-3, -2) }}</u>{{ bpm.toFixed(1).slice(-2) }}</strong></div>
          </div>
          <div v-if="!lcdDetail && isPlayOverview" class="play-overview" :data-play-screen="playScreenId">
            <div class="play-tempo" :aria-label="'Tempo ' + bpm.toFixed(1)"><ClassicLcdEditorGlyph kind="tempo-note" />={{ bpm.toFixed(1) }}</div>
            <template v-if="playScreenId === 'memory-number'"><div class="play-memory-large">{{ playMemoryNumber }}</div><div class="play-memory-name" :title="playMemoryName">{{ playMemoryName || '—' }}</div></template>
            <template v-else><div class="play-memory-header"><b>{{ playMemoryNumber }}</b> {{ memory.state.name || '—' }}</div>
              <div v-if="playScreenId === 'track-status' || playScreenId === 'loop-tracks'" class="play-track-icons">
                <div v-for="track in playTracks" :key="track.id" class="play-track" :data-track="track.id" :title="track.description">
                  <ClassicLcdTrackGlyph :state="track.state" :current="track.id === currentTrackId" :progress="track.progress" :progress-unavailable="track.progressUnavailable" />
                </div>
              </div>
              <div v-else-if="playScreenId === 'loop-status'" class="play-loop-status">
                <span>TRK</span><strong>{{ currentTrackId }}</strong>: {{ trackStateLabel(currentTrackId) === 'STOPPED' ? 'STOP' : trackStateLabel(currentTrackId) }}
              </div>
              <div v-else class="play-meters">
                <div v-for="meter in playMeters" :key="meter.id" class="play-meter" :data-track="meter.id"
                  :data-available="meter.segments !== null" :title="meter.description">
                  <svg class="play-meter-scale" viewBox="0 0 24 32" preserveAspectRatio="none" aria-hidden="true" focusable="false">
                    <path d="M0 29.5h24v1.8H0z" fill="currentColor" />
                    <template v-if="meter.segments !== null">
                      <rect v-for="segment in meter.segments" :key="segment" data-meter-segment x="0" :y="29.5 - segment * 3.6"
                        width="24" height="2.8" fill="currentColor" />
                    </template>
                  </svg>
                </div>
              </div>
            </template><div class="play-knob-labels"><span>MEMORY</span><span></span><span></span><span>MFX <br>REVERB</span></div>
          </div>
          <div v-else-if="!lcdDetail && isFxPlayScreen" class="fx-play-display" :data-classic-fx-display="fxPlayLocation" :aria-label="`${pageTitle} status`">
            <div class="fx-play-tempo" data-fx-tempo :aria-label="'Tempo ' + fxPlayTempo"><ClassicLcdEditorGlyph kind="tempo-note" />={{ fxPlayTempo }}</div>
            <div class="fx-play-memory"><span data-fx-memory-number>{{ fxPlayMemoryNumber }}</span> <span data-fx-memory-name :title="playMemoryName">{{ playMemoryName || '--' }}</span></div>
            <div class="fx-play-heading">{{ pageTitle }}</div>
            <div class="fx-play-slots" aria-label="FX A through D">
              <div v-for="slot in fxPlaySlots" :key="slot.slot" class="fx-play-slot" :class="{ 'is-on': slot.active === 'ON', 'is-unconfirmed': slot.active === 'UNKNOWN' }"
                :data-fx-slot="slot.slot" :data-confirmed="slot.confirmed" :data-active="slot.active" :data-state="slot.state"
                :aria-label="`${slot.slot}: ${slot.type}, ${slot.active === 'UNKNOWN' ? slot.state : slot.active}${slot.reason ? `. ${slot.reason}` : ''}`"
                :title="`${slot.slot}: ${slot.type} · ${slot.state}${slot.reason ? ` · ${slot.reason}` : ''}${slot.labelSource === 'engineering' && slot.confirmed ? ' · Engineering display label' : ''}`">
                <span class="fx-play-type">{{ slot.displayType }}</span>
              </div>
            </div>
            <div class="fx-play-knob-labels"><span v-for="(control, index) in screenControls" :key="control.key" :data-fx-knob-label="index + 1">{{ control.disabled ? '' : control.label }}</span></div>
          </div>
          <div v-if="!lcdDetail && !isFxPlayScreen && !isPlayOverview && !tempoScreen" class="lcd-row top" :class="{ 'lcd-color-header': isLoopStatusColorsPage, 'lcd-hardware-header': hardwarePageArrows }">
            <span>{{ lcdContextLabel }}</span>{{ ' ' }}
            <span v-if="hardwarePageArrows" class="lcd-page-arrows" :aria-label="`Page ${pageCounter}`">
              <ClassicLcdEditorGlyph v-if="hardwarePageArrows.previous" kind="previous-page" />
              <ClassicLcdEditorGlyph v-if="hardwarePageArrows.next" kind="next-page" />
            </span>
            <span v-else>{{ isLoopStatusColorsPage ? pageCounter : `${pageLabel} ${pageCounter}` }}</span>
          </div>
          <div v-if="!lcdDetail && !isClassicEditor && !isFxPlayScreen && !isPlayOverview && !tempoScreen && classicRoot === null && classicView.kind !== 'mixer'" class="lcd-name">{{ pageTitle }}</div>
          <div v-if="!lcdDetail && !isClassicEditor && !isFxPlayScreen && !isPlayOverview && !tempoScreen" class="lcd-data-rows" :class="{ 'lcd-category-columns': classicRoot !== null, 'lcd-mixer-columns': classicView.kind === 'mixer', 'lcd-write-columns': classicView.kind === 'memory-write' && classicView.operation === 'choose' }"
            :data-classic-root="classicRoot ?? undefined" :data-classic-mixer="classicView.kind === 'mixer' ? RC505_MIXER_PAGES[classicView.pageIndex]?.id : undefined" :aria-label="`${pageTitle} display data`">
            <div v-for="(row, index) in lcdDataRows" :key="row.key" class="lcd-data-row" :class="{ 'is-disabled': row.disabled, 'is-selected': row.selected }" :title="row.reason"
              :data-root-item="classicRoot ? row.key : undefined" :data-root-encoder="classicRoot ? index + 1 : undefined"
              :data-mixer-channel="classicView.kind === 'mixer' ? row.label : undefined" :data-meter-peak="row.meter" :data-meter-hold="row.heldPeak" :data-input-muted="row.muted" :data-mixer-encoder="classicView.kind === 'mixer' ? index + 1 : undefined"
              :aria-label="`${row.label}${row.reason ? `. ${row.reason}` : ''}`">
              <template v-if="classicView.kind === 'mixer'">
                <span class="lcd-mixer-gain" :title="row.value">{{ row.gain === undefined ? '' : Math.round(row.gain) }}</span>
                <ClassicLcdMixerGlyph :gain="row.gain" :meter="row.meter" />
                <span class="lcd-mixer-label">{{ row.label }}<template v-if="classicView.pageIndex !== 1 && classicView.pageIndex !== 2"><br>{{ classicView.pageIndex === 0 ? 'IN' : 'OUT' }}</template></span>
              </template>
              <template v-else-if="classicRoot !== null">
                <small v-if="classicRoot === 'loop' && row.key === 'track'" class="lcd-loop-target">TRK{{ currentTrackId }}</small>
                <ClassicLcdMenuIcon v-if="classicRoot === 'menu'" :icon="row.key" />
                <ClassicLcdLoopIcon v-else :icon="row.key" />
                <span class="lcd-root-label">{{ loopFxGroup && index < 2 ? row.label.split(' ')[0] : row.label }}</span>
              </template>
              <template v-else>
                <span>{{ row.label }}</span><span>{{ row.value }}</span>
              </template>
            </div>
            <span v-if="loopFxGroup" class="lcd-loop-fx-caption" aria-hidden="true">FX</span>
          </div>
          <div v-if="isTrackInputPage && !lcdDetail && !tempoScreen" class="lcd-input-routing" role="group" aria-label="Track input routing"
            :style="{ gridTemplateColumns: 'repeat(' + screenFields.length + ', minmax(0, 1fr))' }">
            <div v-for="(field, index) in screenFields" :key="field.key" :data-field-key="field.key" :aria-disabled="field.disabled"
              :data-selected="index === selectedInputIndex" :title="field.reason">
              <span>{{ field.shortValue }}</span>
              <b>{{ field.label }}</b>
            </div>
          </div>
          <div v-if="isPlayTrackGroups && !lcdDetail && !tempoScreen" class="sr-only" aria-label="ALL track settings">
            <div v-for="(group, index) in playTrackGroups" :key="group.label"
              :data-play-track-group="index" :data-selected-track="group.selected + 1">
              {{ group.label }}: track {{ group.selected + 1 }}.
              {{ group.values[group.selected] == null ? group.reason : group.values[group.selected] ? 'ON' : 'OFF' }}
            </div>
          </div>
          <LcdFieldGrid v-if="isClassicEditor && !isTrackInputPage && !isPlayTrackGroups" v-show="!lcdDetail && !tempoScreen" layout="parameter-dials" :fields="screenFields" :selected-index="screenEditor.selectedFieldIndex.value"
            @select="screenEditor.selectField" @update="setScreenField" @activate="activateScreenField" @details="openLcdDetails" :preview="preview" />
          <div id="rc505-lcd-confirmations" class="lcd-confirmations"></div>
        </div>
        <Rc505BootLcd v-if="showBootLcd && lcdFrame != null" :frame="lcdFrame" />
        <Rc505BootLcd v-if="bootFrame === SHUTDOWN_FRAME" :frame="SHUTDOWN_FRAME" />
      </div>

      <div class="soft-control-row" aria-label="Screen controls">
        <div v-for="(control, index) in screenControls" :key="index" class="soft-field" :title="control.reason">
          <HardwareKnob
            :model-value="control.value"
            interaction-mode="relative"
            endless-visual
            :preview-only="preview && !control.previewEditable"
            pushable
            :interaction-context-key="`${classicScreenId}:${'pageIndex' in classicView ? classicView.pageIndex : 0}:${control.key}:${(control.key === 'track' && loopRootSelected) || control.key === 'play-current-track' ? 0 : currentTrackId}:${focusState.activeInputFxSlot}:${focusState.activeTrackFxSlot}:${uiStatus.mode}:${preview}:${engine.getMixerControlIdentity()}:${fxEncoderContext(control.key)}`"
            appearance="classic"
            :label="control.label"
            :color="control.color"
            :size="52"
            :min="control.min"
            :max="control.max"
            :step="control.step"
            :disabled="!preview && control.disabled"
            :disabled-reason="control.reason"
            :aria-label="`${control.label} screen control`"
            data-hardware-control="knob"
            :data-panel-control="`screen-encoder-${index + 1}`"
            @rotate="(delta, detail) => rotateScreenControl(index, delta, false, detail?.source)"
            @press="pressScreenControl(index)"
            @press-rotate="(delta, detail) => rotateScreenControl(index, delta, true, detail?.source)"
            @release="finishScreenRotation(index)"
            @cancel="cancelScreenRotation(index)"
          />
        </div>
      </div>

      <div class="page-navigation">
        <span class="write-caption" title="Hold EXIT and ENTER together">
          <svg preserveAspectRatio="none" viewBox="0 0 56 18" aria-hidden="true"><path d="M1 17Q7 12 9 2H47Q49 12 55 17Z" /></svg>
          WRITE
        </span>
        <HardwareButton
          class="panel-round-key"
          shape="rect"
          size="sm"
          appearance="classic"
          color="white"
          label="EXIT"
          :led-on="false"
          aria-label="Exit current page"
          data-panel-control="exit"
          data-hardware-control="button"
          allow-secondary-pointer
          @press="pressNavigation('EXIT')"
          @release="releaseNavigation('EXIT')"
          @cancel="cancelNavigation('EXIT')"
        />
        <HardwareButton
          class="panel-round-key"
          shape="rect"
          size="sm"
          appearance="classic"
          color="blue"
          label="ENTER"
          :aria-label="confirmationOpen ? 'Confirm the displayed action' : 'Enter selected page'"
          :led-on="false"
          :data-panel-control="confirmationOpen ? 'confirm' : 'enter'"
          data-hardware-control="button"
          allow-secondary-pointer
          @press="pressNavigation('ENTER')"
          @release="releaseNavigation('ENTER')"
          @cancel="cancelNavigation('ENTER')"
        />
        <HardwareButton
          class="panel-round-key"
          shape="rect"
          size="sm"
          appearance="classic"
          color="white"
          label="◀"
          title="Previous display page (K)"
          :led-on="false"
          aria-label="Previous display page"
          data-panel-control="page-prev"
          data-hardware-control="button"
          @press="changeScreenPage(-1)"
        />
        <HardwareButton
          class="panel-round-key"
          shape="rect"
          size="sm"
          appearance="classic"
          color="white"
          label="▶"
          title="Next display page (J)"
          :led-on="false"
          aria-label="Next display page"
          data-panel-control="page-next"
          data-hardware-control="button"
          @press="changeScreenPage(1)"
        />
      </div>
    </div>

    <div class="master-rhythm-bank">
      <div class="output-control">
        <div class="engraved-label output-caption"><span>OUTPUT</span><span>LEVEL</span></div>
        <HardwareKnob
          :model-value="displayedOutputLevel"
          :interaction-context-key="engine.getMixerControlIdentity()"
          :confirmed-only="uiStatus.mode === 'native'"
          :confirmed-revision="outputSyncRevision"
          appearance="classic"
          color="red"
          :size="55"
          :max="200"
          :disabled="!preview && (outputDisabled || memory.state.busy)"
          :preview-only="preview"
          :disabled-reason="outputDisabledReason"
          aria-label="Master output level"
          data-hardware-control="knob"
          data-panel-control="output-level"
          @update:model-value="setOutputLevel"
        />
      </div>

      <div class="rhythm-control-bank">
        <div class="engraved-label">RHYTHM</div>
        <HardwareButton
          shape="rect"
          size="sm"
          appearance="classic"
          color="white"
          class="panel-round-key"
          label="EDIT"
          aria-label="Edit rhythm settings"
          :active="device.state.page === 'rhythm'"
          :selected="isRhythmEditorSelected"
          :led-on="false"
          data-testid="rhythm-edit-button"
          data-panel-control="rhythm-edit"
          data-hardware-control="button"
          @press="dispatchClassic({ type: 'RHYTHM_EDIT' })"
        />
        <HardwareButton
          shape="rect"
          size="sm"
          appearance="classic"
          color="green"
          :active="!panelLocked && rhythmState === 'playing'"
          led-color="green"
          :led-on="rhythmLedOn"
          :data-preview-light="rhythmLedOn"
          :data-rhythm-state="rhythmState"
          :disabled="!preview && rhythmControlDisabled"
          :busy="transportPending && !rhythmDisabled"
          :disabled-reason="rhythmControlDisabledReason"
          :label="'START/\nSTOP'"
          aria-label="Toggle rhythm playback"
          class="transport-key"
          data-panel-control="rhythm-start"
          data-hardware-control="button"
          @press="pressRhythmStart"
        />
        <HardwareButton
          shape="rect"
          size="sm"
          appearance="classic"
          color="blue"
          :active="tapActive"
          :led-color="panelLocked ? 'off' : tapLedColor"
          :led-on="tapActive"
          :data-preview-light="tapActive"
          :label="'TAP\nTEMPO'"
          aria-label="Tap tempo"
          class="transport-key"
          data-panel-control="tap-tempo"
          data-hardware-control="button"
          @press="beginTap"
          @release="endTap"
          @cancel="cancelTap"
        />
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { useRhythmAutomation } from '../../composables/rc505RhythmPolicy';
import { computed, inject, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { BOOT_READY_FRAME, SHUTDOWN_FRAME, useWiringLocked, wiringBootFrameKey } from './wiringBoot';
import Rc505BootLcd from './Rc505BootLcd.vue';
import ClassicLcdEditorGlyph from './ClassicLcdEditorGlyph.vue';
import ClassicLcdLoopIcon from './ClassicLcdLoopIcon.vue';
import ClassicLcdMenuIcon from './ClassicLcdMenuIcon.vue';
import ClassicLcdMixerGlyph from './ClassicLcdMixerGlyph.vue';
import ClassicLcdTrackGlyph from './ClassicLcdTrackGlyph.vue';
import { latestMixerWrites } from '../../composables/latestMixerWrites';
import { NativeRhythmEngine } from '../../audio/NativeRhythmEngine';
import { rc505LcdFieldText, rc505EditorDisplay } from '../../ui/rc505/Rc505LcdFieldText';
import { hasRc505LcdFieldDetails, lcdDetailPageCount, type Rc505LcdScene } from '../../ui/rc505/Rc505LcdScene';
import ClassicLcdPixels from './ClassicLcdPixels.vue';
import { AudioEngine } from '../../audio/AudioEngine';
import { NATIVE_CATALOG_FX_LABELS } from '../../audio/nativeFxCatalog';
import { DRUM_KIT_CATALOG, RHYTHM_PATTERN_CATALOG } from '../../audio/rhythm';
import { Transport } from '../../core/Transport';
import { TrackState } from '../../core/types';
import { usePanelFocus } from '../../composables/usePanelFocus';
import { useDevicePanel } from '../../composables/useDevicePanel';
import { useDeviceScreenEditor, type DeviceScreenField } from '../../composables/useDeviceScreenEditor';
import { deskMixerPeak, readDeskMixer, updateDeskMixer, readOutput, setOutput } from '../../composables/useRc505Preferences';
import { isDeskMixerChannel, outputIds } from '../../ui/rc505/Rc505Preferences';
import { useFxPanelState } from '../../composables/useFxPanelState';
import { useRc505Controls } from '../../composables/useRc505Controls';
import { useClassicPanelLoopIndicator, useClassicPanelLoopStatusColors, useClassicPanelPreview } from '../../composables/useClassicPanelPreview';
import { useClassicRhythmPreview } from '../../composables/useClassicRhythmPreview';
import { useTrackFxTargetState } from '../../composables/useTrackFxTargetState';
import { advanceRc505EncoderField } from '../../ui/rc505/Rc505EncoderFields';
import { resolveNativeFxReadback } from '../../ui/rc505/Rc505FxReadback';
import { browserFxPlaySlot, fxPlayTypeName, nativeFxPlaySlot, previewFxPlaySlot, unavailableFxPlaySlot } from '../../ui/rc505/Rc505FxPlayDisplay';
import { MixerPeakHold } from '../../audio/MixerSignal';
import { formatRc505TrackMeter } from '../../ui/rc505/Rc505TrackMeter';
import { assertTrackFxApplyConfirmed } from '../../audio/TrackFxApplyStatus';
import { rc505Setup, lcdContrastFilter, clampMemoryRecall } from '../../composables/useRc505Setup';
import { useRc505Memory } from '../../composables/useRc505Memory';
import { Rc505NavigationChord, type Rc505NavigationKey } from '../../ui/rc505/Rc505NavigationChord';
import { rhythmUiState, useRhythmUiControls } from '../../composables/rhythmUiState';
import { getRc505RootPage, getRc505RootPageCount, getRc505RootPageStart } from '../../ui/rc505/Rc505DisplayStateMachine';
import { RC505_MEMORY_MIN, RC505_MEMORY_MAX, RC505_MIXER_PAGES, RC505_PLAY_SCREENS, type Rc505DisplayAction, type Rc505DisplayRoot, type Rc505DisplayRootItem, type Rc505DisplayState, type Rc505DisplayView, type Rc505PlayScreenId } from '../../ui/rc505/rc505DisplayTypes';
import HardwareButton from '../ui/HardwareButton.vue';
import HardwareKnob from '../ui/HardwareKnob.vue';
import LcdFieldGrid from './LcdFieldGrid.vue';

const hasFeedbackHost = inject('rc505-panel-feedback', false);
const props = defineProps<{
  preview: boolean;
  inputFxValue: number;
  trackFxValue: number;
  inputFxDisabled: boolean;
  inputFxReason: string;
  trackFxDisabled: boolean;
  trackFxReason: string;
  setInputParameter?: (group: string, key: string, value: number) => void;
  setTrackParameter?: (group: string, key: string, value: number) => void;
}>();
const emit = defineEmits<{
  'update:inputFxValue': [value: number];
  'update:trackFxValue': [value: number];
}>();

const engine = AudioEngine.getInstance();
const transport = Transport.getInstance();
const { state: focusState, setCurrentTrack } = usePanelFocus();
const device = useDevicePanel();
const classicState = device.classicState;
const bootFrame = inject(wiringBootFrameKey, null);
const panelLocked = useWiringLocked();
// Lock input immediately, but keep the current editor or boot logo under the fade.
const lcdFrame = computed<number | undefined>(previous =>
  bootFrame?.value === SHUTDOWN_FRAME ? previous : bootFrame?.value);
const showBootLcd = computed(() => lcdFrame.value != null && lcdFrame.value < BOOT_READY_FRAME);
const controls = useRc505Controls();
const panelPreview = useClassicPanelPreview();
const memory = useRc505Memory();
const navigationChord = new Rc505NavigationChord();
const inputBank = useFxPanelState('input');
const trackBank = useTrackFxTargetState({ sharedOnly: true });
function fxEncoderContext(key: string): string {
  const view = classicState.value.view;
  if (key === 'type' || view.kind !== 'editor') return '';
  const location = view.target === 'input-fx' ? 'input' : view.target === 'track-fx' ? 'track' : null;
  if (!location) return '';
  const preview = props.preview ? panelPreview.fx[location] : null;
  const slot = preview ? preview.slot.value : location === 'input'
    ? inputBank.slots.value.find(item => item.id === inputBank.activeSlot.value) : trackBank.activeFx.value;
  if (!slot) return '';
  const named = 'namedParametersByType' in slot ? slot.namedParametersByType?.[slot.type] : undefined;
  return [
    preview?.bank.value, preview?.selected.value, slot.type,
    key.endsWith('official_variant') ? '' : named?.official_variant,
    key.endsWith('official_step_index') ? '' : named?.official_step_index,
  ].join(':');
}
const screenEditor = useDeviceScreenEditor({
  surface: 'classic',
  wiring: !!bootFrame,
  preview: () => props.preview,
  loopIndicator: useClassicPanelLoopIndicator(() => props.preview),
  loopStatusColors: useClassicPanelLoopStatusColors(() => props.preview),
  setInputMacro: (value) => emit('update:inputFxValue', value),
  setTrackMacro: (value) => emit('update:trackFxValue', value),
  setInputParameter: props.setInputParameter,
  setTrackParameter: props.setTrackParameter,
});
const confirmedBpm = ref(transport.bpm);
const previewBpm = ref<number | null>(null);
const dialBpm = ref<number | null>(null);
const bpm = computed(() => (props.preview ? previewBpm.value : dialBpm.value) ?? confirmedBpm.value);
const beatColor = ref<'off' | 'red' | 'green'>('off');
const recordAccent = ref(false);
const tapLedColor = computed(() => recordAccent.value ? 'red' : beatColor.value);
const tapActive = computed(() => !panelLocked.value && tapLedColor.value !== 'off');
const TEMPO_SCREEN_IDLE_MS = 5000;
const TAP_LED_PULSE_MS = 100;
const isPlaying = ref(false);
const allTransportActive = computed(() => !panelLocked.value && (props.preview ? panelPreview.isAnyTrackPlaying.value : (audioReady.value || transportPending.value) && isPlaying.value));
let locateTrackTimer: number | null = null;
const outputLevel = ref(engine.getOutputLevel());
function mixerTarget(channel: 'MAIN' | 'MASTER' | 'LOOP' | 'INPUT' | 'RHYTHM' | number, confirmed: number) {
  capabilityRevision.value;
  return latestMixerWrites.target(`${engine.getMixerControlIdentity()}:${channel}`, confirmed);
}
const displayedOutputLevel = computed(() => mixerTarget('MASTER', outputLevel.value));
const trackLevel = ref(engine.tracks[focusState.currentTrackId - 1]?.track.playLevel ?? 100);
const pageActionHint = ref('');
const capabilityRevision = ref(0);
const outputSyncRevision = ref(0);
const { isPlaying: isRhythmPlaying, volume: sharedRhythmVolume, disabled: rhythmDisabled, pending: rhythmPending, message: rhythmMessage, toggleRhythm, updateVolume, updateSelection } = useRhythmUiControls({ initializeOnMount: false });
const rhythmVolume = computed(() => mixerTarget('RHYTHM', sharedRhythmVolume.value));
const rhythmPreview = useClassicRhythmPreview({
  getBpm: () => bpm.value,
  getVolume: () => rhythmVolume.value,
  getTimeSignature: () => transport.timeSignature,
});
const { isPlaying: rhythmPreviewPlaying } = rhythmPreview;
const rhythmArmed = ref(false);
const rhythmState = computed(() => {
  if (props.preview ? rhythmPreviewPlaying.value : isRhythmPlaying.value) return 'playing';
  return !props.preview && rhythmArmed.value ? 'standby' : 'off';
});
const rhythmLedOn = computed(() => !panelLocked.value && (rhythmState.value === 'playing' || (rhythmState.value === 'standby' && tapActive.value)));
let tapFlashTimer: number | null = null;
let tapBeatTimer: number | null = null;
let recordAccentTimer: number | null = null;
let tempoScreenTimer: number | null = null;
let tapResetTimer: number | null = null;
let tapHoldTimer: number | null = null;
let tapSessionBpm: number | null = null;
let tapHeld = false;
let tapPressedAt = 0;
let tapIdentity = '';
let tapExpectedRevision = 0;
let tapHoldConsumed = false;
let unsubscribeStatus: (() => void) | null = null;
const tapTimes: number[] = [];

const tempoScreen = ref(false);
const playScreenId = computed(() => classicView.value.kind === 'play' ? RC505_PLAY_SCREENS[classicView.value.pageIndex]?.id : undefined);
const isPlayOverview = computed(() => classicView.value.kind === 'play' && classicView.value.pageIndex < 5);
const memoryTarget = ref<number | null>(null);
const playSlot = computed(() => memoryTarget.value ?? memory.state.number);
const playMemoryNumber = computed(() => playSlot.value === null ? '--' : String(playSlot.value).padStart(2, '0'));
const playMemoryName = computed(() => playSlot.value === memory.state.number ? memory.state.name : '…');
const playMemoryStatus = computed(() => {
  if (memory.state.busy) return 'PLEASE WAIT';
  if (memory.state.dirty) return 'EDITED · PARTIAL';
  return memory.state.number === null ? 'NEW · PARTIAL' : 'SAVED · PARTIAL';
});
const playTracks = computed(() => {
  capabilityRevision.value;
  if (playScreenId.value !== 'track-status' && playScreenId.value !== 'loop-tracks') return [];
  return [1, 2, 3, 4, 5].map(id => {
    const transport = trackStateLabel(id);
    const hasPhrase = trackHasPhrase(id);
    const playing = transport === 'PLAYING' || transport === 'OVERDUBBING';
    const active = playing || transport === 'RECORDING' || transport === 'REC_FINISHING';
    const state = active ? 'active' : hasPhrase === true ? 'stopped' : hasPhrase === false ? 'empty' : 'unknown';
    const showProgress = playScreenId.value === 'loop-tracks' && playing && hasPhrase === true;
    const progress = !showProgress ? null : props.preview
      ? panelPreview.readPosition(id, false)
      : engine.getTrackPlaybackProgress?.(id) ?? null;
    const progressUnavailable = showProgress && progress === null;
    const selected = id === currentTrackId.value ? ' · current track' : '';
    const progressText = progressUnavailable ? ' · progress unavailable' : progress === null ? '' : ` · ${Math.round(progress * 100)}%`;
    return { id, state, progress, progressUnavailable, description: `Track ${id}: ${transport} · ${phraseLabel(id)}${selected}${progressText}` } as const;
  });
});
const playPeakHold = new MixerPeakHold();
const playMeters = computed(() => {
  capabilityRevision.value;
  if (playScreenId.value !== 'loop-level') return [];
  return [1, 2, 3, 4, 5].map(id => {
    const meter = engine.getTrackMeter?.(id);
    const peak = meter?.available && Number.isFinite(meter.peak) && meter.peak >= 0 ? Math.min(1, meter.peak) : null;
    const stereo = (!props.preview ? engine.getMixerSignal?.('TRACK' + id)?.stereo : undefined)
      ?? (meter?.available ? meter.stereo : undefined);
    const identity = engine.getMixerControlIdentity?.() ?? '';
    const now = performance.now();
    const left = playPeakHold.read(identity, id + 'L', stereo?.[0], now);
    const right = playPeakHold.read(identity, id + 'R', stereo?.[1], now);
    const heldStereo = left !== undefined && right !== undefined ? [left, right] as const : undefined;
    return { id, heldStereo, segments: peak === null ? null : Math.ceil(peak * 8), stereo, description: formatRc505TrackMeter(meter) };
  });
});
const currentTrackId = computed(() => focusState.currentTrackId);
const historyButtonLabel = 'UNDO/\nREDO';
const historyButtonAriaLabel = 'Toggle Undo/Redo control layer';
const historyButtonDisabled = computed(() => !audioReady.value);
const historyButtonDisabledReason = computed(() => !audioReady.value ? transportDisabledReason.value : '');
const undoLayerActive = computed(() => !panelLocked.value && (props.preview ? panelPreview.undoLayerActive.value : controls.state.controlLayer === 'UNDO_REDO'));
const classicView = computed(() => classicState.value.view);
const classicRoot = computed(() => classicView.value.kind === 'menu-root' ? 'menu' : classicView.value.kind === 'loop-root' ? 'loop' : null);
const loopFxGroup = computed(() => classicView.value.kind === 'loop-root' && classicView.value.pageIndex === 1);
const isClassicEditor = computed(() => classicView.value.kind === 'editor' && screenEditor.active.value);
const outputPage = computed(() => {
  const view = classicView.value;
  return bootFrame && view.kind === 'editor' && view.category === 'output-track-route' ? view.pageIndex : null;
});
const isPlayTrackGroups = computed(() => {
  const view = classicView.value;
  return outputPage.value !== null || (view.kind === 'editor' && view.category === 'play' && view.pageIndex === 1);
});
const playGroupSelections = ref([0, 0]);
const selectedInputIndex = computed(() => Math.min(screenEditor.selectedFieldIndex.value, Math.max(0, screenFields.value.length - 1)));
const outputSelections = ref([0, 0, 0, 0]);
const previewParticipation = ref<boolean[][]>([Array(5).fill(true), Array(5).fill(true)]);
const playTrackGroups = computed(() => {
  if (outputPage.value !== null) {
    const start = outputPage.value * 2;
    return outputIds.slice(start, start + 2).map((label, index) => ({
      label, reason: '', selected: outputSelections.value[start + index] ?? 0,
      values: [1,2,3,4,5].map(n => readOutput(engine.getMode(), label).tracks.includes(n)),
    }));
  }
  return ['ALL START', 'ALL STOP'].map((label, index) => {
    const selected = playGroupSelections.value[index] ?? 0;
    const fields = screenFields.value.slice(index * 5, index * 5 + 5);
    return {
      label, selected, reason: fields[selected]?.reason ?? '',
      values: props.preview ? previewParticipation.value[index]! : fields.map(field => field.disabled ? null : field.value >= 50),
    };
  });
});
watch(() => props.preview, () => { previewParticipation.value = [Array(5).fill(true), Array(5).fill(true)]; });
const fxPlayLocation = computed(() => classicView.value.kind === 'play'
  ? classicScreenId.value === 'input-fx' ? 'input' : classicScreenId.value === 'track-fx' ? 'track' : null
  : null);
const isFxPlayScreen = computed(() => fxPlayLocation.value !== null);
const fxPlayMemoryNumber = playMemoryNumber;
const fxPlayTempo = computed(() => Number.isFinite(bpm.value) ? bpm.value.toFixed(1) : '--');
const fxPlaySlots = computed(() => {
  capabilityRevision.value;
  const location = fxPlayLocation.value;
  if (!location) return [];
  if (props.preview) return panelPreview.fx[location].slots.value.map(row => previewFxPlaySlot(
    row.id, row.type, row.active, row.namedParametersByType?.[row.type]?.official_variant,
  ));
  const supported = location === 'input' ? capabilities.value.supportsInputFx : capabilities.value.supportsTrackFx;
  const snapshot = engine.getBrowserSharedFxSnapshot(location);
  return ['A', 'B', 'C', 'D'].map((slot, index) => {
    if (engine.getMode() === 'native') {
      const status = engine.getNativeCatalogFxSlotStatus(location, index);
      const readback = nativeFxPlaySlot(slot, resolveNativeFxReadback(status, id => NATIVE_CATALOG_FX_LABELS[id] ?? id),
        status?.acknowledgedParameters?.official_variant);
      // Preserve an explicit restart/error/pending diagnosis even if the engine
      // is not ready. Only an ACK could otherwise falsely advertise audible ON.
      if (!readback.confirmed) return readback;
      if (supported && audioReady.value) return readback;
    } else if (supported && audioReady.value) return browserFxPlaySlot(slot, snapshot?.[index]);
    return unavailableFxPlaySlot(slot, 'UNAVAILABLE', !supported
      ? capabilities.value.fxReason || 'FX is unavailable on this audio runtime.' : uiStatus.value.message || 'Start audio to confirm FX state.');
  });
});
const fxPlayError = computed(() => runtimeStatusPriority.value || scopedControlError.value || memory.state.error || device.actionStatus.error
  || fxPlaySlots.value.find(slot => slot.state === 'ERROR')?.reason || '');
const isLoopStatusColorsPage = computed(() => {
  const view = classicView.value;
  return view.kind === 'editor' && view.target === 'menu' && view.category === 'setup' && view.pageIndex >= 2;
});
const lcdContextLabel = computed(() => {
  const view = classicView.value;
  if (view.kind === 'mixer') return 'MIXER';
  if (view.kind === 'loop-root') return 'LOOP';
  if (view.kind === 'menu-root') return 'MENU';
  if (view.kind !== 'editor') return 'BOSS RC-505mkII';
  if (view.target === 'track') return `TRACK ${currentTrackId.value}`;
  if (view.target === 'input-fx' || view.target === 'track-fx') {
    const location = view.target === 'input-fx' ? 'input' : 'track';
    const title = view.target === 'input-fx' ? 'INPUT FX' : 'TRACK FX';
    const bank = controls.state.fxConfirmedBank[location];
    const slot = props.preview ? panelPreview.fx[location].selected.value
      : location === 'input' ? focusState.activeInputFxSlot : focusState.activeTrackFxSlot;
    // Slot focus remains known even when no bank matches the host's four slots.
    return `${title}:FX ${bank ?? '?'}-${slot}`;
  }
  if (view.target === 'rhythm') return 'RHYTHM';
  if (isLoopStatusColorsPage.value) return screenEditor.pageTitle.value;
  const menuTitles: Record<string, string> = {
    'output-routing': 'OUTPUT:ROUTING', 'output-input-rhythm': 'INPUT/RHYTHM',
    'ctl-func-play': 'PANEL PLAY', 'ctl-func-undo': 'PANEL UNDO',
    'input-setup': 'INPUT:SETUP', 'input-eq': 'INPUT:EQ', 'input-dynamics': 'INPUT:DYNAMICS',
    'input-preference': 'INPUT:PREFERENCE', 'output-preference': 'OUTPUT:PREFERENCE',
    'output-track-route': 'ROUTING:TRACK', 'output-jacks': view.pageIndex ? 'ROUTING:RHYTHM' : 'ROUTING:INPUT',
    'ctl-func-pedals': 'CTL FUNC:CTL/EXP',
    'master-fx': 'MASTER FX',
  };
  if (view.target === 'menu' && menuTitles[view.category]) return menuTitles[view.category]!;
  if (view.category === 'factory-reset') return 'FACTORY RESET';
  if (view.category === 'ctl-func-preference') return 'CTL FUNC:PREFERENCE';
  return view.category.toUpperCase();
});
const menuRootSelected = computed(() => classicView.value.kind === 'menu-root');
const loopRootSelected = computed(() => classicView.value.kind === 'loop-root');
const isRhythmEditorSelected = computed(() => classicView.value.kind === 'editor' && classicView.value.target === 'rhythm');
const isTrackInputPage = computed(() => classicView.value.kind === 'editor' && classicView.value.target === 'track' && classicView.value.pageIndex === 4);
watch(isTrackInputPage, active => { if (active) screenEditor.selectField(0); });
const hardwarePageArrows = computed(() => {
  const view = classicView.value;
  const picturedEditor = view.kind === 'editor' && (
    view.target === 'rhythm' || view.target === 'track' || view.target === 'input-fx' || view.target === 'track-fx'
      || (view.target === 'memory' && ['rec', 'play'].includes(view.category))
      || (view.target === 'menu' && view.category === 'setup' && !isLoopStatusColorsPage.value)
      || (view.target === 'menu' && (view.category.startsWith('ctl-func-') || ['output-preference', 'output-track-route', 'output-jacks'].includes(view.category)))
  );
  const count = view.kind === 'mixer' ? RC505_MIXER_PAGES.length
    : view.kind === 'loop-root' ? getRc505RootPageCount('loop')
      : view.kind === 'menu-root' ? getRc505RootPageCount('menu')
        : picturedEditor && view.kind === 'editor' ? view.pageCount : 0;
  if (count < 2 || !('pageIndex' in view)) return null;
  return { previous: view.pageIndex > 0, next: view.pageIndex + 1 < count };
});
const confirmationOpen = ref(false);
const lcdConfirmButton = ref(0);
const lcdConfirmExport = ref(false);

function syncLcdConfirmationFocus(event: FocusEvent): void {
  const target = event.target;
  if (!(target instanceof HTMLButtonElement) || !target.closest('.confirmation-in-lcd')) return;
  const buttons = target.parentElement?.querySelectorAll('button') ?? [];
  lcdConfirmButton.value = Array.from(buttons).indexOf(target);
}
const focusReturnStack: Array<HTMLElement | null> = [];
watch(classicState, async (next, previous) => {
  pageActionHint.value = '';
  let returnFocus: HTMLElement | null = null;
  const depth = next.returnStack.length;
  const previousDepth = previous.returnStack.length;
  if (depth > previousDepth) {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    while (focusReturnStack.length < depth) focusReturnStack.push(opener);
  } else if (depth < previousDepth) {
    returnFocus = focusReturnStack[depth] ?? null;
    focusReturnStack.length = depth;
  } else if (next.returnStack.some((view, index) => view !== previous.returnStack[index])) {
    // The display stack can evict an old frame at its depth limit. Preserve
    // openers by frame identity rather than leaving shifted focus positions.
    const openers = new Map(previous.returnStack.map((view, index) => [view, focusReturnStack[index] ?? null] as const));
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const reconciled = next.returnStack.map((view) => openers.has(view) ? openers.get(view)! : opener);
    focusReturnStack.splice(0, focusReturnStack.length, ...reconciled);
  }
  const view = next.view;
  const previousView = previous.view;
  const changedSurface = view.kind !== previousView.kind
    || (view.kind === 'editor' && previousView.kind === 'editor' && view.target !== previousView.target);
  if (!changedSurface && !returnFocus) return;
  await nextTick();
  if (returnFocus?.isConnected) { returnFocus.focus({ preventScroll: true }); return; }
  if (view.kind === 'editor') {
    document.querySelector<HTMLElement>('[data-testid="rc505-lcd-screen"] select:not(:disabled), [data-testid="rc505-lcd-screen"] input:not(:disabled), [data-testid="rc505-lcd-screen"] button:not(:disabled)')?.focus({ preventScroll: true });
  } else if (view.kind === 'loop-root' || view.kind === 'menu-root' || view.kind === 'mixer') {
    document.querySelector<HTMLElement>('.center-main-panel [data-panel-control^="screen-encoder-"][aria-disabled="false"]')?.focus({ preventScroll: true });
  }
});
watch(() => [device.actionStatus.pending, device.actionStatus.error], ([pending, error]) => {
  if (!pending && !error && device.state.page === 'track') pageActionHint.value = '';
});
const classicScreenId = computed(() => {
  if (tempoScreen.value) return 'tempo';
  const view = classicView.value;
  if (view.kind === 'play') return RC505_PLAY_SCREENS[view.pageIndex]?.id ?? 'memory-number';
  if (view.kind === 'mixer') return `mixer-${RC505_MIXER_PAGES[view.pageIndex]?.id ?? 'inputs'}`;
  if (view.kind === 'loop-root') return 'loop-root';
  if (view.kind === 'menu-root') return 'menu-root';
  if (view.kind === 'editor') return `editor-${view.category}`;
  if (view.kind === 'memory-write') return `memory-${view.operation}`;
  return 'confirm';
});
const pageLabel = computed(() => {
  const view = classicView.value;
  if (view.kind === 'play') return 'PLAY';
  if (view.kind === 'mixer') return 'MIXER';
  if (view.kind === 'loop-root') return 'LOOP';
  if (view.kind === 'menu-root') return 'MENU';
  if (view.kind === 'editor') return 'EDIT';
  if (view.kind === 'memory-write') return 'MEMORY';
  return 'CONFIRM';
});
const pageCounter = computed(() => {
  const view = classicView.value;
  if (view.kind === 'play') return `${view.pageIndex + 1}/7`;
  if (view.kind === 'mixer') return `${view.pageIndex + 1}/${RC505_MIXER_PAGES.length}`;
  if (view.kind === 'loop-root' || view.kind === 'menu-root') {
    const count = getRc505RootPageCount(view.kind === 'loop-root' ? 'loop' : 'menu');
    return `${view.pageIndex + 1}/${count}`;
  }
  if (view.kind === 'editor') return `${screenEditor.pageIndex.value + 1}/${screenEditor.pageCount.value}`;
  return '';
});
const pageTitle = computed(() => {
  const view = classicView.value;
  if (view.kind === 'play') return RC505_PLAY_SCREENS[view.pageIndex]?.label ?? 'PLAY';
  if (view.kind === 'mixer') return RC505_MIXER_PAGES[view.pageIndex]?.label ?? 'MIXER';
  if (view.kind === 'loop-root') return 'LOOP SETTINGS';
  if (view.kind === 'menu-root') return 'MENU SETTINGS';
  if (view.kind === 'editor') return screenEditor.pageTitle.value;
  if (view.kind === 'memory-write') return view.operation === 'choose' ? 'WRITE / CLEAR' : `MEMORY ${view.operation.toUpperCase()}`;
  return 'CONFIRM ACTION';
});
const capabilities = computed(() => {
  capabilityRevision.value;
  return engine.getCapabilities();
});
const uiStatus = computed(() => {
  capabilityRevision.value;
  return engine.getUiStatus();
});
const audioReady = computed(() => uiStatus.value.ready);
const transportPending = computed(() => !props.preview && uiStatus.value.nativeTransportPending === true);
const transportDisabledReason = computed(() => audioReady.value ? '' : uiStatus.value.message || 'Start audio from the audio settings before using transport.');
const outputDisabled = computed(() => capabilities.value.supportsOutputLevel === false);
const outputDisabledReason = computed(() => outputDisabled.value
  ? capabilities.value.outputLevelReason || 'Master output level is unavailable on this audio runtime.'
  : '');
const rhythmReason = computed(() => capabilities.value.rhythmReason || 'Rhythm playback is unavailable on this audio runtime.');
const rhythmControlDisabled = computed(() => !audioReady.value || rhythmDisabled.value || rhythmPending.value);
const rhythmAutomation = useRhythmAutomation({
  engine, id: () => engine.getMode() + ':' + (memory.state.number ?? 0),
  available: () => !props.preview && audioReady.value && !rhythmDisabled.value && !memory.state.busy,
  armed: rhythmArmed, pending: () => rhythmPending.value, toggle: toggleRhythm, select: updateSelection,
});
const rhythmControlDisabledReason = computed(() => rhythmPending.value
  ? 'A rhythm command is pending.'
  : !audioReady.value
    ? transportDisabledReason.value
    : rhythmReason.value);
function conciseStatus(message: string): string {
  const oneLine = message.split(/\r?\n/, 1)[0]?.trim() ?? '';
  return oneLine.length > 48 ? `${oneLine.slice(0, 45)}…` : oneLine;
}

const scopedControlError = computed(() => {
  const view = classicView.value;
  return controls.errorFor(view.kind === 'play' ? 'play'
    : view.kind === 'editor' && (view.target === 'input-fx' || view.target === 'track-fx') ? view.target : 'other');
});
// Runtime failures and a running engine's unresolved state take precedence
// over stale page notices or earlier per-control success/error messages.
// An unstarted engine without an error still permits offline editor feedback.
const runtimeStatusPriority = computed(() => (props.preview ? rhythmPreview.error.value : '') || uiStatus.value.lastError ||
  (!uiStatus.value.ready && uiStatus.value.engineRunning ? uiStatus.value.message || 'AUDIO NOT READY' : ''));
const statusDetail = computed(() => runtimeStatusPriority.value ||
  (scopedControlError.value ? controls.state.errorDetail || scopedControlError.value : '') || classicState.value.notice || (isClassicEditor.value ? screenEditor.status.value : '')
  || memory.state.error || (memory.state.busy ? 'MEMORY TRANSACTION PENDING' : '')
  || device.actionStatus.error || device.actionStatus.pending || pageActionHint.value
  || (controls.state.locateTrack === null ? '' : `CURRENT TRACK ${controls.state.locateTrack}`) || (undoLayerActive.value ? 'UNDO/REDO CONTROLS ACTIVE' : '')
  || (rhythmPending.value ? 'RHYTHM COMMAND PENDING' : !audioReady.value ? uiStatus.value.message || 'AUDIO NOT READY'
    : rhythmMessage.value || (isPlaying.value ? 'TRANSPORT RUNNING' : 'READY')));
const playStatus = computed(() => Boolean(controls.state.locateTrack || runtimeStatusPriority.value || scopedControlError.value || classicState.value.notice || memory.state.error || memory.state.busy || device.actionStatus.error || device.actionStatus.pending || pageActionHint.value));
const statusHint = computed(() => {
  const message = runtimeStatusPriority.value || scopedControlError.value || statusDetail.value;
  if (!uiStatus.value.lastError && !scopedControlError.value && /browser audio not initialized/i.test(message)) return 'AUDIO OFF';
  return conciseStatus(message);
});
// Feedback belongs outside the 128x64 instrument display.
const showLcdStatus = computed(() => Boolean(runtimeStatusPriority.value || scopedControlError.value)
  || !/^(?:AUDIO OFF(?: · PREVIEW)?|AUDIO NOT READY|READY|NATIVE READY|NATIVE AUDIO READY|TRANSPORT RUNNING)$/i.test(statusHint.value));
const panelError = computed(() => (isFxPlayScreen.value && fxPlayError.value)
  || runtimeStatusPriority.value || scopedControlError.value || memory.state.error || device.actionStatus.error);
const panelFeedback = computed(() => panelError.value || ((isPlayOverview.value ? playStatus.value : showLcdStatus.value)
  ? statusDetail.value : ''));


type ScreenField = {
  key: string;
  label: string;
  encoderValue?: number;
  shortLabel?: string;
  shortValue?: string;
  fullText?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  color: 'red' | 'green' | 'blue' | 'yellow' | 'white';
  disabled: boolean;
  reason: string;
  setValue: (value: number) => void;
  format?: (value: number) => string;
  kind?: DeviceScreenField['kind'];
  previewEditable?: boolean;
  options?: DeviceScreenField['options'];
  activate?: DeviceScreenField['activate'];
};

type LcdDataRow = { key: string; label: string; value: string; disabled?: boolean; selected?: boolean; reason?: string; gain?: number; meter?: number; stereo?: readonly [number, number]; heldPeak?: number; muted?: boolean };
type ScreenControl = {
  key: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  color: ScreenField['color'];
  disabled: boolean;
  reason: string;
  display: string;
  canRotate: boolean;
  previewEditable?: boolean;
  onRotate?: (delta: number, accelerated: boolean) => void;
  onPress?: () => void;
};

const activeInputFx = computed(() => inputBank.slots.value.find((slot) => slot.id === inputBank.activeSlot.value) ?? inputBank.slots.value[0]!);
const activeTrackFx = computed(() => trackBank.activeFx.value!);
const screenFields = computed<ScreenField[]>(() => {
  capabilityRevision.value;
  if (isClassicEditor.value) return screenEditor.fields.value.map((field) => ({
    min: 0, max: 100, step: 1, color: 'blue' as const,
    ...field,
    // Project the current gesture onto both LCD renderers and the encoder.
    // The editor keeps the confirmed value for persistence and rollback.
    value: field.encoderValue ?? field.value,
    disabled: field.disabled || memory.state.busy,
    reason: memory.state.busy ? 'Memory transaction is pending.' : field.disabled ? field.reason ?? '' : '', setValue: field.setValue ?? (() => undefined),
  }));
  const field = (key: string, label: string, value: number, setValue: (value: number) => void, options: Partial<ScreenField> = {}): ScreenField => ({
    key, label, value, setValue,
    min: options.min ?? 0,
    max: options.max ?? 100,
    step: options.step ?? 1,
    color: options.color ?? 'blue',
    disabled: options.disabled ?? false,
    reason: options.reason ?? '',
    ...(options.format ? { format: options.format } : {}),
  });
  const bpmField = () => field('bpm', 'BPM', bpm.value, setBpm, { min: 40, max: 300, step: 1, color: 'red' });
  const rhythmVolumeField = () => field('rhythm-volume', 'RHYTHM VOL', rhythmVolume.value, setRhythmVolume, {
    color: 'green', disabled: rhythmDisabled.value, reason: rhythmReason.value,
  });
  const inputFxValueField = () => field('input-fx-value', 'INPUT FX', props.inputFxValue, (value) => emit('update:inputFxValue', value), {
    color: 'blue', disabled: props.inputFxDisabled, reason: props.inputFxReason,
  });
  const trackFxValueField = () => field('track-fx-value', 'TRACK FX', props.trackFxValue, (value) => emit('update:trackFxValue', value), {
    color: 'red', disabled: props.trackFxDisabled, reason: props.trackFxReason,
  });
  const levelReason = engine.getTrackCapabilities(currentTrackId.value).levelReason || 'Track level is unavailable on this audio runtime.';
  const levelField = () => field('track-level', `TR ${currentTrackId.value} LEVEL`, mixerTarget(currentTrackId.value, trackLevel.value), setTrackLevel, {
    color: 'green', max: 200, disabled: memory.state.busy || !engine.getTrackCapabilities(currentTrackId.value).supportsTrackLevel,
    reason: engine.getTrackCapabilities(currentTrackId.value).supportsTrackLevel ? '' : levelReason,
  });
  const route = engine.getTrackFxApply?.(currentTrackId.value)[0];
  const fxApplyField = () => field('track-fx-apply', 'FX APPLY', route?.applied ? 100 : 0, (value) => { void setTrackFxApply(value); }, {
    color: 'red', step: 100, disabled: !route?.available || route.pending || route.controlFaulted,
    reason: route?.pending ? 'Waiting for both FX routes.' : route?.error || 'Start audio to switch both FX routes.',
    format: (value) => value >= 50 ? 'ON' : 'OFF',
  });
  const outputField = () => field('master-out', 'MASTER OUT', displayedOutputLevel.value, setOutputLevel, {
    color: 'red', max: 200, disabled: outputDisabled.value, reason: outputDisabledReason.value,
    format: outputDisabled.value ? () => '—' : (value) => `${Math.round(value)}%`,
  });
  const fxFields = (location: 'input' | 'track') => {
    const bank = location === 'input' ? inputBank : trackBank;
    const slot = location === 'input' ? activeInputFx.value : activeTrackFx.value;
    const disabled = bank.fxDisabled.value;
    const reason = bank.fxUnavailableReason.value || `${location === 'input' ? 'Input' : 'Track'} FX is unavailable on this audio runtime.`;
    const emptySlot = !slot.type || slot.type === 'NONE';
    const valueDisabled = disabled || emptySlot;
    const valueReason = disabled ? reason : emptySlot ? 'Select an effect first to edit its value.' : '';
    const currentOption = bank.fxOptions.value.indexOf(slot.type);
    return [
      field(`${location}-fx-value`, 'FX VALUE', slot.value, (value) => {
        if (location === 'track') emit('update:trackFxValue', value);
        else activeInputFx.value.value = value;
      }, { color: location === 'input' ? 'blue' : 'red', disabled: valueDisabled, reason: valueReason }),
      field(`${location}-fx-slot`, 'FX SLOT', ['A', 'B', 'C', 'D'].indexOf(bank.activeSlot.value) + 1, (value) => bank.selectSlot((['A', 'B', 'C', 'D'][Math.max(0, Math.min(3, Math.round(value) - 1))] ?? 'A') as 'A' | 'B' | 'C' | 'D'), {
        min: 1, max: 4, step: 1, color: 'yellow', disabled,
        reason: disabled ? reason : 'Select effect slot A through D.',
        format: (value) => ['A', 'B', 'C', 'D'][Math.max(0, Math.min(3, Math.round(value) - 1))] ?? 'A',
      }),
      field(`${location}-fx-active`, 'FX ON', slot.active ? 100 : 0, (value) => {
        if (location === 'track') trackBank.setActive(value >= 50);
        else activeInputFx.value.active = value >= 50;
      }, { color: 'green', disabled: valueDisabled, reason: valueReason }),
      field(`${location}-fx-type`, 'FX TYPE', Math.max(0, currentOption), (value) => {
        const next = bank.fxOptions.value[Math.max(0, Math.min(bank.fxOptions.value.length - 1, Math.round(value)))];
        if (!next) return;
        if (location === 'track') trackBank.setType(next);
        else activeInputFx.value.type = next;
      }, { min: 0, max: Math.max(0, bank.fxOptions.value.length - 1), step: 1, color: 'white', disabled, reason, format: (value) => bank.fxOptions.value[Math.max(0, Math.min(bank.fxOptions.value.length - 1, Math.round(value)))] ?? '—' }),
    ];
  };
  const rhythmFields = () => [
    rhythmVolumeField(),
    field('rhythm-pattern', 'PATTERN', rhythmUiState.patternIndex, (value) => { void updateSelection({ patternIndex: Math.max(1, Math.min(RHYTHM_PATTERN_CATALOG.length, Math.round(value))) }); }, {
      min: 1, max: RHYTHM_PATTERN_CATALOG.length, step: 1, color: 'blue', disabled: rhythmDisabled.value, reason: rhythmReason.value,
    }),
    field('rhythm-swing', 'SWING', rhythmUiState.swingPercent, (value) => { void updateSelection({ swingPercent: Math.max(50, Math.min(75, Math.round(value))) }); }, {
      min: 50, max: 75, step: 1, color: 'yellow', disabled: rhythmDisabled.value, reason: rhythmReason.value,
    }),
    field('rhythm-kit', 'KIT', rhythmUiState.kitIndex, (value) => { void updateSelection({ kitIndex: Math.max(1, Math.min(DRUM_KIT_CATALOG.length, Math.round(value))) }); }, {
      min: 1, max: DRUM_KIT_CATALOG.length, step: 1, color: 'red', disabled: rhythmDisabled.value, reason: rhythmReason.value,
    }),
  ];
  switch (device.state.page) {
    case 'mixer': return [levelField(), fxApplyField(), trackFxValueField(), rhythmVolumeField()];
    case 'input-fx': return fxFields('input');
    case 'track-fx': return fxFields('track');
    case 'rhythm': return rhythmFields();
    case 'settings': return [outputField(), bpmField(), rhythmVolumeField(), levelField()];
    case 'track': return [levelField(), fxApplyField(), trackFxValueField(), inputFxValueField()];
    case 'home':
    default: return [bpmField(), rhythmVolumeField(), inputFxValueField(), trackFxValueField()];
  }
});

function trackStateLabel(trackId: number): string {
  if (props.preview) return panelPreview.track(trackId).state;
  return engine.tracks[trackId - 1]?.state ?? 'UNKNOWN';
}

function trackHasPhrase(trackId: number): boolean | null {
  return props.preview ? panelPreview.track(trackId).hasPhrase : engine.getTrackHasPhrase(trackId);
}

function phraseLabel(trackId: number): string {
  const hasPhrase = trackHasPhrase(trackId);
  return hasPhrase === true ? 'PHRASE' : hasPhrase === false ? 'EMPTY' : 'UNKNOWN';
}

function trackLevelLabel(trackId: number): string {
  return formatRc505TrackMeter(engine.getTrackMeter?.(trackId));
}

function fxDisplayRows(location: 'input' | 'track'): LcdDataRow[] {
  capabilityRevision.value;
  const slots = location === 'input' ? inputBank.slots.value : trackBank.slots.value;
  const snapshot = engine.getBrowserSharedFxSnapshot(location);
  return slots.slice(0, 4).map((slot, index) => {
    if (engine.getMode() === 'native') {
      const status = engine.getNativeCatalogFxSlotStatus(location, index);
      const confirmed = resolveNativeFxReadback(status,
        (id) => fxPlayTypeName(NATIVE_CATALOG_FX_LABELS[id] ?? id, status?.acknowledgedParameters?.official_variant));
      return {
        key: `${location}-${slot.id}`, label: `${slot.id} ${confirmed.type}`,
        value: `${confirmed.activeLabel} · ${confirmed.state}`,
        disabled: confirmed.disabled, reason: confirmed.reason,
      };
    }
    const runtime = snapshot?.[index];
    const type = fxPlayTypeName((runtime?.type ?? slot.type) || 'EMPTY', runtime?.parameters?.official_variant);
    const active = runtime?.active ?? slot.active;
    const state = runtime?.state ?? 'PARTIAL';
    return {
      key: `${location}-${slot.id}`,
      label: `${slot.id} ${type}`,
      value: `${active ? 'ON' : 'OFF'} · ${state.toUpperCase()}`,
      disabled: runtime?.state === 'error',
      reason: runtime?.error || '',
    };
  });
}

const mixerPeakHold = new MixerPeakHold();
const inputMutePending = ref(false);
const mixerInput = computed(() => {
  capabilityRevision.value;
  return classicView.value.kind === 'mixer' && classicView.value.pageIndex === 0 && !props.preview
    ? engine.getMixerSignal?.('INPUT') : undefined;
});
function inputTrim() {
  const value = engine.getMixerState?.()?.input;
  return typeof value === 'number' ? mixerTarget('INPUT', value) : undefined;
}
function selectedInput(channel: string) {
  const input = mixerInput.value;
  if (!input?.inputLabel) return undefined;
  if (input.inputLabel === channel) return input;
  // Only a live, identified aggregate capture with its own trim may occupy
  // strip one. Never present its signal as a physical microphone reading.
  if (!bootFrame && channel === 'MIC1' && input.source && inputTrim() !== undefined &&
      (input.inputLabel === 'AUDIO' || input.inputLabel === 'USB')) return input;
  return undefined;
}
async function toggleInputMute() {
  const input = mixerInput.value;
  if (!input?.canMute || inputMutePending.value || memory.state.busy || props.preview) return;
  inputMutePending.value = true;
  try { await engine.setMixerInputMute(!input.muted); pageActionHint.value = ''; }
  catch (error) { pageActionHint.value = error instanceof Error ? error.message : String(error); }
  finally { inputMutePending.value = false; capabilityRevision.value += 1; }
}
function mixerReading(channel: string, fallback?: { meter?: number; stereo?: readonly [number, number] }) {
  const signal = selectedInput(channel) ?? (!props.preview ? engine.getMixerSignal?.(channel) : undefined);
  const meter = signal?.meter ?? fallback?.meter;
  const stereo = signal?.stereo ?? fallback?.stereo;
  const identity = (engine.getMixerControlIdentity?.() ?? '') + ':' + (mixerInput.value?.source ?? '');
  return { meter, stereo, muted: signal?.muted, heldPeak: mixerPeakHold.read(identity, channel, meter, performance.now()) };
}

function desktopMixerRow(channel: string): LcdDataRow | undefined {
  if (!bootFrame || !isDeskMixerChannel(channel)) return;
  const { level, muted } = readDeskMixer(engine.getMode(), channel);
  const meter = deskMixerPeak(channel);
  return { key: 'mixer-' + channel, label: channel, value: muted ? 'MUTE' : level + '%',
    gain: level, muted, meter, heldPeak: mixerPeakHold.read(engine.getMixerControlIdentity?.() ?? '', channel, meter, performance.now()) };
}

const runtimeRows = computed<LcdDataRow[]>(() => {
  capabilityRevision.value;
  const view = classicView.value;
  if (view.kind === 'confirm') return [{ key: 'confirm', label: 'ACTION', value: 'CONFIRM OR EXIT' }];
  if (view.kind === 'memory-write') return view.operation === 'choose'
    ? [{ key: 'write', label: '1 / 2', value: 'WRITE' }, { key: 'clear', label: '3 / 4', value: 'CLEAR' }]
    : [{ key: 'slot', label: 'MEMORY NO.', value: String(view.slot).padStart(2, '0') },
      { key: 'name', label: 'NAME', value: memory.state.name || '—' },
      { key: 'action', label: view.busy ? 'BUSY' : 'ENTER', value: view.busy ? 'PLEASE WAIT' : view.operation.toUpperCase() }];
  if (view.kind === 'loop-root' || view.kind === 'menu-root') {
    const root = view.kind === 'loop-root' ? 'loop' : 'menu';
    const start = getRc505RootPageStart(root, view.pageIndex);
    return getRc505RootPage(root, view.pageIndex).map((item, index) => ({
      key: item.id,
      label: item.label,
      value: item.reason ? 'DISABLED' : 'OPEN',
      disabled: Boolean(item.reason),
      selected: view.selectedIndex === start + index,
      reason: item.reason,
    }));
  }
  if (view.kind === 'play') {
    const screenId = RC505_PLAY_SCREENS[view.pageIndex]?.id as Rc505PlayScreenId | undefined;
    switch (screenId) {
      case 'memory-number':
        return [
          { key: 'memory-number', label: 'MEMORY NO.', value: memory.state.number === null ? '--' : String(memory.state.number).padStart(2, '0') },
          { key: 'memory-name', label: 'NAME', value: memory.state.name || '—' },
          { key: 'memory-support', label: 'MEMORY DATA', value: playMemoryStatus.value },
        ];
      case 'track-status':
        return [1, 2, 3, 4, 5].map((trackId) => ({
          key: `track-state-${trackId}`, label: `TR ${trackId}`, value: trackStateLabel(trackId),
        }));
      case 'loop-tracks':
        return [1, 2, 3, 4, 5].map((trackId) => ({
          key: `loop-presence-${trackId}`, label: `TR ${trackId}`, value: phraseLabel(trackId),
        }));
      case 'loop-status':
        return [1, 2, 3, 4, 5].map((trackId) => ({
          key: `loop-status-${trackId}`, label: `TR ${trackId}`, value: trackStateLabel(trackId),
        }));
      case 'loop-level':
        return [1, 2, 3, 4, 5].map((trackId) => {
          const meter = engine.getTrackMeter?.(trackId);
          const unavailable = !meter?.available;
          return {
            key: `loop-level-${trackId}`, label: `TR ${trackId} LEVEL`, value: trackLevelLabel(trackId),
            disabled: unavailable,
            reason: unavailable ? meter?.reason || 'Track meter data is unavailable.' : 'Post-fader/pre-shared-FX peak/RMS.',
          };
        });
      case 'input-fx': return fxDisplayRows('input');
      case 'track-fx': return fxDisplayRows('track');
      default: return [];
    }
  }
  if (view.kind === 'mixer') {
    const page = RC505_MIXER_PAGES[view.pageIndex];
    if (!page) return [];
    if (page.id === 'tracks' || page.id === 'track-five') return page.channels.map((channel) => {
      const trackId = Number(channel.slice('TRACK'.length));
      const mixer = engine.getMixerState?.();
      const capability = engine.getTrackCapabilities(trackId);
      const readback = mixer?.available && capability.supportsTrackLevel ? mixer.tracks[trackId - 1] : undefined;
      const gain = typeof readback === 'number' && Number.isFinite(readback) ? mixerTarget(trackId, readback) : undefined;
      const reading = engine.getTrackMeter?.(trackId);
      const meter = reading?.available && Number.isFinite(reading.peak) && reading.peak >= 0 ? Math.min(1, reading.peak) : undefined;
      return { key: `mixer-${channel}`, label: channel, value: gain === undefined ? 'UNAVAILABLE' : `${gain}%`,
        gain, ...mixerReading(channel, { meter, stereo: reading?.available ? reading.stereo : undefined }), disabled: gain === undefined, reason: gain === undefined ? capability.levelReason || mixer?.reason || 'Track gain is unavailable.'
          : meter === undefined ? reading?.reason || 'Measured track level is unavailable.' : 'Gain and post-fader/pre-shared-FX peak are separate readings.' };
    });
    if (page.id === 'inputs') return page.channels.map((channel) => {
      const row = desktopMixerRow(channel);
      if (row) return row;
      const input = selectedInput(channel);
      const gain = input ? inputTrim() : undefined;
      return {
        gain,
        key: 'mixer-' + channel, label: input?.inputLabel ?? channel, ...mixerReading(channel),
        value: input?.muted ? 'MUTE' : gain !== undefined ? gain + '%' : input?.meter !== undefined ? 'INPUT' : 'UNAVAILABLE',
        disabled: !input?.canMute && gain === undefined, reason: input?.canMute ? 'Press to mute the selected capture input.' :
          'No independent input control for this channel.',
      };
    });
    if (page.id === 'outputs') {
      const mixer = engine.getMixerState?.();
      const main = mixer?.available && typeof mixer.main === 'number' ? mixerTarget('MAIN', mixer.main) : undefined;
      const loop = mixer?.available && typeof mixer.loop === 'number' ? mixerTarget('LOOP', mixer.loop) : undefined;
      return page.channels.map((channel) => desktopMixerRow(channel) ?? ({
        key: `mixer-${channel}`, label: channel,
        ...mixerReading(channel), value: channel === 'MAIN' && main !== undefined ? main + '%'
          : channel === 'LOOP' && loop !== undefined ? loop + '%' : 'UNAVAILABLE',
        gain: channel === 'MAIN' ? main : channel === 'LOOP' ? loop : undefined,
        disabled: channel === 'LOOP' ? loop === undefined : channel !== 'MAIN' || main === undefined,
        reason: channel === 'LOOP' && loop !== undefined ? '' : channel === 'MAIN'
          ? main !== undefined
            ? 'Independent software MAIN gain scales loop playback and rhythm; monitoring bypasses MAIN.'
            : mixer?.reason || 'Independent MAIN output level is unavailable on this audio runtime.'
          : `${channel} output routing is not exposed by the current audio engine.`,
      }));
    }
    return page.channels.map((channel) => channel === 'RHYTHM'
      ? { key: 'mixer-rhythm', label: 'RHYTHM', ...mixerReading(channel), value: `${Math.round(rhythmVolume.value)}%`, gain: rhythmDisabled.value ? undefined : rhythmVolume.value }
      : channel === 'MASTER'
        ? { key: 'mixer-master', label: 'MASTER', ...mixerReading(channel), value: `${Math.round(displayedOutputLevel.value)}%`, gain: outputDisabled.value ? undefined : displayedOutputLevel.value }
        : desktopMixerRow(channel) ?? { key: 'mixer-phones', label: 'PHONES', value: 'UNAVAILABLE', disabled: true, reason: 'Independent headphone level is not exposed by the current audio engine.' });
  }
  return [];
});

// The device mixer has fixed strips, even without a cable. Nominal fader
// positions follow eng04 figs. 240–252. Never use these as engine readback.
const lcdDataRows = computed(() => classicView.value.kind !== 'mixer' ? runtimeRows.value
  : runtimeRows.value.map(row => ({
    ...row, gain: row.gain ?? (/^INST[12]$/.test(row.label) ? 90 : 100),
    // Keep missing per-track telemetry distinct from a measured silent track.
    meter: /^TRACK[1-5]$/.test(row.label) ? row.meter : row.meter ?? 0,
  })));

const lcdScene = computed<Rc505LcdScene>(() => {
  const view = classicView.value;
  if (view.kind === 'confirm') return {
    kind: 'confirm', prompt: view.prompt, button: lcdConfirmButton.value, exportProject: lcdConfirmExport.value,
  };
  if (lcdDetail.value) return { kind: 'detail', ...lcdDetail.value, page: lcdDetailPage.value };
  if (tempoScreen.value) return { kind: 'tempo', bpm: bpm.value.toFixed(1) };
  if (view.kind === 'play') {
    const screen = RC505_PLAY_SCREENS[view.pageIndex]?.id ?? 'memory-number';
    const stateLabels: Readonly<Record<string, string>> = { PLAYING: 'PLAY', STOPPED: 'STOP', RECORDING: 'REC', OVERDUBBING: 'DUB', REC_STANDBY: 'STBY', REC_FINISHING: 'REC' };
    const runtimeState = screen === 'loop-status' ? trackStateLabel(currentTrackId.value) : '';
    const state = stateLabels[runtimeState] ?? runtimeState;
    const fx = screen === 'input-fx' || screen === 'track-fx';
    const bank = fxPlayLocation.value && controls.state.fxConfirmedBank[fxPlayLocation.value];
    return {
      kind: 'play', screen, bpm: bpm.value.toFixed(1), number: playMemoryNumber.value, name: playMemoryName.value || '--',
      current: currentTrackId.value, trackState: state,
      tracks: playTracks.value.map(({ id, state, progress, progressUnavailable }) => ({ id, state, progress, progressUnavailable })),
      meters: playMeters.value.map(({ segments, stereo, heldStereo }) => ({ segments, stereo, heldStereo })),
      fxLabel: fx ? pageTitle.value + (bank ? '-' + bank : '') : undefined,
      slots: fx ? fxPlaySlots.value.map(slot => ({ label: slot.displayType, active: slot.active === 'ON' })) : [],
    };
  }

  if (view.kind === 'memory-write') return {
    kind: 'memory', operation: view.operation, number: String(view.slot).padStart(2, '0'), busy: view.busy,
    name: view.operation === 'write' || view.slot === memory.state.number ? memory.state.name || '--' : '--',
  };
  const header = {
    title: lcdContextLabel.value, arrows: hardwarePageArrows.value ?? undefined,
    counter: view.kind === 'editor' && view.pageCount <= 1 ? undefined : pageCounter.value,
  };
  if (classicRoot.value) return { ...header, kind: 'root', rows: lcdDataRows.value, groupFx: loopFxGroup.value, track: currentTrackId.value };
  if (view.kind === 'mixer') return {
    ...header, kind: 'mixer', rows: lcdDataRows.value, suffix: view.pageIndex === 0 ? 'IN' : view.pageIndex > 2 ? 'OUT' : '',
  };
  if (isPlayTrackGroups.value) return { ...header, status: undefined, kind: 'play-track-groups', groups: playTrackGroups.value };
  if (isTrackInputPage.value) return {
    ...header, kind: 'routing', selected: selectedInputIndex.value,
    inputs: screenFields.value.map(field => ({ label: field.label, enabled: field.disabled ? null : field.value >= 50 })),
  };
  if (view.kind === 'editor' && view.category === 'input') return {
    ...header, kind: 'root', rows: screenFields.value.map(({ key, label }) => ({ key, label, value: '' })),
    groupFx: false, track: currentTrackId.value,
  };
  if (view.kind === 'editor' && view.category === 'factory-reset') return {
    ...header, kind: 'reset-setup', executable: !props.preview && screenFields.value[0]?.key === 'reset-app-setup' && !screenFields.value[0].disabled,
  };
  if (view.kind === 'editor' && view.category === 'rec' && view.pageIndex > 0) {
    const fields = screenEditor.bounceFields.value;
    return { ...header, kind: 'bounce', enabled: fields[0] ? fields[0].value >= 50 : null,
      tracks: fields.slice(1).map(field => field.value >= 50),
      focus: screenFields.value[screenEditor.selectedFieldIndex.value]?.key ?? '' };
  }
  if (isClassicEditor.value) return {
    ...header, kind: 'editor', selected: screenEditor.selectedFieldIndex.value,
    layout: view.kind === 'editor' && (view.target === 'input-fx' || view.target === 'track-fx') ? 'fx' : undefined,
    fields: screenFields.value.slice(0, 4).map(field => ({
      ...rc505EditorDisplay(field), disabled: field.disabled, details: hasRc505LcdFieldDetails(field),
    })),
  };
  return { ...header, kind: 'info', heading: pageTitle.value, rows: lcdDataRows.value };
});

function infoControl(key: string, label: string, display: string, reason = 'This screen item is read-only.', color: ScreenField['color'] = 'white'): ScreenControl {
  return { key, label, value: 0, min: 0, max: 100, step: 1, color, disabled: true, reason, display, canRotate: false };
}

const lcdDetail = ref<{ label: string; text: string } | null>(null);
const lcdDetailElement = ref<HTMLElement | null>(null);
const lcdDetailPage = ref(0);

function turnLcdDetailPage(delta: number): void {
  const detail = lcdDetail.value;
  if (!detail) return;
  lcdDetailPage.value = Math.max(0, Math.min(lcdDetailPageCount(detail.text) - 1, lcdDetailPage.value + Math.sign(delta)));
}

function navigateLcdDetail(event: KeyboardEvent): void {
  if (event.key === 'PageDown' || event.key === 'ArrowDown') turnLcdDetailPage(1);
  else if (event.key === 'PageUp' || event.key === 'ArrowUp') turnLcdDetailPage(-1);
  else return;
  event.preventDefault();
}
let lcdDetailOpener: HTMLElement | null = null;
watch(showBootLcd, locked => {
  if (!locked) return;
  lcdDetail.value = null;
  lcdDetailOpener = null;
  tempoScreen.value = false;
  clearTrackLocate();
  device.returnToPlay();
});
function openLcdDetails(index: number): void {
  const field = screenFields.value[index];
  if (!field) return;
  lcdDetailOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  lcdDetailPage.value = 0;
  lcdDetail.value = { label: field.label, text: rc505LcdFieldText(field).fullText };
  void nextTick(() => lcdDetailElement.value?.focus());
}
function closeLcdDetails(): void {
  lcdDetail.value = null;
  const opener = lcdDetailOpener; lcdDetailOpener = null;
  void nextTick(() => { if (opener?.isConnected) opener.focus(); });
}
const screenControls = computed<ScreenControl[]>(() => {
  if (tempoScreen.value) return [0, 1, 2, 3].map(index => index !== 3 ? infoControl(`tempo-empty-${index}`, '', '') : ({ key: 'tempo', label: 'TEMPO', value: bpm.value, min: 40, max: 300, step: 0.1, color: 'red' as const, disabled: memory.state.busy, reason: memory.state.busy ? 'Memory transaction is pending.' : '', display: bpm.value.toFixed(1), canRotate: true, previewEditable: true, onRotate: (delta: number, pressed: boolean) => {
    setBpm(Math.max(40, Math.min(300, Math.round((bpm.value + delta * (pressed ? 0.1 : 1)) * 10) / 10)));
    scheduleTempoScreenDismiss();
  } }));
  if (lcdDetail.value) return Array.from({ length: 4 }, (_, index) => infoControl(`detail-${index}`, '', '', 'Exit details to edit.'));
  capabilityRevision.value;
  const view = classicView.value;
  if (view.kind === 'memory-write') return Array.from({ length: 4 }, (_, index) => ({
    key: `memory-${index}`, label: view.operation === 'choose' ? index < 2 ? 'WRITE' : 'CLEAR' : 'MEMORY NO.',
    value: view.slot, min: RC505_MEMORY_MIN, max: RC505_MEMORY_MAX, step: 1, color: 'white' as const,
    disabled: view.busy, reason: view.busy ? 'Memory transaction is pending.' : '',
    display: view.operation === 'choose' ? 'SELECT' : String(view.slot).padStart(2, '0'),
    canRotate: view.operation !== 'choose',
    onRotate: delta => { dispatchClassic({ type: 'ENCODER_ROTATE', encoderIndex: index, delta }); },
    onPress: () => { dispatchClassic({ type: 'ENCODER_PRESS', encoderIndex: index }); },
  }));
  if (isTrackInputPage.value) {
    const selected = selectedInputIndex.value;
    const field = screenFields.value[selected];
    const used = screenFields.value.length;
    const control: ScreenControl = {
      key: 'track-input-source', label: field?.label ?? 'INPUT', value: selected + 1,
      min: 1, max: used, step: 1, color: 'white', disabled: screenFields.value.every(item => item.disabled),
      canRotate: true, previewEditable: true, reason: field?.reason ?? '',
      display: field?.shortValue ?? '--',
      onRotate: delta => screenEditor.selectField(Math.max(0, Math.min(used - 1, selected + Math.trunc(delta)))),
      onPress: () => {
        if (!field || field.disabled) return;
        setScreenField(selected, field.value >= 50 ? 0 : 100);
      },
    };
    return [control, ...[2, 3, 4].map(i => infoControl('input-empty-' + i, '', '', 'Turn K1 to select. Press K1 to toggle.'))];
  }
  if (isPlayTrackGroups.value) return [0, 0, 1, 1].map((groupIndex, index) => {
    const group = playTrackGroups.value[groupIndex]!;
    const disabled = memory.state.busy || group.values[group.selected] == null;
    const outputIndex = outputPage.value === null ? -1 : outputPage.value * 2 + groupIndex;
    const output = outputIds[outputIndex];
    return {
      key: `play-group-${index}`, label: `${group.label} TRACK`, value: group.selected + 1,
      min: 1, max: 5, step: 1, color: 'white', disabled, canRotate: true, previewEditable: true,
      reason: memory.state.busy ? 'Memory is busy.' : group.reason,
      display: `TRACK ${group.selected + 1}`,
      onRotate: (delta) => {
        if (!Number.isFinite(delta)) return;
        const next = Math.max(0, Math.min(4, group.selected + Math.trunc(delta)));
        if (output) outputSelections.value[outputIndex] = next;
        else playGroupSelections.value[groupIndex] = next;
      },
      onPress: () => {
        if (disabled) return;
        if (output) {
          const tracks = [1,2,3,4,5].filter((_, i) => i === group.selected ? !group.values[i] : group.values[i]);
          setOutput(engine.getMode(), output, { tracks });
        } else if (props.preview) {
          const tracks = previewParticipation.value[groupIndex]!;
          tracks[group.selected] = !tracks[group.selected];
        } else setScreenField(groupIndex * 5 + group.selected, group.values[group.selected] ? 0 : 100);
      },
    };
  });
  if (isClassicEditor.value) {
    const fields = screenFields.value.slice(0, 4).map((field, index): ScreenControl => ({
      key: field.key,
      label: field.label,
      value: field.value,
      min: field.min,
      max: field.max,
      step: field.step,
      color: field.color,
      disabled: field.disabled,
      reason: field.reason,
      display: displayFieldValue(field),
      canRotate: !field.disabled && field.kind !== 'action',
      previewEditable: field.previewEditable,
      onRotate: (delta, accelerated) => setScreenField(index, advanceRc505EncoderField(field, delta, accelerated)),
      onPress: field.disabled && !props.preview ? undefined : () => {
        screenEditor.selectField(index);
        if (field.activate && (!props.preview || field.previewEditable)) void field.activate();
        else screenEditor.enter(undefined, props.preview);
      },
    }));
    return [...fields, ...Array.from({ length: Math.max(0, 4 - fields.length) }, (_, index) => infoControl(`field-empty-${index}`, '', ''))];
  }
  if (view.kind === 'loop-root' || view.kind === 'menu-root') {
    const root: Rc505DisplayRoot = view.kind === 'loop-root' ? 'loop' : 'menu';
    const start = getRc505RootPageStart(root, view.pageIndex);
    const items: readonly Rc505DisplayRootItem[] = getRc505RootPage(root, view.pageIndex);
    const controlsForItems = items.map((item, index): ScreenControl => ({
      key: item.id,
      label: item.label,
      value: view.selectedIndex === start + index ? 100 : 0,
      min: 0,
      max: 100,
      step: 1,
      color: view.selectedIndex === start + index ? 'yellow' : 'white',
      disabled: Boolean(item.reason),
      reason: item.reason ?? '',
      display: item.reason ? 'DISABLED' : 'OPEN',
      canRotate: root === 'loop' && item.id === 'track' && !memory.state.busy,
      previewEditable: root === 'loop' && item.id === 'track',
      onPress: item.reason ? undefined : () => openRootEncoder(index),
    }));
    return [...controlsForItems, ...Array.from({ length: Math.max(0, 4 - controlsForItems.length) }, (_, index) => infoControl(`root-empty-${index}`, '', ''))];
  }
  if (view.kind === 'mixer') {
    const page = RC505_MIXER_PAGES[view.pageIndex];
    if (!page) return [];
    const controlsForChannels = page.channels.map((channel): ScreenControl => {
      if (bootFrame && isDeskMixerChannel(channel)) {
        const mode = engine.getMode();
        const { level, muted } = readDeskMixer(mode, channel);
        return { key: 'mixer-' + channel, label: channel, value: level, min: 0, max: 200, step: 1, color: 'green',
          disabled: memory.state.busy, reason: '', canRotate: true, previewEditable: true, display: muted ? 'MUTE' : level + '%',
          onRotate: (delta, fast) => { updateDeskMixer(mode, channel, { level: readDeskMixer(mode, channel).level + delta * (fast ? 5 : 1) }); },
          onPress: page.id === 'inputs' ? () => { updateDeskMixer(mode, channel, { muted: !readDeskMixer(mode, channel).muted }); } : undefined };
      }
      if (page.id === 'inputs') {
        const input = selectedInput(channel);
        const gain = input ? inputTrim() : undefined;
        if (input?.inputLabel) return {
          key: 'mixer-input-mute', label: input.inputLabel, value: gain ?? 0,
          min: 0, max: 200, step: 1, color: 'white', canRotate: gain !== undefined,
          display: input.muted ? 'MUTE' : gain === undefined ? 'INPUT' : gain + '%',
          disabled: (!input.canMute && gain === undefined) || memory.state.busy || inputMutePending.value,
          onRotate: (delta, accelerated) => {
            if (gain !== undefined) setMixerLevel('INPUT', mixerTarget('INPUT', gain) + delta * (accelerated ? 5 : 1));
          },
          reason: input.canMute ? '' : 'Input mute unavailable on the connected audio host.',
          onPress: () => { void toggleInputMute(); },
        };
      }
      if (page.id === 'tracks' || page.id === 'track-five') {
        const trackId = Number(channel.slice('TRACK'.length)) as 1 | 2 | 3 | 4 | 5;
        const mixer = engine.getMixerState?.();
        const capability = engine.getTrackCapabilities(trackId);
        const readback = mixer?.tracks[trackId - 1];
        const value = typeof readback === 'number' ? mixerTarget(trackId, readback) : undefined;
        const available = mixer?.available === true && capability.supportsTrackLevel && Number.isFinite(value);
        return { key: `mixer-track-${trackId}`, label: channel, value: value ?? 0, min: 0, max: 200, step: 1, color: 'green',
          disabled: !available || memory.state.busy,
          reason: memory.state.busy ? 'Memory transaction is pending.' : !available ? capability.levelReason || mixer?.reason || 'Track gain is unavailable.' : '',
          display: available ? `${value}%` : 'UNAVAILABLE', canRotate: available,
          onRotate: (delta, accelerated) => { void setMixerLevel(trackId, mixerTarget(trackId, value ?? 0) + delta * (accelerated ? 5 : 1)); } };
      }
      if (page.id === 'outputs' && channel === 'LOOP') {
        const gain = engine.getMixerState?.()?.loop;
        if (typeof gain === 'number') {
          const value = mixerTarget('LOOP', gain);
          return { key: 'mixer-loop', label: channel, value, min: 0, max: 200, step: 1, color: 'green',
            disabled: memory.state.busy, reason: '', display: value + '%', canRotate: true,
            onRotate: (delta, accelerated) => setMixerLevel('LOOP', mixerTarget('LOOP', gain) + delta * (accelerated ? 5 : 1)) };
        }
      }
      if (page.id === 'outputs' && channel === 'MAIN') {
        const mixer = engine.getMixerState?.();
        const value = mixerTarget('MAIN', mixer?.main ?? 100);
        return { key: 'mixer-main', label: 'MAIN', value, min: 0, max: 200, step: 1, color: 'green',
          disabled: !mixer?.available || memory.state.busy,
          reason: memory.state.busy ? 'Memory transaction is pending.' : mixer?.reason || '',
          display: mixer?.available ? `${value}%` : 'UNAVAILABLE', canRotate: true,
          onRotate: (delta, accelerated) => { void setMixerLevel('MAIN', mixerTarget('MAIN', value) + delta * (accelerated ? 5 : 1)); } };
      }
      if (page.id === 'master' && channel === 'RHYTHM') return {
        key: 'mixer-rhythm', label: channel, value: rhythmVolume.value, min: 0, max: 100, step: 1, color: 'green',
        disabled: rhythmDisabled.value || memory.state.busy, reason: rhythmReason.value, display: `${Math.round(rhythmVolume.value)}%`, canRotate: !rhythmDisabled.value,
        onRotate: (delta, accelerated) => setRhythmVolume(rhythmVolume.value + delta * (accelerated ? 5 : 1)),
      };
      if (page.id === 'master' && channel === 'MASTER') return {
        key: 'mixer-master', label: channel, value: displayedOutputLevel.value, min: 0, max: 200, step: 1, color: 'red',
        disabled: outputDisabled.value || memory.state.busy,
        reason: outputDisabledReason.value, display: `${Math.round(displayedOutputLevel.value)}%`, canRotate: !outputDisabled.value,
        onRotate: (delta, accelerated) => { void setMixerLevel('MASTER', displayedOutputLevel.value + delta * (accelerated ? 5 : 1)); },
      };
      const reason = page.id === 'inputs'
        ? `${channel} input gain and meter data are not exposed by the current audio engine.`
        : page.id === 'outputs' && channel === 'MAIN'
          ? 'Independent MAIN output level is not exposed. Use the MASTER mixer page for the available shared level.'
          : channel === 'PHONES' ? 'Independent headphone level is not exposed by the current audio engine.'
          : `${channel} output routing is not exposed by the current audio engine.`;
      return infoControl(`mixer-${channel}`, channel, 'UNAVAILABLE', reason);
    });
    return [...controlsForChannels, ...Array.from({ length: Math.max(0, 4 - controlsForChannels.length) }, (_, index) => infoControl(`mixer-empty-${index}`, '', ''))];
  }
  if (view.kind === 'play') {
    // Play functions are independent of the five-track status display.
    const reverb = props.preview ? undefined : engine.getPanelValues?.()?.[15];
    const mfx: ScreenControl = reverb === undefined
      ? infoControl('play-master-reverb', 'MFX REVERB', 'UNAVAILABLE', 'Master reverb control is not available in this runtime.')
      : { key: 'play-master-reverb', label: 'MFX REVERB', value: reverb, min: 0, max: 40, step: 1,
          color: 'white', display: String(reverb), disabled: memory.state.busy, reason: '', canRotate: true,
          onRotate: (delta, accelerated) => {
            const identity = engine.getMixerControlIdentity();
            const key = identity + ':master-reverb';
            const target = latestMixerWrites.target(key, reverb) + delta * (accelerated ? 5 : 1);
            latestMixerWrites.submit(key, Math.max(0, Math.min(40, Math.round(target))),
              next => engine.setPanelValue(15, next),
              () => !props.preview && !memory.state.busy && engine.getMixerControlIdentity() === identity,
              error => { pageActionHint.value = String(error); },
              () => { capabilityRevision.value++; });
          } };
    return [
      { key: 'play-memory', label: 'MEMORY', value: playSlot.value ?? 1, min: rc505Setup.value.memoryMin, max: rc505Setup.value.memoryMax, step: 1, color: 'white',
        disabled: !memory.state.available || memory.state.busy, reason: memory.state.reason,
        display: playMemoryNumber.value, canRotate: true },
      infoControl('play-off-2', '', '', 'No function assigned.'),
      infoControl('play-off-3', '', '', 'No function assigned.'),
      mfx,
    ];
  }
  return Array.from({ length: 4 }, (_, index) => infoControl(`screen-empty-${index}`, '', ''));
});

function displayFieldValue(field: ScreenField): string {
  return field.format ? field.format(field.value) : `${Math.round(field.value)}${field.max === 100 ? '%' : ''}`;
}

function setScreenField(index: number, value: number): void {
  if (isClassicEditor.value) screenEditor.selectField(index);
  const field = screenFields.value[index];
  if (!field || field.disabled || (props.preview && !field.previewEditable)) return;
  field.setValue(value);
}
function activateScreenField(index: number): void {
  screenEditor.selectField(index);
  screenEditor.enter(undefined, props.preview);
}

function underlyingPanelView(state: Rc505DisplayState): Rc505DisplayView {
  let candidate = state.view;
  let stackIndex = state.returnStack.length - 1;
  while (candidate.kind === 'confirm' || candidate.kind === 'loop-root' || candidate.kind === 'menu-root') {
    candidate = state.returnStack[stackIndex] ?? { kind: 'play', pageIndex: 0 };
    stackIndex -= 1;
  }
  return candidate;
}

function syncClassicPanel(state: Rc505DisplayState): void {
  const view = underlyingPanelView(state);
  if (view.kind === 'editor') {
    if (device.state.page !== view.target) device.openPage(view.target);
    device.setEditorPageIndex(view.pageIndex);
  } else if (view.kind === 'mixer') {
    if (device.state.page !== 'mixer') device.openPage('mixer');
  } else if (device.state.page !== 'home') {
    device.goHome();
  }
}

function dispatchClassic(action: Rc505DisplayAction): Rc505DisplayState {
  tempoScreen.value = false;
  clearTrackLocate();
  const next = device.classicDispatch(action);
  syncClassicPanel(next);
  if (!bootFrame && next.view.kind === 'editor' && next.view.category === 'midi'
    && (action.type === 'ENCODER_PRESS' || action.type === 'ENTER')) {
    window.dispatchEvent(new CustomEvent('rc505-open-midi-settings'));
  }
  return next;
}

function openClassicRootItem(index: number): void {
  dispatchClassic({ type: 'ENCODER_PRESS', encoderIndex: index });
}

function openRootEncoder(index: number): void {
  openClassicRootItem(index);
}

function openClassicRoot(root: Rc505DisplayRoot): void {
  tempoScreen.value = false;
  const view = classicView.value;
  if (root === 'loop' && view.kind === 'editor' && view.target === 'track') {
    if (!memory.state.busy) setCurrentTrack(currentTrackId.value % 5 + 1);
    return;
  }
  const rootKind = root === 'loop' ? 'loop-root' : 'menu-root';
  if (classicView.value.kind === rootKind) return;
  dispatchClassic({ type: 'OPEN_ROOT', root });
}

function rotateScreenControl(index: number, delta: number, accelerated = false, source?: string): void {
  const control = screenControls.value[index];
  if (!control || !Number.isFinite(delta)) return;
  if (!tempoScreen.value && (classicView.value.kind === 'loop-root' || classicView.value.kind === 'menu-root')) {
    // On LOOP page 1 only K1 rotates the track selector. Press still opens TRACK.
    if (classicView.value.kind === 'loop-root' && classicView.value.pageIndex === 0 && index === 0
      && !memory.state.busy && Number.isFinite(delta)) {
      setCurrentTrack(Math.max(1, Math.min(5, currentTrackId.value + Math.trunc(delta))));
    }
    return;
  }
  if (control.disabled || (props.preview && !control.previewEditable && classicView.value.kind !== 'memory-write')) return;
  if (control.key === 'play-memory') {
    // Recall replaces the session. Never open a slot crossed mid-drag.
    memoryTarget.value = clampMemoryRecall(control.value + Math.trunc(delta));
    if (memoryKeyTimer !== null) window.clearTimeout(memoryKeyTimer);
    if (source === 'keyboard') memoryKeyTimer = window.setTimeout(commitMemoryTarget, 100);
    else if (source !== 'pointer') commitMemoryTarget();
    return;
  }
  if (control.canRotate) control.onRotate?.(delta, accelerated);
}

let memoryKeyTimer: number | null = null;
function cancelScreenRotation(index: number): void {
  if (index !== 0) return;
  if (memoryKeyTimer !== null) window.clearTimeout(memoryKeyTimer);
  memoryKeyTimer = null;
  memoryTarget.value = null;
}
function finishScreenRotation(index: number): void {
  if (index === 0) commitMemoryTarget();
}
function commitMemoryTarget(): void {
  const slot = memoryTarget.value;
  if (memoryKeyTimer !== null) window.clearTimeout(memoryKeyTimer);
  memoryKeyTimer = null;
  if (slot === null) return;
  if (screenControls.value[0]?.key !== 'play-memory' || !memory.state.available) {
    memoryTarget.value = null;
    return;
  }
  void loadMemory(slot).finally(() => { memoryTarget.value = null; });
}

function pressScreenControl(index: number): void {
  const control = screenControls.value[index];
  if (!control || (control.disabled && !props.preview)) return;
  control.onPress?.();
}

function changeScreenPage(direction: -1 | 1): void {
  if (lcdDetail.value) return;
  if (isClassicEditor.value) screenEditor.stepPage(direction);
  dispatchClassic({ type: 'PAGE', direction });
}
function clearTrackLocate(): void {
  if (locateTrackTimer !== null) window.clearTimeout(locateTrackTimer);
  locateTrackTimer = null;
  controls.setLocateTrack(null);
}
function exitPage(): void {
  if (tempoScreen.value) { tempoScreen.value = false; return; }
  if (lcdDetail.value) { closeLcdDetails(); return; }
  if (confirmationOpen.value || classicView.value.kind === 'confirm') {
    window.dispatchEvent(new Event('rc505-cancel-confirmation'));
    return;
  }
  const view = classicState.value.view;
  if (view.kind === 'play' && classicState.value.returnStack.length === 0) {
    clearTrackLocate();
    controls.setLocateTrack(currentTrackId.value);
    // The flash cadence and duration are software defaults.
    locateTrackTimer = window.setTimeout(clearTrackLocate, 1200);
    return;
  }
  if (view.kind === 'editor') pageActionHint.value = '';
  dispatchClassic({ type: 'EXIT' });
}
function pressNavigation(key: Rc505NavigationKey): void {
  if (!navigationChord.press(key)) return;
  if (confirmationOpen.value || classicView.value.kind === 'confirm' || memory.state.busy) return;
  memory.refresh();
  if (!memory.state.available) { pageActionHint.value = memory.state.reason; return; }
  dispatchClassic({ type: 'OPEN_MEMORY_WRITE', slot: memory.state.number ?? 1 });
}
function releaseNavigation(key: Rc505NavigationKey): void {
  const action = navigationChord.release(key);
  if (action === 'ENTER') enterPage();
  else if (action === 'EXIT') exitPage();
}
function cancelNavigation(key: Rc505NavigationKey): void { navigationChord.cancel(key); }
async function loadMemory(slot: number): Promise<void> {
  if (props.preview || classicView.value.kind !== 'play' || memory.state.busy || slot === memory.state.number) return;
  try { await memory.load(slot); pageActionHint.value = ''; }
  catch (error) { pageActionHint.value = error instanceof Error ? error.message : String(error); }
  finally { capabilityRevision.value += 1; }
}
function setTrackLevel(value: number): void {
  const trackId = currentTrackId.value as 1 | 2 | 3 | 4 | 5;
  if (engine.getTrackCapabilities(trackId).supportsTrackLevel) setMixerLevel(trackId, value);
}
async function setTrackFxApply(value: number): Promise<void> {
  const target = currentTrackId.value;
  const before = engine.getTrackFxApply(target)[0];
  if (!before?.available || before.pending || before.controlFaulted) return;
  try {
    assertTrackFxApplyConfirmed(await engine.setTrackFxApply(target, value >= 50), value >= 50);
    controls.clearError('general');
  } catch (error) { controls.reportError('FX ROUTE FAILED', error instanceof Error ? error.message : String(error)); }
  finally { capabilityRevision.value += 1; }
}

function hasActiveTracks(): boolean {
  const activeStates: TrackState[] = [
    TrackState.RECORDING,
    TrackState.PLAYING,
    TrackState.OVERDUBBING,
    TrackState.REC_STANDBY,
    TrackState.REC_FINISHING,
  ];
  return engine.tracks.some(track => activeStates.includes(track.state)
    || ('pendingFrame' in track && track.pendingFrame > 0)
    || ('wasmOperation' in track && track.wasmOperation?.operationStatus === 'scheduled'));
}

function syncPlaybackState(): void {
  isPlaying.value = hasActiveTracks();
  rhythmAutomation.tick();
}

function syncBpm(): void { confirmedBpm.value = transport.bpm; dialBpm.value = null; }
function setBpm(value: number): void {
  if (props.preview) {
    previewBpm.value = value;
    return;
  }
  // The transport may defer bpm-change while a tempo commit barrier is held.
  dialBpm.value = value;
  transport.setBpm(value);
}
function setRhythmVolume(value: number): void {
  if (props.preview || rhythmDisabled.value || memory.state.busy || !Number.isFinite(value)) return;
  const identity = engine.getMixerControlIdentity();
  latestMixerWrites.submit(`${identity}:RHYTHM`, Math.max(0, Math.min(100, Math.round(value))), async target => {
    sharedRhythmVolume.value = target;
    if (!await updateVolume()) throw new Error(rhythmMessage.value || 'Rhythm volume was rejected.');
  }, () => engine.getMixerControlIdentity() === identity && !memory.state.busy && !rhythmDisabled.value,
  error => controls.reportError('RHYTHM FAILED', error instanceof Error ? error.message : String(error)));
}
function setOutputLevel(value: number): void {
  if (props.preview || outputDisabled.value || memory.state.busy) return;
  setMixerLevel('MASTER', value);
}
function setMixerLevel(channel: 'MAIN' | 'MASTER' | 'LOOP' | 'INPUT' | 1 | 2 | 3 | 4 | 5, value: number): void {
  if (memory.state.busy || !Number.isFinite(value)) return;
  const identity = engine.getMixerControlIdentity();
  latestMixerWrites.submit(`${identity}:${channel}`, Math.max(0, Math.min(200, Math.round(value))), async target => {
    await engine.setMixerLevel(channel, target);
    // Web Audio applies scheduled gain changes on a later render quantum.
    // Keep the draft until readback catches up, without delaying a newer write.
    if (engine.getMode() === 'browser' && typeof channel === 'string') {
      for (let i = 0; i < 12 && engine.getMixerControlIdentity() === identity && mixerTarget(channel, target) === target; i++) {
        if ((channel === 'MAIN' ? engine.getMixerState().main : channel === 'LOOP' ? engine.getMixerState().loop
          : channel === 'INPUT' ? engine.getMixerState().input : engine.getOutputLevel()) === target) break;
        await new Promise(resolve => window.setTimeout(resolve, 4));
      }
    }
    if (engine.getMixerControlIdentity() === identity) {
      outputLevel.value = engine.getOutputLevel();
      if (channel === currentTrackId.value) trackLevel.value = engine.getMixerState().tracks[channel - 1] ?? trackLevel.value;
      capabilityRevision.value += 1;
    }
  }, () => engine.getMixerControlIdentity() === identity && !memory.state.busy, async error => {
    let unknown = false;
    try { if (engine.getMixerControlIdentity() === identity) await engine.refreshMixerState(); else unknown = true; } catch { unknown = true; }
    if (engine.getMixerControlIdentity() === identity) { outputLevel.value = engine.getOutputLevel(); capabilityRevision.value += 1; }
    controls.reportError('MIXER FAILED', `${error instanceof Error ? error.message : String(error)}${unknown ? ' Readback unknown.' : ''}`);
  }, () => { if (channel === 'MASTER') outputSyncRevision.value += 1; });
}

function pressRhythmStart(): void {
  if (props.preview) {
    void rhythmPreview.toggle();
    return;
  }
  if (rhythmControlDisabled.value) return;
  rhythmAutomation.press();
}

function toggleAllTransport(): void {
  if (props.preview) {
    panelPreview.toggleAllTransport(previewParticipation.value[0], previewParticipation.value[1]);
    return;
  }
  if (!audioReady.value) return;
  if (hasActiveTracks()) engine.stopAllTracks();
  else if (!rhythmAutomation.beforeLoop()) engine.playAllTracks();
  window.setTimeout(syncPlaybackState, 0);
}

function toggleUndoLayer(): void {
  if (props.preview) panelPreview.toggleUndoLayer();
  else if (audioReady.value) controls.toggleUndoLayer();
}

function enterPage(): void {
  if (lcdDetail.value) return;
  if (confirmationOpen.value || classicView.value.kind === 'confirm') {
    if (!props.preview) window.dispatchEvent(new Event('rc505-accept-confirmation'));
    return;
  }
  pageActionHint.value = '';
  const view = classicView.value;
  if (view.kind === 'memory-write') {
    if (props.preview || view.operation === 'choose' || view.busy) return;
    dispatchClassic({ type: 'ENTER' });
    void (view.operation === 'write' ? memory.save(view.slot) : memory.clear(view.slot))
      .then(() => { dispatchClassic({ type: 'MEMORY_COMPLETE', success: true }); })
      .catch((error: unknown) => { dispatchClassic({ type: 'MEMORY_COMPLETE', success: false, message: error instanceof Error ? error.message : String(error) }); });
    return;
  }
  if (isClassicEditor.value) {
    screenEditor.enter(undefined, props.preview);
    return;
  }
  dispatchClassic({ type: 'ENTER' });
}

function handleClassicConfirmationState(event: Event): void {
  const detail = (event as CustomEvent<{ open: boolean; surface: string; prompt?: string; accepted?: boolean; allowProjectDownload?: boolean }>).detail;
  if (!detail || detail.surface !== 'classic') return;
  confirmationOpen.value = detail.open;
  if (detail.open) {
    lcdConfirmButton.value = 0;
    lcdConfirmExport.value = Boolean(detail.allowProjectDownload);
    if (classicView.value.kind !== 'confirm') {
      dispatchClassic({ type: 'REQUEST_CONFIRMATION', prompt: detail.prompt ?? 'Confirm action' });
    }
  } else if (classicView.value.kind === 'confirm') {
    dispatchClassic({ type: 'CONFIRM', accepted: detail.accepted === true });
  }
}

function resetTapSession(): void {
  if (tapResetTimer !== null) window.clearTimeout(tapResetTimer);
  if (tapHoldTimer !== null) window.clearTimeout(tapHoldTimer);
  tapResetTimer = null; tapHoldTimer = null; tapHeld = false; tapHoldConsumed = false;
  tapSessionBpm = null; tapIdentity = ''; tapTimes.length = 0;
}
function confirmedTapBpm(): number | null {
  if (props.preview) return bpm.value;
  if (engine.getMode() !== 'native') return transport.bpm;
  const rhythm = engine.rhythmEngine;
  if (!(rhythm instanceof NativeRhythmEngine) || !rhythm.available || !rhythm.settings) return null;
  try {
    if (rhythm.getPendingTempoIdentity() || rhythm.settings.bpm !== transport.bpm) return null;
  } catch { return null; }
  return rhythm.settings.bpm;
}
function clearTapFlash(): void {
  if (tapFlashTimer !== null) window.clearTimeout(tapFlashTimer);
  tapFlashTimer = null;
  beatColor.value = 'off';
}

function externalTempo(): number | null {
  return props.preview || !audioReady.value ? null : engine.getExternalTempo?.() ?? null;
}

function restartTapBeat(): void {
  if (tapBeatTimer !== null) window.clearTimeout(tapBeatTimer);
  clearTapFlash();
  const [beats, denominator] = transport.timeSignature;
  let boundary = performance.now();
  let ordinal = 0;
  const renderBeat = () => {
    // Sample the latest clock once per beat. Small MIDI rate corrections
    // must never restart the bar or accumulate timer scheduling delays.
    const beatMs = 60_000 / (externalTempo() ?? bpm.value) * 4 / denominator;
    const now = performance.now();
    const elapsed = Math.max(0, now - boundary);
    const skipped = Math.floor(elapsed / beatMs);
    const phase = elapsed - skipped * beatMs;
    ordinal += skipped;
    clearTapFlash();
    if (phase < TAP_LED_PULSE_MS) {
      beatColor.value = ordinal % beats === 0 ? 'red' : 'green';
      tapFlashTimer = window.setTimeout(clearTapFlash, TAP_LED_PULSE_MS - phase);
    }
    ordinal++;
    boundary += (skipped + 1) * beatMs;
    tapBeatTimer = window.setTimeout(renderBeat, Math.ceil(boundary - now));
  };
  renderBeat();
}

function clearRecordAccent(): void {
  if (recordAccentTimer !== null) window.clearTimeout(recordAccentTimer);
  recordAccentTimer = null;
  recordAccent.value = false;
}
watch(() => controls.state.emptyRecordPress, () => {
  clearRecordAccent();
  if (!allTransportActive.value && rhythmState.value !== 'playing') {
    restartTapBeat();
    return;
  }
  // A second track must not move the running beat grid.
  recordAccent.value = true;
  recordAccentTimer = window.setTimeout(clearRecordAccent, TAP_LED_PULSE_MS);
}, { flush: 'sync' });

function clearTempoScreenTimer(): void {
  if (tempoScreenTimer !== null) window.clearTimeout(tempoScreenTimer);
  tempoScreenTimer = null;
}

function scheduleTempoScreenDismiss(): void {
  clearTempoScreenTimer();
  if (tempoScreen.value) tempoScreenTimer = window.setTimeout(() => { tempoScreen.value = false; }, TEMPO_SCREEN_IDLE_MS);
}

function beginTap(): void {
  if (confirmationOpen.value || classicView.value.kind === 'confirm' || memory.state.busy) return;
  tempoScreen.value = true;
  clearTempoScreenTimer();
  if (tapHeld) return;
  if (tapSessionBpm !== null && (tapIdentity !== engine.getMixerControlIdentity() || tapExpectedRevision !== transport.tempoMutationRevision)) resetTapSession();
  if (tapResetTimer !== null) { window.clearTimeout(tapResetTimer); tapResetTimer = null; }
  if (tapSessionBpm === null) { tapSessionBpm = confirmedTapBpm(); tapIdentity = engine.getMixerControlIdentity(); tapExpectedRevision = transport.tempoMutationRevision; }
  tapHeld = true; tapPressedAt = performance.now(); tapHoldConsumed = false;
  tapHoldTimer = window.setTimeout(() => {
    tapHoldTimer = null;
    if (!tapHeld) return;
    tapHoldConsumed = true;
    if (tapSessionBpm !== null && tapIdentity === engine.getMixerControlIdentity() && tapExpectedRevision === transport.tempoMutationRevision && !memory.state.busy) setBpm(tapSessionBpm);
    tapTimes.length = 0;
  }, 2000);
}
function endTap(): void {
  if (!tapHeld) return;
  tapHeld = false;
  if (tapHoldTimer !== null) window.clearTimeout(tapHoldTimer);
  tapHoldTimer = null;
  scheduleTempoScreenDismiss();
  if (tapHoldConsumed) { resetTapSession(); return; }
  tapTimes.push(tapPressedAt);
  if (tapTimes.length > 4) tapTimes.shift();
  if (tapTimes.length >= 2) {
    const intervals = tapTimes.slice(1).map((time, index) => time - tapTimes[index]!);
    const nextBpm = Math.round(600000 / (intervals.reduce((sum, value) => sum + value, 0) / intervals.length)) / 10;
    if (nextBpm >= 40 && nextBpm <= 300) { setBpm(nextBpm); tapExpectedRevision = transport.tempoMutationRevision; }
  }
  tapResetTimer = window.setTimeout(resetTapSession, 3000);
}
function cancelTap(): void {
  resetTapSession();
  scheduleTempoScreenDismiss();
}
watch(tempoScreen, visible => { if (!visible) clearTempoScreenTimer(); }, { flush: 'sync' });
watch(bpm, () => { if (externalTempo() === null) restartTapBeat(); });
watch([() => props.preview, () => uiStatus.value.mode], () => {
  resetTapSession();
  clearRecordAccent();
  clearTapFlash();
  previewBpm.value = null;
  rhythmArmed.value = false;
  rhythmPreview.stop();
}, { flush: 'sync' });
watch([isRhythmPlaying, audioReady, rhythmDisabled, () => memory.state.busy], ([playing, ready, unavailable, busy]) => {
  if (playing || !ready || unavailable || busy) rhythmArmed.value = false;
}, { flush: 'sync' });
watch([classicView, currentTrackId, () => focusState.activeInputFxSlot, () => focusState.activeTrackFxSlot], () => { tempoScreen.value = false; }, { flush: 'sync' });
watch([() => uiStatus.value.mode, () => engine.getMixerControlIdentity(), currentTrackId, classicScreenId, () => 'pageIndex' in classicView.value ? classicView.value.pageIndex : 0, () => memory.state.busy], () => { resetTapSession(); if (lcdDetail.value) closeLcdDetails(); }, { flush: 'sync' });
watch([classicScreenId, tempoScreen, () => props.preview, () => uiStatus.value.mode, () => engine.getMixerControlIdentity()],
  () => cancelScreenRotation(0), { flush: 'sync' });
watch(() => memory.state.busy, busy => {
  if (!busy) return;
  latestMixerWrites.invalidate();
  dialBpm.value = null;
  if (memoryKeyTimer !== null) cancelScreenRotation(0);
}, { flush: 'sync' });

function syncTrackLevel(): void {
  // AudioParam automation becomes observable after the render quantum.
  if (engine.getMode() === 'browser') outputLevel.value = engine.getOutputLevel();
  trackLevel.value = engine.getMixerState?.().tracks[currentTrackId.value - 1] ?? engine.tracks[currentTrackId.value - 1]?.track.playLevel ?? 100;
  capabilityRevision.value += 1;
  memory.refresh();
  syncPlaybackState();
}

let trackLevelTimer: number | null = null;

onMounted(() => {
  window.addEventListener('rc505-confirmation-state', handleClassicConfirmationState);
  transport.on('bpm-change', syncBpm);
  transport.on('time-signature-change', restartTapBeat);
  restartTapBeat();
  transport.on('start', syncPlaybackState);
  transport.on('stop', syncPlaybackState);
  syncPlaybackState();
  syncTrackLevel();
  trackLevelTimer = window.setInterval(syncTrackLevel, 150);
  unsubscribeStatus = engine.onStatusChange(() => {
    capabilityRevision.value += 1;
    outputLevel.value = engine.getOutputLevel();
    syncPlaybackState();
  });
});

onUnmounted(() => {
  cancelScreenRotation(0);
  rhythmPreview.stop();
  clearTrackLocate();
  navigationChord.cancel();
  window.removeEventListener('rc505-confirmation-state', handleClassicConfirmationState);
  transport.off('bpm-change', syncBpm);
  transport.off('time-signature-change', restartTapBeat);
  transport.off('start', syncPlaybackState);
  transport.off('stop', syncPlaybackState);
  clearRecordAccent();
  clearTapFlash();
  if (tapBeatTimer !== null) window.clearTimeout(tapBeatTimer);
  clearTempoScreenTimer();
  resetTapSession();
  if (trackLevelTimer !== null) window.clearInterval(trackLevelTimer);
  unsubscribeStatus?.();
});
</script>

<style scoped>
.panel-feedback { color: #d7dae2; background: #13151af5; padding: 4px 12px; font: 13px/1.4 system-ui; overflow-wrap: anywhere; }
.panel-feedback[role="alert"] { color: #ff9a9a; }
.lcd-detail { background: transparent; grid-column: 1 / -1; grid-row: 1 / -1; display: flex; flex-direction: column; min-height: 0; overflow: auto; padding: 4px; color: var(--lcd-ink); font-size: 11px; white-space: pre-wrap; overflow-wrap: anywhere; }
.lcd-detail strong, .lcd-detail span, .lcd-detail small { color: inherit; }
.lcd-detail small { margin-top: auto; }
.center-main-panel {
  position: relative;
  display: block;
  box-sizing: border-box;
  height: 269px;
  min-width: 830px;
  padding: 0;
  color: #f0f2f5;
  font-family: var(--font-hardware);
}

.transport-bank,
.display-cluster,
.master-rhythm-bank { position: absolute; inset: 0; display: block; }
.center-control-stack,
.transport-buttons { display: contents; }
/* Full-panel positioning layers must not cover sibling controls. */
.transport-bank,
.display-cluster,
.master-rhythm-bank,
.soft-control-row,
.page-navigation,
.rhythm-control-bank { pointer-events: none; }
.center-main-panel :deep(.hardware-button),
.center-main-panel :deep(.hardware-knob-wrapper) { pointer-events: auto; }
.screen-shell {
  position: absolute;
  top: 23px;
  left: 300px;
  box-sizing: border-box;
  width: 280px;
  height: 150px;
  padding: 6px;
  overflow: hidden;
  border: 3px solid #b3b4bd;
  border-radius: 3px;
  background: linear-gradient(145deg, #e1e2e8 0%, #898b96 100%);
  box-shadow: inset 0 1px 2px rgba(255,255,255,.85), inset 0 -2px 3px rgba(0,0,0,.35), 0 3px 7px rgba(0,0,0,.45);
}
.boot-overlay .lcd-display { visibility: hidden; }
.lcd-display {
  position: relative;
  pointer-events: auto;
  display: grid;
  box-sizing: border-box;
  grid-template-rows: 12px 15px minmax(0, 1fr) 22px;
  gap: 1px;
  width: 100%;
  height: 100%;
  min-height: 0;
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: 1px;
  text-transform: uppercase;
  font-family: var(--font-lcd, 'Lucida Console', monospace);
}
/* Keep focus, hit targets and the fallback available without repainting their DOM under a ready LCD. */
.lcd-display:has(> .lcd-pixel-canvas[data-painted]) > :not(.lcd-pixel-canvas) { opacity: 0; }
.lcd-display:not(.lcd-editor-active) { aspect-ratio: 2 / 1; }
.lcd-display:is(.lcd-parameter-active, .lcd-root-active, .lcd-mixer-active) {
  grid-template-rows: 10px minmax(0, 1fr) 14px;
  padding: 1px;
}
.lcd-display:is(.lcd-parameter-active, .lcd-root-active, .lcd-mixer-active):not(:has(> .lcd-status)) {
  grid-template-rows: 10px minmax(0, 1fr);
}
.lcd-parameter-active .lcd-status { -webkit-line-clamp: 1; }
.lcd-root-active .lcd-status,
.lcd-mixer-active .lcd-status { -webkit-line-clamp: 1; }
.lcd-write-columns { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; grid-template-rows: 1fr; }
.lcd-write-columns .lcd-data-row { flex-direction: column; justify-content: center; }
.lcd-data-rows.lcd-category-columns,
.lcd-data-rows.lcd-mixer-columns { grid-template-columns: repeat(4, minmax(0, 1fr)); grid-template-rows: minmax(0, 1fr); gap: 0; }
.lcd-category-columns { position: relative; }
.lcd-category-columns .lcd-data-row { position: relative; display: grid; grid-template-rows: minmax(0, 1fr) 18px; gap: 1px; justify-content: stretch; justify-items: center; padding: 0 1px; text-align: center; white-space: normal; }
.lcd-category-columns .lcd-data-row.is-selected { background: transparent; color: var(--lcd-ink); }
.lcd-category-columns .lcd-root-symbol {
  display: block;
  width: var(--lcd-category-icon-size, 38px);
  height: var(--lcd-category-icon-size, 38px);
  max-width: 100%;
  max-height: 100%;
  align-self: center;
}
.lcd-category-columns [data-root-item="input"] { --lcd-category-icon-size: 47px; }
.lcd-category-columns [data-root-item="output"] { --lcd-category-icon-size: 48px; }
.lcd-category-columns [data-root-item="mixer"] { --lcd-category-icon-size: 44px; }
.lcd-category-columns [data-root-item="setup"] { --lcd-category-icon-size: 34px; }
.lcd-category-columns [data-root-item="track"] { --lcd-category-icon-size: 31px; }
.lcd-category-columns [data-root-item="rec"],
.lcd-category-columns [data-root-item="play"] { --lcd-category-icon-size: 33px; }
.lcd-category-columns [data-root-item="rhythm"],
.lcd-category-columns [data-root-item="name"] { --lcd-category-icon-size: 43px; }
.lcd-category-columns .lcd-root-label { grid-row: 2; align-self: end; white-space: normal; overflow-wrap: normal; font-size: 10px; line-height: 9px; font-weight: 700; }
.lcd-loop-fx-caption {
  position: absolute; bottom: 9px; left: 2px; right: calc(50% + 2px);
  display: flex; align-items: center; gap: 2px; font-size: 9px; line-height: 9px; pointer-events: none;
}
.lcd-loop-fx-caption::before,
.lcd-loop-fx-caption::after { content: ''; flex: 1; border-top: 1px solid var(--lcd-line); }
.lcd-mixer-columns .lcd-data-row { display: grid; grid-template-rows: 12px minmax(0, 1fr) 18px; gap: 1px; justify-content: stretch; text-align: center; }
.lcd-mixer-gain { padding-inline-start: 2px; text-align: start; font-size: 11px; line-height: 12px; }
.lcd-mixer-strip { display: block; justify-self: center; width: 100%; max-width: 40px; height: 100%; min-height: 0; }
.lcd-mixer-label { align-self: start; font-size: 9px; line-height: 9px; white-space: normal; overflow-wrap: normal; font-weight: 700; }
.lcd-display.lcd-fx-play-active { display: block; padding: 1px 2px; }
.tempo-overlay { position: absolute; z-index: 3; inset: 0; display: grid; place-items: center; }
.tempo-display {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 2px; width: 82%; height: 73%; border: 1px solid var(--lcd-ink);
  background: var(--lcd-dark); color: var(--lcd-ink); line-height: 1;
}
.tempo-display span { font-size: 13px; font-weight: 700; }
.tempo-display strong { font-size: 34px; }
.tempo-display u { text-underline-offset: 2px; text-decoration-thickness: 2px; }
.lcd-hardware-header { border-bottom: 2px solid var(--lcd-line); }
.lcd-page-arrows { display: flex; align-items: center; gap: 2px; }
.play-overview { display: grid; grid-template-rows: 8px 18px minmax(0,1fr) 20px; height: 100%; min-height: 0; color: var(--lcd-ink); line-height: 1; }
.play-overview[data-play-screen="memory-number"] { grid-template-rows: 11px 22px minmax(0,1fr) 17px; }
.play-tempo, .fx-play-tempo { display: flex; align-items: center; justify-content: end; font-size: 10px; }
.play-tempo :deep(.lcd-editor-glyph), .fx-play-tempo :deep(.lcd-editor-glyph) { width: 7px; height: 8px; }
.play-memory-large { align-self: start; text-align: center; font-size: 29px; font-weight: bold; }
.play-memory-name { align-self: center; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: center; font-size: 16px; }
.play-feedback { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 9px; }
.play-memory-header { align-self: start; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 16px; }
.play-memory-header b, .fx-play-memory [data-fx-memory-number] { margin-right: 2px; padding: 0 1px; background: var(--lcd-ink); color: var(--lcd-selection-ink); }
.play-track-icons, .play-meters { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); min-height: 0; }
.play-track { display: flex; justify-content: center; align-items: flex-end; padding-bottom: 4px; }
.play-icon { display: block; max-width: 100%; }
.play-loop-status { align-self: start; margin-top: 5px; font-size: 22px; font-weight: bold; white-space: nowrap; }
.play-loop-status span { font-size: 14px; }
.play-loop-status strong { font-size: 26px; }
.play-meter { min-height: 0; display: grid; justify-items: center; align-items: end; }
.play-meter-scale { display: block; width: 86%; height: 100%; min-height: 0; }
.play-knob-labels { display: grid; grid-template-columns: repeat(4,1fr); font-size: 9px; align-items: end; }
.play-knob-labels > :first-child { padding-bottom: 3px; }
.play-knob-labels > :last-child { justify-self: end; text-align: center; }
.fx-play-display { display: grid; grid-template-rows: 8px 18px 11px minmax(0, 1fr) 20px; height: 100%; min-height: 0; line-height: 1; }
.fx-play-memory { display: flex; align-items: center; gap: 3px; min-width: 0; font-size: 16px; }
.fx-play-memory [data-fx-memory-number] { flex: none; }
.fx-play-memory [data-fx-memory-name] { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.fx-play-heading { font-size: 10px; }
.fx-play-slots { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 3px; min-height: 0; align-items: stretch; }
.fx-play-slot { display: flex; flex-direction: column; justify-content: center; align-items: center; min-width: 0; padding: 2px 1px; overflow: hidden; text-align: center; }
.fx-play-slot.is-on { color: var(--lcd-selection-ink, #202d41); background: var(--lcd-selection, #e3e8ff); }
.fx-play-type { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; max-width: 100%; overflow: hidden; font-size: 12px; line-height: 12px; white-space: pre-line; overflow-wrap: anywhere; }
.fx-play-knob-labels { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); align-items: start; padding-top: 3px; text-align: center; font-size: 8px; }
.fx-play-error { align-self: end; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 10px; }
.lcd-editor-active .lcd-status { display: -webkit-box; line-height: 12px; white-space: normal; overflow-wrap: anywhere; text-overflow: clip; -webkit-line-clamp: 2; }
.lcd-data-rows { display: grid; grid-template-columns: minmax(0, 1fr); grid-auto-rows: minmax(0, 1fr); gap: 1px; min-height: 0; overflow: hidden; color: #202d41; font-size: 11px; line-height: 1; }
.lcd-data-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; min-width: 0; overflow: hidden; white-space: nowrap; }
.lcd-data-row span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.lcd-data-row.is-selected { font-weight: 700; color: #0e2845; }
.lcd-data-row.is-disabled { color: #627084; }
.lcd-loop-target { position: absolute; top: 12%; font-size: 9px; }
.lcd-input-routing { min-height: 0; display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 2px; }
.lcd-input-routing > div { display: grid; min-width: 0; grid-template-rows: minmax(0, 1fr) 20px; justify-items: center; align-items: center; text-align: center; }
.lcd-input-routing :deep(.lcd-editor-glyph) { color: var(--lcd-muted); }
.lcd-input-routing b { font-size: 8px; line-height: 9px; overflow-wrap: normal; }
.lcd-confirmations { position: absolute; inset: 0; z-index: 8; pointer-events: none; }
.lcd-confirmations:not(:empty) { pointer-events: auto; }
.lcd-row { display: flex; justify-content: space-between; gap: 8px; min-width: 0; font-size: 12px; line-height: 1; letter-spacing: 0.03em; }
.lcd-row.top { color: #384860; }
.lcd-row.lcd-color-header { gap: 4px; white-space: nowrap; letter-spacing: 0; }
.lcd-parameter-row { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-template-rows: repeat(2, minmax(0, 1fr)); align-items: center; gap: 1px 8px; overflow: hidden; color: #202d41; font-size: 13px; line-height: 1; white-space: normal; }
.lcd-parameter-row span { min-width: 0; overflow-wrap: anywhere; }
.lcd-main { align-self: center; font-size: 26px; font-weight: 700; line-height: 0.9; text-align: center; }
.lcd-name { font-size: 15px; line-height: 1; letter-spacing: 0.06em; text-align: center; }
.lcd-track-line { color: #24344e; }
.lcd-status { display: -webkit-box; min-height: 0; overflow: hidden; color: #1c3957; font-size: 12px; line-height: 1; letter-spacing: 0.02em; text-align: center; overflow-wrap: anywhere; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }

.soft-control-row { position: absolute; inset: 0; display: block; width: auto; }
.soft-field { position: absolute; top: 173px; width: 78px; }
.soft-field:nth-child(1) { left: 248px; }
.soft-field:nth-child(2) { left: 343px; }
.soft-field:nth-child(3) { left: 438px; }
.soft-field:nth-child(4) { left: 533px; }
.soft-field :deep(.hardware-knob-wrapper),
.soft-field :deep(.knob-stage) { width: 78px; height: 78px; }
.soft-field :deep(.hardware-knob-wrapper.has-endless-visual .knob-stage::before) {
  background:
    radial-gradient(ellipse at 50% 46%, #0b0c10 44%, transparent 52%),
    radial-gradient(ellipse at 17% 49%, #383b43, transparent 24%),
    radial-gradient(ellipse at 83% 49%, #2b2d34, transparent 24%),
    radial-gradient(ellipse at 50% 45%, #101115 48%, #181a1f 64%, #0c0d11 70%, #25272c 72%);
  box-shadow: inset 0 1px 1px #303239, inset 0 -1px 1px #08090c;
  mask: none;
  opacity: 1;
}
.soft-field :deep(.hardware-knob-wrapper.has-endless-visual .knob-cap) {
  top: -4px;
  z-index: 1;
}
.soft-field :deep(.hardware-knob-wrapper.has-endless-visual .knob-cap::before) {
  content: none;
}
.soft-field :deep(.knob-label) { display: none; }

.page-navigation { position: absolute; inset: 0; display: block; }
.center-main-panel :deep(.hardware-button.panel-round-key) {
  position: absolute; display: grid; place-items: center; box-sizing: border-box;
  width: 32px; min-width: 32px; height: 32px; padding: 0; overflow: visible;
  border: 2px solid #0c0d10; border-radius: 50%;
  background: linear-gradient(160deg, #303135, #202125);
  box-shadow: inset 0 1px 1px #494a4f, inset 0 -2px 2px #191a1d;
}
.center-main-panel :deep(.hardware-button.panel-round-key.is-selected:not(:focus-visible)) { outline: none; }
.center-main-panel :deep(.panel-round-key:focus-visible) { outline-offset: -4px; }
.center-main-panel :deep(.panel-round-key .led-dot) { display: none; }
.center-main-panel :deep(.panel-round-key .button-label) {
  position: absolute; color: #d4d6de; font: bold 11px/1 Arial, sans-serif;
  letter-spacing: 0; white-space: nowrap; text-shadow: none;
}
.page-navigation :deep(.panel-round-key .button-label) { bottom: 33px; font-size: 12px; }
.page-navigation :deep([data-panel-control="exit"]),
.page-navigation :deep([data-panel-control="page-prev"]) { left: 599px; }
.page-navigation :deep([data-panel-control="enter"]),
.page-navigation :deep([data-panel-control="confirm"]),
.page-navigation :deep([data-panel-control="page-next"]) { left: 675px; }
.page-navigation :deep([data-panel-control="exit"]),
.page-navigation :deep([data-panel-control="enter"]),
.page-navigation :deep([data-panel-control="confirm"]) { top: 41px; }
.page-navigation :deep([data-panel-control="page-prev"]),
.page-navigation :deep([data-panel-control="page-next"]) { top: 107px; }
.page-navigation :deep([data-panel-control^="page-"] .button-label) {
  bottom: 35px; width: 19px; height: 10px; font-size: 0;
  background: #bdc0c8; clip-path: polygon(0 50%, 100% 0, 100% 100%);
}
.page-navigation :deep([data-panel-control="page-next"] .button-label) { transform: scaleX(-1); }
.write-caption {
  position: absolute; top: 57px; left: 625px; width: 58px; height: 17px;
  display: grid; place-items: center; padding-top: 2px; box-sizing: border-box;
  color: #d4d6de; font: bold 10px/1 Arial, sans-serif;
}
.write-caption svg { position: absolute; inset: 0; width: 100%; height: 100%; fill: none; stroke: currentColor; }
.engraved-label { color: #c5cad2; font-size: 11px; letter-spacing: .08em; text-align: center; }

.master-rhythm-bank { pointer-events: none; }
.master-rhythm-bank :deep(button),
.master-rhythm-bank :deep(.hardware-knob-wrapper) { pointer-events: auto; }
.output-control { position: absolute; top: 3px; left: 764px; display: grid; justify-items: center; gap: 0; width: 79px; }
.output-control .engraved-label { position: absolute; top: -1px; left: -67px; display: grid; width: 102px; font-size: 12px; line-height: 1.05; }
.output-control :deep(.hardware-knob-wrapper) { width: 79px; min-height: 79px; gap: 2px; }
.output-control :deep(.knob-stage),
.output-control :deep(.led-ring) { width: 79px; height: 79px; }
.output-control :deep(.knob-stage) {
  position: relative !important; display: grid; place-items: center; border-radius: 50%;
  background: radial-gradient(circle, #111216 47%, #191a1e 55%, #090a0d 68%, #292a2e 70%);
}
.output-control :deep(.hardware-knob-wrapper .knob-stage::before) { display: none; }
.output-control :deep(.led-ring) { position: absolute !important; inset: 0 !important; }
.output-control :deep(.knob-stage .knob-cap) { position: relative; width: 55px; height: 55px; z-index: 1; }
.output-control :deep(.knob-stage .knob-cap::after) {
  content: ''; position: absolute; inset: 0; border-radius: 50%; pointer-events: none;
  background: repeating-conic-gradient(#0005 0deg 1deg, #ffffff0d 2deg 3deg, transparent 4deg 7.5deg);
  mask: radial-gradient(closest-side, transparent 78%, #000 84%, #000 96%, transparent 100%);
}
.output-control::after { content: ""; position: absolute; top: 79px; left: 14px; width: 5px; height: 5px; border-radius: 50%; background: #b9bdc6; box-shadow: 48px 0 #b9bdc6; pointer-events: none; }
.rhythm-control-bank { position: absolute; inset: 0; display: block; }
.rhythm-control-bank .engraved-label { position: absolute; top: 154px; left: 765px; width: 80px; font-size: 15px; letter-spacing: .12em; }
.rhythm-control-bank :deep(.hardware-button) { position: absolute; height: 32px; padding: 0 5px; font-size: 12px; }
.rhythm-control-bank :deep([data-panel-control="rhythm-edit"]) { top: 107px; left: 760px; }
.rhythm-control-bank :deep([data-panel-control="rhythm-edit"] .button-label) {
  left: 32px; top: 6px; width: 51px; height: 17px; box-sizing: border-box;
  border: 1px solid #b8bdc5; border-left: 0; border-radius: 0 9px 9px 0; padding-right: 8px; text-align: center; font-size: 13px; line-height: 15px;
}
.rhythm-control-bank .engraved-label::before,
.rhythm-control-bank .engraved-label::after {
  content: ''; position: absolute; left: calc(50% - 5px); width: 10px; height: 6px;
  background: currentColor; clip-path: polygon(50% 0, 100% 100%, 0 100%);
}
.rhythm-control-bank .engraved-label::before { top: -9px; }
.rhythm-control-bank .engraved-label::after { bottom: -9px; transform: rotate(180deg); }
.rhythm-control-bank :deep([data-panel-control="rhythm-start"]) { left: 765px; }
.rhythm-control-bank :deep([data-panel-control="tap-tempo"]) { left: 651px; }
.rhythm-control-bank :deep(.button-label) { font-size: 12px; }
.rhythm-control-bank :deep(.transport-key .button-label) { top: 1px; }
.transport-bank :deep(.hardware-button) { position: absolute; height: 32px; }
.transport-bank :deep([data-panel-control="menu"]) { top: 38px; left: 184px; }
.transport-bank :deep([data-panel-control="loop"]) { top: 104px; left: 184px; }
.transport-bank :deep([data-panel-control="all-transport"]) { left: 15px; }
.transport-bank :deep([data-panel-control="undo-redo"]) { left: 129px; }
.transport-bank :deep(.button-label) { font-size: 12px; }

/* Fixed centers, broader passive capsule housings; no LED state override. */
.transport-bank :deep([data-panel-control="menu"] .button-label),
.transport-bank :deep([data-panel-control="loop"] .button-label) { transform: translateX(-1px) scaleX(1.07); font-size: 12px; letter-spacing: .03em; }
.transport-bank :deep(.hardware-button[data-panel-control="menu"]),
.transport-bank :deep(.hardware-button[data-panel-control="loop"]) {
  width: 94px;
  min-width: 94px;
  height: 40px;
  margin-left: -14px;
  border: 1px solid #b6bcc5;
  border-radius: 22px !important;
  padding: 0 27px 0 3px;
  box-shadow: inset 0 0 0 3px #121519, 0 2px 3px #000;
}
.transport-bank :deep([data-panel-control="menu"] .led-dot),
.transport-bank :deep([data-panel-control="loop"] .led-dot) { display: none; }
.transport-bank :deep([data-panel-control="menu"]::after),
.transport-bank :deep([data-panel-control="loop"]::after) { content: ''; position: absolute; right: 3px; width: 28px; height: 28px; border-radius: 50%; border: 2px solid #080a0d; background: radial-gradient(circle at 40% 30%,#404650,#20252c); pointer-events: none; }
.center-main-panel :deep(.transport-key.hardware-button.shape-rect) {
  top: 193px;
  width: 80px;
  min-width: 80px;
  height: 40px;
  padding: 0;
  border-radius: 24px;
  border: 3px solid transparent;
  box-shadow: inset 0 0 0 3px #11151b, 0 0 0 3px #090b0f, 0 3px 4px #000;
}
.center-main-panel :deep(.transport-key.hardware-button.shape-rect::after) {
  content: '';
  position: absolute;
  inset: -3px;
  padding: 5px;
  border-radius: inherit;
  background: var(--classic-passive-rim, linear-gradient(#c6d3e3, #a3b4c8));
  mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  mask-composite: exclude;
  pointer-events: none;
}
.center-main-panel :deep(.transport-key[data-preview-light="true"]::after) { visibility: hidden; }
.center-main-panel :deep(.transport-key .button-label) {
  font-size: 13px;
  line-height: 12px;
  transform: scaleX(1.1);
  letter-spacing: 0;
  white-space: pre;
  text-align: center;
}
.center-main-panel :deep([data-panel-control="all-transport"] .button-label) { transform: scaleX(.82); }
.center-main-panel :deep(.transport-key .led-dot) {
  position: absolute;
  inset: -3px;
  width: auto;
  height: auto;
  margin: 0;
  border-radius: inherit;
  visibility: hidden;
  transition: none;
}
.center-main-panel :deep(.transport-key[data-preview-light="true"] .led-dot) {
  visibility: visible;
  background: transparent;
  box-shadow: inset 0 0 0 var(--transport-lit-rim, 5px) var(--transport-led-color, #a9fce1),
    0 0 var(--transport-led-glow-radius, 6px) var(--transport-led-glow, rgb(20 195 126 / 60%));
  pointer-events: none;
}
.center-main-panel :deep(.transport-key[data-panel-control="all-transport"]) { --transport-lit-rim: 5.5px; }
.center-main-panel :deep(.transport-key[data-preview-light="true"] .led-dot.led-red) {
  --transport-led-color: #ffc0cf;
  --transport-led-glow: rgb(232 55 84 / 70%);
}
.center-main-panel :deep(.transport-key[data-preview-light="true"] .led-dot.led-white) {
  --transport-led-color: #d3e1f1;
  --transport-led-glow: rgb(150 180 223 / 55%);
  --transport-led-glow-radius: 5px;
}
.center-main-panel :deep(.transport-key:is([data-panel-control="tap-tempo"], [data-panel-control="rhythm-start"])[data-preview-light="true"] .led-dot) { --transport-led-color: #24f242; transition: none; }
.center-main-panel :deep([data-panel-control="tap-tempo"][data-preview-light="true"] .led-dot.led-red) { --transport-led-color: #ff3333; }
.center-main-panel :deep(.transport-key:is([data-panel-control="tap-tempo"], [data-panel-control="rhythm-start"])[data-preview-light="true"] .button-label) { color: #24f242; }
.center-main-panel :deep([data-panel-control="tap-tempo"][data-preview-light="true"][data-led-color="red"] .button-label) { color: #ff3333; }


/* Monochrome negative-polarity blue LCD. */
.lcd-display {
  --lcd-dark: #27276a;
  --lcd-ink: #eef0ff;
  --lcd-muted: var(--lcd-ink);
  --lcd-selection: var(--lcd-ink);
  --lcd-selection-ink: var(--lcd-dark);
  --lcd-line: var(--lcd-ink);
  background: var(--lcd-dark);
  color: var(--lcd-ink);
  box-shadow: none;
}
.lcd-row.top,.lcd-data-rows,.lcd-parameter-row,.lcd-track-line,.lcd-status { color: var(--lcd-ink); }
.lcd-data-row.is-selected { color: var(--lcd-selection-ink); background: var(--lcd-selection); }
.lcd-data-row.is-disabled { color: var(--lcd-muted); }

</style>
