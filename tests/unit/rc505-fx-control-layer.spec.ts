import { describe, expect, it } from 'vitest';
import { createRc505FxControlState, reduceRc505FxControl as step } from '../../src/ui/rc505/Rc505FxControlStateMachine';
describe('RC505 FX secondary layers', () => {
  it('ordinary slots only toggle, never open an editor', () => {
    expect(step(createRc505FxControlState(), { type: 'SLOT', slot: 'B' }).effects).toEqual([{ type: 'TOGGLE', slot: 'B' }]);
  });
  it('single EDIT opens the current object on release', () => {
    const down = step(createRc505FxControlState(), { type: 'EDIT_DOWN' });
    expect(down.effects).toEqual([]);
    expect(step(down.state, { type: 'EDIT_UP' })).toMatchObject({ state: { layer: 'EDIT', gesture: 'idle' }, effects: [{ type: 'OPEN_EDITOR' }] });
  });
  it('EDIT+slot consumes the fallback and does not toggle', () => {
    const down = step(createRc505FxControlState(), { type: 'EDIT_DOWN' }).state;
    const chord = step(down, { type: 'SLOT', slot: 'C' });
    expect(chord.effects).toEqual([{ type: 'OPEN_EDITOR', slot: 'C' }]);
    expect(step(chord.state, { type: 'EDIT_HOLD' }).state.layer).toBe('EDIT');
    expect(step(chord.state, { type: 'EDIT_UP' }).effects).toEqual([]);
  });
  it('direct slot edit replaces a pending EDIT tap without toggling or reopening', () => {
    const down = step(createRc505FxControlState(), { type: 'EDIT_DOWN' }).state;
    const pending = step(down, { type: 'EDIT_UP', defer: true }).state;
    const edit = step(pending, { type: 'EDIT_SLOT', slot: 'D' });
    expect(edit).toEqual({
      state: { layer: 'EDIT', gesture: 'idle', consumed: false },
      effects: [{ type: 'OPEN_EDITOR', slot: 'D' }],
    });
    expect(step(edit.state, { type: 'EDIT_TAP_TIMEOUT' }).effects).toEqual([]);
  });
  it('direct slot edit does not interfere with an active EDIT hold or Bank Select', () => {
    const down = step(createRc505FxControlState(), { type: 'EDIT_DOWN' }).state;
    expect(step(down, { type: 'EDIT_SLOT', slot: 'D' })).toEqual({ state: down, effects: [] });
    const bank = step(down, { type: 'EDIT_HOLD' }).state;
    expect(step(bank, { type: 'EDIT_SLOT', slot: 'D' })).toEqual({ state: bank, effects: [] });
  });
  it('hold enters Bank Select, slot selects bank, EDIT exits with no toggle or editor', () => {
    const held = step(step(createRc505FxControlState(), { type: 'EDIT_DOWN' }).state, { type: 'EDIT_HOLD' }).state;
    expect(held.layer).toBe('BANK_SELECT');
    const released = step(held, { type: 'EDIT_UP' });
    expect(released.effects).toEqual([]);
    expect(step(released.state, { type: 'SLOT', slot: 'D' }).effects).toEqual([{ type: 'APPLY_BANK', slot: 'D' }]);
    const exited = step(released.state, { type: 'EDIT_DOWN' });
    expect(step(exited.state, { type: 'EDIT_UP' })).toMatchObject({ state: { layer: 'NORMAL' }, effects: [] });
  });
  it('a second hold selects a temporary Bank without opening an editor', () => {
    const down = step(createRc505FxControlState(), { type: 'EDIT_DOWN' }).state;
    const first = step(down, { type: 'EDIT_UP', defer: true });
    expect(first.effects).toEqual([]);
    expect(step(first.state, { type: 'EDIT_TAP_TIMEOUT' }).effects).toEqual([{ type: 'OPEN_EDITOR' }]);
    const second = step(first.state, { type: 'EDIT_DOWN' }).state;
    const bank = step(second, { type: 'EDIT_HOLD' });
    expect(bank).toMatchObject({ state: { layer: 'BANK_SELECT', gesture: 'quick-bank' }, effects: [] });
    expect(step(bank.state, { type: 'SLOT', slot: 'B' }).effects).toEqual([{ type: 'APPLY_BANK', slot: 'B' }]);
    expect(step(bank.state, { type: 'EDIT_UP' })).toEqual({ state: createRc505FxControlState(), effects: [] });
    expect(step(bank.state, { type: 'CANCEL' }).state.layer).toBe('NORMAL');
  });
  it('cancel prevents a delayed hold or release from performing an action', () => {
    const cancelled = step(step(createRc505FxControlState(), { type: 'EDIT_DOWN' }).state, { type: 'CANCEL' }).state;
    expect(step(cancelled, { type: 'EDIT_HOLD' }).state.layer).toBe('NORMAL');
    expect(step(cancelled, { type: 'EDIT_UP' }).effects).toEqual([]);
  });
});
