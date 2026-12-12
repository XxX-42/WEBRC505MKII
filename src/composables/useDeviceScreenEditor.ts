import { assignmentSources, assignmentTargets, editAssignment, editMapping, panelActions, panelMapping,
  panelMemory, panelScope, panelScopes, panelSources, resetPanelPreview, setPanelScope, sourceModes, targetRange } from './useRc505PanelBindings';
import { changeRhythmPolicy, readRhythmPolicy, requestRhythmVariation, startTriggers, stopTriggers, variationChanges } from './rc505RhythmPolicy';
import { findOfficialRuntimeParameter, mergeOfficialParameterEdit, officialParameterDomain, resolveOfficialEffect } from '../audio/fx/official/parameters';
import { computed, onScopeDispose, reactive, ref, watch } from 'vue';
import { clearSetupPreview, rc505Setup, resetLocalSetup, updateRc505Setup } from './useRc505Setup';
import { DEFAULT_RC505_LOOP_STATUS_COLORS } from '../ui/rc505/rc505ControlTypes';
import { RC505_PLAY_SCREENS } from '../ui/rc505/rc505DisplayTypes';
import { clearFxKnobPreview, fxKnobMode, setFxKnobMode } from './useRc505FxKnobMode';
import { AudioEngine, type AudioDeviceInfo, type AudioDeviceSelection } from '../audio/AudioEngine';
import { NativeProjectImportIndeterminateError, NativeProjectImportOutcomeUnknownError } from '../audio/NativeBridgeClient';
import { ProjectMemory, type NativeProjectImportRecoveryOption } from '../audio/projectMemory';
import { PROJECT_ARCHIVE_LIMITS, readProjectArchiveVersion } from '../audio/projectArchive';
import type { ProjectMemoryMetadata, ProjectRecoveryMetadata } from '../audio/projectMemoryStore';
import { nativeCatalogMacroParameters } from '../audio/nativeFxCatalog';
import { nativeFxDisplayValue } from '../audio/nativeFxParameterSnapshots';
import { PREAMP_MODELS } from '../audio/preampParameters';
import { SYNTH_WAVEFORMS } from '../audio/synthParameters';
import { ROLL_DIRECTIONS, ROLL_SLICE_BEATS } from '../audio/rollParameters';
import { AUTO_RIFF_RATE_OPTIONS, AUTO_RIFF_SCALE_OPTIONS } from '../audio/autoRiffParameters';
import { HRM_AUTO_KEY_OPTIONS, HRM_AUTO_SCALE_OPTIONS } from '../audio/hrmAutoParameters';
import { STEP_SLICER_COUNT_OPTIONS, STEP_SLICER_RATE_OPTIONS } from '../audio/nativeStepSlicerParameters';
import { Transport } from '../core/Transport';
import { RHYTHM_PATTERN_CATALOG, RHYTHM_SECTIONS, RHYTHM_VARIATIONS, DRUM_KIT_CATALOG, RHYTHM_QUANTIZE_GRIDS } from '../audio/rhythm';
import type { WavSampleFormat } from '../audio/export/wavEncoder';
import { getDeviceTrackController } from './deviceTrackControllers';
import { useBrowserTrackFxState } from './useBrowserTrackFxState';
import { DEFAULT_BROWSER_INPUT_FILTER_CUTOFF, getBrowserInputFxControls, getBrowserTrackFxControls, isBrowserInputFilter, sanitizeBrowserTrackFxParameters } from './browserTrackFxParameters';
import { useDevicePanel, type DevicePanelPage } from './useDevicePanel';
import { browserFxOptionsFor, useFxPanelState, type FxSlotState } from './useFxPanelState';
import { useNativeTrackFxState } from './useNativeTrackFxState';
import { useClassicPanelPreview } from './useClassicPanelPreview';
import { usePanelFocus, type FxLocation, type FxSlotId } from './usePanelFocus';
import { useRhythmUiControls, rhythmUiState } from './rhythmUiState';
import { useTrackFxTargetState } from './useTrackFxTargetState';
import type { DeviceEditorPanel } from './createEnhancedDevicePanel';
import { useRc505Controls } from './useRc505Controls';
import { useRc505SettingFields } from './useRc505SettingFields';
import { resolveNativeFxReadback } from '../ui/rc505/Rc505FxReadback';
import { useRc505FxSwitchSettings } from './useRc505FxSwitchSettings';
import { assertTrackFxApplyConfirmed } from '../audio/TrackFxApplyStatus';
import { useRc505Memory } from './useRc505Memory';
import { readPreference, setPreference, readPedal, setPedal, readPanel, setPanel, readOutput, setOutput } from './useRc505Preferences';
import { outputIds, panelFunctions, pedalIds, pedalTargets, type PreferenceGroup, type PanelKey } from '../ui/rc505/Rc505Preferences';
import { midiMemory } from './rc505MemoryWiring';
import { midiSystem } from './deskMidiSystem';
import { assignCc, midiTargets, midiTargetLabel, targetMode, type MidiBinding } from '../audio/deskMidi';
import { useRc505LoopIndicator, type Rc505LoopIndicatorMode } from './useRc505LoopIndicator';
import { useRc505LoopStatusColors } from './useRc505LoopStatusColors';
import { RC505_LOOP_STATUS_PALETTE, type Rc505LoopStatusState } from '../ui/rc505/rc505ControlTypes';
import { fullRc505FieldValue, rc505LcdFieldText } from '../ui/rc505/Rc505LcdFieldText';
import { classicFxTypeLabel, rc505FxTypeChoices } from '../ui/rc505/rc505FxTypeChoices';
import { rememberClassicFxSelection } from '../ui/rc505/rc505FxKnob';
import { rc505FxLcdPages, rc505FxMixedEncoder } from '../ui/rc505/rc505FxLcdPages';

export type DeviceScreenFieldKind = 'number' | 'enum' | 'boolean' | 'action';

export interface DeviceScreenOption {
  label: string;
  value: number;
}

export interface DeviceScreenField {
  key: string;
  label: string;
  value: number;
  encoderValue?: number;
  kind: DeviceScreenFieldKind;
  shortLabel?: string;
  shortValue?: string;
  fullText?: string;
  options?: readonly DeviceScreenOption[];
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  previewEditable?: boolean;
  reason?: string;
  format?: (value: number) => string;
  setValue?: (value: number) => void | boolean | Promise<void | boolean>;
  activate?: () => void | boolean | Promise<void | boolean>;
}

export interface DeviceScreenEditorOptions {
  wiring?: boolean;
  surface?: 'classic' | 'enhanced';
  panel?: DeviceEditorPanel;
  loopIndicator?: ReturnType<typeof useRc505LoopIndicator>;
  loopStatusColors?: ReturnType<typeof useRc505LoopStatusColors>;
  setInputMacro?: (value: number) => void;
  setTrackMacro?: (value: number) => void;
  setInputParameter?: (group: string, key: string, value: number) => void;
  setTrackParameter?: (group: string, key: string, value: number) => void;
  preview?: () => boolean;
  confirm?: (message: string) => Promise<boolean>;
}

interface NativeImportRecoveryChoice extends NativeProjectImportRecoveryOption {
  readonly kind: 'unresolved' | 'active';
  readonly name: string;
  readonly state: 'staged' | 'pending' | 'active' | 'intent';
  readonly archiveBytes?: number;
}

const slotIds: readonly FxSlotId[] = ['A', 'B', 'C', 'D'];
const targetOptions = [
  { label: 'SHARED BANK', value: 0 },
  { label: 'TRACK 1', value: 1 },
  { label: 'TRACK 2', value: 2 },
  { label: 'TRACK 3', value: 3 },
  { label: 'TRACK 4', value: 4 },
  { label: 'TRACK 5', value: 5 },
] as const;
const loopStorageOptions = [
  { label: '768 MIB · 48 KHZ / 300 S', value: 768 * 1024 * 1024 },
  { label: '1.5 GIB · 96 KHZ / 300 S', value: 1536 * 1024 * 1024 },
  { label: '2.5 GIB · 192 KHZ / 300 S', value: 2560 * 1024 * 1024 },
] as const;
const livePitchOptions = [
  { label: 'OFF', value: 0, mode: 'OFF' },
  { label: 'LIVE MONO', value: 1, mode: 'LIVE_MONO' },
  { label: 'LIVE POLY', value: 2, mode: 'LIVE_POLY' },
] as const;
const wavFormats: readonly WavSampleFormat[] = ['pcm16', 'pcm24', 'float32'];
const wavFormatOptions = [
  { label: 'PCM 16-BIT', value: 0 },
  { label: 'PCM 24-BIT', value: 1 },
  { label: 'FLOAT 32-BIT', value: 2 },
] as const;
const pitchBendDirections = [{ label: 'UP', value: 0 }, { label: 'DOWN', value: 1 }] as const;
const rollDirectionOptions = ROLL_DIRECTIONS.map((value, index) => ({
  value,
  label: ['FORWARD', 'REVERSE', 'ALTERNATE'][index]!,
}));
const electricCharacterOptions = [
  { label: 'CLASSIC', value: 0 },
  { label: 'METALLIC', value: 1 },
  { label: 'VOCODER', value: 2 },
  { label: 'BIT-CRUSH', value: 3 },
] as const;
const vocoderCarrierOptions = [
  { label: 'NOISE', value: 0 },
  { label: 'SAW', value: 1 },
  { label: 'SQUARE', value: 2 },
] as const;

interface ParameterSpec {
  min: number;
  max: number;
  step?: number;
  options?: readonly DeviceScreenOption[];
  unit?: string;
}

const numericSpec = (min: number, max: number, step = 1, unit = ''): ParameterSpec => ({ min, max, step, unit });
const enumSpec = (options: readonly DeviceScreenOption[]): ParameterSpec => ({
  min: Math.min(...options.map((option) => option.value)),
  max: Math.max(...options.map((option) => option.value)),
  step: 1,
  options,
});

function nativeParameterStep(minimum: number, maximum: number, defaultValue: number): number {
  const range = maximum - minimum;
  const decimals = Math.min(4, Math.max(
    (String(minimum).split('.')[1] ?? '').length,
    (String(maximum).split('.')[1] ?? '').length,
    (String(Number(defaultValue.toFixed(4))).split('.')[1] ?? '').length,
    range > 0 && range <= 1 ? 2 : 0,
  ));
  return decimals ? 10 ** -decimals : 1;
}

function sequentialOptions(labels: readonly string[]): DeviceScreenOption[] {
  return labels.map((label, value) => ({ label, value }));
}

function rangeOptions(values: readonly number[], label: (value: number) => string = String): DeviceScreenOption[] {
  return values.map((value) => ({ label: label(value), value }));
}

const parameterSpecs: Readonly<Record<string, Readonly<Record<string, ParameterSpec>>>> = {
  PREAMP: {
    model: enumSpec(sequentialOptions(PREAMP_MODELS)), gainPercent: numericSpec(0, 100, 1, '%'),
    bassDb: numericSpec(-12, 12, 1, 'dB'), middleDb: numericSpec(-12, 12, 1, 'dB'),
    trebleDb: numericSpec(-12, 12, 1, 'dB'), levelDb: numericSpec(-24, 12, 1, 'dB'),
  },
  SYNTH: {
    sensitivity: numericSpec(0, 100, 1, '%'), waveform: enumSpec(sequentialOptions(SYNTH_WAVEFORMS)),
    octave: numericSpec(-24, 24, 1, 'st'), tone: numericSpec(100, 16_000, 10, 'Hz'), mix: numericSpec(0, 100, 1, '%'),
  },
  G2B: { tracking: numericSpec(0, 100, 1, '%'), blend: numericSpec(0, 100, 1, '%'), body: numericSpec(60, 1200, 1, 'Hz') },
  ROLL: {
    sliceBeats: enumSpec(rangeOptions(ROLL_SLICE_BEATS, (value) => value < 1 ? `1/${Math.round(1 / value)} NOTE` : `${value} BEAT${value === 1 ? '' : 'S'}`)),
    decayPercent: numericSpec(0, 100, 1, '%'), pitchSemitones: numericSpec(-24, 24, 1, 'st'), direction: enumSpec(rollDirectionOptions),
  },
  FREEZE: { captureLengthMs: numericSpec(2, 2000, 1, 'ms'), pitchSemitones: numericSpec(-24, 24, 1, 'st') },
  'PITCH BEND': {
    rangeSemitones: numericSpec(0, 24, 1, 'st'), timeMs: numericSpec(20, 4000, 1, 'ms'),
    direction: enumSpec(pitchBendDirections), mixPercent: numericSpec(0, 100, 1, '%'),
  },
  'HRM MANUAL': {
    voice1Interval: numericSpec(-24, 24, 1, 'st'), voice2Interval: numericSpec(-24, 24, 1, 'st'),
    panPercent: numericSpec(-100, 100, 1, '%'), mixPercent: numericSpec(0, 100, 1, '%'),
  },
  OCTAVE: {
    minus24Level: numericSpec(0, 100, 1, '%'), minus12Level: numericSpec(0, 100, 1, '%'),
    plus12Level: numericSpec(0, 100, 1, '%'), mixPercent: numericSpec(0, 100, 1, '%'),
  },
  VOCODER: { bands: numericSpec(8, 24, 1), carrier: enumSpec(vocoderCarrierOptions), mixPercent: numericSpec(0, 100, 1, '%') },
  'OSC VOC (M)': {
    waveform: enumSpec(sequentialOptions(SYNTH_WAVEFORMS)), midiChannel: numericSpec(1, 16, 1),
    octaveSemitones: numericSpec(-24, 24, 1, 'st'), mixPercent: numericSpec(0, 100, 1, '%'),
  },
  'AUTO RIFF': {
    scale: enumSpec(AUTO_RIFF_SCALE_OPTIONS.map(({ label, value }) => ({ label: label.toUpperCase(), value }))),
    rateBeats: enumSpec(rangeOptions(AUTO_RIFF_RATE_OPTIONS, (value) => value < 1 ? `1/${Math.round(1 / value)}` : `${value}`)),
    sensitivityPercent: numericSpec(0, 100, 1, '%'), mixPercent: numericSpec(0, 100, 1, '%'),
  },
  'AUTO RIFF (EXPERIMENTAL)': {
    scale: enumSpec(AUTO_RIFF_SCALE_OPTIONS.map(({ label, value }) => ({ label: label.toUpperCase(), value }))),
    rateBeats: enumSpec(rangeOptions(AUTO_RIFF_RATE_OPTIONS, (value) => value < 1 ? `1/${Math.round(1 / value)}` : `${value}`)),
    sensitivityPercent: numericSpec(0, 100, 1, '%'), mixPercent: numericSpec(0, 100, 1, '%'),
  },
  ROBOT: {
    targetPitchSemitones: numericSpec(-24, 24, 1, 'st'), formantShiftSemitones: numericSpec(-12, 12, 1, 'st'), mixPercent: numericSpec(0, 100, 1, '%'),
  },
  'ROBOT (EXPERIMENTAL)': {
    targetPitchSemitones: numericSpec(-24, 24, 1, 'st'), formantShiftSemitones: numericSpec(-12, 12, 1, 'st'), mixPercent: numericSpec(0, 100, 1, '%'),
  },
  'HRM AUTO (M)': {
    key: enumSpec(HRM_AUTO_KEY_OPTIONS.map(({ label, value }) => ({ label, value }))),
    scale: enumSpec(HRM_AUTO_SCALE_OPTIONS.map(({ label, value }) => ({ label: label.toUpperCase(), value }))),
    midiChannel: numericSpec(1, 16, 1), mixPercent: numericSpec(0, 100, 1, '%'),
  },
  ELECTRIC: {
    character: enumSpec(electricCharacterOptions), pitchSnapPercent: numericSpec(0, 100, 1, '%'),
    toneHz: numericSpec(100, 16_000, 10, 'Hz'), mixPercent: numericSpec(0, 100, 1, '%'),
  },
  'STEP SLICER': {
    step_count: enumSpec(rangeOptions(STEP_SLICER_COUNT_OPTIONS)),
    rate_beats: enumSpec(rangeOptions(STEP_SLICER_RATE_OPTIONS, (value) => value < 1 ? `1/${Math.round(1 / value)}` : `${value}`)),
    depth_percent: numericSpec(0, 100, 1, '%'), pan_depth_percent: numericSpec(0, 100, 1, '%'),
    filter_hz: numericSpec(20, 20_000, 10, 'Hz'),
    ...Object.fromEntries(Array.from({ length: 16 }, (_, index) => [`step_${String(index + 1).padStart(2, '0')}`, numericSpec(0, 100, 1, '%')])),
  },
};

const friendlyKey = (key: string) => key
  .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
  .replace(/[_-]+/g, ' ')
  .toUpperCase();

function chunks(items: DeviceScreenField[], size = 4): DeviceScreenField[][] {
  const pages: DeviceScreenField[][] = [];
  for (let offset = 0; offset < items.length; offset += size) pages.push(items.slice(offset, offset + size));
  return pages.length ? pages : [[]];
}

function eventConfirmation(message: string, surface: 'classic' | 'enhanced' = 'enhanced'): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  return new Promise((resolve) => {
    window.dispatchEvent(new CustomEvent('rc505-request-confirmation', { detail: { message, surface, resolve } }));
  });
}

const MONITORING_WARNING = [
  'WARNING: FEEDBACK RISK!',
  '',
  'Enabling THRU routes microphone audio to the speakers.',
  'Use headphones only. Speakers can cause loud feedback.',
  '',
  'Enable THRU?',
].join('\n');

/**
 * Owns the page content shown on the device LCD. Every editable control uses
 * the existing engine/composable path so Browser and Native retain their own
 * capability checks and status semantics.
 */
