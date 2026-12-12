import { computed, inject, provide, reactive, ref, watch, type InjectionKey } from 'vue';
import { useRc505LoopStatusColors } from './useRc505LoopStatusColors';
import type { Rc505LoopStatusColor, Rc505LoopStatusColors, Rc505LoopStatusState } from '../ui/rc505/rc505ControlTypes';
import { cloneFxPresetSlots } from '../ui/rc505/Rc505FxBankStore';
import type { Rc505FxSwitchSettings } from '../ui/rc505/Rc505FxSwitchController';
import type { FxSlotState } from './useFxPanelState';
import type { FxLocation, FxSlotId } from './usePanelFocus';
import { Transport } from '../core/Transport';
import { TrackState } from '../core/types';
import { useRc505LoopIndicator, type Rc505LoopIndicatorMode } from './useRc505LoopIndicator';

function makeTrack() {
  return {
    state: TrackState.EMPTY as TrackState,
    fxOn: false,
    playbackStartedAt: 0,
    history: null as 'recording' | 'overdub' | null,
    undone: false,
  };
}

function isAudible(state: TrackState): boolean {
  return state === TrackState.PLAYING || state === TrackState.OVERDUBBING;
}

function hasPhrase(state: TrackState): boolean {
  return isAudible(state) || state === TrackState.STOPPED;
}

function createFxPreview() {
  const bank = ref<FxSlotId>('A');
  const selected = ref<FxSlotId>('A');
  const profiles = reactive<Partial<Record<FxSlotId, FxSlotState[]>>>({});
  const switches = reactive<Partial<Record<FxSlotId, Rc505FxSwitchSettings>>>({});
  const slots = computed(() => profiles[bank.value] ?? []);
  const slot = computed(() => slots.value.find(row => row.id === selected.value));
  function openBank(id: FxSlotId, source: readonly FxSlotState[]): void {
    profiles[id] ??= cloneFxPresetSlots(source);
    bank.value = id;
  }
  function reset(): void {
    for (const id of Object.keys(profiles) as FxSlotId[]) delete profiles[id];
    for (const id of Object.keys(switches) as FxSlotId[]) delete switches[id];
    bank.value = 'A';
    selected.value = 'A';
  }
  return { bank, selected, slots, slot, switches, openBank, reset };
}

