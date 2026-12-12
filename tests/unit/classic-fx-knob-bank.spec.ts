import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick, reactive, ref } from 'vue';
import { OFFICIAL_FX_EFFECTS } from '../../src/audio/fx/official/parameters';
import { rc505FxKnob, rememberClassicFxSelection, usesOfficialKnob } from '../../src/ui/rc505/rc505FxKnob';
import type { FxSlotState } from '../../src/composables/useFxPanelState';

type Path = 'input' | 'track';
type Params = Record<string, number>;
const pointer = { pointerId: 8, pointerType: 'mouse', button: 0, isPrimary: true, clientX: 10, clientY: 100 };
function dispatch(type: string, clientY: number) {
  window.dispatchEvent(Object.assign(new Event(type), { ...pointer, clientY }));
}
const dist = { drive_db: 12.6, mix_percent: 35, official_dist: 66, official_tone: -42, official_type: 5 };

// Keep the real panel, slot watcher, FX banks (including storage and their sync
// invalidation watcher), switch LED resolver and raw pointer handlers mounted.
// Only audio I/O and unrelated panel services are stand-ins.
async function setup(mode: 'browser' | 'native', location: Path, id: 'A' | 'B' | 'C' | 'D' = 'A') {
  vi.resetModules();
  localStorage.clear();
  vi.useFakeTimers();
  const { nativeCatalogEffectId, nativeCatalogMacroParameters } = await import('../../src/audio/nativeFxCatalog');
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach(listener => listener());
  const slots = ['A', 'B', 'C', 'D'].map(slot => ({
    slot, type: slot === id ? 'DIST' : 'NONE', active: slot === id, state: 'ready', error: '',
    applied: { revision: 133, frame: 128, parameters: { ...dist } },
    parameters: slot === id ? { ...dist } as Params : {} as Params,
    requested: slot === id ? { ...dist } as Params : {} as Params,
    revision: 133, requestedRevision: 133,
  }));
  const index = slots.findIndex(slot => slot.slot === id);
  const a = slots[index]!;
  const writes: Params[] = [];
  const descriptor = (id: string) => ({ id, minimum: -100, maximum: 100, defaultValue: 50, discrete: false });
  const engine = {
    getMode: () => mode, getMixerControlIdentity: () => 'host-1',
    onStatusChange(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); },
    getCapabilities: () => ({ supportsInputFx: true, supportsTrackFx: true, fxReason: '' }),
    getNativeCatalogFxOptions: () => ['DIST', 'EQ', 'NONE'],
    getNativeCatalogFxParameterSchema: () => ({ parameters: Object.keys(dist).map(descriptor), legacyAliases: [] }),
    getNativeCatalogFxSlotStatus(_path: Path, index: number) {
      const row = slots[index]!;
      const effect = nativeCatalogEffectId(row.type);
      const pending = row.requestedRevision !== row.revision;
      return {
        slot: row.slot, trackId: 0, requestedEffectId: effect, acknowledgedEffectId: effect,
        requestedRevision: row.requestedRevision, appliedRevision: row.revision,
        requestedBypassed: !!effect && !row.active, appliedBypassed: !!effect && !row.active, prepared: !!effect,
        acknowledged: !pending, pendingApply: pending, requestedParameters: { ...row.requested },
        acknowledgedParameters: { ...row.parameters },
      };
    },
    getNativeCatalogFxParameterSnapshot(_path: Path, index: number, _track: number, overrides?: Params) {
      return { ...slots[index]!.requested, ...overrides };
    },
    getBrowserSharedFxSnapshot: () => slots.map(row => ({ ...row })),
    setFxType(path: Path, index: number, type: string) {
      const row = slots[index]!;
      if (location !== path || type === row.type) return;
      row.type = type;
      row.requested = {}; row.parameters = {};
    },
    setFxParam(path: Path, index: number, amount: number) {
      if (location !== path) return;
      const row = slots[index]!;
      row.requested = { ...row.requested, ...nativeCatalogMacroParameters(row.type, amount) };
    },
    setFxActive(path: Path, index: number, active: boolean) {
      if (location === path) slots[index]!.active = active;
    },
    setCatalogFxParameters(path: Path, index: number, patch: Params) {
      if (location !== path) return;
      const row = slots[index]!;
      writes.push({ ...patch });
      row.requested = mode === 'native' ? { ...patch } : { ...row.requested, ...patch };
      row.requestedRevision++;
      if (mode === 'browser') confirm();
    },
  };
  function confirm() {
    a.revision = a.requestedRevision;
    a.parameters = { ...a.requested };
    notify();
  }
  const bank = vi.fn();
  const controls = { state: reactive({ fxLayers: { input: 'NORMAL', track: 'NORMAL' } }),
    setFxLayer: vi.fn(), setFxBusy: vi.fn(), setFxConfirmedBank: bank, reportError: vi.fn(), clearError: vi.fn() };
  vi.doMock('../../src/audio/AudioEngine', () => ({ AudioEngine: { getInstance: () => engine } }));
  vi.doMock('../../src/composables/useBrowserTrackFxState', () => ({ ensureBrowserTrackFxStateInitialized: vi.fn() }));
  vi.doMock('../../src/composables/useRc505Controls', () => ({ useRc505Controls: () => controls }));
  const trackTarget = ref<'shared' | number>('shared');
  vi.doMock('../../src/composables/useTrackFxTargetState', () => ({ useTrackFxTargetState: () => ({
    target: trackTarget, selectTarget: (id: 'shared' | number) => { trackTarget.value = id; },
  }) }));
  vi.doMock('../../src/composables/useRc505Memory', () => ({ useRc505Memory: () => ({ state: reactive({ busy: false }) }) }));
  vi.doMock('../../src/composables/useRc505FxSwitchSettings', () => ({ selectRc505FxSwitchBank: vi.fn(),
    useRc505FxSwitchSettings: () => ({ state: { error: '', settings: {}, adoptionRevision: 0 } }) }));
  const state = await import('../../src/composables/useFxPanelState');
  const panel = state.useFxPanelState(location);
  if (mode === 'native') await state.adoptCommittedNativeSharedFxBank(location);
  else {
    Object.assign(panel.slots.value[index]!, { type: 'DIST', active: true, value: 35, namedParametersByType: { DIST: { ...dist } } });
    await nextTick();
  }
  panel.selectSlot(id);
  const component = (await import('../../src/components/panel/FxBankControls.vue')).default;
  const wrapper = mount(component, { props: { location, title: location, color: 'red', modelValue: 35, preview: false },
    global: { stubs: { HardwareButton: true } } });
  notify();
  await nextTick();
  const knob = wrapper.get('[role="slider"]');
  const led = wrapper.get(`[data-testid="${location}-fx-slot-${id.toLowerCase()}"]`);
  const row = panel.slots.value[index]!;
  return { wrapper, row, a, slots, bank, knob, led, writes, confirm, notify, panel, trackTarget };
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.resetModules(); localStorage.clear(); });

