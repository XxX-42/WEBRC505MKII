import type { Rc505FxControlLayer } from './rc505ControlTypes';
export type Rc505FxSlot = 'A' | 'B' | 'C' | 'D';
export interface Rc505FxControlState {
  layer: Rc505FxControlLayer;
  gesture: 'idle' | 'press' | 'tap-pending' | 'quick-press' | 'quick-bank';
  consumed: boolean;
}
export type Rc505FxEvent =
  | { type: 'EDIT_UP'; defer?: boolean }
  | { type: 'EDIT_DOWN' | 'EDIT_HOLD' | 'EDIT_TAP_TIMEOUT' | 'CANCEL' }
  | { type: 'SLOT' | 'EDIT_SLOT'; slot: Rc505FxSlot };
export type Rc505FxEffect = { type: 'TOGGLE' | 'APPLY_BANK'; slot: Rc505FxSlot } | { type: 'OPEN_EDITOR'; slot?: Rc505FxSlot };
export const createRc505FxControlState = (): Rc505FxControlState => ({ layer: 'NORMAL', gesture: 'idle', consumed: false });

export function reduceRc505FxControl(state: Rc505FxControlState, event: Rc505FxEvent): { state: Rc505FxControlState; effects: Rc505FxEffect[] } {
  switch (event.type) {
    case 'EDIT_DOWN':
      return { state: {
        layer: state.layer === 'BANK_SELECT' ? 'NORMAL' : state.layer,
        gesture: state.gesture === 'tap-pending' ? 'quick-press' : 'press',
        consumed: state.layer === 'BANK_SELECT',
      }, effects: [] };
    case 'EDIT_HOLD':
      if (state.consumed || (state.gesture !== 'press' && state.gesture !== 'quick-press')) return { state, effects: [] };
      return { state: { ...state, layer: 'BANK_SELECT', consumed: true,
        gesture: state.gesture === 'quick-press' ? 'quick-bank' : 'press',
      }, effects: [] };
    case 'EDIT_UP':
      if (state.gesture === 'quick-bank') return { state: createRc505FxControlState(), effects: [] };
      if (state.gesture === 'press' && !state.consumed && event.defer) {
        return { state: { ...state, gesture: 'tap-pending' }, effects: [] };
      }
      if ((state.gesture === 'press' || state.gesture === 'quick-press') && !state.consumed) {
        return { state: { layer: 'EDIT', gesture: 'idle', consumed: false }, effects: [{ type: 'OPEN_EDITOR' }] };
      }
      return { state: { ...state, gesture: 'idle', consumed: false }, effects: [] };
    case 'EDIT_TAP_TIMEOUT':
      return state.gesture === 'tap-pending'
        ? { state: { layer: 'EDIT', gesture: 'idle', consumed: false }, effects: [{ type: 'OPEN_EDITOR' }] }
        : { state, effects: [] };
    case 'CANCEL':
      return { state: { ...state, layer: state.gesture === 'quick-bank' ? 'NORMAL' : state.layer,
        gesture: 'idle', consumed: false }, effects: [] };
    case 'EDIT_SLOT':
      if (state.layer === 'BANK_SELECT' || (state.gesture !== 'idle' && state.gesture !== 'tap-pending')) {
        return { state, effects: [] };
      }
      return openSlotEditor(createRc505FxControlState(), event.slot);
    case 'SLOT':
      if (state.layer === 'BANK_SELECT') return { state, effects: [{ type: 'APPLY_BANK', slot: event.slot }] };
      if (state.gesture === 'press' || state.gesture === 'quick-press') {
        // A slot pressed during the second hold belongs to the shortcut.
        if (state.gesture === 'quick-press') {
          return { state: { ...state, layer: 'BANK_SELECT', gesture: 'quick-bank', consumed: true },
            effects: [{ type: 'APPLY_BANK', slot: event.slot }] };
        }
        if (state.consumed) return { state, effects: [] };
        return openSlotEditor({ ...state, consumed: true }, event.slot);
      }
      return { state: { ...state, gesture: 'idle' }, effects: [{ type: 'TOGGLE', slot: event.slot }] };
  }
}

function openSlotEditor(state: Rc505FxControlState, slot: Rc505FxSlot): { state: Rc505FxControlState; effects: Rc505FxEffect[] } {
  return { state: { ...state, layer: 'EDIT' }, effects: [{ type: 'OPEN_EDITOR', slot }] };
}