export function useDeviceScreenEditor(options: DeviceScreenEditorOptions = {}) {
  const device = options.panel ?? useDevicePanel();
  const semanticMemory = useRc505Memory();
  const loopIndicator = options.loopIndicator ?? useRc505LoopIndicator();
  const loopStatusColors = options.loopStatusColors ?? useRc505LoopStatusColors();
  const classic = options.surface === 'classic';
  const previewFx = classic && options.preview ? useClassicPanelPreview().fx : undefined;
  const panelKey = ref(0);
  const assignIndex = ref(0);
  const inPreview = () => previewFx !== undefined && options.preview?.() === true;
  if (previewFx) {
    const clearPreview = () => { clearFxKnobPreview(); clearSetupPreview(); resetPanelPreview(); };
    watch(inPreview, clearPreview, { flush: 'sync' });
    onScopeDispose(clearPreview);
  }
  const fxTargets = (location: FxLocation) => inPreview() ? previewFx?.[location] : undefined;
  const fxOptions = (location: FxLocation) => {
    const preview = fxTargets(location);
    if (preview) {
      const current = preview.slot.value?.type;
      return browserFxOptionsFor(location, preview.selected.value, current);
    }
    return location === 'input' ? input.fxOptions.value : trackFx.fxOptions.value;
  };
  const controls = useRc505Controls();
  const confirmAction = options.confirm ?? ((message: string) => eventConfirmation(message, options.surface ?? 'enhanced'));
  const focus = usePanelFocus();
  const engine = AudioEngine.getInstance();
  const projectMemory = new ProjectMemory(engine);
  const input = useFxPanelState('input');
  const sharedTrackFx = useFxPanelState('track');
  const trackFx = useTrackFxTargetState({ sharedOnly: classic });
  const browserTrack = useBrowserTrackFxState();
  const nativeTrack = useNativeTrackFxState();
  const rhythm = useRhythmUiControls({ initializeOnMount: false });
  const active = computed(() => !['home', 'mixer'].includes(device.state.page));
  const selectedFieldIndex = ref(0);
  const fxStepSelection = reactive({ input: 1, track: 1 });
  const statusText = ref('');
  const editPending = ref(false);
  const memorySlot = ref(1);
  const memoryName = ref('MEMORY 01');
  const memoryNotice = ref('PCM + BPM + LOOP/SIGNATURE · ARCHIVE VERSION SHOWN ON SAVE/EXPORT');
  const nativeImportRecoveryOptions = ref<readonly NativeProjectImportRecoveryOption[]>([]);
  const selectedNativeImportOperationId = ref<string | null>(null);
  const nativeImportInFlight = ref(false);
  const memorySlots = ref<readonly ProjectMemoryMetadata[]>([]);
  const nativeImportRecovery = ref<ProjectRecoveryMetadata | null>(null);
  const nativeImportRecoveryChoices = computed<readonly NativeImportRecoveryChoice[]>(() => {
    const choices: NativeImportRecoveryChoice[] = nativeImportRecoveryOptions.value.map((option) => ({
      ...option,
      kind: 'unresolved',
      name: option.recovery?.name ?? 'Native Memory operation',
      state: option.recovery?.state ?? 'intent',
      ...(option.recovery ? { archiveBytes: option.recovery.archiveBytes } : {}),
    }));
    const active = nativeImportRecovery.value;
    if (active && !choices.some((choice) => choice.operationId === active.operationId)) {
      choices.push({ operationId: active.operationId, createdAt: active.savedAt, recovery: active,
        kind: 'active', name: active.name, state: 'active', archiveBytes: active.archiveBytes,
        ...(active.sourceHostIncarnationId ? { hostIncarnationId: active.sourceHostIncarnationId } : {}),
        ...(active.generation === undefined ? {} : { generation: active.generation }) });
    }
    return choices;
  });
  const selectedNativeImportRecoveryChoice = computed(() => nativeImportRecoveryChoices.value
    .find((choice) => choice.operationId === selectedNativeImportOperationId.value) ?? null);
  const memoryStorageReady = ref(typeof indexedDB !== 'undefined');
  let memoryMetadataRevision = 0;
  let editRevision = 0;
  const settings = reactive({
    selection: null as AudioDeviceSelection | null,
    loading: false,
    loaded: false,
    error: '',
    loopbackRunning: false,
  });
  const statusRevision = ref(0);
  const unsubscribeStatus = engine.onStatusChange(() => { statusRevision.value += 1; });
  if (unsubscribeStatus) onScopeDispose(unsubscribeStatus);

  const currentInputSlot = computed(() => inPreview() ? previewFx!.input.slot.value ?? null : input.slots.value.find((slot) => slot.id === input.activeSlot.value) ?? input.slots.value[0] ?? null);
  const currentTrackFx = computed(() => inPreview() ? previewFx!.track.slot.value ?? null : trackFx.activeFx.value);
  const currentTrackId = computed(() => focus.state.currentTrackId);
  const currentTrackController = computed(() => getDeviceTrackController(currentTrackId.value));
  const bounceSettingsBusy = () => {
    // Track controllers poll render state; reading their revisions keeps the
    // LCD disabled state current when a different track starts recording.
    for (let id = 1; id <= 5; id += 1) getDeviceTrackController(id)?.runtimeRevision.value;
    return engine.tracks.some((track) => (track as { historyBusy?: boolean }).historyBusy
      || track.state === 'RECORDING' || track.state === 'OVERDUBBING');
  };
  const nameCursor = ref(0);
  const pageIndex = computed(() => {
    const view = classic ? useDevicePanel().classicState.value.view : null;
    if (view?.kind === 'editor' && (view.target === 'input-fx' || view.target === 'track-fx')) return view.pageIndex;
    return device.state.editorPageIndex;
  });
  const pageCount = computed(() => device.state.editorPageCount);
  const fieldOptions = (labels: readonly string[]): DeviceScreenOption[] => labels.map((label, value) => ({ label, value }));

  // Keep confirmed LCD values separate from the relative encoders' latest targets.
  // Only the editor that issued a write may keep turning through its pending ACK.
  const dialWrites = reactive(new Map<string, { target: number; done: Promise<void> }>());
  const dialIdentity = () => engine.getMixerControlIdentity?.() ?? engine.getMode?.();
  const rc505Bindings = useRc505SettingFields(engine, inPreview, () => currentTrackId.value,
    () => { statusRevision.value; return String(dialIdentity()); }, () => semanticMemory.state.busy);
  const dialKey = (field: string) => `${dialIdentity()}:${currentTrackId.value}:${field}`;
  watch([() => device.state.page, pageIndex, currentTrackId, () => semanticMemory.state.busy,
    () => { statusRevision.value; return dialIdentity(); }], () => dialWrites.clear(), { flush: 'sync' });
  onScopeDispose(() => dialWrites.clear());

  function submitDial(key: string, value: number, write: (target: number) => Promise<void>): Promise<void> {
    const current = dialWrites.get(key);
    if (current) {
      current.target = value;
      return current.done;
    }
    const entry = reactive({ target: value, done: Promise.resolve() });
    const mode = engine.getMode();
    const identity = dialIdentity();
    dialWrites.set(key, entry);
    entry.done = (async () => {
      try {
        let sent: number;
        do {
          sent = entry.target;
          await write(sent);
        } while (dialWrites.get(key) === entry && entry.target !== sent && !semanticMemory.state.busy
          && mode === engine.getMode() && identity === dialIdentity() && !inPreview());
      } finally {
        if (dialWrites.get(key) === entry) dialWrites.delete(key);
      }
    })();
    return entry.done;
  }

  async function runEdit(action: () => void | boolean | Promise<void | boolean>): Promise<void> {
    if (semanticMemory.state.busy) { statusText.value = 'MEMORY BUSY'; return; }
    const revision = ++editRevision;
    statusText.value = '';
    editPending.value = true;
    try {
      if (await action() === false) throw new Error('The audio runtime did not accept this control.');
      statusRevision.value += 1;
      if (revision === editRevision) statusText.value = '';
    } catch (error) {
      if (revision === editRevision) statusText.value = error instanceof Error ? error.message : String(error);
    } finally {
      if (revision === editRevision) editPending.value = false;
    }
  }

  function makeEnumField(
    key: string,
    label: string,
    value: number,
    fieldOptions: readonly DeviceScreenOption[],
    setValue: (value: number) => void | boolean | Promise<void | boolean>,
    extra: Partial<DeviceScreenField> = {},
  ): DeviceScreenField {
    return { key, label, value, kind: 'enum', options: fieldOptions, setValue, ...extra };
  }

  function makeNumberField(
    key: string,
    label: string,
    value: number,
    setValue: (value: number) => void | boolean | Promise<void | boolean>,
    extra: Partial<DeviceScreenField> = {},
  ): DeviceScreenField {
    return { key, label, value, kind: 'number', step: 1, setValue, ...extra };
  }

  function makeBooleanField(
    key: string,
    label: string,
    value: boolean,
    setValue: (value: boolean) => void | boolean | Promise<void | boolean>,
    extra: Partial<DeviceScreenField> = {},
  ): DeviceScreenField {
    return { key, label, value: value ? 100 : 0, kind: 'boolean', min: 0, max: 100, step: 100, options: [{ label: 'OFF', value: 0 }, { label: 'ON', value: 100 }], format: (next) => next >= 50 ? 'ON' : 'OFF', setValue: (next) => setValue(next >= 50), ...extra };
  }

  function makeActionField(
    key: string,
    label: string,
    activate: () => void | boolean | Promise<void | boolean>,
    extra: Partial<DeviceScreenField> = {},
  ): DeviceScreenField {
    return { key, label, value: 0, kind: 'action', activate, ...extra };
  }

  function selectSlot(target: 'input' | 'track', index: number): void {
    const slot = slotIds[index];
    if (!slot) return;
    const preview = fxTargets(target);
    if (preview) { preview.selected.value = slot; return; }
    if (target === 'input') input.selectSlot(slot);
    else trackFx.selectSlot(slot);
  }

  function setFxType(target: 'input' | 'track', index: number): void {
    const source = fxOptions(target);
    const type = source[index];
    if (!type) return;
    if (target === 'input') {
      const slot = currentInputSlot.value;
      if (slot) slot.type = type;
      return;
    }
    trackFx.setType(type);
  }

  function fxTypeField(target: FxLocation, slot: Pick<FxSlotState, 'id' | 'type'>, extra: Partial<DeviceScreenField>) {
    const types = fxOptions(target);
    if (!classic) {
      return makeEnumField('type', 'EFFECT TYPE', Math.max(0, types.indexOf(slot.type)), fieldOptions(types),
        index => setFxType(target, index), extra);
    }

    const index = slotIds.indexOf(slot.id);
    const row = slot as FxSlotState;
    const named = row.namedParametersByType?.[slot.type];
    const { choices, selected } = rc505FxTypeChoices(types, target, index, slot.type, named);
    const currentLabel = classicFxTypeLabel(slot.type, named);
    return makeEnumField('type', 'FX TYPE', selected, fieldOptions(choices.map(choice => choice.label)), value => {
      const choice = choices[value];
      if (!choice || extra.disabled) return false;
      const sameType = row.type === choice.type;
      if (choice.variant !== undefined) {
        const current = row.namedParametersByType?.[choice.type] ?? {};
        if (current.official_variant !== choice.variant) {
          const next = mergeOfficialParameterEdit(current, 'official_variant', choice.variant);
          if (!inPreview() && engine.getMode() === 'native') {
            if (sameType) return target === 'input' ? input.setNativeNamedParameters(index, next) : trackFx.setSharedNativeNamedParameters(next);
            if (!engine.getNativeCatalogFxParameterSchema(choice.type, target, 0, next, index)
              ?.parameters.some(parameter => parameter.id === 'official_variant')) return false;
          }
          row.namedParametersByType = { ...row.namedParametersByType, [choice.type]: next };
        }
      }
      if (!sameType) {
        rememberClassicFxSelection(row);
        if (target === 'input' && engine.getMode() === 'browser' && isBrowserInputFilter(choice.type)) {
          row.value = row.namedParametersByType?.[choice.type]?.official_cutoff ?? DEFAULT_BROWSER_INPUT_FILTER_CUTOFF;
        }
        row.type = choice.type;
      }
      return true;
    }, { ...extra, disabled: extra.disabled || !choices.length, format: value => choices[value]?.label ?? currentLabel });
  }

  function fxBaseFields(target: 'input' | 'track'): DeviceScreenField[] {
    const preview = fxTargets(target);
    if (preview) {
      const slot = preview.slot.value;
      if (!slot) return [];
      const empty = !slot.type || slot.type === 'NONE';
      return [
        makeEnumField('slot', 'SLOT', slotIds.indexOf(slot.id), fieldOptions(slotIds), index => selectSlot(target, index), { previewEditable: true }),
        fxTypeField(target, slot, { previewEditable: true }),
        makeNumberField('amount', 'AMOUNT', slot.value, value => { slot.value = value; },
          { min: 0, max: 100, step: 1, disabled: empty, previewEditable: true }),
        makeBooleanField('active', 'ACTIVE', slot.active, value => { slot.active = value; }, { disabled: empty, previewEditable: true }),
      ];
    }
    if (target === 'input') {
      const slot = currentInputSlot.value;
      if (!slot) return [];
      const currentIndex = Math.max(0, slotIds.indexOf(slot.id));
      return [
        makeEnumField('slot', 'SLOT', currentIndex, fieldOptions(slotIds), (index) => selectSlot('input', index)),
        fxTypeField('input', slot, {
          disabled: input.fxDisabled.value,
          reason: input.fxDisabled.value ? input.fxUnavailableReason.value || 'Input FX is unavailable on this runtime.' : undefined,
        }),
        makeNumberField('amount', 'AMOUNT', slot.value, (value) => {
          if (input.fxDisabled.value || slot.type === 'NONE' || !slot.type) return;
          if (options.setInputMacro) options.setInputMacro(value);
          else slot.value = Math.max(0, Math.min(100, value));
        }, { min: 0, max: 100, step: 1, disabled: input.fxDisabled.value || slot.type === 'NONE' || !slot.type, reason: slot.type === 'NONE' ? 'Select an effect first.' : input.fxUnavailableReason.value }),
        makeBooleanField('active', 'ACTIVE', slot.active, (enabled) => { if (!input.fxDisabled.value && slot.type && slot.type !== 'NONE') slot.active = enabled; }, {
          disabled: input.fxDisabled.value || slot.type === 'NONE' || !slot.type,
          reason: slot.type === 'NONE' ? 'Select an effect first.' : input.fxUnavailableReason.value,
        }),
      ];
    }

    const fx = currentTrackFx.value;
    if (!fx) return [];
    const targetIndex = typeof trackFx.target.value === 'number' ? trackFx.target.value : 0;
    const selectableTargets = targetOptions.filter((option) => {
      if (option.value === 0) return true;
      if (engine.getMode() === 'native') {
        const nativeOptions = engine.getNativeCatalogFxOptions('track', option.value)
          .filter((type) => type !== 'VINYL FLICK' && type !== 'VINYL FLICK (EXPERIMENTAL)' && type !== 'BEAT SHIFT');
        return engine.isTrackAvailable(option.value) && nativeOptions.length > 0;
      }
      const capabilities = engine.getTrackCapabilities(option.value);
      return capabilities.isAvailable && capabilities.supportsTrackFx;
    });
    return [
      makeEnumField('target', 'FX TARGET', targetIndex, selectableTargets, (value) => { trackFx.selectTarget(value === 0 ? 'shared' : value); }, {
        reason: 'Only tracks exposing independent Track FX are listed.',
      }),
      makeEnumField('slot', 'SLOT', Math.max(0, slotIds.indexOf(trackFx.activeSlot.value)), fieldOptions(slotIds), (index) => selectSlot('track', index)),
      fxTypeField('track', fx, {
        disabled: trackFx.fxDisabled.value,
        reason: trackFx.fxUnavailableReason.value,
      }),
      makeNumberField('amount', 'AMOUNT', fx.value, (value) => {
        if (trackFx.fxDisabled.value || trackFx.activeFxIsEmpty.value) return;
        if (options.setTrackMacro) options.setTrackMacro(value);
        else trackFx.setValue(value);
      }, { min: 0, max: 100, step: 1, disabled: trackFx.fxDisabled.value || trackFx.activeFxIsEmpty.value, reason: trackFx.activeFxIsEmpty.value ? 'Select an effect first.' : trackFx.fxUnavailableReason.value }),
      makeBooleanField('active', 'ACTIVE', fx.active, (enabled) => { trackFx.setActive(enabled); }, {
        disabled: trackFx.fxDisabled.value || trackFx.activeFxIsEmpty.value,
        reason: trackFx.activeFxIsEmpty.value ? 'Select an effect first.' : trackFx.fxUnavailableReason.value,
      }),
    ];
  }

  function sharedParameterFields(
    location: 'input' | 'track',
    slot: FxSlotState,
    params: Record<string, unknown>,
  ): DeviceScreenField[] {
    const group = parameterObjectKey(slot.type);
    const preview = inPreview();
    const callback = location === 'input' ? options.setInputParameter : options.setTrackParameter;
    if (!group) return [];
    const output: DeviceScreenField[] = [];
    for (const [key, raw] of Object.entries(params)) {
      const spec = parameterSpecs[slot.type]?.[key];
      const isBoolean = typeof raw === 'boolean';
      const numericValue = isBoolean ? (raw ? 100 : 0) : raw;
      if (typeof numericValue !== 'number' || !Number.isFinite(numericValue)) continue;
      const unsupported = !spec;
      const disabled = (!preview && !callback) || unsupported;
      const reason = !callback
        ? 'This detailed control is not wired to the LCD parameter controller.'
        : unsupported ? 'No verified range or choice list exists for this effect parameter.' : '';
      const fieldKey = location === 'input' ? `input-${key}` : `track-shared-${key}`;
      const setNumeric = (value: number) => {
        if (preview) params[key] = isBoolean ? value >= 50 : value;
        else callback?.(group, key, value);
      };
      if (isBoolean) {
        output.push(makeBooleanField(fieldKey, friendlyKey(key), raw, (value) => setNumeric(value ? 100 : 0), {
          disabled, reason, previewEditable: preview,
        }));
      } else if (spec?.options) {
        output.push(makeEnumField(fieldKey, friendlyKey(key), numericValue, spec.options, setNumeric, {
          min: spec.min, max: spec.max, step: spec.step ?? 1, disabled, reason, previewEditable: preview,
        }));
      } else {
        output.push(makeNumberField(fieldKey, friendlyKey(key), numericValue, setNumeric, {
          ...(spec ? { min: spec.min, max: spec.max, step: spec.step ?? 1 } : {}),
          ...(spec?.unit ? { format: (value: number) => `${value}${spec.unit === '%' ? '%' : ` ${spec.unit}`}` } : {}),
          disabled, reason, previewEditable: preview,
        }));
      }
    }
    return output;
  }

  function nativeCatalogParameterFields(
    location: 'input' | 'track',
    slot: FxSlotState,
    slotIndex: number,
    applyOverrides: (parameters: Record<string, number>) => boolean,
    pending: boolean,
  ): DeviceScreenField[] {
    const schema = engine.getNativeCatalogFxParameterSchema(slot.type, location, 0, slot.namedParametersByType?.[slot.type] ?? {}, slotIndex);
    if (!schema) {
      return [makeActionField(`native-${location}-schema-unavailable`, 'NAMED CONTROLS UNAVAILABLE', () => false, {
        disabled: true,
        reason: 'This Native host does not advertise a valid parameter schema. Ranges are not guessed.',
      })];
    }
    if (schema.parameters.length === 0) {
      return [makeActionField(`native-${location}-parameters-unavailable`, 'NO NAMED CONTROLS', () => false, {
        disabled: true,
        reason: `The Native host advertises no named controls for ${slot.type}.`,
      })];
    }
    const type = slot.type;
    const bank = location === 'input' ? input : sharedTrackFx;
    const overrides = slot.namedParametersByType?.[type] ?? {};
    // Keep persisted values and the live encoder target separate. Subsequent
    // detents build on the latest submitted value, not the last host poll.
    const target = bank.nativeNamedParameterTarget(slotIndex);
    const officialEffect = classic ? resolveOfficialEffect(slot.type, overrides) : undefined;
    const macro = nativeCatalogMacroParameters(slot.type, slot.value);
    const runtime = location === 'input' ? input.runtimeStatus.value : trackFx.runtimeStatus.value;
    const needsRestart = runtime?.pendingRestart === true;
    const waitForAck = runtime?.outcomeUnknown === true ||
      (!target && (pending || (runtime?.pendingApply === true && !runtime.bypassOnlyPending)));
    const disabled = needsRestart || waitForAck;
    const reason = needsRestart
      ? 'Restart Native audio to apply the selected effect before editing named controls.'
      : waitForAck ? 'Wait for the current Native ACK or status reconciliation before editing again.' : '';
    const fields: DeviceScreenField[] = [];
    for (const descriptor of schema.parameters) {
      const confirmed = nativeFxDisplayValue(overrides[descriptor.id] ?? macro[descriptor.id] ?? descriptor.defaultValue);
      const encoderValue = nativeFxDisplayValue(target?.[descriptor.id] ?? confirmed);
      // Enhanced inputs bind directly to value. Classic projects encoderValue onto the LCD.
      const currentValue = classic ? confirmed : encoderValue;
      if (!Number.isFinite(currentValue)) continue;
      const setParameter = (next: number) => {
        if (next < descriptor.minimum || next > descriptor.maximum ||
            (descriptor.discrete && !descriptor.discreteValues?.includes(next))) return false;
        if (slot.type !== type || bank.slots.value[slotIndex] !== slot || bank.activeSlot.value !== slot.id) return false;
        const latest = bank.nativeNamedParameterTarget(slotIndex) ?? slot.namedParametersByType?.[type] ?? {};
        return applyOverrides(mergeOfficialParameterEdit(latest, descriptor.id, next));
      };
      const key = `native-${location}-${slotIndex}-${descriptor.id}`;
      if (classic && descriptor.id === 'official_variant') continue;
      const parameter = findOfficialRuntimeParameter(officialEffect, descriptor.id);
      const range = parameter && officialParameterDomain(parameter).range;
      const modes = descriptor.options?.filter(({ value }) => value >= descriptor.minimum && value <= descriptor.maximum);
      if (!descriptor.discrete && parameter && range && modes?.length &&
          range.min <= descriptor.maximum && range.max >= descriptor.minimum) {
        const encoder = rc505FxMixedEncoder(
          { min: Math.max(range.min, descriptor.minimum), max: Math.min(range.max, descriptor.maximum), step: range.step },
          modes,
          parameter.values_raw.startsWith(modes[0]!.label),
        );
        fields.push(makeNumberField(key, descriptor.label, encoder.position(currentValue), index => setParameter(encoder.valueAt(index)), {
          disabled, reason, min: 0, max: encoder.max, step: 1, encoderValue: encoder.position(encoderValue),
          format: index => encoder.labelAt(index) ?? `${encoder.valueAt(index)} ${descriptor.unit ?? ''}`.trimEnd(),
        }));
        continue;
      }
      if (descriptor.discrete && descriptor.discreteValues?.length) {
        fields.push(makeEnumField(
          key,
          descriptor.label,
          currentValue,
          descriptor.discreteValues.map((choice) => ({ label: descriptor.options?.find(option => option.value === choice)?.label ?? String(choice), value: choice })),
          setParameter,
          { min: descriptor.minimum, max: descriptor.maximum, step: 1, disabled, reason, encoderValue },
        ));
      } else {
        fields.push(makeNumberField(
          key,
          descriptor.label,
          currentValue,
          setParameter,
          {
            min: descriptor.minimum,
            max: descriptor.maximum,
            step: descriptor.step ?? nativeParameterStep(descriptor.minimum, descriptor.maximum, descriptor.defaultValue),
            encoderValue,
            disabled,
            reason,
          },
        ));
      }
    }
    if (Object.keys(overrides).length > 0) {
      fields.push(makeActionField(`native-${location}-${slotIndex}-reset-named`, 'RESET NAMED OVERRIDES', () => applyOverrides({}), {
        disabled: disabled || pending,
        reason,
      }));
    }
    return fields;
  }

  function browserNamedFxFields(location: 'input' | 'track', slot: FxSlotState, slotIndex: number): DeviceScreenField[] {
    const type = slot.type;
    const current = slot.namedParametersByType?.[type] ?? {};
    const effect = resolveOfficialEffect(type, current);
    const controlParameters = effect?.name === 'STEP SLICER'
      ? { ...current, official_step_index: fxStepSelection[location] }
      : current;
    const browserType = inPreview() && type === 'REVERB (FDN16)' ? 'FDN8 REVERB' : type;
    const controls = location === 'input'
      ? getBrowserInputFxControls(browserType, controlParameters, slotIndex)
      : getBrowserTrackFxControls(browserType, controlParameters, slotIndex, 'shared');
    return controls.filter(control => control.key.startsWith('official_') && control.key !== 'official_variant').map(control => {
      const previewEditable = inPreview();
      const disabled = !previewEditable && (location === 'input' ? input.fxDisabled.value : trackFx.fxDisabled.value);
      const reason = disabled ? (location === 'input' ? input.fxUnavailableReason.value : trackFx.fxUnavailableReason.value) : undefined;
      const useInputFilterMacro = location === 'input' && control.key === 'official_cutoff' && isBrowserInputFilter(type);
      const value = current[control.key] ?? (useInputFilterMacro ? slot.value : control.defaultValue);
      const setter = (next: number): boolean => {
        const selected = location === 'input' ? currentInputSlot.value : currentTrackFx.value;
        if (selected !== slot || slot.type !== type || inPreview() !== previewEditable) return false;
        const latest = slot.namedParametersByType?.[type] ?? {};
        const values = sanitizeBrowserTrackFxParameters(browserType, mergeOfficialParameterEdit(latest, control.key, next));
        if (values[control.key] !== next) return false;
        slot.namedParametersByType = { ...slot.namedParametersByType, [type]: values };
        return true;
      };
      const key = `${location}-${control.key}`;
      const label = control.label.replace(/^RC · /, '');
      const limits = { min: control.min, max: control.max, step: control.step, disabled, reason, previewEditable };
      if (control.specialOptions?.length) {
        const parameter = findOfficialRuntimeParameter(effect, control.key);
        const range = parameter && officialParameterDomain(parameter).range;
        if (range) {
          const encoder = rc505FxMixedEncoder(range, control.specialOptions, parameter.values_raw.startsWith(control.specialOptions[0]!.label));
          return makeNumberField(key, label, encoder.position(value), index => setter(encoder.valueAt(index)), {
            disabled, reason, previewEditable, min: 0, max: encoder.max, step: 1,
            format: index => encoder.labelAt(index) ?? `${encoder.valueAt(index)} ${control.unit}`.trimEnd(),
          });
        }
      }
      return control.options?.length
        ? makeEnumField(key, label, value, control.options, setter, limits)
        : makeNumberField(key, label, value, setter, {
            ...limits,
            format: (next) => control.specialOptions?.find(option => option.value === next)?.label
              ?? (control.unit && control.unit !== '0–1' ? `${next} ${control.unit}` : String(next)),
          });
    });
  }

  function classicSharedFxPages(location: 'input' | 'track', slot: FxSlotState, base: DeviceScreenField[], legacy: DeviceScreenField[]): DeviceScreenField[][] {
    const isNative = !inPreview() && engine.getMode() === 'native';
    const slotIndex = slotIds.indexOf(slot.id);
    const selectEffect = base.find(field => field.key === 'type');
    if (!selectEffect || slotIndex < 0) return [];
    const currentLabel = fullRc505FieldValue(selectEffect);
    const effectField = { ...selectEffect, label: 'FX TYPE', shortLabel: 'FX\nTYPE',
      shortValue: currentLabel === 'NONE' ? '' : currentLabel.replace(/^TAPE ECHO([12])$/, 'TAPE\nECHO$1').replace(/ \(LEGACY\)$/, '') };
    const [, switchMode] = switchModeFields(location, slot.id);
    const settings = [slotSwitchField(location, slot, slotIndex), switchMode!,
      makeActionField('fx-insert', 'INSERT', () => false, {
        disabled: true, shortValue: '--', reason: 'The current runtime has no confirmed per-slot INSERT routing.',
      })];
    const extension = base.filter(field => field !== selectEffect && field.key !== 'active');
    if (!slot.type || slot.type === 'NONE') return [settings, [effectField], ...chunks(extension).filter(page => page.length)];
    const named = isNative
      ? nativeCatalogParameterFields(location, slot, slotIndex,
          parameters => location === 'input'
            ? input.setNativeNamedParameters(slotIndex, parameters)
            : trackFx.setSharedNativeNamedParameters(parameters),
          location === 'input' ? input.nativeNamedParametersPending.value : trackFx.nativeNamedParametersPending.value)
      : browserNamedFxFields(location, slot, slotIndex);
    const effect = slot.type === 'REVERB' ? undefined : resolveOfficialEffect(slot.type, slot.namedParametersByType?.[slot.type]);
    const parameterByKey = new Map<string, DeviceScreenField>();
    for (const field of named) {
      const runtimeKey = /official_[a-z0-9_]+$/.exec(field.key)?.[0];
      const parameter = runtimeKey && findOfficialRuntimeParameter(effect, runtimeKey);
      if (parameter && parameter.key === 'step_level' && runtimeKey !== `official_step_level_${fxStepSelection[location]}`) continue;
      if (!parameter) continue;
      const unit = officialParameterDomain(parameter).unit;
      const entry: DeviceScreenField = {
        ...field, label: parameter.name,
        ...(effect?.name === 'LPF' && parameter.key === 'resonance' ? { shortLabel: 'RESO-\nNANCE' } : {}),
        ...(field.kind === 'number' && !field.format ? { format: (value: number) => unit ? String(value) + ' ' + unit : String(value) } : {}),
      };
      entry.fullText = [parameter.name + ': ' + fullRc505FieldValue({ ...entry, value: entry.encoderValue ?? entry.value }), parameter.values_raw, parameter.notes,
        parameter.condition, field.reason].filter(Boolean).join('\n');
      parameterByKey.set(parameter.key, entry);
    }
    const pages = effect ? rc505FxLcdPages(effect, location).map(page => page.fields.map(key => {
      if (key === 'fx-type') return effectField;
      if (key === 'step-index') return makeNumberField(key, 'STEP', fxStepSelection[location], next => {
        fxStepSelection[location] = next;
        return true;
      }, { min: 1, max: 16, disabled: !parameterByKey.has('step_level'), previewEditable: inPreview() });
      return parameterByKey.get(key) ?? makeActionField(`unavailable-${key}`, effect.parameters.find(parameter => parameter.key === key)!.name, () => false,
        { disabled: true, shortValue: '--', reason: 'The current audio runtime and FX slot do not expose this official parameter.' });
    })) : [[effectField]];
    const nativeExtensions = isNative && legacy.length === 0 ? named.filter(field => !field.key.includes('-official_')) : [];
    return [settings, ...pages, ...chunks(extension), ...chunks([...legacy, ...nativeExtensions])].filter(page => page.length);
  }

  function inputFxFields(): DeviceScreenField[][] {
    const slot = currentInputSlot.value;
    const base = fxBaseFields('input');
    const details: DeviceScreenField[] = [];
    if (slot && slot.type && slot.type !== 'NONE') {
      const paramName = inputParameterObjectKey(slot);
      const params = paramName ? slot[paramName] as Record<string, unknown> | undefined : undefined;
      if (!classic && engine.getMode() === 'native' && !params) {
        const slotIndex = input.slots.value.findIndex((candidate) => candidate.id === slot.id);
        if (slotIndex >= 0) details.push(...nativeCatalogParameterFields(
          'input', slot, slotIndex,
          (parameters) => input.setNativeNamedParameters(slotIndex, parameters),
          input.nativeNamedParametersPending.value,
        ));
      } else if (params) details.push(...sharedParameterFields('input', slot, params));
    }
    if (classic && slot) return classicSharedFxPages('input', slot, base, details);
    return [base, ...chunks(details), ...(slot ? [switchModeFields('input', slot.id)] : [])].filter((page, index) => index === 0 || page.length > 0);
  }

  function slotSwitchField(location: FxLocation, slot: FxSlotState, index: number): DeviceScreenField {
    const preview = fxTargets(location);
    const bank = location === 'input' ? input : sharedTrackFx;
    const native = !preview && engine.getMode() === 'native'
      ? resolveNativeFxReadback(engine.getNativeCatalogFxSlotStatus(location, index))
      : null;
    const browser = !preview && !native ? engine.getBrowserSharedFxSnapshot(location)?.[index] : undefined;
    const confirmed = preview ? slot.active : native ? native.activeLabel === 'ON' : browser?.active === true;
    const unavailable = slot.type === 'NONE' || (!preview && (bank.fxDisabled.value || (native ? native.disabled : browser?.state !== 'ready')));
    const write = (enabled: boolean): boolean => {
      const slots = preview?.slots.value ?? bank.slots.value;
      if (unavailable || semanticMemory.state.busy || slots[index] !== slot) return false;
      if (enabled) {
        const settings = useRc505FxSwitchSettings(engine.getMode(), location, preview?.bank.value);
        const mode = (preview?.switches[preview.bank.value] ?? settings.state.settings).mode;
        if (mode === 'SINGLE') slots.forEach(other => { if (other !== slot) other.active = false; });
      }
      slot.active = enabled;
      return true;
    };
    return makeBooleanField('fx-slot-sw', 'SW', confirmed, write, {
      previewEditable: !!preview, disabled: unavailable, shortValue: unavailable ? '--' : undefined,
      reason: native?.reason || (unavailable ? 'Select a supported FX and wait for confirmed runtime state.' : ''),
      activate: () => write(!confirmed),
    });
  }

  function switchModeFields(location: 'input' | 'track', slot: FxSlotId): DeviceScreenField[] {
    const preview = fxTargets(location);
    const bank = preview?.bank.value;
    const configuration = useRc505FxSwitchSettings(engine.getMode(), location, bank);
    const value = preview && bank ? preview.switches[bank] ?? configuration.state.settings : configuration.state.settings;
    const disabled = !preview && !!configuration.state.error;
    const reason = disabled ? configuration.state.error : '';
    const update: typeof configuration.update = next => {
      if (!preview || !bank) return configuration.update(next);
      preview.switches[bank] = next;
      return true;
    };
    return [
      makeEnumField('fx-bank-mode', 'MODE', value.mode === 'MULTI' ? 1 : 0,
        [{ label: 'SINGLE', value: 0 }, { label: 'MULTI', value: 1 }],
        (next) => update({ ...value, mode: next === 1 ? 'MULTI' : 'SINGLE', switchModes: { ...value.switchModes } }), { disabled, reason, previewEditable: !!preview }),
      makeEnumField('fx-switch-mode', classic ? 'SW MODE' : `${slot} SW MODE`, value.switchModes[slot] === 'MOMENT' ? 1 : 0,
        [{ label: 'TOGGLE', value: 0 }, { label: 'MOMENT', value: 1 }],
        (next) => update({ ...value, switchModes: { ...value.switchModes, [slot]: next === 1 ? 'MOMENT' : 'TOGGLE' } }), { disabled, reason, previewEditable: !!preview, shortLabel: classic ? 'SW\nMODE' : undefined }),
    ];
  }

  function trackFxFields(): DeviceScreenField[][] {
    const base = fxBaseFields('track');
    const details: DeviceScreenField[] = [];
    const fx = currentTrackFx.value;
    if (inPreview() && fx) {
      const slot = fx as FxSlotState;
      const key = trackParameterObjectKey(slot);
      const parameters = key ? slot[key] as Record<string, unknown> | undefined : undefined;
      return classicSharedFxPages('track', slot, base, parameters ? sharedParameterFields('track', slot, parameters) : []);
    }
    if (!fx || trackFx.activeFxIsEmpty.value || trackFx.fxDisabled.value) {
      return classic && fx && trackFx.isSharedTarget.value ? classicSharedFxPages('track', fx as FxSlotState, base, details) : chunks(base);
    }

    if (!trackFx.isSharedTarget.value && typeof trackFx.target.value === 'number') {
      if (trackFx.mode.value === 'browser') {
        for (const control of browserTrack.controls.value) {
          const existing = 'namedParameters' in fx ? fx.namedParameters[control.key] : undefined;
          const value = typeof existing === 'number' ? existing : control.defaultValue;
          const controlOptions = control.options?.map((option) => ({ label: option.label, value: option.value })) ?? undefined;
          const setter = (next: number) => browserTrack.setNamedParameters(trackFx.target.value as number, trackFx.activeSlotIndex.value, { [control.key]: next });
          details.push(controlOptions?.length
            ? makeEnumField(`track-${control.key}`, control.label, value, controlOptions, setter, { min: control.min, max: control.max, step: control.step, format: (n) => `${n}${control.unit === '0–1' ? '' : ` ${control.unit}`}` })
            : makeNumberField(`track-${control.key}`, control.label, value, setter, { min: control.min, max: control.max, step: control.step, format: (n) => `${n}${control.unit === '0–1' ? '' : ` ${control.unit}`}` }));
        }
      } else {
        const nativeFx = nativeTrack.activeFx.value;
        const parameters = nativeFx?.namedParameters ?? {};
        const defaults = nativeCatalogMacroParameters(fx.type, fx.value);
        const schema = engine.getNativeCatalogFxParameterSchema(fx.type, 'track', trackFx.target.value, parameters, nativeTrack.activeSlotIndex.value);
        if (!schema) {
          details.push(makeActionField('native-parameter-schema-unavailable', 'NAMED CONTROLS UNAVAILABLE', () => {}, {
            disabled: true,
            reason: 'This Native host does not advertise a valid parameter schema. Generic ranges are not guessed; use a schema-aware host or the advanced JSON editor, which is still validated by Native.',
          }));
          return [...chunks(base), ...chunks(details)].filter((page, index) => index < chunks(base).length || page.length > 0);
        }
        for (const descriptor of schema.parameters) {
          const key = descriptor.id;
          const value = nativeFxDisplayValue(parameters[key] ?? defaults[key] ?? descriptor.defaultValue);
          if (!Number.isFinite(value)) continue;
          const setParameter = (next: number) => {
            if (next < descriptor.minimum || next > descriptor.maximum ||
                (descriptor.discrete && !descriptor.discreteValues?.includes(next))) return false;
            return nativeTrack.setNamedParameters(trackFx.target.value as number, trackFx.activeSlotIndex.value, mergeOfficialParameterEdit(parameters, key, next));
          };
          if (descriptor.discrete && descriptor.discreteValues?.length) {
            details.push(makeEnumField(`native-${key}`, descriptor.label, value,
              descriptor.discreteValues.map((choice) => ({ label: descriptor.options?.find(option => option.value === choice)?.label ?? String(choice), value: choice })), setParameter, {
                min: descriptor.minimum, max: descriptor.maximum, step: 1,
              }));
          } else {
            details.push(makeNumberField(`native-${key}`, descriptor.label, value, setParameter, {
              min: descriptor.minimum, max: descriptor.maximum,
              step: descriptor.step ?? nativeParameterStep(descriptor.minimum, descriptor.maximum, descriptor.defaultValue),
            }));
          }
        }
      }
    } else {
      const paramName = trackParameterObjectKey(fx);
      const params = paramName ? (fx as unknown as FxSlotState)[paramName] as Record<string, unknown> | undefined : undefined;
      if (params) details.push(...sharedParameterFields('track', fx as FxSlotState, params));
      else if (!classic && engine.getMode() === 'native') {
        const slotIndex = trackFx.activeSlotIndex.value;
        if (slotIndex >= 0) details.push(...nativeCatalogParameterFields(
          'track', fx as FxSlotState, slotIndex,
          (parameters) => trackFx.setSharedNativeNamedParameters(parameters),
          trackFx.nativeNamedParametersPending.value,
        ));
      }
    }
    if (classic && trackFx.isSharedTarget.value) return classicSharedFxPages('track', fx as FxSlotState, base, details);
    return [...chunks(base), ...chunks(details), ...(trackFx.isSharedTarget.value ? [switchModeFields('track', fx.id)] : [])].filter((page, index) => index < chunks(base).length || page.length > 0);
  }

  function inputParameterObjectKey(slot: FxSlotState): keyof FxSlotState | null {
    return parameterObjectKey(slot.type);
  }

  function trackParameterObjectKey(slot: FxSlotState | NonNullable<typeof currentTrackFx.value>): keyof FxSlotState | null {
    return parameterObjectKey(slot.type);
  }

  function parameterObjectKey(type: string): keyof FxSlotState | null {
    const keys: Record<string, keyof FxSlotState> = {
      PREAMP: 'preampParameters', SYNTH: 'synthParameters', G2B: 'g2bParameters', ROLL: 'rollParameters',
      FREEZE: 'freezeParameters', 'PITCH BEND': 'pitchBendParameters', 'HRM MANUAL': 'manualHarmonistParameters',
      OCTAVE: 'octaveParameters', VOCODER: 'vocoderParameters', 'OSC VOC (M)': 'oscVocParameters',
      'AUTO RIFF': 'autoRiffParameters', 'AUTO RIFF (EXPERIMENTAL)': 'autoRiffParameters',
      ROBOT: 'robotParameters', 'ROBOT (EXPERIMENTAL)': 'robotParameters', 'HRM AUTO (M)': 'hrmAutoParameters', ELECTRIC: 'electricParameters',
      'STEP SLICER': 'stepSlicerParameters',
    };
    return keys[type] ?? null;
  }

  function rhythmFields(): DeviceScreenField[][] {
    const selectedPattern = RHYTHM_PATTERN_CATALOG.find(pattern => pattern.globalIndex === rhythmUiState.patternIndex);
    const matchingPatterns = classic && selectedPattern
      ? RHYTHM_PATTERN_CATALOG.filter(pattern => pattern.genre === selectedPattern.genre)
      : RHYTHM_PATTERN_CATALOG;
    const patternOptions = matchingPatterns.map((pattern) => ({ label: `${pattern.globalIndex} · ${pattern.genre} / ${pattern.pattern}`, value: pattern.globalIndex }));
    const kitOptions = DRUM_KIT_CATALOG.map((kit) => ({ label: `${kit.index} · ${kit.officialName}`, value: kit.index }));
    const base: DeviceScreenField[] = [
      makeNumberField('bpm', 'TEMPO', Transport.getInstance().bpm, (value) => { Transport.getInstance().setBpm(Math.max(40, Math.min(300, Math.round(value)))); }, { min: 40, max: 300, step: 1, disabled: rhythm.disabled.value, reason: rhythm.message.value }),
      makeNumberField('volume', 'VOLUME', rhythm.volume.value, async (value) => { rhythm.volume.value = Math.max(0, Math.min(100, value)); await rhythm.updateVolume(); }, { min: 0, max: 100, step: 1, disabled: rhythm.disabled.value, reason: rhythm.message.value }),
      makeEnumField('pattern', 'PATTERN', rhythmUiState.patternIndex, patternOptions, (value) => { void rhythm.updateSelection({ patternIndex: value }); }, {
        disabled: rhythm.disabled.value, reason: rhythm.message.value,
        ...(classic ? { shortValue: selectedPattern?.pattern ?? '--' } : {}),
      }),
      makeEnumField('kit', 'KIT', rhythmUiState.kitIndex, kitOptions, (value) => { void rhythm.updateSelection({ kitIndex: value }); }, {
        disabled: rhythm.disabled.value, reason: rhythm.message.value,
        ...(classic ? { shortValue: DRUM_KIT_CATALOG.find(kit => kit.index === rhythmUiState.kitIndex)?.officialName ?? '--' } : {}),
      }),
      makeEnumField('variation', 'VARIATION', RHYTHM_VARIATIONS.indexOf(rhythmUiState.variation), fieldOptions(RHYTHM_VARIATIONS), (value) => {
        const next = RHYTHM_VARIATIONS[value] ?? 'A';
        if (!classic || inPreview() || !requestRhythmVariation(next)) void rhythm.updateSelection({ variation: next });
      }, { disabled: rhythm.disabled.value, reason: rhythm.message.value }),
      makeEnumField('section', 'SECTION', RHYTHM_SECTIONS.indexOf(rhythmUiState.section), fieldOptions(RHYTHM_SECTIONS.map((item) => item.toUpperCase())), (value) => { void rhythm.updateSelection({ section: RHYTHM_SECTIONS[value] ?? 'main' }); }, { disabled: rhythm.disabled.value, reason: rhythm.message.value }),
      makeNumberField('swing', 'SWING', rhythmUiState.swingPercent, (value) => { void rhythm.updateSelection({ swingPercent: Math.max(50, Math.min(75, Math.round(value))) }); }, { min: 50, max: 75, step: 1, disabled: rhythm.disabled.value, reason: rhythm.message.value }),
      makeEnumField('quantize', 'QUANTIZE', RHYTHM_QUANTIZE_GRIDS.indexOf(rhythmUiState.quantizeGrid), fieldOptions(RHYTHM_QUANTIZE_GRIDS), (value) => { void rhythm.updateSelection({ quantizeGrid: RHYTHM_QUANTIZE_GRIDS[value] ?? '1/16' }); }, { disabled: rhythm.disabled.value, reason: rhythm.message.value }),
      makeActionField('play-stop', rhythm.isPlaying.value ? 'STOP RHYTHM' : 'START RHYTHM', async () => { await rhythm.toggleRhythm(); }, { disabled: rhythm.disabled.value || rhythm.pending.value, reason: rhythm.message.value }),
    ];
    if (!classic) return chunks(base);

    const genres = Array.from(new Set(RHYTHM_PATTERN_CATALOG.map(pattern => pattern.genre)));
    const availability = { disabled: rhythm.disabled.value, reason: rhythm.message.value };
    const policyId = engine.getMode() + ':' + (semanticMemory.state.number ?? 0);
    const policy = readRhythmPolicy(policyId, inPreview());
    const policyOptions = { disabled: !inPreview() && rhythm.disabled.value, reason: rhythm.message.value, previewEditable: true };
    const choice = (key: string, label: string, property: 'start' | 'stop' | 'change', options: readonly string[]) =>
      makeEnumField('rhythm-' + key, label, policy[property], fieldOptions(options),
        value => changeRhythmPolicy(policyId, inPreview(), { [property]: value }), policyOptions);
    const toggle = (key: string, label: string, property: 'introRec' | 'introPlay' | 'ending' | 'fill') =>
      makeBooleanField('rhythm-' + key, label, policy[property],
        value => changeRhythmPolicy(policyId, inPreview(), { [property]: value }), policyOptions);
    const genre = makeEnumField('genre', 'GENRE', selectedPattern ? genres.indexOf(selectedPattern.genre) : -1, fieldOptions(genres), (value) => {
      const firstPattern = RHYTHM_PATTERN_CATALOG.find(pattern => pattern.genre === genres[value]);
      if (firstPattern) void rhythm.updateSelection({ patternIndex: firstPattern.globalIndex });
    }, availability);
    const runtime = engine.rhythmEngine;
    const meter = runtime?.patternMetadata?.meter;
    const beat = inPreview() ? Transport.getInstance().timeSignature.join('/')
      : engine.getMode() === 'native' ? (runtime && 'meterLabel' in runtime ? runtime.meterLabel : null)
      : meter ? meter.numerator + '/' + meter.denominator : null;
    const readOnlyRhythm = (key: string, label: string, value?: string | null) =>
      makeEnumField(key, label, 0, [{ label: value ?? '--', value: 0 }], () => false, {
        disabled: true, reason: value ? 'The rhythm meter is read-only.' : 'This rhythm parameter is unavailable in the current engine.',
      });
    const firstPage = [genre, ...['pattern', 'variation', 'kit'].map(key => {
      const field = base.find(item => item.key === key)!;
      return key === 'variation' ? { ...field, shortLabel: 'VARI-\nATION' } : field;
    })];
    return [
      firstPage,
      [readOnlyRhythm('rhythm-beat', 'BEAT', beat),
        choice('start-trigger', 'START TRIG', 'start', startTriggers), choice('stop-trigger', 'STOP TRIG', 'stop', stopTriggers),
        toggle('intro-rec', 'INTRO REC', 'introRec')],
      [toggle('intro-play', 'INTRO PLAY', 'introPlay'), toggle('ending', 'ENDING', 'ending'),
        toggle('fill', 'FILL', 'fill'), choice('variation-change', 'VARI CHANGE', 'change', variationChanges)],
    ];
  }

  function trackFields(): DeviceScreenField[][] {
    const controller = currentTrackController.value;
    if (!controller) return [[makeActionField('track-controller-missing', 'TRACK CONTROLS UNAVAILABLE', () => {}, { disabled: true, reason: 'Track controller has not mounted yet.' })]];
    const trackCapabilities = engine.getTrackCapabilities(currentTrackId.value);
    const audioTrack = engine.tracks[currentTrackId.value - 1];
    const fxRoute = engine.getTrackFxApply?.(currentTrackId.value)[0];
    const modeOptions = livePitchOptions.filter((option) => option.value === 0
      || (option.value === 1 && controller.liveMonoPitchSupported.value)
      || (option.value === 2 && controller.livePolyPitchSupported.value));
    const modeValue = livePitchOptions.find((option) => option.mode === controller.livePitchMode.value)?.value ?? 0;
    const rendererOptions = controller.nativeHqRendererEngines.value.map((name, index) => ({ label: name, value: index }));
    const rendererIndex = rendererOptions.findIndex((option) => option.label === controller.hqNativeEngine.value);
    const pan = audioTrack?.track.pan ?? 'CENTER';
    const panValue = pan === 'CENTER' ? 0 : (pan.startsWith('L') ? -1 : 1) * Number(pan.slice(1));
    const bounce = engine.getBrowserBounceSettings() ?? engine.getNativeBounceSettings();
    const bounceTarget = currentTrackId.value;
    const bounceBusy = bounceSettingsBusy();
    const fields: DeviceScreenField[] = [
      makeNumberField('track-level', 'TRACK LEVEL', controller.playLevel.value, (value) => controller.handleLevelChange(value), { min: 0, max: 200, step: 1, encoderValue: controller.levelTarget.value, disabled: !controller.levelControlEnabled.value, reason: controller.trackLevelUnavailableReason.value }),
      makeBooleanField('track-reverse', 'REVERSE', engine.getMode() === 'native'
        ? engine.getNativeReverse?.(currentTrackId.value) === true : audioTrack?.isReverse === true, async (enabled) => {
        if (!audioTrack || currentTrackId.value !== bounceTarget) throw new Error('Track changed; select it again.');
        if (engine.getMode() === 'native') {
          if (typeof engine.setNativeReverse !== 'function') throw new Error('This Native bridge does not provide callback-acknowledged REVERSE.');
          const acknowledged = await engine.setNativeReverse(bounceTarget, enabled);
          const applied = acknowledged.nativeTracks?.find((track) => track.trackId === bounceTarget)?.loopTransportAppliedReverse;
          if (acknowledged.nativeMemory?.loopTransports[bounceTarget - 1]?.reverse !== enabled || applied !== enabled) {
            throw new Error('Native REVERSE callback and setting readback did not match the requested value.');
          }
          return;
        }
        if (audioTrack.isReverse !== enabled) engine.toggleReverse(currentTrackId.value - 1);
      }, { disabled: !trackCapabilities.supportsReverse || (engine.getMode() === 'native' &&
        audioTrack?.state !== 'EMPTY' && audioTrack?.state !== 'STOPPED'), reason: !trackCapabilities.supportsReverse
        ? trackCapabilities.reverseReason || 'Reverse playback is unavailable on this runtime.'
        : engine.getMode() === 'native' ? 'Stop the track before changing Native REVERSE.' : '' }),
      makeBooleanField('track-fx-apply', 'FX', fxRoute?.applied === true, async (enabled) => {
        const target = currentTrackId.value;
        assertTrackFxApplyConfirmed(await engine.setTrackFxApply(target, enabled), enabled);
      }, { disabled: !fxRoute?.available || fxRoute.pending || fxRoute.controlFaulted,
        reason: fxRoute?.pending ? 'Waiting for both FX routes.' : fxRoute?.error || 'Start audio to switch input and playback FX together.' }),
      makeEnumField('keep-pitch', 'KEEP PITCH', modeValue, modeOptions, (value) => {
        const selected = modeOptions.find((option) => option.value === value);
        if (!selected) return;
        controller.livePitchMode.value = selected.mode as typeof controller.livePitchMode.value;
        controller.handleLivePitchModeChange();
      }, { disabled: controller.livePitchControlsDisabled.value, reason: controller.livePitchFallbackReason.value || 'KeepPitch is unavailable for this track or while recording.' }),
      makeNumberField('keep-pitch-semitones', 'PITCH SHIFT', controller.livePitchSemitones.value, (value) => {
        controller.livePitchSemitones.value = Math.max(-12, Math.min(12, Math.round(value)));
        controller.handleLivePitchSemitonesChange();
      }, { min: -12, max: 12, step: 1, disabled: controller.livePitchControlsDisabled.value, reason: controller.livePitchError.value }),
      makeNumberField('wav-pitch', 'WAV PITCH', controller.hqPitchSemitones.value, (value) => { controller.hqPitchSemitones.value = Math.max(-24, Math.min(24, Math.round(value))); controller.handleHqPitchChange(); }, { min: -24, max: 24, step: 1 }),
      makeNumberField('wav-rate', 'WAV PLAYBACK RATE', controller.hqPlaybackRate.value, (value) => { controller.hqPlaybackRate.value = value; controller.handleHqPlaybackRateChange(); }, { min: 0.5, max: 2, step: 0.01 }),
      makeEnumField('wav-format', 'WAV FORMAT', wavFormats.indexOf(controller.hqWavFormat.value), wavFormatOptions, (index) => { controller.hqWavFormat.value = wavFormats[index] ?? 'pcm16'; }),
      makeNumberField('wav-memory', 'WAV MEMORY MIB', controller.hqMemoryBudgetMiB.value, (value) => { controller.hqMemoryBudgetMiB.value = value; controller.handleHqMemoryBudgetChange(); }, { min: 64, max: 4096, step: 64 }),
      makeEnumField('wav-engine', 'NATIVE RENDERER', Math.max(0, rendererIndex), rendererOptions, (index) => { const selected = rendererOptions[index]; if (selected) { controller.hqNativeEngine.value = selected.label as typeof controller.hqNativeEngine.value; controller.handleHqNativeEngineChange(); } }, { disabled: controller.isNativeAudioMode.value && !controller.nativeHqRendererAvailable.value, reason: 'A Native HQ renderer is not available.' }),
      makeActionField('wav-export', controller.isHqExporting.value ? `EXPORTING ${controller.hqExportProgress.value}%` : 'EXPORT HQ WAV', async () => { await controller.exportHqWav(); }, { disabled: !controller.canExportHqWav.value || controller.isHqExporting.value, reason: controller.hqExportError.value || 'Record a loop and wait for the supported renderer before exporting.' }),
    ];
    // Roland Parameter Guide v1.3+, p.2: TRACK PAN L50–CENTER–R50.
    // https://static.roland.com/assets/media/pdf/RC-505mk2_Parameter_eng04_W.pdf
    const panMode = engine.getMode();
    const isNativePan = panMode === 'native';
    const nativePan = isNativePan ? engine.getNativeTrackPanStatus?.(bounceTarget) : null;
    const panKey = dialKey('pan');
    const panWrite = dialWrites.get(panKey);
    const nativePanPending = isNativePan && !panWrite && engine.isNativeTrackPanWritePending?.() === true;
    const nativePanStopped = engine.getMode() === 'native' && engine.getUiStatus().engineRunning !== true;
    if (classic) fields.push(makeNumberField('track-pan', 'PAN', isNativePan ? (nativePan?.applied ?? 0) : panValue, (value) => {
      if (currentTrackId.value !== bounceTarget || engine.getMode() !== panMode) throw new Error('Track selection or audio mode changed; select the track again.');
      if (!Number.isFinite(value)) throw new Error('PAN requires a finite value.');
      const bounded = Math.max(-50, Math.min(50, Math.round(value)));
      if (isNativePan) {
        if (!nativePan) throw new Error('Native PAN readback unavailable.');
        if (panKey !== dialKey('pan')) throw new Error('Native PAN target changed.');
        let expectedRevision = nativePan.requestedRevision;
        return submitDial(panKey, bounded, async target => {
          await engine.setNativeTrackPan(bounceTarget, target, { hostIncarnationId: nativePan.hostIncarnationId, expectedRevision });
          const confirmed = engine.getNativeTrackPanStatus(bounceTarget);
          if (!confirmed || confirmed.hostIncarnationId !== nativePan.hostIncarnationId
            || confirmed.applied !== target || confirmed.requestedRevision !== confirmed.appliedRevision) {
            throw new Error('Native PAN readback changed during the gesture.');
          }
          expectedRevision = confirmed.appliedRevision;
        });
      }
      if (!audioTrack) throw new Error('Track is unavailable.');
      audioTrack.track.pan = bounded; audioTrack.updateSettings();
    }, { min: -50, max: 50, step: 1, encoderValue: panWrite?.target,
      format: (value) => isNativePan && !nativePan ? 'UNAVAILABLE' : value === 0 ? 'CENTER' : `${value < 0 ? 'L' : 'R'}${Math.abs(value)}`,
      disabled: !audioTrack || (engine.getMode() === 'native' && (!nativePan || nativePanPending || nativePanStopped)),
      reason: engine.getMode() === 'native' ? (!nativePan ? 'Native PAN readback unavailable.' : nativePanStopped ? 'Start Native audio to change PAN.' : nativePanPending ? 'Wait for Native PAN callback acknowledgement.' : 'Browser-compatible stereo pan law.') : '' }));
    if (classic && audioTrack) {
      const dubModes = ['OVERDUB', 'REPLACE1', 'REPLACE2'] as const;
      const nativeDubMode = engine.getMode() === 'native' ? engine.getNativeDubModeStatus(bounceTarget) : null;
      const dubKey = dialKey('dub-mode');
      const dubWrite = dialWrites.get(dubKey);
      const nativeDubPending = !!nativeDubMode && !dubWrite && nativeDubMode.requestedRevision !== nativeDubMode.appliedRevision;
      const displayedDubMode = engine.getMode() === 'native' && nativeDubMode
        ? nativeDubMode.applied : audioTrack.track.dubMode;
      const dubModeBusy = () => !!(audioTrack as { historyBusy?: boolean }).historyBusy
        || audioTrack.state === 'RECORDING' || audioTrack.state === 'OVERDUBBING';
      fields.push(makeEnumField('track-dub-mode', 'DUB MODE', Math.max(0, dubModes.indexOf(displayedDubMode)),
        fieldOptions(dubModes), (value) => {
          const mode = dubModes[value];
          if (!mode || dubKey !== dialKey('dub-mode') || dubModeBusy()) throw new Error('Track changed or recording is active; select the track again.');
          if (engine.getMode() === 'native') return submitDial(dubKey, value, async target => {
            if (dubModeBusy()) throw new Error('Finish recording before changing DUB MODE.');
            await engine.setNativeDubMode(bounceTarget, dubModes[target]!);
          });
          if ('setWasmTrackMode' in audioTrack) return submitDial(dubKey, value, async target => {
            if (dubModeBusy()) throw new Error('Finish recording before changing DUB MODE.');
            await audioTrack.setWasmTrackMode({ dubMode: dubModes[target]! });
          });
          audioTrack.track.dubMode = mode;
        }, { encoderValue: dubWrite?.target, disabled: dubModeBusy() || (engine.getMode() === 'native' && (!nativeDubMode || nativeDubPending)),
          reason: engine.getMode() === 'native'
            ? !nativeDubMode ? 'Native host does not expose callback-acknowledged DUB MODE and Memory readback.'
              : nativeDubPending ? 'Wait for Native DUB MODE callback acknowledgement.'
                : 'Roland Parameter Guide v1.2 p.1. Saved in Native per-track Memory settings.'
            : 'Roland Parameter Guide v1.2 p.1. Browser clean-room behavior; not compared with hardware.' }));
    }
    fields.push(makeBooleanField('track-bounce-in', 'BOUNCE IN', bounce?.bounceIn[bounceTarget - 1] === true, (enabled) => {
      if (currentTrackId.value !== bounceTarget) throw new Error('Track selection changed; select the destination again.');
      const current = engine.getBrowserBounceSettings() ?? engine.getNativeBounceSettings();
      if (!current) throw new Error('Bounce is unavailable in this audio mode.');
      const bounceIn = [...current.bounceIn]; bounceIn[bounceTarget - 1] = enabled;
      if (engine.getMode() === 'browser') engine.setBrowserBounceSettings({ ...current, bounceIn });
      else return engine.setNativeBounceSettings({ ...current, bounceIn }).then(() => undefined);
    }, { disabled: !bounce || bounceBusy,
      reason: !bounce ? 'Bounce is unavailable in this audio mode.' : bounceBusy ? 'Finish recording or overdubbing before changing Bounce.' : engine.getMode() === 'native' ? 'Native Bounce reads the pre-insert track playback tap; hardware FX placement is unverified.' : 'Browser source audio is taken before Track FX.' }));
    const loopSyncBusy = !!(audioTrack as { historyBusy?: boolean } | undefined)?.historyBusy
      || audioTrack?.state === 'RECORDING' || audioTrack?.state === 'OVERDUBBING';
    const bindings = rc505Bindings();
    const { transport, loop, tempo, inputs } = bindings.trackPages();
    if (bindings.available) fields.push(loop[2]!);
    else {
      const nativeLoopSyncAvailable = engine.getMode() === 'native' && engine.getRecordPlaySettings?.().quantizeAvailable === true;
      const nativeLoopSyncQuantizeReady = engine.getMode() !== 'native' || engine.getRecordPlaySettings?.().quantize === 'MEASURE';
      const loopSyncValue = engine.getMode() === 'native' ? engine.getTrackLoopSync?.(bounceTarget) === true : audioTrack?.track.loopSyncSw === 'ON';
      const nativeLoopSyncHasIncumbent = engine.getMode() === 'native' && !loopSyncValue && audioTrack?.state !== 'EMPTY';
      fields.push(makeBooleanField('track-loop-sync', 'LOOP SYNC SW', loopSyncValue, (enabled) => {
        if (currentTrackId.value !== bounceTarget) throw new Error('Track selection changed; select the track again.');
        if (engine.getMode() === 'native') {
          if (!audioTrack || (enabled && (!nativeLoopSyncAvailable || !nativeLoopSyncQuantizeReady))) throw new Error('Native LOOP SYNC requires the Native Rhythm measure source and REC QUANTIZE MEASURE.');
          return engine.setTrackLoopSync(bounceTarget, enabled);
        }
        if (!audioTrack) throw new Error('Loop sync is unavailable in this audio mode.');
        if ((audioTrack as { historyBusy?: boolean }).historyBusy || audioTrack.state === 'RECORDING' || audioTrack.state === 'OVERDUBBING') {
          throw new Error('Finish recording or overdubbing before changing loop sync.');
        }
        audioTrack.track.loopSyncSw = enabled ? 'ON' : 'OFF';
        audioTrack.updateSettings();
      }, { disabled: !audioTrack || loopSyncBusy || (engine.getMode() === 'native' && !loopSyncValue && (!nativeLoopSyncAvailable || nativeLoopSyncHasIncumbent || !nativeLoopSyncQuantizeReady)),
        reason: loopSyncBusy ? 'Finish recording or overdubbing before changing loop sync.' : engine.getMode() === 'native' && nativeLoopSyncHasIncumbent
          ? 'This Native Rhythm slice can enable LOOP SYNC only on an empty track to preserve the existing phrase.' : engine.getMode() === 'native'
          ? loopSyncValue && !nativeLoopSyncAvailable
            ? 'Native Rhythm phase is unavailable. LOOP SYNC can be disabled here; synchronized transport remains unavailable.'
            : !nativeLoopSyncQuantizeReady
              ? 'Set REC QUANTIZE to MEASURE before enabling Native LOOP SYNC; OFF stop-length behavior is unavailable.'
              : nativeLoopSyncAvailable
                ? 'Native Rhythm-only slice: MEASURE starts recording and measure STOP finalizes it. LOOP SYNC PLAY remains unavailable until each track retains phase provenance; REC QUANTIZE OFF and manual LOOP LENGTH are also unavailable.'
                : 'Native LOOP SYNC requires a running Native Rhythm measure source.'
          : '' }));
    }
    const oneShotBusy = loopSyncBusy || (audioTrack?.state !== undefined && audioTrack.state !== 'EMPTY' && audioTrack.state !== 'STOPPED');
    const nativeOneShot = engine.getMode() === 'native' ? engine.getNativeOneShot?.(bounceTarget) ?? null : null;
    const nativeTrackState = engine.getMode() === 'native' ? engine.getNativeTrackState?.(bounceTarget) ?? null : null;
    const nativeOneShotBusy = nativeTrackState !== null && nativeTrackState !== 'Empty' && nativeTrackState !== 'Stopped';
    const oneShotValue = engine.getMode() === 'native' ? nativeOneShot === true : audioTrack?.track.oneShot === 'ON';
    const oneShotUnavailable = engine.getMode() === 'native' && nativeOneShot === null;
    const oneShotDisabled = engine.getMode() === 'browser'
      ? !audioTrack || oneShotBusy
      : !audioTrack || oneShotUnavailable || nativeOneShotBusy;
    fields.push(makeBooleanField('track-one-shot', '1SHOT', oneShotValue, async (enabled) => {
      if (currentTrackId.value !== bounceTarget) throw new Error('Track selection changed; select the track again.');
      if (!audioTrack) throw new Error('1SHOT is unavailable for this track.');
      if (engine.getMode() === 'native') {
        if (typeof engine.setNativeOneShot !== 'function') throw new Error('This Native bridge does not provide callback-acknowledged 1SHOT.');
        const acknowledged = await engine.setNativeOneShot(bounceTarget, enabled);
        const applied = acknowledged.nativeTracks?.find((track) => track.trackId === bounceTarget)?.loopTransportAppliedOneShot;
        if (acknowledged.nativeMemory?.loopTransports[bounceTarget - 1]?.oneShot !== enabled || applied !== enabled) {
          throw new Error('Native 1SHOT callback and setting readback did not match the requested value.');
        }
        audioTrack.track.oneShot = enabled ? 'ON' : 'OFF';
        return;
      }
      if ((audioTrack as { historyBusy?: boolean }).historyBusy || (audioTrack.state !== 'EMPTY' && audioTrack.state !== 'STOPPED')) {
        throw new Error('Stop the track before changing 1SHOT.');
      }
      if ('setWasmTrackMode' in audioTrack) return audioTrack.setWasmTrackMode({ oneShot: enabled ? 'ON' : 'OFF' });
      audioTrack.track.oneShot = enabled ? 'ON' : 'OFF';
      audioTrack.updateSettings();
    }, { disabled: oneShotDisabled,
      reason: engine.getMode() === 'native'
        ? oneShotUnavailable ? 'This Native bridge does not provide callback-acknowledged 1SHOT.'
          : nativeOneShotBusy ? 'Stop the track before changing 1SHOT.' : ''
        : oneShotBusy ? 'Stop the track before changing 1SHOT.' : '' }));
    if (!classic) return chunks(fields);
    const setting = (id: string, label: string): DeviceScreenField => {
      const key = 'track-' + id;
      const field = fields.find(item => item.key === key)
        ?? makeEnumField(key, label, 0, [{ value: 0, label: '--' }], () => {}, {
          disabled: true, reason: 'The current audio runtime does not expose this RC-505 track control.',
        });
      switch (id) {
        case 'level': return { ...field, shortLabel: 'PLAY\nLEVEL' };
        case 'loop-sync': return { ...field, shortLabel: 'LOOP\nSYNC SW' };
        default: return field;
      }
    };
    if (!bindings.available) loop[2] = setting('loop-sync', 'LOOP SYNC SW');
    return [
      [setting('reverse', 'REVERSE'), setting('one-shot', '1SHOT'), setting('pan', 'PAN'), setting('level', 'PLAY LEVEL')],
      [...transport, setting('dub-mode', 'DUB MODE'), setting('fx-apply', 'FX')],
      loop, [...tempo, setting('bounce-in', 'BOUNCE IN')], inputs,
    ];
  }

  function deviceOptions(devices: readonly AudioDeviceInfo[]): DeviceScreenOption[] {
    return devices.map((item, index) => ({ label: item.name || item.id, value: index }));
  }

  function menuFields(): DeviceScreenField[][] {
    const nativeMode = engine.getMode() === 'native';
    const audioReady = engine.getUiStatus().ready;
    return chunks([
      makeActionField('audio-settings', 'AUDIO SETTINGS', () => device.openPage('settings')),
      makeActionField('restart-native', 'RESTART / APPLY FX', () => {
        if (!nativeMode || !audioReady) return;
        if (typeof window !== 'undefined') window.dispatchEvent(new Event('rc505-restart-native-audio'));
      }, {
        disabled: !nativeMode || !audioReady,
        reason: !nativeMode ? 'Restart / Apply FX is available only in Native mode.' : 'Start Native audio before applying saved FX.',
      }),
      makeActionField('switch-ui', 'TECH COMPATIBILITY', () => {
        if (typeof window !== 'undefined') window.dispatchEvent(new Event('rc505-toggle-ui-style'));
      }),
      makeActionField('memory-save', 'MEMORY SAVE', () => device.openPage('memory'), {
        disabled: !memoryStorageReady.value,
        reason: !memoryStorageReady.value ? 'IndexedDB is unavailable in this browser context.' : '',
      }),
      makeActionField('memory-load', 'MEMORY LOAD', () => device.openPage('memory'), {
        disabled: !memoryStorageReady.value,
        reason: !memoryStorageReady.value ? 'IndexedDB is unavailable in this browser context.' : '',
      }),
    ]);
  }

  async function refreshMemoryMetadata(slot = memorySlot.value): Promise<void> {
    const revision = ++memoryMetadataRevision;
    if (!memoryStorageReady.value) return;
    try {
      const [saved, recovery, unresolvedOperations] = await Promise.all([
        projectMemory.list(), projectMemory.getNativeImportRecoveryMetadata(),
        projectMemory.listUnresolvedNativeImportRecoveryOptions(),
      ]);
      if (revision !== memoryMetadataRevision) return;
      memorySlots.value = saved;
      nativeImportRecovery.value = recovery;
      nativeImportRecoveryOptions.value = unresolvedOperations;
      const choices = [...unresolvedOperations, ...(recovery && !unresolvedOperations.some((item) => item.operationId === recovery.operationId)
        ? [{ operationId: recovery.operationId, hostIncarnationId: recovery.sourceHostIncarnationId,
          generation: recovery.generation, createdAt: recovery.savedAt, recovery }]
        : [])];
      if (!choices.some((item) => item.operationId === selectedNativeImportOperationId.value)) {
        selectedNativeImportOperationId.value = choices.length === 1 ? choices[0]!.operationId : null;
      }
      const metadata = saved.find((entry) => entry.slot === slot) ?? null;
      memoryName.value = metadata?.name ?? `MEMORY ${String(slot).padStart(2, '0')}`;
      memoryNotice.value = metadata
        ? `SAVED V${metadata.archiveVersion ?? 1} · ${metadata.name} · ${Math.round(metadata.archiveBytes / (1024 * 1024))} MIB · ${metadata.archiveVersion === 2 ? 'OLDER NATIVE HOSTS REJECT V2' : 'V1 NATIVE-COMPATIBLE'}`
        : 'EMPTY SLOT · PCM + BPM + LOOP/SIGNATURE · NO FX/KIT/PATTERN SETTINGS';
    } catch (error) {
      if (revision === memoryMetadataRevision) {
        memoryStorageReady.value = false;
        memoryNotice.value = error instanceof Error ? error.message : String(error);
      }
    }
  }

  function validateMemoryName(value: string): string {
    const trimmed = value.trim();
    if (!trimmed || new TextEncoder().encode(trimmed).byteLength > PROJECT_ARCHIVE_LIMITS.maxProjectNameUtf8Bytes) {
      throw new RangeError(`Project name must contain 1–${PROJECT_ARCHIVE_LIMITS.maxProjectNameUtf8Bytes} UTF-8 bytes`);
    }
    return trimmed;
  }

  function promptMemoryName(): string | null {
    if (typeof window === 'undefined') return null;
    const value = window.prompt('Project name', memoryName.value);
    if (value === null) return null;
    return validateMemoryName(value);
  }

  async function saveMemorySlot(): Promise<void> {
    try {
      const existing = memorySlots.value.find((entry) => entry.slot === memorySlot.value);
      if (existing && !(await confirmAction(`Replace saved project memory slot ${memorySlot.value} (${existing.name})?`))) return;
      // The name is edited by the separate PROJECT NAME action. Asking again
      // here caused a second browser prompt on every save and silently
      // cancelled when clients only acknowledged the first prompt.
      const name = validateMemoryName(memoryName.value);
      const saved = await projectMemory.save(memorySlot.value, name);
      memoryName.value = saved.name;
      memoryMetadataRevision += 1;
      memorySlots.value = [...memorySlots.value.filter((entry) => entry.slot !== saved.slot), saved]
        .sort((left, right) => left.slot - right.slot);
      memoryNotice.value = `SAVED SLOT ${String(saved.slot).padStart(2, '0')} · V${saved.archiveVersion} · ${saved.name} · ${saved.archiveVersion === 2 ? 'OLDER NATIVE HOSTS REJECT V2' : 'V1 NATIVE-COMPATIBLE'}`;
    } catch (error) {
      memoryNotice.value = `SAVE FAILED · ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  async function loadMemorySlot(): Promise<void> {
    memoryNotice.value = `VALIDATING SLOT ${String(memorySlot.value).padStart(2, '0')} ARCHIVE`;
    nativeImportInFlight.value = engine.getMode() === 'native';
    try {
      const loaded = await projectMemory.load(memorySlot.value);
      memoryName.value = loaded.name;
      await refreshMemoryMetadata(memorySlot.value);
      memoryNotice.value = `LOADED V${loaded.archiveVersion} ${loaded.name} · ${loaded.tracksWithAudio}/5 LOOPS · PRE-IMPORT RECOVERY SAVED`;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const archiveCommitted = typeof error === 'object' && error !== null && 'archiveCommitted' in error && error.archiveCommitted === true;
      const generation = typeof error === 'object' && error !== null && 'generation' in error &&
        Number.isSafeInteger(error.generation) && Number(error.generation) > 0 ? Number(error.generation) : null;
      await refreshMemoryMetadata(memorySlot.value);
      const recoveryUnavailable = typeof error === 'object' && error !== null && 'recoveryUnavailable' in error && error.recoveryUnavailable === true;
      memoryNotice.value = archiveCommitted
        ? recoveryUnavailable
          ? `PCM IMPORT COMMITTED · RECOVERY UNAVAILABLE · NO UNDO SNAPSHOT PUBLISHED · ${message}`
          : `PCM IMPORT COMMITTED · UI SYNC FAILED · ${message}`
        : error instanceof NativeProjectImportIndeterminateError
          ? `IMPORT STATUS UNKNOWN · GEN ${generation ?? error.generation} · CHECK STATUS BEFORE RETRY`
          : error instanceof NativeProjectImportOutcomeUnknownError
            ? `IMPORT OUTCOME UNKNOWN · NO GENERATION ACK · EXPORT CURRENT PROJECT TO PRESERVE IT; IMPORT/RESTORE STAYS BLOCKED`
            : `LOAD FAILED · ${message}`;
    } finally {
      nativeImportInFlight.value = false;
    }
  }

  async function restoreNativeImportRecovery(): Promise<void> {
    const choice = selectedNativeImportRecoveryChoice.value;
    const recovery = choice?.recovery;
    if (!choice || !recovery) return;
    const sizeMiB = (recovery.archiveBytes / (1024 * 1024)).toFixed(1);
    if (!(await confirmAction(`Restore the saved pre-import Native project (${recovery.name}, ${sizeMiB} MiB)? This replaces all five current loops and transport metadata.`))) return;
    const currentSelection = selectedNativeImportRecoveryChoice.value;
    if (engine.getMode() !== 'native' || currentSelection?.operationId !== choice.operationId) {
      memoryNotice.value = 'RECOVERY RESTORE CANCELLED · RUNTIME OR SELECTED OPERATION CHANGED';
      return;
    }
    const unresolvedNow = await projectMemory.listUnresolvedNativeImportRecoveryOptions();
    const currentRecovery = choice.kind === 'active'
      ? await projectMemory.getNativeImportRecoveryMetadata()
      : unresolvedNow.find((item) => item.operationId === choice.operationId)?.recovery ?? null;
    if (!currentRecovery || currentRecovery.operationId !== choice.operationId ||
        currentRecovery.savedAt !== recovery.savedAt || currentRecovery.archiveBytes !== recovery.archiveBytes ||
        engine.getMode() !== 'native' || selectedNativeImportOperationId.value !== choice.operationId ||
        (choice.kind === 'active' && unresolvedNow.length > 0)) {
      await refreshMemoryMetadata(memorySlot.value);
      memoryNotice.value = 'RECOVERY RESTORE CANCELLED · SELECTED SNAPSHOT CHANGED; REVIEW CANDIDATES AGAIN';
      return;
    }
    memoryNotice.value = 'RESTORING PRE-IMPORT PROJECT RECOVERY';
    nativeImportInFlight.value = true;
    try {
      const restored = await projectMemory.restoreNativeImportRecovery(choice.operationId);
      memoryName.value = restored.name;
      await refreshMemoryMetadata(memorySlot.value);
      memoryNotice.value = `RECOVERED ${restored.name} · ${restored.tracksWithAudio}/5 LOOPS · ARCHIVE RESTORE ACKNOWLEDGED`;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const archiveCommitted = typeof error === 'object' && error !== null && 'archiveCommitted' in error && error.archiveCommitted === true;
      const generation = typeof error === 'object' && error !== null && 'generation' in error &&
        Number.isSafeInteger(error.generation) && Number(error.generation) > 0 ? Number(error.generation) : null;
      await refreshMemoryMetadata(memorySlot.value);
      memoryNotice.value = archiveCommitted
        ? `PCM RECOVERY RESTORE COMMITTED · UI SYNC FAILED · GEN ${generation ?? 'UNKNOWN'} · ${message}`
        : error instanceof NativeProjectImportIndeterminateError
          ? `RECOVERY RESTORE STATUS UNKNOWN · GEN ${generation ?? error.generation} · CHECK STATUS BEFORE RETRY`
          : error instanceof NativeProjectImportOutcomeUnknownError
            ? 'RECOVERY RESTORE OUTCOME UNKNOWN · NO GENERATION ACK · EXPORT CURRENT PROJECT TO PRESERVE IT; IMPORT/RESTORE STAYS BLOCKED'
            : `RECOVERY FAILED · ${message}`;
    } finally {
      nativeImportInFlight.value = false;
    }
  }

  async function checkNativeProjectImportStatus(): Promise<void> {
    const choice = selectedNativeImportRecoveryChoice.value;
    const generation = choice?.generation ?? null;
    const operationId = choice?.kind === 'unresolved' ? choice.operationId : null;
    if (operationId === null) return;
    memoryNotice.value = generation === null ? 'CHECKING NATIVE IMPORT OPERATION' : `CHECKING NATIVE IMPORT GENERATION ${generation}`;
    try {
      const reconciliation = await projectMemory.reconcileNativeImportRecovery(operationId);
      const resolvedGeneration = reconciliation.generation ?? generation;
      if (reconciliation.state === 'committed') {
        await refreshMemoryMetadata(memorySlot.value);
        memoryNotice.value = reconciliation.recoveryAvailable
          ? `NATIVE IMPORT COMMITTED · GEN ${resolvedGeneration ?? 'UNKNOWN'} · RECOVERY VERIFIED · CHECK AUDIO AND TRANSPORT STATUS`
          : `NATIVE IMPORT COMMITTED · GEN ${resolvedGeneration ?? 'UNKNOWN'} · RECOVERY UNAVAILABLE · NO UNDO SNAPSHOT PUBLISHED`;
      } else if (reconciliation.state === 'cancelled') {
        await refreshMemoryMetadata(memorySlot.value);
        memoryNotice.value = `IMPORT CANCELLED · GEN ${resolvedGeneration ?? 'UNKNOWN'} · ARCHIVE NOT COMMITTED; CHECK ANY NEWER LIVE EDITS`;
      } else {
        memoryNotice.value = `IMPORT ${reconciliation.state.toUpperCase()} · ${resolvedGeneration ? `GEN ${resolvedGeneration}` : 'OPERATION ID RETAINED'} · CHECK AGAIN, DO NOT REUPLOAD`;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const archiveCommitted = typeof error === 'object' && error !== null && 'archiveCommitted' in error && error.archiveCommitted === true;
      const recoveryUnavailable = typeof error === 'object' && error !== null && 'recoveryUnavailable' in error && error.recoveryUnavailable === true;
      memoryNotice.value = archiveCommitted
        ? recoveryUnavailable
          ? `PCM IMPORT COMMITTED · RECOVERY UNAVAILABLE · NO UNDO SNAPSHOT PUBLISHED · GEN ${generation} · ${message}`
          : `PCM IMPORT COMMITTED · UI SYNC FAILED · GEN ${generation} · ${message}`
        : `IMPORT STATUS UNKNOWN · ${generation === null ? 'OPERATION ID RETAINED' : `GEN ${generation}`} · CHECK AGAIN; DO NOT REUPLOAD`;
    }
  }

  async function exportMemoryFile(): Promise<void> {
    const name = promptMemoryName();
    if (!name) return;
    const archive = await projectMemory.exportFile(name);
    const archiveVersion = readProjectArchiveVersion(archive);
    const archiveBuffer = archive.buffer instanceof ArrayBuffer && archive.byteOffset === 0 && archive.byteLength === archive.buffer.byteLength
      ? archive.buffer
      : archive.slice().buffer as ArrayBuffer;
    const blob = new Blob([archiveBuffer], { type: 'application/x-rc505-project' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeName = name.normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'RC505-project';
    link.href = url;
    link.download = `${safeName}.rc505proj`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    memoryNotice.value = archiveVersion === 2
      ? `EXPORTED V2 ${name} · ORIGINAL TEMPO PRESERVED · OLDER NATIVE HOSTS REJECT V2`
      : `EXPORTED V1 ${name} · NATIVE-COMPATIBLE PCM/TEMPO`;
  }

  async function exportPendingNativeImportRecovery(): Promise<void> {
    try {
      const choice = selectedNativeImportRecoveryChoice.value;
      if (!choice || choice.kind !== 'unresolved' || !choice.recovery) return;
      const { metadata, archive } = await projectMemory.exportPendingNativeImportRecovery(choice.operationId);
      const blob = new Blob([archive], { type: 'application/x-rc505-project' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const safeName = metadata.name.normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'Native-pre-import-recovery';
      link.href = url;
      link.download = `${safeName}-pre-import.rc505proj`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      memoryNotice.value = `EXPORTED PRESERVED PRE-IMPORT SNAPSHOT · ${metadata.name} · OPERATION ${metadata.operationId}`;
    } catch (error) {
      memoryNotice.value = `PRE-IMPORT EXPORT FAILED · ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  async function importMemoryFile(): Promise<void> {
    memoryNotice.value = 'IMPORTING PROJECT FILE · VALIDATING PCM AND PREPARING AUDIO';
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.accept = '.rc505proj,application/x-rc505-project,application/octet-stream';
    picker.hidden = true;
    document.body.append(picker);
    try {
      const file = await new Promise<File | null>((resolve) => {
        picker.addEventListener('change', () => resolve(picker.files?.[0] ?? null), { once: true });
        picker.addEventListener('cancel', () => resolve(null), { once: true });
        picker.click();
      });
      if (!file) {
        memoryNotice.value = 'IMPORT CANCELLED · NO CHANGES MADE';
        return;
      }
      nativeImportInFlight.value = engine.getMode() === 'native';
      try {
        const loaded = await projectMemory.importFile(file);
        memoryName.value = loaded.name;
        await refreshMemoryMetadata(memorySlot.value);
        memoryNotice.value = `IMPORTED ${loaded.name} · ${loaded.tracksWithAudio}/5 LOOPS · PRE-IMPORT RECOVERY SAVED`;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const archiveCommitted = typeof error === 'object' && error !== null && 'archiveCommitted' in error && error.archiveCommitted === true;
        const generation = typeof error === 'object' && error !== null && 'generation' in error &&
          Number.isSafeInteger(error.generation) && Number(error.generation) > 0 ? Number(error.generation) : null;
        await refreshMemoryMetadata(memorySlot.value);
        const recoveryUnavailable = typeof error === 'object' && error !== null && 'recoveryUnavailable' in error && error.recoveryUnavailable === true;
        memoryNotice.value = archiveCommitted
          ? recoveryUnavailable
            ? `PCM IMPORT COMMITTED · RECOVERY UNAVAILABLE · NO UNDO SNAPSHOT PUBLISHED · ${message}`
            : `PCM IMPORT COMMITTED · UI SYNC FAILED · ${message}`
          : error instanceof NativeProjectImportIndeterminateError
            ? `IMPORT STATUS UNKNOWN · GEN ${generation ?? error.generation} · CHECK STATUS BEFORE RETRY`
            : error instanceof NativeProjectImportOutcomeUnknownError
              ? `IMPORT OUTCOME UNKNOWN · NO GENERATION ACK · EXPORT CURRENT PROJECT TO PRESERVE IT; IMPORT/RESTORE STAYS BLOCKED`
              : `IMPORT FAILED · ${message}`;
      } finally {
        nativeImportInFlight.value = false;
      }
    } finally {
      picker.remove();
    }
  }

  function memoryFields(): DeviceScreenField[][] {
    const storageAvailable = memoryStorageReady.value;
    const reason = !storageAvailable ? 'IndexedDB is unavailable in this browser context.' : '';
    const saved = memorySlots.value.find((entry) => entry.slot === memorySlot.value);
    const disabled = editPending.value || nativeImportInFlight.value || nativeImportRecoveryOptions.value.length > 0;
    const audioReady = engine.getUiStatus().ready;
    const browserLoopsCanBeExportedWithoutAudio = engine.getMode() === 'browser' && engine.hasUnsavedLoops();
    const exportAllowed = audioReady || browserLoopsCanBeExportedWithoutAudio;
    const audioUnavailableReason = engine.getMode() === 'browser'
      ? 'Browser audio is unavailable. Export current loops before reloading; project import is available after audio starts.'
      : 'Audio engine is not running and ready.';
    const exportUnavailableReason = exportAllowed ? '' : engine.getMode() === 'browser'
      ? 'Audio is unavailable and no Browser loops are available to export.'
      : 'Audio engine is not running and ready.';
    const browserArchiveHasKnownSourceTempo = engine.getMode() === 'browser'
      && engine.tracks.some((track) => (track as { originalRecordingBpm?: number | null }).originalRecordingBpm != null);
    const unresolvedImportNeedsPreservation = nativeImportRecoveryOptions.value.length > 0;
    const choice = selectedNativeImportRecoveryChoice.value;
    const hasSelection = choice !== null;
    const selectedRecoverySnapshot = choice?.recovery ?? null;
    const canCheckSelectedStatus = choice?.kind === 'unresolved';
    const canExportSelectedRecovery = choice?.kind === 'unresolved' && choice.recovery !== null;
    const canRestoreSelectedRecovery = selectedRecoverySnapshot !== null &&
      (choice?.kind === 'unresolved' || nativeImportRecoveryOptions.value.length === 0);
    const recoveryChoiceOptions = [
      { value: 0, label: choice ? `${choice.state.toUpperCase()} · ${choice.name} · ${choice.operationId}` : 'SELECT CANDIDATE' },
      ...nativeImportRecoveryChoices.value.map((item, index) => ({
        value: index + 1,
        label: `${item.state.toUpperCase()} · ${item.name} · ${item.operationId}`,
      })),
    ];
    const archiveCompatibilityReason = engine.getMode() !== 'browser'
      ? 'Native export writes ProjectArchive v1, compatible with older Native hosts.'
      : browserArchiveHasKnownSourceTempo
        ? 'Exports ProjectArchive v2 to preserve verified original track BPM. Older Native hosts reject v2; load in Browser mode or a Native host that advertises v2 support.'
        : 'Exports ProjectArchive v1 because every track source BPM is unknown; this remains compatible with older Native hosts.';
    return chunks([
      makeEnumField('memory-recovery-candidate', 'RECOVERY CANDIDATE',
        nativeImportRecoveryChoices.value.findIndex((item) => item.operationId === selectedNativeImportOperationId.value) + 1,
        recoveryChoiceOptions,
        (value) => { selectedNativeImportOperationId.value = value > 0 ? nativeImportRecoveryChoices.value[value - 1]?.operationId ?? null : null; }, {
          disabled: !storageAvailable || nativeImportRecoveryChoices.value.length <= 1,
          reason: nativeImportRecoveryChoices.value.length > 1 ? 'Choose the exact operation before checking, exporting, or restoring its recovery snapshot.'
            : nativeImportRecoveryChoices.value.length === 1 ? 'Only one unresolved operation or recovery snapshot is available.'
              : 'No Native import recovery candidate is available.',
          format: () => choice ? `${choice.state.toUpperCase()} · ${choice.name} · ${choice.operationId}` : 'SELECT A CANDIDATE',
        }),
      makeNumberField('memory-slot', 'MEMORY SLOT', memorySlot.value, (value) => {
        memorySlot.value = Math.max(1, Math.min(99, Math.round(value)));
        void refreshMemoryMetadata(memorySlot.value);
      }, { min: 1, max: 99, step: 1, disabled: !storageAvailable || disabled, reason }),
      makeActionField('memory-name', 'PROJECT NAME', () => {
        const name = promptMemoryName();
        if (name) memoryName.value = name;
      }, { disabled: !storageAvailable || disabled, reason: saved ? `Saved name: ${saved.name}` : reason, format: () => memoryName.value }),
      makeActionField('memory-save-slot', 'SAVE TO SLOT', saveMemorySlot, {
        disabled: !storageAvailable || disabled,
        reason: !storageAvailable ? reason : archiveCompatibilityReason,
      }),
      makeActionField('memory-check-import-status', 'CHECK IMPORT STATUS', checkNativeProjectImportStatus, {
        disabled: editPending.value || nativeImportInFlight.value || !canCheckSelectedStatus,
        reason: !hasSelection ? 'Select the Native import operation to check.' : !canCheckSelectedStatus
          ? 'The selected item is an active recovery snapshot, not an unresolved operation.'
          : `Checks operation ${choice.operationId} without uploading or changing PCM again.`,
      }),
      makeActionField('memory-restore-native-recovery', 'RESTORE PRE-IMPORT', restoreNativeImportRecovery, {
        disabled: nativeImportInFlight.value || !audioReady || engine.getMode() !== 'native' ||
          !canRestoreSelectedRecovery,
        reason: engine.getMode() !== 'native' ? 'Native pre-import recovery is available only in Native mode.'
          : !hasSelection ? 'Select the exact recovery candidate to restore.'
            : !canRestoreSelectedRecovery ? 'The selected Native Memory operation has no pre-import recovery snapshot.'
            : !audioReady ? audioUnavailableReason : 'Restores a durable project archive through the Native project transaction; this is not real-time track undo.',
      }),
      makeActionField('memory-export-preimport-recovery', 'EXPORT PRE-IMPORT', exportPendingNativeImportRecovery, {
        disabled: nativeImportInFlight.value || !canExportSelectedRecovery,
        reason: !hasSelection ? 'Select the exact pre-import recovery snapshot to export.'
          : canExportSelectedRecovery ? `Exports snapshot ${choice.operationId} without requiring an accepted generation receipt.`
            : 'The selected Native Memory operation has no pre-import snapshot to export.',
      }),
      makeActionField('memory-load-slot', 'LOAD SLOT', loadMemorySlot, { disabled: !storageAvailable || disabled || !saved || !audioReady, reason: !storageAvailable ? reason : !saved ? 'Selected memory slot is empty.' : !audioReady ? audioUnavailableReason : 'Loads PCM, BPM, master loop, and time signature; FX, kits, and patterns remain unchanged.' }),
      makeActionField('memory-import-file', 'IMPORT PROJECT FILE', importMemoryFile, { disabled: disabled || !audioReady, reason: !audioReady ? audioUnavailableReason : '' }),
      makeActionField('memory-export-file', 'EXPORT PROJECT FILE', exportMemoryFile, {
        disabled: editPending.value || !exportAllowed,
        reason: !exportAllowed ? exportUnavailableReason : unresolvedImportNeedsPreservation
          ? 'Exports the current Native project as-is for safekeeping; an unresolved import must be checked and must not be uploaded again.'
          : archiveCompatibilityReason,
      }),
      makeActionField('memory-delete-slot', 'ERASE SLOT', async () => {
        if (!(await confirmAction(`Erase saved project memory slot ${memorySlot.value}? This permanently removes its PCM archive from this browser.`))) return;
        await projectMemory.delete(memorySlot.value);
        await refreshMemoryMetadata(memorySlot.value);
      }, { disabled: !storageAvailable || disabled || !saved, reason: saved ? 'Erases only the selected saved slot.' : 'Selected memory slot is empty.' }),
    ]);
  }

  async function refreshDevices(): Promise<void> {
    settings.loading = true;
    settings.error = '';
    try {
      settings.selection = await engine.getDevices();
      settings.loaded = true;
    } catch (error) {
      settings.error = error instanceof Error ? error.message : String(error);
    } finally {
      settings.loading = false;
    }
  }

  async function applyDeviceSetting(action: () => Promise<unknown>): Promise<void> {
    settings.error = '';
    try {
      await action();
      await refreshDevices();
    } catch (error) {
      settings.error = error instanceof Error ? error.message : String(error);
    }
  }

  async function setMonitoring(enabled: boolean): Promise<void> {
    if (enabled && !(await confirmAction(MONITORING_WARNING))) return;
    await applyDeviceSetting(() => engine.setMonitoring(enabled));
  }

  function settingsFields(): DeviceScreenField[][] {
    const selection = settings.selection;
    const backends = selection?.backends ?? [];
    const inputs = selection?.inputs ?? [];
    const outputs = selection?.outputs ?? [];
    const sampleRates = selection?.sampleRates ?? [];
    const bufferOptions = selection?.bufferOptions ?? [];
    const currentInputId = engine.selectedInputDeviceId;
    const currentOutputId = engine.selectedOutputDeviceId;
    const selectedInputIndex = Math.max(0, inputs.findIndex((item) => item.id === currentInputId));
    const selectedOutputIndex = Math.max(0, outputs.findIndex((item) => item.id === currentOutputId));
    const fields: DeviceScreenField[] = [
      makeEnumField('backend', 'BACKEND', Math.max(0, backends.indexOf(engine.selectedBackend)), fieldOptions(backends), (index) => { const backend = backends[index]; if (backend) void applyDeviceSetting(() => engine.setBackend(backend)); }, { disabled: engine.getMode() !== 'native' || backends.length === 0 || settings.loading, reason: engine.getMode() !== 'native' ? 'Backend selection is available in Native mode.' : settings.error }),
      makeEnumField('input-device', 'INPUT DEVICE', selectedInputIndex, deviceOptions(inputs), (index) => { const item = inputs[index]; if (item) void applyDeviceSetting(() => engine.setInputDevice(item.id)); }, { disabled: inputs.length === 0 || settings.loading, reason: settings.error || 'No input devices are available.' }),
      makeEnumField('output-device', 'OUTPUT DEVICE', selectedOutputIndex, deviceOptions(outputs), (index) => { const item = outputs[index]; if (item) void applyDeviceSetting(() => engine.setOutputDevice(item.id)); }, { disabled: outputs.length === 0 || settings.loading, reason: settings.error || 'No output devices are available.' }),
      makeEnumField('sample-rate', 'SAMPLE RATE', Math.max(0, sampleRates.indexOf(engine.selectedSampleRate)), fieldOptions(sampleRates.map((rate) => `${rate} HZ`)), (index) => { const rate = sampleRates[index]; if (rate) void applyDeviceSetting(() => engine.setSampleRate(rate)); }, { disabled: engine.getMode() !== 'native' || sampleRates.length === 0 || settings.loading, reason: engine.getMode() !== 'native' ? `Browser sample rate is fixed at ${engine.selectedSampleRate} Hz.` : settings.error }),
      makeEnumField('buffer-size', 'BUFFER FRAMES', Math.max(0, bufferOptions.indexOf(engine.selectedBufferFrames)), fieldOptions(bufferOptions.map(String)), (index) => { const frames = bufferOptions[index]; if (frames) void applyDeviceSetting(() => engine.setBufferFrames(frames)); }, { disabled: engine.getMode() !== 'native' || bufferOptions.length === 0 || settings.loading, reason: engine.getMode() !== 'native' ? 'The Browser render quantum is runtime-defined.' : 'The bridge did not report selectable buffer sizes.' }),
      makeEnumField('loop-memory', 'LOOP MEMORY', loopStorageOptions.findIndex((item) => item.value === engine.nativeLooperStorageBudgetBytes), loopStorageOptions, (index) => { const item = loopStorageOptions[index]; if (item) void applyDeviceSetting(() => engine.setNativeLooperStorageBudget(item.value)); }, { disabled: engine.getMode() !== 'native' || !engine.isBridgeAvailable() || settings.loading, reason: 'Native loop memory is only configurable through the connected Native bridge.' }),
      makeBooleanField('monitoring', 'INPUT THRU', engine.monitoringEnabled, (enabled) => setMonitoring(enabled), { disabled: !engine.getUiStatus().ready || settings.loading, reason: engine.getUiStatus().message || 'Audio is not ready.' }),
      makeNumberField('output-level', 'MASTER OUT', engine.getOutputLevel(), (value) => engine.setOutputLevel(value), { min: 0, max: 100, step: 1, disabled: !engine.getCapabilities().supportsOutputLevel, reason: engine.getCapabilities().outputLevelReason || 'Master output control is unavailable on this runtime.' }),
      makeActionField('test-tone', 'PLAY TEST TONE', () => { engine.playTestTone(); }, { disabled: !engine.getUiStatus().ready, reason: engine.getUiStatus().message }),
      makeActionField('loopback-test', settings.loopbackRunning ? 'MEASURING LOOPBACK…' : 'RUN LOOPBACK TEST', async () => {
        settings.loopbackRunning = true;
        settings.error = '';
        try { engine.setLatency(await engine.runLoopbackTest()); }
        catch (error) { settings.error = error instanceof Error ? error.message : String(error); }
        finally { settings.loopbackRunning = false; }
      }, { disabled: !engine.getUiStatus().ready || settings.loopbackRunning, reason: engine.getUiStatus().message }),
      makeActionField('refresh-devices', 'REFRESH AUDIO DEVICES', () => refreshDevices(), { disabled: settings.loading, reason: settings.error }),
    ];
    return chunks(fields);
  }

  function preference(group: PreferenceGroup) {
    const memory = readPreference(group) === 'MEMORY';
    return makeEnumField('preference-' + group, group, Number(memory), fieldOptions(['SYSTEM', 'MEMORY']),
      value => setPreference(group, value ? 'MEMORY' : 'SYSTEM'), {
        previewEditable: true, activate: () => setPreference(group, memory ? 'SYSTEM' : 'MEMORY'),
      });
  }

  function assignmentFields() {
    const rows = midiMemory[engine.getMode()];
    const index = assignIndex.value;
    const row = rows.value[index]!;
    const edit = (change: Partial<MidiBinding>) => {
      rows.value = rows.value.map((binding, i) => i === index ? { ...binding, ...change } : binding);
    };
    // The panel offers the hardware CC ranges. Preserve learned note bindings
    // and extended CCs until the source itself is explicitly changed.
    const sources = Array.from({length: 96}, (_, i) => i).filter(assignCc);
    const source = row.type === 'cc' ? sources.indexOf(row.number) : -1;
    const labels = sources.map(n => 'CC#' + n);
    if (source < 0) labels.unshift((row.type === 'cc' ? 'CC#' : 'NOTE') + row.number);
    const editable = { previewEditable: true, disabled: semanticMemory.state.busy };
    return [[
      makeNumberField('assign-index', 'ASSIGN', index + 1, n => { assignIndex.value = n - 1; }, { ...editable, min: 1, max: 16 }),
      makeBooleanField('assign-switch', 'SW', row.enabled, enabled => edit({ enabled }),
        { ...editable, activate: () => edit({ enabled: !row.enabled }) }),
      makeEnumField('assign-source', 'SOURCE', Math.max(0, source), fieldOptions(labels), n => {
        const number = sources[n - Number(source < 0)];
        if (number !== undefined) edit({ type: 'cc', number, channel: 0, portId: '' });
      }, editable),
      makeEnumField('assign-target', 'TARGET', midiTargets.indexOf(row.target), fieldOptions(midiTargets.map(midiTargetLabel)), n => {
        const target = midiTargets[n];
        if (target) edit({ target, mode: targetMode(target) });
      }, editable),
    ]];
  }

  function midiFields() {
    const state = midiSystem.value;
    const channel = { previewEditable: true, min: 1, max: 16 };
    return [[
      makeNumberField('midi-rx-control', 'RX CH CTL', state.controlChannel, n => { state.controlChannel = n; }, channel),
      makeNumberField('midi-rx-voice', 'RX CH VOICE', state.voiceChannel, n => { state.voiceChannel = n; }, channel),
      makeBooleanField('midi-pc', 'PC IN', state.programChange, enabled => { state.programChange = enabled; },
        { previewEditable: true, activate: () => { state.programChange = !state.programChange; } }),
      makeBooleanField('midi-notes', 'NOTE IN', state.notes, enabled => { state.notes = enabled; },
        { previewEditable: true, activate: () => { state.notes = !state.notes; } }),
    ]];
  }

  function pedalFields() {
    const mode = engine.getMode();
    return chunks(pedalIds.map(id => {
      const targets = pedalTargets(id);
      const labels = targets.map(target => target === 'OFF' ? 'OFF' : midiTargetLabel(target));
      return makeEnumField('pedal-' + id, id, targets.indexOf(readPedal(mode, id)), fieldOptions(labels),
        n => setPedal(mode, id, targets[n]!), { previewEditable: true });
    }));
  }
  function panelFields(layer: 'PLAY' | 'UNDO') {
    const mode = engine.getMode();
    return (['TRACK', 'FX'] as const).flatMap(button => chunks([1,2,3,4,5].map(track => {
      const key: PanelKey = `${layer}-${button}-${track}`;
      return makeEnumField('panel-' + key, button + ' ' + track, panelFunctions.indexOf(readPanel(mode, key)),
        fieldOptions(panelFunctions), n => setPanel(mode, key, panelFunctions[n]!), { previewEditable: true });
    })));
  }
  function outputFields() {
    const mode = engine.getMode();
    return (['thru', 'rhythm'] as const).map(source => outputIds.map(id => {
      const enabled = readOutput(mode, id)[source];
      const update = (next: boolean) => setOutput(mode, id, { [source]: next });
      return makeBooleanField('route-' + source + '-' + id, id + (source === 'thru' ? ' INPUT' : ' RHYTHM'),
        enabled, update, { previewEditable: true, activate: () => update(!enabled) });
    }));
  }

  const pages = computed(() => {
    statusRevision.value;
    const classicView = classic ? useDevicePanel().classicState.value.view : null;
    // Hardware-only pages are navigable, but cannot mutate USB, power or reset state.
    const readOnlySetting = (key: string, label: string) => makeActionField(key, label, () => false, {
      disabled: true, shortLabel: label, shortValue: '--', reason: 'No physical device provider. This setting is unavailable.',
    });
    if (classicView?.kind === 'editor' && classicView.target === 'menu') {
      const openProcessor = (category: string, label: string) => makeActionField(category, label, () => {
        useDevicePanel().classicDispatch({ type: 'OPEN_EDITOR', target: 'menu', category });
      }, { previewEditable: true });
      // A missing provider leaves each caption on its own encoder. No writes in preview.
      const panel = inPreview() ? null : engine.getPanelValues?.();
      const parameter = (index: number, label: string, min: number, max: number,
        format?: (n: number) => string, step = 1) => {
        const key = 'panel-dsp-' + index;
        const id = dialKey(key);
        const value = dialWrites.get(id)?.target ?? panel?.[index];
        if (value === undefined) return readOnlySetting(key, label);
        const write = (next: number) => submitDial(id, next, async target => {
          await engine.setPanelValue(index, target);
          statusRevision.value++;
        });
        if (index === 0) return makeBooleanField(key, label, value === 1, enabled => write(Number(enabled)));
        if (index === 16) return makeEnumField(key, label, value, fieldOptions(['OFF', 'MAIN']), write);
        if (index === 10 || index === 11) {
          // FLAT is below the LO CUT range and above the HI CUT range.
          const flat = index === 10 ? min - step : max + step;
          return makeNumberField(key, label, value || flat, next => write(next === flat ? 0 : next), {
            min: Math.min(min, flat), max: Math.max(max, flat), step, format: n => n === flat ? 'FLAT' : String(n),
          });
        }
        return makeNumberField(key, label, value, write, { min, max, step, format: format ?? String });
      };
      const q = (n: number) => (n / 10).toFixed(1);
      switch (classicView.category) {
        case 'input-eq': return [
          [parameter(0, 'SW', 0, 1), parameter(1, 'LO GAIN', -20, 20), parameter(2, 'HI GAIN', -20, 20),
            parameter(3, 'LO MID\nFREQ', 20, 10000, String, 10)],
          [parameter(4, 'LO MID\nQ', 5, 160, q), parameter(5, 'LO MID\nGAIN', -20, 20),
            parameter(6, 'HI MID\nFREQ', 20, 10000, String, 10), parameter(7, 'HI MID\nQ', 5, 160, q)],
          [parameter(8, 'HI MID\nGAIN', -20, 20), parameter(9, 'LEVEL', -20, 20),
            parameter(10, 'LO CUT', 20, 800, String, 10), parameter(11, 'HI CUT', 630, 12500, String, 10)],
        ];
        case 'input-dynamics': return [[parameter(12, 'COMP', 0, 100), parameter(13, 'NS', 0, 100)]];
        case 'master-fx': return [[parameter(14, 'COMP', 0, 40, n => n ? String(n) : 'OFF'),
          parameter(15, 'REVERB', 0, 40), parameter(16, 'INSERT', 0, 1)]];
        case 'midi': return [...(options.wiring ? midiFields() : []), [makeActionField('midi-settings', 'MIDI SYNC', () => {
          window.dispatchEvent(new CustomEvent('rc505-open-midi-settings'));
        }, { previewEditable: true })]];
        case 'assign': if (options.wiring) return assignmentFields(); break;
        case 'input-preference': return [[preference('MIC'), preference('INST1'), preference('INST2')]];
        case 'output-preference': return [[preference('MAIN'), preference('SUB1'), preference('SUB2'), preference('PHONES')],
          [preference('RHYTHM'), readOnlySetting('master-fx-unavailable', 'MFX')]];
        case 'input': return [[
          makeActionField('input-tools', 'SETUP', () => {
            useDevicePanel().classicDispatch({ type: 'OPEN_EDITOR', target: 'menu', category: 'input-setup' });
          }, { previewEditable: true }),
          openProcessor('input-eq', 'EQ'), openProcessor('input-dynamics', 'DYNA-\nMICS'),
          ...(options.wiring ? [makeActionField('input-preference', 'PREFERENCE', () => {
            useDevicePanel().classicDispatch({ type: 'OPEN_EDITOR', target: 'menu', category: 'input-preference' });
          }, { previewEditable: true })] : []),
        ]];
        case 'input-setup': return [[readOnlySetting('phantom-1', 'MIC1'), readOnlySetting('phantom-2', 'MIC2'),
          readOnlySetting('gain-inst1', 'GAIN\nINST1'), readOnlySetting('gain-inst2', 'GAIN\nINST2')]];
        case 'usb': return [[readOnlySetting('usb-storage', 'STORAGE'), readOnlySetting('usb-mode', 'MODE'),
          readOnlySetting('usb-routing', 'ROUTING'), readOnlySetting('usb-input', 'INPUT\nLEVEL')]];
        // Owner's Manual p.24. The app only owns its local SETUP preferences.
        // MEMORY and MEMORY+SYSTEM are deliberately not offered.
        case 'factory-reset': return [[makeActionField('reset-app-setup', 'APP SETUP', async () => {
          if (inPreview() || semanticMemory.state.busy) return false;
          const accepted = await confirmAction('RESET APP SETUP?\nDISPLAY, RECALL LIMITS,\nAUTO OFF, LEDS, FX KNOB.\nKEEP LOOPS AND MEMORIES.');
          const view = useDevicePanel().classicState.value.view;
          if (!accepted || inPreview() || semanticMemory.state.busy
            || view.kind !== 'editor' || view.category !== 'factory-reset') return false;
          resetLocalSetup();
          setFxKnobMode('IMMEDIATE');
          loopIndicator.setMode('STATUS');
          for (const key of Object.keys(DEFAULT_RC505_LOOP_STATUS_COLORS) as (keyof typeof DEFAULT_RC505_LOOP_STATUS_COLORS)[]) {
            loopStatusColors.setColor(key, DEFAULT_RC505_LOOP_STATUS_COLORS[key]);
          }
          useDevicePanel().returnToPlay();
          return true;
        }, { disabled: inPreview() || semanticMemory.state.busy,
          reason: 'Reset local SETUP only. Loops, memories, FX, and devices are preserved.' })]];
      }
    }
    if (classicView?.kind === 'editor' && classicView.target === 'menu' && classicView.category === 'assign') {
      const runtime = inPreview() ? 'preview' : engine.getMode();
      const index = assignIndex.value;
      const entry = panelMemory(runtime).assignments[index]!;
      const editable = { previewEditable: true };
      const bound = (key: 'min' | 'max') => {
        const label = 'TARGET ' + key.toUpperCase();
        const change = (value: number) => editAssignment(runtime, index, { [key]: value });
        return entry.target === 'PANEL MODE'
          ? makeEnumField('assign-' + key, label, entry[key], fieldOptions(['PLAY', 'UNDO']), change, editable)
          : makeNumberField('assign-' + key, label, entry[key], change, { ...editable, ...targetRange(entry.target) });
      };
      return [[
        makeNumberField('assign-index', 'ASSIGN', index + 1, value => { assignIndex.value = value - 1; },
          { ...editable, min: 1, max: 16 }),
        makeBooleanField('assign-sw', 'SW', entry.enabled, enabled => editAssignment(runtime, index, { enabled }), editable),
        makeEnumField('assign-source', 'SOURCE', entry.source, fieldOptions(assignmentSources),
          source => editAssignment(runtime, index, { source }), editable),
        makeEnumField('assign-mode', 'SOURCE MODE', sourceModes.indexOf(entry.mode), fieldOptions(sourceModes),
          value => editAssignment(runtime, index, { mode: sourceModes[value] }), editable),
      ], [
        makeEnumField('assign-target', 'TARGET', assignmentTargets.indexOf(entry.target), fieldOptions(assignmentTargets),
          value => {
            const target = assignmentTargets[value];
            if (target && target !== entry.target) editAssignment(runtime, index, { target, ...targetRange(target) });
          }, editable),
        bound('min'), bound('max'),
      ]];
    }
    if (classicView?.kind === 'editor' && classicView.target === 'menu' && classicView.category.startsWith('ctl-func')) {
      const runtime = inPreview() ? 'preview' : engine.getMode();
      const editable = { previewEditable: true };
      const unavailable = (key: string, label: string) => makeActionField(key, label, () => false, {
        disabled: true, reason: key === 'ctl-exp' ? 'No CTL/EXP input provider.' : 'Atomic clearing of all tracks is unavailable.',
        shortValue: '',
      });
      const open = (key: string, label: string) => makeActionField('ctl-' + key, label,
        () => { useDevicePanel().classicDispatch({ type: 'OPEN_EDITOR', target: 'menu', category: 'ctl-func-' + key.replace('panel-', '') }); }, editable);
      if (options.wiring && classicView.category === 'ctl-func-play') return panelFields('PLAY');
      if (options.wiring && classicView.category === 'ctl-func-undo') return panelFields('UNDO');
      if (options.wiring && classicView.category === 'ctl-func-pedals') return pedalFields();
      const ctlPage = (key: string, label: string, category: string) => options.wiring
        ? makeActionField(key, label, () => {
          useDevicePanel().classicDispatch({ type: 'OPEN_EDITOR', target: 'menu', category });
        }, { previewEditable: true }) : unavailable(key, label);
      if (classicView.category === 'ctl-func') return [[
        open('panel-play', 'PANEL PLAY'), open('panel-undo', 'PANEL UNDO'),
        ctlPage('ctl-exp', 'CTL/EXP', 'ctl-func-pedals'), open('preference', 'PREFERENCE'),
      ]];
      if (classicView.category === 'ctl-func-play' || classicView.category === 'ctl-func-undo') {
        const layer = classicView.category === 'ctl-func-play' ? 'play' : 'undo';
        const index = panelKey.value;
        const mapping = panelMapping(runtime, layer, index);
        return [[
          makeEnumField('ctl-key', 'BUTTON', index, fieldOptions(panelSources), value => { panelKey.value = value; }, editable),
          makeEnumField('ctl-action', 'PUSH', panelActions.indexOf(mapping.action), fieldOptions(panelActions),
            value => editMapping(runtime, layer, index, { action: panelActions[value] }), editable),
          makeNumberField('ctl-track', 'TRACK', mapping.track, track => editMapping(runtime, layer, index, { track }),
            { ...editable, min: 1, max: 5, disabled: mapping.action === 'OFF' }),
        ]];
      }
      const scope = (layer: 'play' | 'undo') => makeEnumField('ctl-mode-' + layer, 'MODE ' + layer.toUpperCase(),
        panelScopes.indexOf(panelScope(runtime, layer)), fieldOptions(panelScopes),
        value => setPanelScope(runtime, layer, panelScopes[value]!), editable);
      return [[
        options.wiring ? preference('MODE PLAY') : scope('play'), options.wiring ? preference('MODE UNDO') : scope('undo'),
        makeBooleanField('ctl-quick-clear', 'QUICK CLEAR', controls.state.quickClear, controls.setQuickClear,
          { previewEditable: true, activate: () => controls.setQuickClear(!controls.state.quickClear) }),
        unavailable('ctl-all-clear', 'ALL CLEAR'),
      ], ...(options.wiring ? [
        [preference('CTL1'), preference('CTL2'), preference('CTL3'), preference('CTL4')],
        [preference('EXP1'), preference('EXP2')],
      ] : [])];
    }
    // Official guide p.12: OUTPUT / ROUTING / INPUT/RHYTHM, INPUT THRU.
    // Jack routing filters are downstream of the global INPUT THRU switch.
    if (classicView?.kind === 'editor' && classicView.target === 'menu' && classicView.category.startsWith('output')) {
      const openOutput = (category: string) => { useDevicePanel().classicDispatch({ type: 'OPEN_EDITOR', target: 'menu', category }); };
      if (options.wiring && classicView.category === 'output-track-route') return [[], []];
      if (options.wiring && classicView.category === 'output-jacks') return outputFields();
      if (options.wiring && classicView.category === 'output-routing') return [[
        makeActionField('output-track-route', 'TRACK', () => openOutput('output-track-route'), { previewEditable: true }),
        makeActionField('output-jacks', 'INPUT/RHYTHM', () => openOutput('output-jacks'), { previewEditable: true }),
        makeBooleanField('output-input-thru', 'INPUT THRU', engine.monitoringEnabled, enabled => setMonitoring(enabled),
          { disabled: !engine.getUiStatus().ready || editPending.value }),
      ]];
      // Roland's Rhythm Guide procedure uses K2 at each level. Keep unsupported columns in place.
      if (classicView.category === 'output') return [[
        readOnlySetting('output-setup', 'SETUP'),
        makeActionField('output-routing', 'ROUTING', () => openOutput('output-routing'), { previewEditable: true }),
        readOnlySetting('output-eq', 'EQ'),
        makeActionField('master-fx', 'MASTER FX', () => openOutput('master-fx'), { previewEditable: true }),
      ], ...(options.wiring ? [[makeActionField('output-preference', 'PREFERENCE', () => openOutput('output-preference'), { previewEditable: true })]] : [])];
      if (classicView.category === 'output-routing') return [[
        readOnlySetting('output-track-route', 'TRACK'),
        makeActionField('output-input-rhythm', 'INPUT/RHYTHM', () => openOutput('output-input-rhythm'), { previewEditable: true }),
        readOnlySetting('output-phones-route', 'PHONES OUT'),
      ]];
      // Parameter Guide p.12, stereo-linked destinations. The Roland rhythm
      // routing tutorial confirms PAGE right, then K2 for RHYTHM OUT.
      return [
        [readOnlySetting('output-main-jack', 'MAIN'), readOnlySetting('output-sub1-jack', 'SUB1'),
          readOnlySetting('output-sub2-jack', 'SUB2')],
        [readOnlySetting('output-phones-rhythm', 'PHONES\nRHYTHM'), readOnlySetting('output-rhythm-out', 'RHYTHM\nOUT'),
          makeBooleanField('output-input-thru', 'INPUT THRU', engine.monitoringEnabled, (enabled) => setMonitoring(enabled),
            { disabled: !engine.getUiStatus().ready || editPending.value,
              reason: 'PARTIAL SOFTWARE ROUTE: global input monitoring only; no physical jack routing.' })],
      ];
    }
    if (classicView?.kind === 'editor' && classicView.target === 'menu' && classicView.category === 'setup') {
      const modes: readonly Rc505LoopIndicatorMode[] = ['STATUS', 'LOOP_POSITION', 'LEVEL'];
      const palette = RC505_LOOP_STATUS_PALETTE;
      const colorOptions = fieldOptions(palette.map(({ label }) => label));
      const colorField = (state: Rc505LoopStatusState) => makeEnumField(
        `loop-status-color-${state}`, state.toUpperCase(),
        palette.findIndex(({ color }) => color === loopStatusColors.colors.value[state]),
        colorOptions, (index) => {
          const option = palette[index];
          if (option) loopStatusColors.setColor(state, option.color);
        }, { previewEditable: options.loopStatusColors !== undefined },
      );
      const firstColorPage = ['rec', 'play', 'dub', 'stop'] as const;
      const setup = rc505Setup.value;
      const extent = (bound: 'memoryMin' | 'memoryMax') => {
        const lower = bound === 'memoryMin';
        return makeNumberField(lower ? 'memory-min' : 'memory-max', lower ? 'MIN' : 'MAX', setup[bound],
          value => updateRc505Setup(bound, value, inPreview()), {
            min: lower ? 1 : setup.memoryMin, max: lower ? setup.memoryMax : 99,
            format: value => String(value).padStart(2, '0'), previewEditable: true,
          });
      };
      return [[
        makeNumberField('contrast', 'CON-\nTRAST', setup.contrast,
          value => updateRc505Setup('contrast', value, inPreview()), { min: 1, max: 10, previewEditable: true }),
        makeEnumField('display-mode', 'DISPLAY\nMODE', setup.displayMode, fieldOptions(RC505_PLAY_SCREENS.map(s => s.label)),
          value => updateRc505Setup('displayMode', value, inPreview()), { previewEditable: true }),
        makeEnumField('loop-indicator-mode', 'LOOP INDICATOR', modes.indexOf(loopIndicator.mode.value),
        fieldOptions(modes), (index) => loopIndicator.setMode(modes[index] ?? 'STATUS'), {
          shortLabel: 'INDI-\nCATOR', previewEditable: options.loopIndicator !== undefined,
          shortValue: loopIndicator.mode.value === 'LOOP_POSITION' ? 'LOOP\nPOS' : loopIndicator.mode.value,
          format: () => loopIndicator.mode.value,
          reason: 'APPROX · NOT HARDWARE-VERIFIED. LEVEL uses the current runtime track meter; unavailable providers stay unavailable. LOOP POSITION/LEVEL ring drawings are engineering approximations, not hardware-verified LED mappings.',
         }),
        makeEnumField('fx-knob-mode', 'FX KNOB\nMODE', fxKnobMode.value === 'HOOK' ? 1 : 0,
          fieldOptions(['IMMEDIATE', 'HOOK']), index => setFxKnobMode(index ? 'HOOK' : 'IMMEDIATE', inPreview()),
          { previewEditable: true, shortValue: fxKnobMode.value === 'HOOK' ? 'HOOK' : 'IMME-\nDIATE' })],
        [makeBooleanField('auto-off', 'AUTO\nOFF', setup.autoOff,
          value => updateRc505Setup('autoOff', value, inPreview()), {
            previewEditable: true, fullText: 'AUTO OFF: Screen standby after 10 idle hours. Audio and loops stay active.',
          }), extent('memoryMin'), extent('memoryMax')],
        firstColorPage.map(colorField), [colorField('blank')]];
    }
    if (classicView?.kind === 'editor' && classicView.target === 'memory') {
      if (classicView.category === 'name') {
        const memory = useRc505Memory();
        // Character repertoire and group order are software approximations; the
        // hardware guide specifies the controls, not a complete character map.
        const groups = ['ABCDEFGHIJKLMNOPQRSTUVWXYZ', '0123456789', ' -_.!'];
        const cursor = nameCursor.value;
        const characters = [...memory.state.name];
        const current = characters[cursor] ?? ' ';
        const upper = current.toUpperCase();
        const groupIndex = Math.max(0, groups.findIndex(group => group.includes(upper)));
        const group = groups[groupIndex]!;
        const lowercase = current !== upper;
        const replace = (character: string) => {
          const next = [...memory.state.name];
          while (next.length <= nameCursor.value) next.push(' ');
          next[nameCursor.value] = character;
          memory.setName(next.join('').trimEnd());
        };
        const busy = { disabled: memory.state.busy, reason: memory.state.busy ? 'Memory operation is pending.' : 'Character groups are a software approximation.' };
        return [[
          makeEnumField('memory-name-group', 'GROUP / DELETE', groupIndex, fieldOptions(['ABC', '123', 'SYMBOL']), value => {
            const selected = groups[value]; if (selected) replace(selected[0]!);
          }, { ...busy, activate: () => { const next = [...memory.state.name]; next.splice(nameCursor.value, 1); memory.setName(next.join('')); } }),
          makeEnumField('memory-name-case', 'CASE / INSERT', lowercase ? 1 : 0, fieldOptions(['UPPER', 'LOWER']), value => replace(value ? current.toLowerCase() : current.toUpperCase()),
            { ...busy, activate: () => { const next = [...memory.state.name]; while (next.length < nameCursor.value) next.push(' '); next.splice(nameCursor.value, 0, ' '); memory.setName(next.slice(0, 12).join('').trimEnd()); } }),
          makeEnumField('memory-name-character', 'CHARACTER', Math.max(0, group.indexOf(upper)), fieldOptions([...group].map(char => char === ' ' ? 'SPACE' : char)), value => {
            const selected = group[value]; if (selected !== undefined) replace(lowercase ? selected.toLowerCase() : selected);
          }, { ...busy, format: () => current === ' ' ? 'SPACE' : current }),
          makeNumberField('memory-name-cursor', 'CURSOR', cursor + 1, value => { nameCursor.value = Math.max(0, Math.min(11, Math.round(value) - 1)); }, { ...busy, min: 1, max: 12 }),
        ]];
      }
      if (classicView.category === 'play') {
        // Changes on another channel can lock the global loop length.
        for (let id = 1; id <= 5; id++) getDeviceTrackController(id)?.runtimeRevision.value;
        const tracks = fieldOptions(Array.from({ length: 5 }, (_, index) => `TRACK${index + 1}`));
        return rc505Bindings().playPages(makeEnumField('play-current-track', 'CURRENT TRACK', currentTrackId.value - 1, tracks,
          index => { if (tracks[index]) focus.setCurrentTrack(index + 1); }, { previewEditable: true }));
      }
      const settings = engine.getRecordPlaySettings?.();
      const quantizeAvailable = settings?.quantizeAvailable ?? (engine.getMode?.() === 'browser' && settings?.available === true);
      const nativeLoopSyncActive = engine.getMode?.() === 'native' && !engine.getRc505Settings?.()
        && [1, 2, 3, 4, 5].some(trackId => engine.getTrackLoopSync?.(trackId) === true);
      const bounce = engine.getBrowserBounceSettings() ?? engine.getNativeBounceSettings();
      const bounceBusy = bounceSettingsBusy();
      return chunks([
        makeEnumField('rec-action', 'REC ACTION', settings?.recAction === 'REC->DUB' ? 0 : 1,
          fieldOptions(['REC→DUB', 'REC→PLAY']), value => engine.setRecordPlaySettings({ recAction: value === 0 ? 'REC->DUB' : 'REC->PLAY' }),
          { shortValue: settings?.available ? (settings.recAction === 'REC->DUB' ? 'REC->\nDUB' : 'REC->\nPLAY') : '--',
            disabled: !settings?.available, reason: settings?.reason || 'Record behavior is unavailable.' }),
        makeEnumField('record-quantize', 'QUANTIZE', settings?.quantize === 'OFF' ? 0 : 1,
          fieldOptions(['OFF', 'MEASURE']), value => engine.setRecordPlaySettings({ quantize: value === 0 ? 'OFF' : 'MEASURE' }),
          { shortLabel: 'QUAN-\nTIZE', disabled: !quantizeAvailable || nativeLoopSyncActive,
            reason: nativeLoopSyncActive ? 'Disable LOOP SYNC on all tracks before setting REC QUANTIZE OFF.'
              : quantizeAvailable ? '' : settings?.reason || 'Recording quantization is unavailable.' }),
        ...(engine.getBrowserAutoRecSettings() ? (() => {
          const autoRec = engine.getBrowserAutoRecSettings()!;
          const approximation = `Software approximation: raw-input peak threshold starts recording; no added pre-roll. ${engine.getMode?.() === 'native' ? 'Native uses raw-peak-dbfs-v1.' : 'Browser uses its raw-input peak detector.'} Roland’s exact detector mapping is unpublished.`;
          const nativeSettingsPending = engine.getMode?.() === 'native' && engine.isNativeAutoRecSettingsPending();
          const sensitivityKey = dialKey('auto-rec-sens');
          const sensitivityWrite = dialWrites.get(sensitivityKey);
          const sensitivityBlocked = nativeSettingsPending && !sensitivityWrite;
          return [
            makeBooleanField('auto-rec-sw', 'AUTO REC SW', autoRec.enabled, enabled => engine.setBrowserAutoRecSettings({ ...autoRec, enabled }),
              { disabled: nativeSettingsPending || !!sensitivityWrite, reason: nativeSettingsPending || sensitivityWrite
                  ? 'Native AUTO REC is waiting for callback acknowledgement; the displayed value is the last confirmed setting.' : approximation }),
            makeNumberField('auto-rec-sens', 'SENS', autoRec.sensitivity, sensitivity => {
              if (sensitivityKey !== dialKey('auto-rec-sens')) throw new Error('AUTO REC target changed.');
              const next = Math.round(sensitivity);
              if (engine.getMode() !== 'native') return engine.setBrowserAutoRecSettings({ ...autoRec, sensitivity: next });
              return submitDial(sensitivityKey, next, async target => {
                const current = engine.getBrowserAutoRecSettings();
                if (!current) throw new Error('Native AUTO REC readback unavailable.');
                await engine.setBrowserAutoRecSettings({ ...current, sensitivity: target });
              });
            }, { min: 1, max: 100, step: 1, encoderValue: sensitivityWrite?.target, disabled: sensitivityBlocked, shortValue: String(autoRec.sensitivity),
              reason: sensitivityBlocked ? 'Native AUTO REC is waiting for callback acknowledgement.' : approximation }),
          ];
        })() : [readOnlySetting('auto-rec-sw', 'AUTO REC SW'), readOnlySetting('auto-rec-sens', 'SENS')]),
        ...(bounce ? [
          makeBooleanField('bounce-sw', 'BOUNCE SW', bounce.bounceSw, (enabled) => {
            const current = engine.getBrowserBounceSettings() ?? engine.getNativeBounceSettings();
            if (!current) throw new Error('Bounce is unavailable in this audio mode.');
            if (engine.getMode() === 'browser') engine.setBrowserBounceSettings({ ...current, bounceSw: enabled });
            else return engine.setNativeBounceSettings({ ...current, bounceSw: enabled }).then(() => undefined);
          }, { disabled: bounceBusy, reason: bounceBusy ? 'Finish recording or overdubbing before changing Bounce.' : engine.getMode() === 'native' ? 'Native Bounce reads the pre-insert track playback tap; hardware FX placement is unverified.' : 'Browser source audio is taken before Track FX.' }),
          ...bounce.bounceTrack.map((enabled, index) => makeBooleanField(`bounce-track-${index + 1}`, `BOUNCE TRACK ${index + 1}`, enabled, (next) => {
            const current = engine.getBrowserBounceSettings() ?? engine.getNativeBounceSettings();
            if (!current) throw new Error('Bounce is unavailable in this audio mode.');
            const bounceTrack = [...current.bounceTrack]; bounceTrack[index] = next;
            if (engine.getMode() === 'browser') engine.setBrowserBounceSettings({ ...current, bounceTrack });
            else return engine.setNativeBounceSettings({ ...current, bounceTrack }).then(() => undefined);
          }, { disabled: bounceBusy, reason: bounceBusy ? 'Finish recording or overdubbing before changing Bounce.' : engine.getMode() === 'native' ? 'A destination track cannot record itself. Hardware FX placement is unverified.' : 'A destination track cannot record itself.' })),
        ] : [makeActionField('bounce', 'BOUNCE', () => {}, { disabled: true, reason: 'Bounce is unavailable in this audio mode.' })]),
      ]);
    }
    switch (device.state.page) {
      case 'input-fx': return inputFxFields();
      case 'track-fx': return classic ? trackFxFields().map((page) => page.filter((field) => field.key !== 'target')).filter((page) => page.length) : trackFxFields();
      case 'rhythm': return rhythmFields();
      case 'track': return trackFields();
      case 'menu': return classic ? [[makeActionField('partial-menu', 'UNAVAILABLE', () => {}, { disabled: true, reason: 'Use the hardware MENU hierarchy.' })]] : menuFields();
      case 'memory': return classic ? [[makeActionField('partial-memory', 'MEMORY PARTIAL', () => {}, { disabled: true, reason: 'Hardware Memory mapping is unavailable. Project archives are in Enhanced.' })]] : memoryFields();
      case 'settings': return classic ? [[makeActionField('partial-settings', 'UNAVAILABLE', () => {}, { disabled: true, reason: 'Audio device tools are available in Enhanced.' })]] : settingsFields();
      default: return [[]];
    }
  });
  function classicFieldText(field: DeviceScreenField) {
    // Keep fractional detents visible in both the short LCD label and its detail text.
    const format = field.format ?? (field.kind === 'number' && (field.step ?? 1) < 1 ? String : undefined);
    return { format, ...rc505LcdFieldText({ ...field, format, value: field.encoderValue ?? field.value }) };
  }

  const fxChangeBlocked = () => (device.state.page === 'input-fx' && controls.state.fxBusy.input) || (device.state.page === 'track-fx' && controls.state.fxBusy.track);
  const fields = computed<readonly DeviceScreenField[]>(() => (pages.value[Math.min(pageIndex.value, pages.value.length - 1)] ?? []).map((field) => ({
    ...field,
    ...(classic ? classicFieldText(field) : {}),
    ...(semanticMemory.state.busy ? { disabled: true, reason: 'Wait for the Memory transaction to finish.' } : {}),
    ...(!inPreview() && fxChangeBlocked()
      ? { disabled: true, reason: 'Wait for the current FX bank application.' } : {}),
    ...(field.setValue ? { setValue: (value: number) => {
      if (field.disabled) return;
      if (inPreview() && field.previewEditable) field.setValue?.(value);
      else if (!inPreview() && !fxChangeBlocked()) void runEdit(() => field.setValue?.(value));
    } } : {}),
    ...(field.activate ? { activate: () => { if (!field.disabled && !fxChangeBlocked()) void runEdit(() => field.activate?.()); } } : {}),
  })));
  const pageTitle = computed(() => {
    const view = classic ? useDevicePanel().classicState.value.view : null;
    if (view?.kind === 'editor' && view.target === 'memory') return view.category.toUpperCase();
    if (view?.kind === 'editor' && view.target === 'menu' && view.category.endsWith('-preference')) {
      return view.category.replace('-preference', ':PREFERENCE').replace('-', ' ').toUpperCase();
    }
    if (view?.kind === 'editor' && view.target === 'menu' && view.category === 'setup') {
      return view.pageIndex >= 2 ? 'LOOP STATUS COLOR' : 'SETUP';
    }
    if (view?.kind === 'editor' && view.target === 'menu' && view.category.startsWith('output')) return view.category === 'output' ? 'OUTPUT' : view.category === 'output-routing' ? 'OUTPUT / ROUTING' : 'ROUTING / INPUT/RHYTHM';
    const titles: Record<DevicePanelPage, string> = {
      home: 'HOME', mixer: 'MIXER', menu: 'MENU', memory: 'MEMORY · PCM/TEMPO', 'input-fx': `INPUT FX · ${currentInputSlot.value?.type || 'EMPTY'}`,
      'track-fx': `TRACK FX · ${trackFx.target.value === 'shared' ? 'SHARED' : `TRACK ${trackFx.target.value}`}`,
      rhythm: 'RHYTHM', settings: 'AUDIO SETTINGS', track: `TRACK ${currentTrackId.value}`,
    };
    return titles[device.state.page];
  });
  const status = computed(() => {
    statusRevision.value;
    if (statusText.value) return statusText.value;
    if (settings.error) return settings.error;
    const classicView = classic ? useDevicePanel().classicState.value.view : null;
    if (classicView?.kind === 'editor' && classicView.target === 'memory' && classicView.category === 'name') return `NAME: ${semanticMemory.state.name || '(EMPTY)'} · CHARACTER SET APPROXIMATION`;
    if (classicView?.kind === 'editor' && classicView.target === 'menu' && classicView.category === 'setup') {
      if (classicView.pageIndex === 1) return '';
      if (classicView.pageIndex >= 2) {
        const audio = engine.getUiStatus();
        return audio.ready || audio.engineRunning ? 'REC/PLAY KEY' : 'AUDIO OFF · PREVIEW';
      }
      return `LOOP RING VISUAL APPROXIMATION · ${engine.getMode().toUpperCase()} METER AVAILABILITY IS LIVE.`;
    }
    if (classicView?.kind === 'editor' && classicView.category === 'output-input-rhythm') return 'PARTIAL SOFTWARE ROUTE · GLOBAL INPUT THRU';
    if (inPreview() && ['input-fx', 'track-fx'].includes(device.state.page)) return '';
    const runtime = device.state.page === 'input-fx'
      ? input.runtimeStatus.value as (typeof input.runtimeStatus.value & { pendingRestart?: boolean; pendingApply?: boolean; acknowledged?: boolean })
      : device.state.page === 'track-fx' ? trackFx.runtimeStatus.value : null;
    if (runtime?.outcomeUnknown) return 'FX OUTCOME UNKNOWN · CHECK NATIVE STATUS';
    // Native deliberately rejects a live effect-type replacement and marks
    // the saved choice pending restart. That actionable state is more useful
    // than the accompanying rejection text until the user restarts Native.
    if (runtime?.pendingRestart) return classic ? 'APPLY IN ENHANCED' : 'SAVED · RESTART / APPLY FX';
    if (runtime?.error) return runtime.error;
    if (device.state.page === 'input-fx' && input.nativeNamedParametersPending.value) return 'NAMED PARAMETERS PENDING · WAIT FOR NATIVE ACK';
    if (device.state.page === 'track-fx' && trackFx.nativeNamedParametersPending.value) return 'NAMED PARAMETERS PENDING · WAIT FOR NATIVE ACK';
    if (runtime?.pendingApply) return 'WAIT FOR ACK';
    if (editPending.value) return 'WAIT FOR ACK';
    if (runtime?.acknowledged === true) return 'FX APPLIED · RUNTIME ACKNOWLEDGED';
    if (device.state.page === 'track-fx' && trackFx.warning.value) return trackFx.warning.value;
    if (device.state.page === 'input-fx') return input.fxUnavailableReason.value || '';
    if (device.state.page === 'track-fx') return trackFx.fxUnavailableReason.value || '';
    if (device.state.page === 'rhythm') return rhythm.message.value;
    if (device.state.page === 'track' && classic) {
      const audio = engine.tracks[currentTrackId.value - 1];
      if (audio && !inPreview()) {
        currentTrackController.value?.runtimeRevision.value;
        const operation = 'wasmOperation' in audio ? audio.wasmOperation : null;
        const scheduled = 'pendingFrame' in audio ? audio.pendingFrame :
          operation?.operationStatus === 'scheduled' ? operation.pendingFrame : 0;
        if (audio.pendingStopMode) return audio.pendingStopMode === 'LOOP' ? 'STOP AT LOOP END' : 'FADING OUT';
        if (scheduled) return `TRACK ${currentTrackId.value} SCHEDULED · FRAME ${scheduled}`;
        if (operation?.tempoPending) return 'SPEED CHANGE AT LOOP END';
        if (pageIndex.value === 3 && 'originalRecordingBpm' in audio && audio.originalRecordingBpm == null
          && engine.getTrackHasPhrase?.(currentTrackId.value) && engine.getRc505Settings?.()?.tracks[currentTrackId.value - 1]?.tempoSync) {
          return 'Original tempo unknown. The loop cannot follow BPM.';
        }
      }
      const selected = fields.value[selectedFieldIndex.value];
      if (selected?.disabled && selected.reason) return selected.reason;
      if (pageIndex.value === 4 && !inPreview()) return 'INPUT MIX combines MIC and INST. K1 selects the source. Press K1 to toggle.';
      return '';
    }
    if (device.state.page === 'track') return currentTrackController.value?.hqExportError.value || currentTrackController.value?.livePitchError.value || currentTrackController.value?.livePitchStatus.value || '';
    if (device.state.page === 'memory' && !classic) return memoryNotice.value;
    if (device.actionStatus.error || device.actionStatus.pending) return '';
    const selected = fields.value[selectedFieldIndex.value];
    if (selected?.disabled && selected.reason) return selected.reason;
    return engine.getUiStatus().lastError || engine.getUiStatus().message || '';
  });

  watch(
    () => [device.state.page, device.state.editorPageCount, pages.value.length] as const,
    ([page, , count]) => {
      const view = classic ? useDevicePanel().classicState.value.view : null;
      if (view?.kind !== 'editor' || view.target === page) device.setEditorPageCount(count);
    },
    { immediate: true, flush: 'sync' },
  );
  watch(() => device.state.page, (page) => {
    selectedFieldIndex.value = 0;
    if (page === 'settings' && !settings.loaded && !settings.loading) void refreshDevices();
    if (page === 'memory' && !classic) void refreshMemoryMetadata();
  }, { immediate: true });
  watch(fields, (nextFields) => {
    if (selectedFieldIndex.value >= nextFields.length) selectedFieldIndex.value = Math.max(0, nextFields.length - 1);
  });

  function enter(page?: DevicePanelPage, preview = false): void {
    if (page) {
      device.openPage(page);
      return;
    }
    const selected = fields.value[selectedFieldIndex.value];
    if (!selected || selected.disabled) return;
    if (selected.kind === 'action') {
      if (!preview || selected.previewEditable) void selected.activate?.();
    } else if (typeof document !== 'undefined') document.getElementById(`lcd-field-${selected.key}`)?.focus({ preventScroll: true });
  }

  function exit(): void {
    device.backPage();
  }

  function stepPage(direction: -1 | 1): void {
    device.changePage(direction);
  }

  function selectField(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= fields.value.length) return;
    selectedFieldIndex.value = index;
  }

  return {
    active,
    fields,
    bounceFields: computed(() => pages.value.flat().filter(field => field.key.startsWith('bounce-'))),
    pageTitle,
    pageIndex,
    pageCount,
    selectedFieldIndex: computed(() => selectedFieldIndex.value),
    status,
    enter,
    exit,
    stepPage,
    selectField,
  };
}