it.each([0, 1])('a deferred input EDIT follows the Play page identity after refresh to page %i', async pageIndex => {
  const classicState = ref({ view: { kind: 'play', pageIndex: 0 } });
  vi.doMock('../../src/composables/useDevicePanel', () => ({ useDevicePanel: () => ({ classicState }) }));
  const { wrapper } = await setup('browser', 'input');
  try {
    const edit = wrapper.getComponent('[data-testid="input-fx-edit-button"]');
    edit.vm.$emit('press');
    edit.vm.$emit('release');
    expect(wrapper.emitted('edit')).toBeUndefined();
    classicState.value = { view: { kind: 'play', pageIndex } };
    await nextTick();
    await vi.advanceTimersByTimeAsync(320);
    expect(wrapper.emitted('edit') ?? []).toHaveLength(pageIndex === 0 ? 1 : 0);
  } finally {
    wrapper.unmount();
    vi.doUnmock('../../src/composables/useDevicePanel');
  }
});

describe.each(['input', 'track'] as const)('%s with the actual bank confirmation watcher', path => {
  it.each(['native', 'browser'] as const)('keeps one %s drag across Bank ACKs, reversal and return from EQ', async mode => {
    const id = path === 'input' ? (mode === 'native' ? 'A' : 'B') : (mode === 'native' ? 'C' : 'D');
    const h = await setup(mode, path, id);
    try {
      expect(h.bank).toHaveBeenLastCalledWith(path, 'A');
      expect(h.knob.attributes('aria-valuenow')).toBe('66');
      for (const pass of [0, 1]) {
        if (pass === 1) {
          h.row.type = 'EQ';
          h.row.value = 50;
          await nextTick();
          h.confirm();
          h.row.type = 'DIST';
          await nextTick();
          h.confirm();
          await vi.advanceTimersByTimeAsync(105);
          expect(h.knob.attributes('aria-valuenow')).toBe('66');
        }
        h.writes.length = 0;
        h.bank.mockClear();
        await h.knob.trigger('pointerdown', pointer);
        const context = h.knob.attributes('data-fx-target');
        for (const [y, expected] of [[130, 51], [190, 21], [142, 45], [100, 66]] as const) {
          dispatch('pointermove', y);
          await nextTick();
          h.notify();
          await nextTick();
          expect(h.knob.classes()).toContain('is-interacting');
          expect(h.knob.attributes('aria-valuenow')).toBe(String(expected));
          h.confirm();
          await vi.advanceTimersByTimeAsync(110);
          expect(h.knob.attributes('data-fx-target')).toBe(context);
          expect(h.knob.classes()).toContain('is-interacting');
          expect(h.led.attributes('data-fx-enabled')).toBe('true');
          expect(h.a.parameters).toEqual({ ...dist, official_dist: expected });
        }
        dispatch('pointerup', 100);
        await vi.advanceTimersByTimeAsync(5000);
        expect(h.knob.attributes('aria-valuenow')).toBe('66');
        expect(h.knob.classes()).not.toContain('is-interacting');
        expect(h.bank).toHaveBeenCalledWith(path, null);
        expect(h.bank).toHaveBeenLastCalledWith(path, 'A');
        expect(h.writes.map(p => p.official_dist)).toEqual([51, 21, 45, 66]);
        if (mode === 'browser') expect(h.writes.every(p => Object.keys(p).length === 1)).toBe(true);
        expect(h.wrapper.emitted('update:modelValue')).toBeUndefined();
      }
      await h.knob.trigger('pointerdown', pointer);
      h.row.type = 'EQ'; h.row.type = 'DIST';
      dispatch('pointermove', 20);
      await nextTick();
      expect(h.knob.attributes('data-last-cancel')).toBe('context-change');
      expect(h.a.parameters).toEqual(dist);
    } finally { h.wrapper.unmount(); }
  });
});

