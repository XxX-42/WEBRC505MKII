import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { nextTick } from 'vue';
import type { NativeBridgeClient, NativeRhythmConfig, NativeStatus } from '../../src/audio/NativeBridgeClient';
import { nativeRhythmStatus } from '../helpers/nativeRhythmStatus';
import { DRUM_KIT_CATALOG, RHYTHM_PATTERN_CATALOG } from '../../src/audio/rhythm';

// Compile the Vue tree outside the individual gesture/ACK checks. Reset the
// module cache so each test installs its own engine before mounting the panel.
beforeAll(async () => {
  await import('../../src/components/panel/CenterMainPanel.vue');
  vi.resetModules();
});

const wrappers: VueWrapper[] = [];
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount());
  document.body.replaceChildren();
  vi.resetModules();
  vi.doUnmock('../../src/audio/AudioEngine');
});

async function mountNativeControls(initial = nativeRhythmStatus({ patternIndex: 198, kitIndex: 13, variation: 'C', section: 'intro', swingPercent: 67, quantizeGrid: '1/8', volume: 73 })) {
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
    getUiStatus: () => ({ ready: true, message: 'NATIVE READY', lastError: '' }),
    getOutputLevel: () => 100,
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
  await center.get('button[aria-label="Edit rhythm settings"]').trigger('click');
  await flushPromises();
  return { center, rhythm, setRhythm, setStatus: async (next: NativeStatus) => { status = next; notify(); await nextTick(); } };
}

function lcdGet(center: VueWrapper, selector: string): DOMWrapper<any> {
  const element = center.element.querySelector(`[data-testid="rc505-lcd-screen"] ${selector}`);
  if (!element) throw new Error(`Expected LCD rhythm control: ${selector}`);
  return new DOMWrapper(element) as DOMWrapper<any>;
}

async function lcdPage(center: VueWrapper, pageIndex: number): Promise<void> {
  const currentPage = () => Number(center.get('[data-testid="rc505-lcd-screen"]').attributes('data-page-counter')?.split('/')[0]) - 1;
  for (let step = 0; step < 3 && currentPage() !== pageIndex; step++) {
    await center.get(`button[aria-label="${currentPage() < pageIndex ? 'Next' : 'Previous'} display page"]`).trigger('click');
    await nextTick();
  }
  expect(currentPage()).toBe(pageIndex);
}