function createClassicPanelPreview() {
  const fx: Record<FxLocation, ReturnType<typeof createFxPreview>> = { input: createFxPreview(), track: createFxPreview() };
  const tracks = reactive(Array.from({ length: 5 }, makeTrack));
  const undoLayer = ref(false);
  const loopStatusColors = ref<Rc505LoopStatusColors | null>(null);
  const indicatorMode = ref<Rc505LoopIndicatorMode | null>(null);
  const undoLayerActive = computed(() => undoLayer.value);
  const isAnyTrackPlaying = computed(() => tracks.some(track => isAudible(track.state) || track.state === TrackState.RECORDING));
  const transport = Transport.getInstance();

  function track(trackId: number) {
    const model = tracks[trackId - 1]!;
    return { state: model.state, fxOn: model.fxOn, hasPhrase: hasPhrase(model.state) };
  }

  function history(trackId: number) {
    const { state, history, undone } = tracks[trackId - 1]!;
    const available = history !== null && state !== TrackState.RECORDING && state !== TrackState.OVERDUBBING;
    return { canUndo: available && !undone, canRedo: available && undone, busy: false };
  }

  function pressRecord(trackId: number, historyOnly = undoLayer.value): void {
    const model = tracks[trackId - 1]!;
    if (historyOnly) {
      const step = history(trackId);
      if (!step.canUndo && !step.canRedo) return;
      model.undone = !model.undone;
      if (model.history === 'recording') model.state = model.undone ? TrackState.EMPTY : TrackState.STOPPED;
      return;
    }
    switch (model.state) {
      case TrackState.EMPTY:
        Object.assign(model, { state: TrackState.RECORDING, history: null, undone: false });
        break;
      case TrackState.RECORDING:
        Object.assign(model, { state: TrackState.PLAYING, history: 'recording', playbackStartedAt: performance.now() });
        break;
      case TrackState.STOPPED:
        model.state = TrackState.PLAYING;
        model.playbackStartedAt = performance.now();
        break;
      case TrackState.PLAYING:
        model.state = TrackState.OVERDUBBING;
        break;
      case TrackState.OVERDUBBING:
        Object.assign(model, { state: TrackState.PLAYING, history: 'overdub', undone: false });
    }
  }

  function stopTrack(trackId: number, clear: boolean): void {
    const model = tracks[trackId - 1]!;
    if (clear) {
      Object.assign(model, { state: TrackState.EMPTY, history: null, undone: false, playbackStartedAt: 0 });
      return;
    }
    if (model.state === TrackState.EMPTY || model.state === TrackState.STOPPED) return;
    if (model.state !== TrackState.PLAYING) {
      model.history = model.state === TrackState.OVERDUBBING ? 'overdub' : 'recording';
      model.undone = false;
    }
    model.state = TrackState.STOPPED;
  }

  function toggleAllTransport(startTrack?: readonly boolean[], stopMask?: readonly boolean[]): void {
    if (isAnyTrackPlaying.value) {
      tracks.forEach((_, index) => { if (stopMask?.[index] !== false) stopTrack(index + 1, false); });
      return;
    }
    const start = performance.now();
    tracks.forEach((model, index) => {
      if (model.state !== TrackState.STOPPED || startTrack?.[index] === false) return;
      model.state = TrackState.PLAYING;
      model.playbackStartedAt = start;
    });
  }

  function readPosition(trackId: number, measureOnly: boolean): number | null {
    const model = tracks[trackId - 1]!;
    if (!isAudible(model.state)) return null;
    // Two measures are enough to demonstrate the difference between the two ring modes.
    const period = transport.getMeasureDuration() * (measureOnly ? 1 : 2) * 1000;
    return Math.max(0, performance.now() - model.playbackStartedAt) % period / period;
  }

  function readLevel(trackId: number): number | null {
    const model = tracks[trackId - 1]!;
    if (!isAudible(model.state) || !Number.isFinite(transport.bpm) || transport.bpm <= 0) return null;
    // A decaying beat envelope makes the simulated meter move without an input signal.
    const beats = Math.max(0, performance.now() - model.playbackStartedAt) * transport.bpm / 60_000;
    return 0.12 + 0.78 * Math.exp(-4 * (beats % 1));
  }

  function toggleTrackFx(trackId: number): void {
    const model = tracks[trackId - 1]!;
    model.fxOn = !model.fxOn;
  }

  function toggleUndoLayer(): void { undoLayer.value = !undoLayer.value; }
  function reset(): void {
    tracks.forEach(model => Object.assign(model, makeTrack()));
    undoLayer.value = false;
    indicatorMode.value = null;
    fx.input.reset();
    fx.track.reset();
    loopStatusColors.value = null;
  }

  return { track, history, pressRecord, stopTrack, toggleTrackFx, toggleAllTransport, readPosition, readLevel, isAnyTrackPlaying, undoLayerActive, toggleUndoLayer, indicatorMode, loopStatusColors, fx, reset };
}

const previewKey: InjectionKey<ReturnType<typeof createClassicPanelPreview>> = Symbol('Classic panel preview');

export function provideClassicPanelPreview(active: () => boolean, backend: () => string): void {
  const preview = createClassicPanelPreview();
  provide(previewKey, preview);
  watch([active, backend], preview.reset, { flush: 'sync' });
}

export function useClassicPanelPreview() {
  return inject(previewKey, createClassicPanelPreview, true);
}

export function useClassicPanelLoopStatusColors(preview: () => boolean) {
  const panel = useClassicPanelPreview();
  const saved = useRc505LoopStatusColors();
  const colors = computed(() => preview() ? panel.loopStatusColors.value ?? saved.colors.value : saved.colors.value);
  return {
    colors,
    setColor(state: Rc505LoopStatusState, color: Rc505LoopStatusColor): void {
      if (preview()) panel.loopStatusColors.value = { ...colors.value, [state]: color };
      else saved.setColor(state, color);
    },
  };
}

export function useClassicPanelLoopIndicator(preview: () => boolean) {
  const panel = useClassicPanelPreview();
  const saved = useRc505LoopIndicator();
  return {
    mode: computed(() => preview() ? panel.indicatorMode.value ?? saved.mode.value : saved.mode.value),
    setMode(next: Rc505LoopIndicatorMode): void {
      if (preview()) panel.indicatorMode.value = next;
      else saved.setMode(next);
    },
  };
}
