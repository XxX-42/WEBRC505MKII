import { reactive, readonly } from 'vue';
import type { FxSlotId } from './usePanelFocus';
import type { Rc505ControlLayer, Rc505FxControlLayer } from '../ui/rc505/rc505ControlTypes';
type ControlErrorScope = 'general' | 'input-fx' | 'track-fx';

const QUICK_CLEAR_KEY = 'webrc505.rc505.quick-clear.v1';
function readQuickClear(): boolean {
  try { return globalThis.localStorage?.getItem(QUICK_CLEAR_KEY) !== 'off'; }
  catch { return true; }
}
const state = reactive({
  quickClear: readQuickClear(),
  emptyRecordPress: 0,
  locateTrack: null as number | null,
  controlLayer: 'NORMAL' as Rc505ControlLayer,
  fxLayers: { input: 'NORMAL', track: 'NORMAL' } as Record<'input' | 'track', Rc505FxControlLayer>,
  fxBusy: { input: false, track: false },
  fxConfirmedBank: { input: null, track: null } as Record<'input' | 'track', FxSlotId | null>,
  error: '',
  errorDetail: '',
  errorScope: 'general' as ControlErrorScope,
});

export function useRc505Controls() {
  return {
    state: readonly(state),
    signalEmptyRecordPress() { state.emptyRecordPress++; },
    setQuickClear(enabled: boolean) {
      try { globalThis.localStorage?.setItem(QUICK_CLEAR_KEY, enabled ? 'on' : 'off'); }
      catch { return false; }
      state.quickClear = enabled;
      return true;
    },
    setLocateTrack(trackId: number | null) { state.locateTrack = trackId; },
    toggleUndoLayer() { state.controlLayer = state.controlLayer === 'NORMAL' ? 'UNDO_REDO' : 'NORMAL'; state.error = ''; state.errorDetail = ''; state.errorScope = 'general'; },
    setFxLayer(location: 'input' | 'track', layer: Rc505FxControlLayer) { state.fxLayers[location] = layer; },
    setFxConfirmedBank(location: 'input' | 'track', bank: FxSlotId | null) { state.fxConfirmedBank[location] = bank; },
    setFxBusy(location: 'input' | 'track', busy: boolean) { state.fxBusy[location] = busy; },
    reportError(message: string, detail = message, scope: ControlErrorScope = 'general') { state.error = message; state.errorDetail = detail; state.errorScope = scope; },
    errorFor(context: 'play' | 'input-fx' | 'track-fx' | 'other') {
      return state.errorScope === 'general' || context === 'play' || context === state.errorScope ? state.error : '';
    },
    clearError(scope: ControlErrorScope) { if (state.errorScope === scope) { state.error = ''; state.errorDetail = ''; } },
    reset() { state.locateTrack = null; state.controlLayer = 'NORMAL'; state.fxLayers.input = 'NORMAL'; state.fxLayers.track = 'NORMAL'; state.fxBusy.input = false; state.fxBusy.track = false; state.fxConfirmedBank.input = null; state.fxConfirmedBank.track = null; state.error = ''; state.errorDetail = ''; state.errorScope = 'general'; },
  };
}
