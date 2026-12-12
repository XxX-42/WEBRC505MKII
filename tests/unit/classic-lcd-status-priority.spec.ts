import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { nextTick } from 'vue';
import type { MixerSignal } from '../../src/audio/MixerSignal';
import type { NativeBridgeClient, NativeRhythmConfig } from '../../src/audio/NativeBridgeClient';
import { nativeRhythmStatus } from '../helpers/nativeRhythmStatus';
// Compile the Vue panel at collection time. Load a fresh copy with each
// fixture's mocked engine below, so cold SFC transforms cannot race page input.
import '../../src/components/panel/CenterMainPanel.vue';

const wrappers: VueWrapper[] = [];
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount());
  document.body.replaceChildren();
  vi.resetModules();
  vi.doUnmock('../../src/audio/AudioEngine');
  vi.doUnmock('../../src/composables/useDeviceScreenEditor');
});

async function mountNativeControls(initial = nativeRhythmStatus({ patternIndex: 198, kitIndex: 13, variation: 'C', section: 'intro', swingPercent: 67, quantizeGrid: '1/8', volume: 73 }), mixer = { available: false, main: 100, reason: 'Mixer readback unavailable.' }, input?: MixerSignal) {
  vi.resetModules();
  window.localStorage.clear();
  const { NativeRhythmEngine } = await import('../../src/audio/NativeRhythmEngine');
  let status = initial;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  const setRhythm = vi.fn(async (config: NativeRhythmConfig) => ({ ...status, nativeRhythm: { ...status.nativeRhythm!, ...config } }));
  const rhythm = new NativeRhythmEngine({
    bridge: () => ({ setRhythm }) as unknown as NativeBridgeClient,
    status: () => status, bridgeAvailable: () => true,
    applyStatus: (next) => { status = next; notify(); }, reportError: () => {}, notify,
  });
  let uiStatus = { ready: true, engineRunning: true, message: 'NATIVE READY', lastError: '' };
  const audio = {
    rhythmEngine: rhythm, tracks: [], getMode: () => 'native', getMixerControlIdentity: () => 'fixture-native',
    getCapabilities: () => ({
      mode: 'native', modeSummary: 'NATIVE · TEST RUNTIME', supportedTrackCount: 0,
      supportsInputFx: false, supportsTrackFx: false, supportsReverse: false, supportsRhythm: rhythm.available,
      supportsBeatFeedback: false, fxReason: 'FX unavailable in this test runtime.',
      reverseReason: 'Reverse unavailable in this test runtime.', rhythmReason: rhythm.unavailableReason,
      beatReason: 'Beat feedback unavailable in this test runtime.', trackLevelReason: 'Track level unavailable in this test runtime.',
      supportsOutputLevel: false, outputLevelReason: 'Output level unavailable in this test runtime.',
    }),
    getUiStatus: () => uiStatus,
    getOutputLevel: () => 100,
    getMixerSignal: (name: string) => name === 'INPUT' ? input : undefined,
    getMixerState: () => ({ ...mixer, master: 100, tracks: [100, 100, 100, 100, 100] }),
    getTrackHistoryStatus: () => ({ canUndo: false, canRedo: false, busy: false, unavailableReason: 'No history fixture' }),
    getTrackCapabilities: () => ({
      trackId: 1, isAvailable: false, availabilityReason: 'No track fixture',
      supportsTrackLevel: false, levelReason: 'Track level unavailable in this test runtime.',
      supportsTrackFx: false, trackFxReason: 'Track FX unavailable in this test runtime.',
      supportsReverse: false, reverseReason: 'Reverse unavailable in this test runtime.',
    }),
    getNativeCatalogFxOptions: () => [],
    getNativeCatalogFxSlotStatus: () => null,
    setFxType: vi.fn(() => true), setFxParam: vi.fn(() => true), setFxActive: vi.fn(() => true),
    setTrackFxType: vi.fn(() => true),
    setOutputLevel: vi.fn(),
    onStatusChange: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
  };
  vi.doMock('../../src/audio/AudioEngine', () => ({ AudioEngine: { getInstance: () => audio } }));
  const { ref } = await import('vue');
  vi.doMock('../../src/composables/useDeviceScreenEditor', () => ({ useDeviceScreenEditor: () => ({ active: ref(true), status: ref('FX APPLIED'), fields: ref([]), pageIndex: ref(0), pageCount: ref(1), pageTitle: ref('FX'), selectedFieldIndex: ref(0), selectField: vi.fn(), stepPage: vi.fn(), enter: vi.fn() }) }));
  const Center = (await import('../../src/components/panel/CenterMainPanel.vue')).default;
  const center = mount(Center, {
    props: {
      preview: false, inputFxValue: 0, trackFxValue: 0, inputFxDisabled: true, inputFxReason: 'Input FX unavailable in this test runtime.',
      trackFxDisabled: true, trackFxReason: 'Track FX unavailable in this test runtime.',
    },
    global: { stubs: { HardwareKnob: true } },
  });
  wrappers.push(center);
  await flushPromises();
  const { useDevicePanel } = await import('../../src/composables/useDevicePanel');
  useDevicePanel().classicDispatch({ type: 'OPEN_EDITOR', target: 'input-fx', category: 'input-fx' });
  await nextTick();
  return { center, setUiStatus: async (next: typeof uiStatus) => { uiStatus = next; notify(); await nextTick(); } };
}