it('keeps the shared knob active when its own first edit focuses shared, then cancels when a private editor opens', async () => {
  const h = await setup('native', 'track');
  try {
    h.trackTarget.value = 2;
    await nextTick();
    await h.knob.trigger('pointerdown', pointer);
    dispatch('pointermove', 116);
    await nextTick();
    expect(h.trackTarget.value).toBe('shared');
    dispatch('pointermove', 128);
    await nextTick();
    expect(h.a.requested.official_dist).toBe(52);
    h.trackTarget.value = 3;
    dispatch('pointermove', 140);
    await nextTick();
    expect(h.a.requested.official_dist).toBe(52);
    expect(h.knob.attributes('data-last-cancel')).toBe('context-change');
  } finally { h.wrapper.unmount(); }
});

it('ignores a late Native acknowledgement for the same effect in a replaced bank row', async () => {
  const h = await setup('native', 'input');
  try {
    await h.knob.trigger('pointerdown', pointer);
    dispatch('pointermove', 116);
    await nextTick();
    expect(h.a.requested.official_dist).toBe(58);
    h.panel.slots.value[0] = { ...h.row, namedParametersByType: { DIST: { ...dist, official_dist: 74 } } };
    h.confirm(); // old host status can arrive before Vue processes the row change
    dispatch('pointermove', 166);
    await nextTick();
    expect(h.a.requested.official_dist).toBe(74);
    h.confirm();
    await nextTick();
    expect(h.knob.attributes('aria-valuenow')).toBe('74');
    expect(h.knob.attributes('data-last-cancel')).toBe('context-change');
    expect(h.panel.nativeNamedParametersPending.value).toBe(false);
  } finally { h.wrapper.unmount(); }
});

