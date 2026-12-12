import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick, reactive, ref, shallowRef, watch } from 'vue';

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