describe('Native ACK-backed shared rhythm panels', () => {
  it('reads and applies shared settings from the Native central LCD alongside the physical controls', async () => {
    const { center, rhythm, setRhythm } = await mountNativeControls();
    expect(setRhythm).not.toHaveBeenCalled();
    const field = (key: string) => lcdGet(center, '[data-testid="lcd-field-' + key + '"]');
    // Classic indexes the pattern within ELCTRO, not the global catalog.
    expect(field('pattern').element.value).toBe('0');
    expect(field('kit').element.value).toBe('12');
    expect(field('variation').element.value).toBe('2');
    const values = center.findAll('.lcd-dial-value');
    expect(values[1]!.text()).toBe(RHYTHM_PATTERN_CATALOG.find(pattern => pattern.globalIndex === 198)!.pattern);
    expect(values[3]!.text()).toBe(DRUM_KIT_CATALOG.find(kit => kit.index === 13)!.officialName);
    expect(field('pattern').attributes('aria-valuetext')).toContain('198');
    for (const [key, target] of [['pattern', '1'], ['kit', '15'], ['variation', '3']] as const) {
      await field(key).setValue(target);
      await flushPromises();
      expect(field(key).element.value).toBe(target);
    }
    // These are host settings, not parameters on the three Classic RHYTHM pages.
    expect(rhythm.settings).toMatchObject({ volume: 73, section: 'intro', swingPercent: 67, quantizeGrid: '1/8' });
    await rhythm.setVolume(84);
    await rhythm.setSection('fill');
    await rhythm.setSwingPercent(75);
    await rhythm.setQuantizeGrid('1/4');
    await lcdPage(center, 1);
    expect(field('rhythm-start-trigger').attributes('disabled')).toBeUndefined();
    await lcdPage(center, 2);
    expect(field('rhythm-fill').attributes('disabled')).toBeUndefined();
    const configs = setRhythm.mock.calls.map(([config]) => config);
    expect(configs).toEqual(expect.arrayContaining([
      expect.objectContaining({ patternIndex: 199 }), expect.objectContaining({ kitIndex: 16 }), expect.objectContaining({ volume: 84 }),
      expect.objectContaining({ variation: 'D' }), expect.objectContaining({ section: 'fill' }),
      expect.objectContaining({ swingPercent: 75 }), expect.objectContaining({ quantizeGrid: '1/4' }),
    ]));
    expect(center.get('button[aria-label="Toggle rhythm playback"]').attributes('disabled')).toBeUndefined();
  });

  it('arms the physical key before start, waits for ACK and blocks duplicate presses', async () => {
    const { center, rhythm, setRhythm } = await mountNativeControls();
    let acknowledge!: (status: NativeStatus) => void;
    setRhythm.mockImplementationOnce(() => new Promise((resolve) => { acknowledge = resolve; }));
    await lcdPage(center, 2);
    await center.get('button[aria-label="Toggle rhythm playback"]').trigger('click');
    expect(setRhythm).not.toHaveBeenCalled();
    await center.get('button[aria-label="Toggle rhythm playback"]').trigger('click');
    await nextTick();
    expect(center.get('button[aria-label="Toggle rhythm playback"]').attributes('disabled')).toBeDefined();
    expect(center.get('button[aria-label="Toggle rhythm playback"]').attributes('data-active')).toBe('false');
    expect(rhythm.isRunning).toBe(false);
    acknowledge(nativeRhythmStatus({ ...rhythm.settings!, enabled: true }));
    await flushPromises();
    expect(rhythm.isRunning).toBe(true);
    expect(center.get('button[aria-label="Toggle rhythm playback"]').attributes('data-active')).toBe('true');
    await center.get('button[aria-label="Toggle rhythm playback"]').trigger('click');
    await flushPromises();
    expect(rhythm.isRunning).toBe(false);
    expect(center.get('button[aria-label="Toggle rhythm playback"]').attributes('data-active')).toBe('false');
    expect(setRhythm).toHaveBeenCalledTimes(2);
  });

  it('reacts to unavailable and incomplete old statuses, then re-enables only on a complete available status', async () => {
    const incomplete = nativeRhythmStatus();
    delete (incomplete.nativeRhythm as Partial<NativeRhythmConfig>).swingPercent;
    const { center, setStatus, setRhythm } = await mountNativeControls(incomplete);
    const { useRc505Controls } = await import('../../src/composables/useRc505Controls');
    useRc505Controls().reportError('FX BANK ERROR', 'Unrelated input FX readback differs.', 'input-fx');
    await nextTick();
    expect(lcdGet(center, '[data-testid="lcd-field-pattern"]').attributes('disabled')).toBeDefined();
    await lcdPage(center, 2);
    expect(center.get('button[aria-label="Toggle rhythm playback"]').attributes('disabled')).toBeDefined();
    expect(center.get('.panel-feedback').text()).toContain('does not report');
    expect(center.get('.panel-feedback').attributes('title')).toContain('does not report the supported rhythm settings');
    expect(center.get('.panel-feedback').text()).not.toContain('FX BANK ERROR');
    const unavailable = nativeRhythmStatus();
    unavailable.nativeRhythm!.available = false;
    unavailable.nativeRhythm!.statusNote = 'Rhythm DSP unavailable on this bridge';
    await setStatus(unavailable);
    expect(center.get('.panel-feedback').text()).toBe('Rhythm DSP unavailable on this bridge');
    await setStatus(nativeRhythmStatus());
    await lcdPage(center, 0);
    expect(lcdGet(center, '[data-testid="lcd-field-pattern"]').attributes('disabled')).toBeUndefined();
    expect(center.get('button[aria-label="Toggle rhythm playback"]').attributes('disabled')).toBeUndefined();
    expect(setRhythm).not.toHaveBeenCalled();
  });

  it('keeps an older host rhythm readable and running while gating writes without receipt support', async () => {
    const oldHost = nativeRhythmStatus({ enabled: true, patternIndex: 198, volume: 73 });
    delete oldHost.hostIncarnationId;
    delete oldHost.nativeRhythm!.tempoRequestReceiptVersion;
    delete oldHost.nativeRhythm!.tempoRequestIntentId;
    delete oldHost.nativeRhythm!.configRequestIntentId;
    delete oldHost.nativeRhythm!.configRequestedRevision;
    delete oldHost.nativeRhythm!.tempoRequestedRevision;
    delete oldHost.nativeRhythm!.tempoAppliedRevision;
    delete oldHost.nativeRhythm!.tempoAppliedValid;
    const { center, setRhythm } = await mountNativeControls(oldHost);
    expect(lcdGet(center, '[data-testid="lcd-field-pattern"]').element.value).toBe('0');
    expect(lcdGet(center, '[data-testid="lcd-field-pattern"]').attributes('disabled')).toBeDefined();
    expect(center.get('button[aria-label="Toggle rhythm playback"]').attributes('disabled')).toBeDefined();
    expect(center.get('button[aria-label="Toggle rhythm playback"]').attributes('data-active')).toBe('true');
    expect(center.get('.panel-feedback').attributes('title')).toContain('revisioned rhythm configuration receipts');
    expect(setRhythm).not.toHaveBeenCalled();
  });

  it('shows Native failures in both panels, preserves acknowledged settings, and clears errors after retry', async () => {
    const { center, setRhythm } = await mountNativeControls();
    setRhythm.mockRejectedValueOnce(new Error('Native rhythm endpoint unsupported'));
    await lcdGet(center, '[data-testid="lcd-field-pattern"]').setValue('1');
    await flushPromises();
    expect(center.get('.panel-feedback').text()).toBe('Native rhythm endpoint unsupported');
    expect(lcdGet(center, '[data-testid="lcd-field-pattern"]').element.value).toBe('0');
    await lcdGet(center, '[data-testid="lcd-field-pattern"]').setValue('1');
    await flushPromises();
    expect(center.text()).not.toContain('Native rhythm endpoint unsupported');
    expect(lcdGet(center, '[data-testid="lcd-field-pattern"]').element.value).toBe('1');
  });
});