describe('Classic LCD runtime status priority', () => {
  describe.each([undefined, 'USB', 'AUDIO', 'MIC2'])('MIXER with input %s', inputLabel => {
    let center: VueWrapper;
    beforeEach(async () => {
      const input = inputLabel ? { inputLabel, muted: true, meter: 0.42, canMute: true } : undefined;
      center = (await mountNativeControls(undefined, undefined, input)).center;
      const { useDevicePanel } = await import('../../src/composables/useDevicePanel');
      const panel = useDevicePanel();
      panel.classicDispatch({ type: 'EXIT' });
      panel.classicDispatch({ type: 'ENTER' });
      await nextTick();
    });

    it('keeps fixed strips and only applies readings to the matching jack', () => {
      const strips = center.findAll('[data-mixer-channel]');
      expect(strips.map(row => row.attributes('data-mixer-channel'))).toEqual(['MIC1', 'MIC2', 'INST1', 'INST2']);
      expect(strips.map(row => row.get('.lcd-mixer-gain').text())).toEqual(['100', '100', '90', '90']);
      for (const row of strips) {
        const matches = row.attributes('data-mixer-channel') === inputLabel;
        expect(row.attributes('data-meter-peak')).toBe(matches ? '0.42' : '0');
        expect(row.attributes('data-input-muted')).toBe(matches ? 'true' : undefined);
        expect(row.classes().includes('is-disabled')).toBe(!matches);
      }
    });
  });

  it.each([
    [{ available: true, main: 73, reason: '' }, '73%', 'Independent software MAIN gain scales loop playback and rhythm; monitoring bypasses MAIN.', false],
    [{ available: false, main: 100, reason: 'Host does not expose mixer readback.' }, 'UNAVAILABLE', 'Host does not expose mixer readback.', true],
  ])('shows MAIN capability and its actual reason', async (mixer, value, reason, disabled) => {
    const { center } = await mountNativeControls(undefined, mixer);
    const { useDevicePanel } = await import('../../src/composables/useDevicePanel');
    const panel = useDevicePanel();
    panel.classicDispatch({ type: 'EXIT' });
    panel.classicDispatch({ type: 'ENTER' });
    panel.classicDispatch({ type: 'PAGE', direction: 1 });
    panel.classicDispatch({ type: 'PAGE', direction: 1 });
    panel.classicDispatch({ type: 'PAGE', direction: 1 }); // TRACK 5 has its own page before MAIN.
    await nextTick();
    expect(panel.classicState.value.view).toMatchObject({ kind: 'mixer', pageIndex: 3 });
    const row = center.get('[data-mixer-channel="MAIN"]');
    expect(row.get('.lcd-mixer-gain').text()).toBe(value === 'UNAVAILABLE' ? '100' : value.replace('%', ''));
    expect(row!.attributes('title')).toBe(reason);
    expect(row!.classes().includes('is-disabled')).toBe(disabled);
  });

  it('shows pending and unknown runtime status over stale FX feedback and scoped errors, then restores notice', async () => {
    const { center, setUiStatus } = await mountNativeControls();
    const lcd = () => center.get('.panel-feedback');
    expect(lcd().text()).toBe('FX APPLIED');
    const { useRc505Controls } = await import('../../src/composables/useRc505Controls');
    useRc505Controls().reportError('OLD FX ERROR', 'Old FX error detail', 'input-fx');
    await nextTick();
    const pending = 'Waiting for the exact Native BPM callback acknowledgement.';
    await setUiStatus({ ready: false, engineRunning: true, message: 'Waiting', lastError: pending });
    expect(lcd().attributes('title')).toBe(pending);
    expect(lcd().text()).toContain('Waiting for the exact Native BPM');
    const unknown = 'Native BPM outcome is unknown';
    await setUiStatus({ ready: false, engineRunning: true, message: 'Waiting', lastError: unknown });
    expect(lcd().attributes('title')).toBe(unknown);
    expect(lcd().text()).toBe(unknown);
    await setUiStatus({ ready: false, engineRunning: true, message: 'Host is waiting', lastError: '' });
    expect(lcd().attributes('title')).toBe('Host is waiting');
    expect(lcd().text()).toBe('Host is waiting');
    useRc505Controls().clearError('input-fx');
    await setUiStatus({ ready: true, engineRunning: true, message: 'READY', lastError: '' });
    expect(lcd().text()).toBe('FX APPLIED');
  });

  it('shows a rejected error even when ready, and permits offline editor feedback', async () => {
    const { center, setUiStatus } = await mountNativeControls();
    const lcd = () => center.get('.panel-feedback');
    await setUiStatus({ ready: true, engineRunning: true, message: 'READY', lastError: 'BPM change rejected' });
    expect(lcd().attributes('title')).toBe('BPM change rejected');
    expect(lcd().text()).toBe('BPM change rejected');
    await setUiStatus({ ready: false, engineRunning: false, message: 'Audio not started', lastError: '' });
    expect(lcd().attributes('title')).toBe('FX APPLIED');
    expect(lcd().text()).toBe('FX APPLIED');
  });
});
