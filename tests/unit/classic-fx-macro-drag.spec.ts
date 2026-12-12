import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { effectScope, nextTick, reactive, ref, shallowRef, watch } from 'vue';

type Path = 'input' | 'track';
const mouse = { button: 0, isPrimary: true, pointerId: 4, pointerType: 'mouse', clientX: 0, clientY: 100 };
function move(y: number) {
  window.dispatchEvent(Object.assign(new Event('pointermove'), { ...mouse, clientY: y }));
}

async function setup(location: Path, mode: 'native' | 'browser') {
  vi.resetModules();
  const level = (value: number) => ({ official_depth: 70, official_e_level: value });
  const slots = ref(['A', 'B', 'C', 'D'].map(id => ({
    id, type: 'FLANGER', value: 35, active: false, namedParametersByType: { FLANGER: level(50) },
  })));
  const activeSlot = ref('A');
  const pending = ref(false);
  const target = ref<ReturnType<typeof level>>();
  // Deliberately use plain snapshots, as the audio engine does.
  const browser = { type: 'FLANGER', state: 'ready', parameters: level(50) };
  const runtime = shallowRef({ acknowledged: true, acknowledgedEffectId: 'flanger', appliedBypassed: false,
    acknowledgedParameters: level(50), pendingApply: false, outcomeUnknown: false });
  const setNamed = vi.fn((_index: number, patch: ReturnType<typeof level>) => {
    target.value = patch;
    pending.value = true;
    runtime.value = { ...runtime.value, acknowledged: false, pendingApply: true };
    return true;
  });
  const bank = { activeSlot, slots, fxDisabled: ref(false), fxUnavailableReason: ref(''), runtimeStatus: runtime,
    nativeNamedParametersPending: pending, setNativeNamedParameters: setNamed,
    nativeNamedParameterTarget: () => runtime.value.outcomeUnknown ? undefined : target.value };
  const engine = { getMode: () => mode, getMixerControlIdentity: () => 'host',
    getNativeCatalogFxSlotStatus: () => runtime.value, getBrowserSharedFxSnapshot: () => [browser, browser, browser, browser] };
  const memory = reactive({ busy: false });
  const banks = reactive({ busy: false, error: '', unavailableReason: '', requestedBank: 'A', appliedBank: 'A' });
  vi.doMock('../../src/audio/AudioEngine', () => ({ AudioEngine: { getInstance: () => engine } }));
  vi.doMock('../../src/composables/useFxPanelState', () => ({ useFxPanelState: () => bank }));
  vi.doMock('../../src/composables/useRc505FxBanks', () => ({ useRc505FxBanks: () => ({ state: banks, canSelect: ref(true) }) }));
  vi.doMock('../../src/composables/useRc505Controls', () => ({ useRc505Controls: () => ({
    state: reactive({ fxLayers: { input: 'NORMAL', track: 'NORMAL' } }), setFxLayer: vi.fn(), setFxBusy: vi.fn(), setFxConfirmedBank: vi.fn(),
  }) }));
  vi.doMock('../../src/composables/useRc505Memory', () => ({ useRc505Memory: () => ({ state: memory }) }));
  vi.doMock('../../src/composables/useTrackFxTargetState', () => ({ useTrackFxTargetState: () => ({ target: ref('shared') }) }));
  vi.doMock('../../src/composables/useRc505FxSwitchSettings', () => ({ selectRc505FxSwitchBank: vi.fn(),
    useRc505FxSwitchSettings: () => ({ state: { error: '', adoptionRevision: 0, settings: {} } }) }));
  const component = (await import('../../src/components/panel/FxBankControls.vue')).default;
  const stop = watch(() => slots.value[0]!.namedParametersByType.FLANGER, patch => { browser.parameters = { ...patch }; });
  const wrapper = mount(component, { props: { preview: false, location, title: location, color: 'red', modelValue: 35 },
    global: { stubs: { HardwareButton: true } } });
  const knob = wrapper.get('[role="slider"]');
  return { knob, slots, activeSlot, pending, runtime, target, setNamed, memory, banks, level,
    dispose() { wrapper.unmount(); stop(); } };
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.resetModules(); });
describe.each(['input', 'track'] as const)('%s FX macro', path => {
  it('reads each Browser edit before the 100 ms poll, including a same-tick reversal', async () => {
    vi.useFakeTimers();
    const h = await setup(path, 'browser');
    try {
      await h.knob.trigger('pointerdown', mouse);
      move(76);
      await nextTick();
      expect(h.knob.attributes('aria-valuenow')).toBe('62');
      move(40); move(76);
      await nextTick();
      expect(h.slots.value[0]!.namedParametersByType.FLANGER).toEqual(h.level(62));
      h.slots.value[0]!.namedParametersByType = { FLANGER: h.level(77) };
      await nextTick();
      expect(h.knob.attributes('aria-valuenow')).toBe('77');
    } finally { h.dispose(); }
  });

  it('tracks rapid Native edits through an intermediate ACK, then follows the definitive readback without polling', async () => {
    vi.useFakeTimers();
    const h = await setup(path, 'native');
    try {
      await h.knob.trigger('pointerdown', mouse);
      move(96); move(48); move(48);
      await nextTick();
      expect(h.setNamed).toHaveBeenCalledTimes(2);
      expect(h.knob.attributes('aria-valuenow')).toBe('76');
      expect(h.slots.value[0]!.namedParametersByType.FLANGER).toEqual(h.level(50));
      h.runtime.value = { ...h.runtime.value, acknowledged: true, pendingApply: false, acknowledgedParameters: h.level(52) };
      await nextTick();
      expect(h.knob.attributes('aria-valuenow')).toBe('76');
      h.target.value = { ...h.level(76), official_depth: 91 };
      move(60);
      expect(h.setNamed).toHaveBeenLastCalledWith(0, { official_depth: 91, official_e_level: 70 });
      h.runtime.value = { ...h.runtime.value, acknowledged: true, pendingApply: false, acknowledgedParameters: h.target.value! };
      h.pending.value = false;
      await nextTick();
      expect(h.knob.attributes('aria-valuenow')).toBe('70');
      expect(h.knob.attributes('aria-disabled')).toBe('false');
    } finally { h.dispose(); }
  });

  it.each(['slot', 'roundtrip', 'recall', 'bank', 'replacement'])('blocks stale moves before and after a %s change', async reason => {
    const h = await setup(path, 'native');
    try {
      await h.knob.trigger('pointerdown', mouse);
      if (reason === 'slot') h.activeSlot.value = 'B';
      if (reason === 'roundtrip') { h.activeSlot.value = 'B'; h.activeSlot.value = 'A'; }
      if (reason === 'recall') { h.memory.busy = true; h.memory.busy = false; }
      if (reason === 'bank') h.banks.requestedBank = 'D';
      if (reason === 'replacement') h.slots.value[0] = { ...h.slots.value[0]! };
      move(82);
      await nextTick();
      move(64);
      expect(h.setNamed).not.toHaveBeenCalled();
    } finally { h.dispose(); }
  });
});
describe('Classic FX KNOB MODE', () => {
  afterEach(() => { localStorage.removeItem('webrc505_classic_fx_knob_mode'); });

  it('defaults to IMMEDIATE, validates the preference and restores HOOK', async () => {
    localStorage.setItem('webrc505_classic_fx_knob_mode', 'invalid');
    const settings = await import('../../src/composables/useRc505FxKnobMode');
    expect(settings.fxKnobMode.value).toBe('IMMEDIATE');
    expect(settings.setFxKnobMode('unknown')).toBe(false);
    expect(settings.setFxKnobMode('HOOK')).toBe(true);
    expect(settings.setFxKnobMode('IMMEDIATE', true)).toBe(true);
    expect(settings.fxKnobMode.value).toBe('IMMEDIATE');
    settings.clearFxKnobPreview();
    expect(settings.fxKnobMode.value).toBe('HOOK');
    vi.resetModules();
    const restored = await import('../../src/composables/useRc505FxKnobMode');
    expect(restored.fxKnobMode.value).toBe('HOOK');
    expect(restored.setFxKnobMode('IMMEDIATE')).toBe(true);
    expect(localStorage.getItem('webrc505_classic_fx_knob_mode')).toBe('IMMEDIATE');
  });

  it.each(['input', 'track'] as const)('gates %s edits across slot changes, then keeps the newest Native target during ACK delay', async path => {
    const h = await setup(path, 'native');
    const { setFxKnobMode } = await import('../../src/composables/useRc505FxKnobMode');
    try {
      expect(h.knob.attributes('data-fx-knob-mode')).toBe('IMMEDIATE');
      setFxKnobMode('HOOK');
      h.activeSlot.value = 'B';
      h.runtime.value = { ...h.runtime.value, acknowledgedParameters: h.level(75) };
      await nextTick();
      await h.knob.trigger('pointerdown', mouse);
      move(80);
      await nextTick();
      expect(h.setNamed).not.toHaveBeenCalled();
      expect(h.knob.attributes('data-fx-hook-waiting')).toBe('true');
      expect(h.knob.attributes('aria-valuenow')).toBe('75');
      expect(h.knob.attributes('data-fx-readback')).toBe('75');
      expect(h.knob.attributes('aria-valuetext')).toContain('60');
      window.dispatchEvent(Object.assign(new Event('pointerup'), mouse));
      await h.knob.trigger('pointerdown', mouse);
      move(64); move(52);
      await nextTick();
      expect(h.setNamed.mock.calls).toEqual([[1, h.level(78)], [1, h.level(84)]]);
      expect(h.knob.attributes('data-fx-hook-waiting')).toBe('false');
      expect(h.knob.attributes('data-fx-target-value')).toBe('84');
      expect(h.runtime.value.acknowledgedParameters).toEqual(h.level(75));
      setFxKnobMode('IMMEDIATE');
      move(30);
      await nextTick();
      move(20);
      expect(h.setNamed).toHaveBeenCalledTimes(2);
      expect(h.knob.attributes('data-fx-target-value')).toBe('84');
    } finally { h.dispose(); }
  });

  it('keeps independent angles when a new effect has a bipolar range or sparse host codes', async () => {
    const { setFxKnobMode, useRc505FxKnobPickup } = await import('../../src/composables/useRc505FxKnobMode');
    const { rc505FxKnob } = await import('../../src/ui/rc505/rc505FxKnob');
    const scope = effectScope();
    try {
      scope.run(() => {
        setFxKnobMode('HOOK');
        const inputTarget = ref(25);
        const inputBinding = shallowRef(rc505FxKnob('FLANGER'));
        const input = useRc505FxKnobPickup(inputTarget, inputBinding, ref(true));
        const track = useRc505FxKnobPickup(ref(75), shallowRef(rc505FxKnob('FLANGER')), ref(true));
        inputBinding.value = rc505FxKnob('DYNAMICS');
        inputTarget.value = 10;
        expect(input.position.value).toBe(-10);
        expect(input.move(0)).toBe(false);
        expect(input.move(10)).toBe(true);
        expect(track.position.value).toBe(75);
        inputBinding.value = rc505FxKnob('BEAT REPEAT');
        inputTarget.value = 0;
        expect(input.position.value).toBeGreaterThan(0);
        expect(input.move(1)).toBe(false);
        expect(input.move(0)).toBe(true);
        expect(inputBinding.value!.valueAt(input.position.value)).toBe(-1000);
      });
    } finally { scope.stop(); }
  });

  it('crosses a lower Browser target on a fast drag and re-arms after a separate LCD edit', async () => {
    const h = await setup('input', 'browser');
    const { setFxKnobMode } = await import('../../src/composables/useRc505FxKnobMode');
    try {
      setFxKnobMode('HOOK');
      h.slots.value[0]!.namedParametersByType = { FLANGER: h.level(25) };
      await nextTick();
      await h.knob.trigger('pointerdown', mouse);
      move(120);
      await nextTick();
      expect(h.slots.value[0]!.namedParametersByType.FLANGER).toEqual(h.level(25));
      move(160); move(164);
      await nextTick();
      expect(h.slots.value[0]!.namedParametersByType.FLANGER).toEqual(h.level(18));
      h.slots.value[0]!.namedParametersByType = { FLANGER: h.level(90) };
      await nextTick();
      move(130);
      await nextTick();
      expect(h.slots.value[0]!.namedParametersByType.FLANGER).toEqual(h.level(90));
      expect(h.knob.attributes('data-fx-hook-waiting')).toBe('true');
      setFxKnobMode('IMMEDIATE');
      await nextTick();
      await h.knob.trigger('keydown', { key: 'ArrowDown' });
      expect(h.slots.value[0]!.namedParametersByType.FLANGER).toEqual(h.level(89));
    } finally { h.dispose(); }
  });
});