it('keeps the Browser render evidence separate from the target and restores it on rejection', async () => {
  const h = await setup('browser', 'input');
  try {
    await h.knob.trigger('pointerdown', pointer);
    dispatch('pointermove', 116);
    await nextTick();
    expect(h.knob.attributes('aria-valuenow')).toBe('58');
    expect(h.knob.attributes('data-fx-readback')).toBe('66');
    h.a.applied = { revision: h.a.requestedRevision, frame: 256, parameters: { ...dist, official_dist: 58 } };
    await vi.advanceTimersByTimeAsync(110);
    expect(h.knob.attributes('data-fx-readback')).toBe('58');
    dispatch('pointermove', 126);
    await nextTick();
    expect(h.knob.attributes('aria-valuenow')).toBe('53');
    // Recoverable rejection restores the renderer without faulting the slot.
    h.a.requestedRevision++;
    h.a.parameters = { ...dist, official_dist: 58 };
    h.a.applied = { revision: h.a.requestedRevision, frame: 384, parameters: { ...dist, official_dist: 58 } };
    await vi.advanceTimersByTimeAsync(110);
    expect(h.row.namedParametersByType?.DIST?.official_dist).toBe(58);
    expect(h.writes.at(-1)?.official_dist).toBe(53);
    dispatch('pointermove', 136);
    await nextTick();
    expect(h.knob.attributes('aria-valuenow')).toBe('48');
    h.a.state = 'error';
    h.a.error = 'processor rejected the change';
    await vi.advanceTimersByTimeAsync(110);
    expect(h.knob.attributes('aria-valuenow')).toBe('58');
    expect(h.knob.attributes('aria-disabled')).toBe('true');
    expect(h.row.namedParametersByType?.DIST?.official_dist).toBe(58);
    expect(h.writes.at(-1)?.official_dist).toBe(48);
    expect(h.led.attributes('data-fx-enabled')).toBe('false');
  } finally { h.wrapper.unmount(); }
});

it('does not replay the original Native mix or drive after an explicit legacy amount change', async () => {
  const h = await setup('native', 'input');
  try {
    h.row.type = 'EQ';
    await nextTick();
    h.row.namedParametersByType = { DIST: { drive_db: 12.6, mix_percent: 35 } };
    h.row.type = 'DIST';
    await nextTick();
    h.confirm();
    h.row.value = 45;
    await nextTick();
    h.confirm();
    expect(h.a.parameters).toEqual({ drive_db: 16.2, mix_percent: 45 });
    expect(h.row.namedParametersByType.DIST).toEqual(h.a.parameters);
  } finally { h.wrapper.unmount(); }
});

it('protects existing legacy programs and restores their route after an algorithm roundtrip', () => {
  const row: FxSlotState = { id: 'A', type: 'FLANGER', active: true, value: 35 };
  rememberClassicFxSelection(row);
  row.type = 'DIST';
  expect(usesOfficialKnob(row)).toBe(true);
  row.type = 'FLANGER';
  expect(usesOfficialKnob(row)).toBe(false);
});

it('maps every marked assignment, including variants, signed values, extended levels, pitches and sparse note values', () => {
  expect(OFFICIAL_FX_EFFECTS).toHaveLength(55);
  for (const effect of OFFICIAL_FX_EFFECTS) {
    const variant = /^(ROLL|TAPE ECHO)([12])$/.exec(effect.name);
    const knob = rc505FxKnob(effect.name === 'REVERB' ? 'FDN8 REVERB' : variant?.[1] ?? effect.name, variant ? { official_variant: Number(variant[2]) } : {});
    const control = effect.parameters.find(item => item.knob)!;
    expect(knob?.key, effect.name).toBe(`official_${control.key}`);
    for (let i = knob!.min; i <= knob!.max; i += knob!.step) {
      expect(knob!.position(knob!.valueAt(i)), effect.name).toBe(i);
    }
  }
  expect(rc505FxKnob('DYNAMICS')).toMatchObject({ min: -20, max: 20 });
  expect(rc505FxKnob('DELAY')?.max).toBe(120);
  expect(rc505FxKnob('BEAT REPEAT')?.valueAt(0)).toBe(-1000);
  expect(rc505FxKnob('ROBOT')?.labelAt(0)).toBe('C');
});
