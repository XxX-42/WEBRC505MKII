import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, nextTick } from 'vue';
import { mount, type VueWrapper } from '@vue/test-utils';

const HardwareButtonStub = defineComponent({
  props: {
    label: { type: String, default: '' },
    disabled: { type: Boolean, default: false },
    active: { type: Boolean, default: false },
    ariaLabel: { type: String, default: '' },
    ledColor: { type: String, default: 'neutral' },
    ledOn: { type: Boolean, default: false },
  },
  emits: ['press'],
  template: '<button type="button" :data-label="label" :disabled="disabled" :aria-label="ariaLabel" :data-active="active" :data-led-color="ledColor" :data-led-on="ledOn" @click="$emit(\'press\')">{{ label }}</button>',
});

const HardwareFaderStub = defineComponent({
  props: {
    disabled: { type: Boolean, default: false },
    disabledReason: { type: String, default: '' },
    ariaLabel: { type: String, default: '' },
    modelValue: { type: Number, default: 100 },
  },
  emits: ['update:modelValue'],
  template: '<input type="range" data-testid="track-level-fader" :disabled="disabled" :title="disabledReason" :aria-label="ariaLabel" :value="modelValue" @input="$emit(\'update:modelValue\', 50)">',
});

function createAudioEngine(mode: 'native' | 'browser', optionsByTrack = new Map<number, string[]>()) {
  let historyStatus = { canUndo: false, canRedo: false, busy: false };
  const tracks = Array.from({ length: 5 }, (_, index) => {
    const track = { playLevel: 100, fxSw: 'OFF' };
    return {
      state: 'EMPTY',
      track,
      isReverse: false,
      isAvailable: true,
      transportEnabled: true,
      disabledReason: '',
      updateSettings: vi.fn(),
      toggleReverse: vi.fn(),
      fxChain: { setFilterEnabled: vi.fn(), setFilterParam: vi.fn(), setFilterValue: vi.fn() },
      triggerRecord: vi.fn(),
      triggerStop: vi.fn(),
      clear: vi.fn(),
      trackId: index + 1,
    };
  });

  const engine = {
    tracks,
    selectedBackend: mode === 'native' ? 'NATIVE' : 'BROWSER',
    selectedSampleRate: 48000,
    getMode: vi.fn(() => mode),
    getUiStatus: vi.fn(() => ({ ready: true, message: '' })),
    onStatusChange: vi.fn(() => () => {}),
    getTrackCapabilities: vi.fn((trackId: number) => ({
      trackId,
      isAvailable: true,
      availabilityReason: '',
      supportsTrackLevel: mode === 'browser',
      levelReason: mode === 'browser' ? '' : 'TRACK MIX IN BROWSER ONLY',
      supportsTrackFx: mode === 'browser',
      trackFxReason: mode === 'browser' ? '' : 'NATIVE LEGACY FILTER ROUTE IS UNAVAILABLE',
      supportsReverse: false,
      reverseReason: 'NO REVERSE IN THIS RUNTIME',
    })),
    getNativeCatalogFxOptions: vi.fn((_path: string, trackId: number) => optionsByTrack.get(trackId) ?? []),
    getNativeCatalogFxSlotStatus: vi.fn(() => null),
    getTrackFxStatus: vi.fn(() => []),
    getTrackHistoryStatus: vi.fn(() => historyStatus),
    getNativeHqRenderer: vi.fn(() => ({ available: false, engines: [] })),
    setTrackFxType: vi.fn(() => true),
    setTrackFxParameter: vi.fn(() => true),
    setTrackFxNamedParameters: vi.fn(() => true),
    setTrackFxActive: vi.fn(() => true),
    setFxType: vi.fn(() => true),
    setFxParam: vi.fn(() => true),
    setFxActive: vi.fn(() => true),
  };

  return { engine, tracks, setHistoryStatus: (status: typeof historyStatus) => { historyStatus = status; } };
}

async function mountTrack(engine: ReturnType<typeof createAudioEngine>['engine'], trackId = 2, realButton = false) {
  vi.doMock('../../src/audio/AudioEngine', () => ({ AudioEngine: { getInstance: () => engine } }));
  const component = (await import('../../src/components/panel/TrackStrip.vue')).default;
  return mount(component, {
    props: { trackId },
    global: { stubs: { ...(realButton ? {} : { HardwareButton: HardwareButtonStub }), HardwareFader: HardwareFaderStub, LoopHalo: true } },
  });
}

describe('TrackStrip physical FX key', () => {
  let wrapper: VueWrapper | null = null;

  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    vi.useRealTimers();
    vi.resetModules();
    vi.clearAllMocks();
  });

  it.each(['browser', 'native'] as const)('keeps the %s physical fader independent of PLAY LEVEL and Memory recall', async (mode) => {
    vi.useFakeTimers();
    const { engine, tracks } = createAudioEngine(mode);
    const track = tracks[1]!;
    track.track.playLevel = 37;
    let position = 100;
    const setTrackFader = vi.fn(async (_track: number, value: number) => { position = value; });
    const setMixerLevel = vi.fn();
    Object.assign(engine, {
      supportsTrackFader: () => true,
      getTrackFader: () => position,
      setTrackFader,
      getMixerControlIdentity: () => 'test',
      setMixerLevel,
    });
    vi.doMock('../../src/audio/AudioEngine', () => ({ AudioEngine: { getInstance: () => engine } }));
    const component = (await import('../../src/components/panel/TrackStrip.vue')).default;
    wrapper = mount(component, { props: { trackId: 2, preview: false }, global: { stubs: { LoopHalo: true } } });
    const input = wrapper.get<HTMLInputElement>('.fader-input');
    const cap = wrapper.get<HTMLElement>('.fader-cap');
    expect(input.element.max).toBe('100');
    expect(input.element.value).toBe('100');
    expect(cap.element.style.bottom).toBe('100%');
    await input.setValue('42');
    await vi.advanceTimersByTimeAsync(60);
    expect(setTrackFader).toHaveBeenCalledWith(2, 42);
    expect(setMixerLevel).not.toHaveBeenCalled();
    expect(track.track.playLevel).toBe(37);
    expect(track.updateSettings).not.toHaveBeenCalled();
    track.track.playLevel = 200;
    await vi.advanceTimersByTimeAsync(60);
    expect(input.element.value).toBe('42');
    expect(cap.element.style.bottom).toBe('42%');
    position = 13;
    await vi.advanceTimersByTimeAsync(60);
    expect(cap.element.style.bottom).toBe('13%');
    expect(track.track.playLevel).toBe(200);
  });

  it('locks the physical fader on a legacy Native host even when PLAY LEVEL can be written', async () => {
    const { engine } = createAudioEngine('native');
    engine.getTrackCapabilities.mockReturnValue({ ...engine.getTrackCapabilities(2), supportsTrackLevel: true, levelReason: '' });
    Object.assign(engine, { supportsTrackFader: () => false });
    wrapper = await mountTrack(engine);
    const fader = wrapper.get('[data-testid="track-level-fader"]');
    expect(fader.attributes('disabled')).toBeDefined();
    expect(fader.attributes('title')).toMatch(/Update the Native host|更新本机程序/);
  });

  it('keeps track 2 lit and locked while track 1 commits its tempo, but goes dark on disconnect', async () => {
    vi.useFakeTimers();
    const { NativeAudioEngine } = await import('../../src/audio/NativeAudioEngine');
    const native = NativeAudioEngine.getInstance();
    let acknowledge!: () => void;
    const pending = new Promise<void>(resolve => { acknowledge = resolve; });
    // Drive the real confirmation lock and status listeners. Only the host I/O is deferred.
    const host = Object.assign(native as any, {
      bridgeAvailable: true, engineRunning: true,
      latestStatus: { engineRunning: true, nativeTracks: [{ trackId: 2, loopProgress: 0.37 }] },
      bridge: { getPendingNativeTransportBatch: () => null },
      performCommittedTakeTempoConfirmation: vi.fn(() => pending),
    });
    const { engine, tracks } = createAudioEngine('native');
    tracks[1]!.state = 'PLAYING';
    const capability = engine.getTrackCapabilities(2);
    engine.getTrackCapabilities.mockReturnValue({ ...capability, supportsTrackLevel: true, levelReason: '' });
    Object.assign(engine, {
      supportsTrackFader: () => true,
      getUiStatus: () => ({ ...native.getUiStatus(), mode: 'native' }),
      onStatusChange: native.onStatusChange.bind(native),
      getTrackHasPhrase: () => true,
      getTrackFxApply: () => [{ available: true, applied: true, pending: false, controlFaulted: false }],
    });
    vi.doMock('../../src/audio/AudioEngine', () => ({ AudioEngine: { getInstance: () => engine } }));
    const component = (await import('../../src/components/panel/TrackStrip.vue')).default;
    const halo = (await import('../../src/components/LoopHalo.vue')).default;
    wrapper = mount(component, { props: { trackId: 2, preview: false }, global: { stubs: { LoopHalo: true } } });
    const rec = wrapper.get('[data-panel-control="record-play"]');
    const fx = wrapper.get('[data-track-control="fx"]');
    const stop = wrapper.get('.stop-disc');
    const level = wrapper.get('.hardware-fader');
    const loop = wrapper.getComponent(halo);
    const expectLit = () => {
      expect(loop.props('status')).toBe('PLAYING');
      expect(native.getReportedTrackPlaybackProgress(2)).toBe(0.37);
      expect(rec.attributes('data-led-on')).toBe('true');
      expect(fx.attributes('data-led-on')).toBe('true');
      expect(rec.classes()).not.toContain('is-disabled');
    };
    expectLit();
    const commit = host.confirmCommittedTakeTempo(1, { bpm: 120, revision: 1 }, 12);
    await nextTick();
    for (const delay of [0, 60]) {
      await vi.advanceTimersByTimeAsync(delay);
      expect(native.getUiStatus().ready).toBe(false);
      expectLit();
      for (const key of [rec, fx, stop]) {
        expect(key.attributes('disabled')).toBeDefined();
        expect(key.attributes('aria-busy')).toBe('true');
      }
      expect(stop.classes()).toContain('is-busy');
      expect(level.get('input').attributes('disabled')).toBeDefined();
      expect(level.attributes('aria-busy')).toBe('true');
    }
    acknowledge();
    await commit;
    await nextTick();
    expectLit();
    for (const key of [rec, fx, stop, level.get('input')]) expect(key.attributes('disabled')).toBeUndefined();
    expect(level.attributes('aria-busy')).toBeUndefined();
    host.nativeTransportBatchPending = true;
    host.emitAll();
    await nextTick();
    expectLit();
    host.bridgeAvailable = false;
    host.engineRunning = false;
    host.emitAll();
    await nextTick();
    expect(loop.props('status')).toBeNull();
    expect(native.getReportedTrackPlaybackProgress(2)).toBeNull();
    expect(rec.attributes('data-led-on')).toBe('false');
    expect(fx.attributes('data-led-on')).toBe('false');
    expect(level.attributes('aria-busy')).toBeUndefined();
    expect(stop.classes()).not.toContain('is-busy');
  });

  it('keeps available REC and STOP visually stable while FX is awaiting confirmation', async () => {
    const { engine } = createAudioEngine('native');
    let rejectFx!: (error: Error) => void;
    const pending = new Promise((_resolve, reject) => { rejectFx = reject; });
    Object.assign(engine, { getTrackFxApply: () => [{ available: true, pending: false, controlFaulted: false, applied: false }], setTrackFxApply: vi.fn(() => pending) });
    wrapper = await mountTrack(engine, 2, true);
    const rec = wrapper.get('[data-panel-control="record-play"]');
    const stop = wrapper.get('.stop-disc');
    expect(rec.attributes('disabled')).toBeUndefined(); expect(stop.attributes('disabled')).toBeUndefined();
    await stop.trigger('pointerdown', { pointerId: 7, button: 0, isPrimary: true });
    expect(stop.classes()).toContain('is-pressed');
    await wrapper.get('[data-track-control="fx"]').trigger('click');
    expect(stop.classes()).not.toContain('is-pressed');
    await stop.trigger('pointerup', { pointerId: 7, button: 0, isPrimary: true });
    expect(engine.tracks[1]!.triggerStop).not.toHaveBeenCalled();
    expect(rec.attributes('disabled')).toBeDefined(); expect(stop.attributes('disabled')).toBeDefined();
    expect(rec.classes()).not.toContain('is-disabled');
    expect(stop.classes()).toContain('is-busy');
    expect(rec.attributes('aria-busy')).toBe('true'); expect(stop.attributes('aria-busy')).toBe('true');
    rejectFx(new Error('route rejected')); await Promise.resolve(); await nextTick();
    expect(rec.attributes('disabled')).toBeUndefined(); expect(stop.attributes('disabled')).toBeUndefined();
    expect(rec.attributes('aria-busy')).toBeUndefined(); expect(stop.attributes('aria-busy')).toBeUndefined();
  });
  it('keeps an independently unavailable REC control gray during an FX wait', async () => {
    const { engine } = createAudioEngine('browser');
    let rejectFx!: (error: Error) => void;
    const pending = new Promise((_resolve, reject) => { rejectFx = reject; });
    Object.assign(engine, { getUiStatus: () => ({ ready: true, inputCaptureWarming: true }),
      getTrackFxApply: () => [{ available: true, pending: false, controlFaulted: false, applied: false }], setTrackFxApply: vi.fn(() => pending) });
    wrapper = await mountTrack(engine, 2, true);
    const rec = wrapper.get('[data-panel-control="record-play"]');
    expect(rec.attributes('disabled')).toBeDefined(); expect(rec.classes()).toContain('is-disabled');
    await wrapper.get('[data-track-control="fx"]').trigger('click');
    expect(rec.attributes('disabled')).toBeDefined(); expect(rec.classes()).toContain('is-disabled');
    expect(rec.attributes('aria-busy')).toBeUndefined();
    rejectFx(new Error('route rejected')); await Promise.resolve(); await nextTick();
  });
  it('keeps Classic per-track FX apply disabled when no per-track shared-FX gate exists', async () => {
    vi.useFakeTimers();
    const { engine } = createAudioEngine('native');
    wrapper = await mountTrack(engine);

    const fx = wrapper.get('button[data-label="FX"]');
    expect(fx.attributes('disabled')).toBeDefined();
    expect(fx.attributes('data-hardware-role')).toBe('TRACK_FX_APPLY');
    expect(fx.attributes('aria-label')).toContain('Per-track application of the shared Track FX is unavailable');
    expect(wrapper.get('[data-testid="track-fx-unavailable"]').text()).toBe('Per-track application of the shared Track FX is unavailable.');
    expect(wrapper.get('[data-testid="track-level-fader"]').attributes('disabled')).toBeDefined();
    expect(wrapper.get('[data-testid="track-level-unavailable"]').text()).toContain('TRACK MIX IN BROWSER ONLY');
    expect(engine.setFxType).not.toHaveBeenCalled();
  });

  it('does not mistake Native private FX catalog options for Classic shared per-track apply support', async () => {
    vi.useFakeTimers();
    const { engine, tracks } = createAudioEngine('native', new Map([[2, ['DELAY', 'PHASER']]]));
    wrapper = await mountTrack(engine, 2);

    const fx = wrapper.get('button[data-label="FX"]');
    expect(fx.attributes('disabled')).toBeDefined();
    expect(fx.attributes('data-hardware-role')).toBe('TRACK_FX_APPLY');
    const { useNativeTrackFxState } = await import('../../src/composables/useNativeTrackFxState');
    const { useDevicePanel } = await import('../../src/composables/useDevicePanel');
    const { usePanelFocus } = await import('../../src/composables/usePanelFocus');
    const targetBefore = useNativeTrackFxState().target.value;
    const pageBefore = useDevicePanel().state.page;
    const focusBefore = usePanelFocus().state.panelFocusContext;
    await fx.trigger('click');

    expect(useNativeTrackFxState().target.value).toBe(targetBefore);
    expect(useDevicePanel().state.page).toBe(pageBefore);
    expect(usePanelFocus().state.panelFocusContext).toBe(focusBefore);
    expect(tracks[1]!.track.fxSw).toBe('OFF');
    expect(usePanelFocus().state.trackFxApplyMap[2]).toBe(false);
    expect(engine.setFxType).not.toHaveBeenCalled();
    expect(engine.setFxActive).not.toHaveBeenCalled();
  });

  it('does not expose Classic shared per-track FX apply in Browser mode', async () => {
    vi.useFakeTimers();
    const { engine, tracks } = createAudioEngine('browser');
    wrapper = await mountTrack(engine, 2);

    const fx = wrapper.get('button[data-label="FX"]');
    expect(fx.attributes('disabled')).toBeDefined();
    expect(fx.attributes('data-hardware-role')).toBe('TRACK_FX_APPLY');
    const { useBrowserTrackFxState } = await import('../../src/composables/useBrowserTrackFxState');
    const { useDevicePanel } = await import('../../src/composables/useDevicePanel');
    const { usePanelFocus } = await import('../../src/composables/usePanelFocus');
    const targetBefore = useBrowserTrackFxState().target.value;
    const pageBefore = useDevicePanel().state.page;
    const focusBefore = usePanelFocus().state.panelFocusContext;
    await fx.trigger('click');

    expect(useBrowserTrackFxState().target.value).toBe(targetBefore);
    expect(useDevicePanel().state.page).toBe(pageBefore);
    expect(usePanelFocus().state.panelFocusContext).toBe(focusBefore);
    expect(tracks[1]!.track.fxSw).toBe('OFF');
    expect(usePanelFocus().state.trackFxApplyMap[2]).toBe(false);
    expect(engine.setFxType).not.toHaveBeenCalled();
    expect(engine.setFxActive).not.toHaveBeenCalled();
  });

  it('refreshes the UNDO LED after history settles without an audio status event', async () => {
    vi.useFakeTimers();
    const { engine, tracks, setHistoryStatus } = createAudioEngine('native');
    tracks[1]!.state = 'STOPPED';
    setHistoryStatus({ canUndo: true, canRedo: false, busy: true });
    wrapper = await mountTrack(engine, 2);

    const { useRc505Controls } = await import('../../src/composables/useRc505Controls');
    useRc505Controls().toggleUndoLayer();
    await nextTick();
    const record = wrapper.get('button[data-panel-control="record-play"]');
    expect(record.attributes('data-hardware-role')).toBe('UNDO');
    expect(record.attributes('disabled')).toBeDefined();
    expect(record.attributes('data-led-on')).toBe('false');

    setHistoryStatus({ canUndo: true, canRedo: false, busy: false });
    await vi.advanceTimersByTimeAsync(60);

    expect(record.attributes('data-hardware-role')).toBe('UNDO');
    expect(record.attributes('disabled')).toBeUndefined();
    expect(record.attributes('data-led-on')).toBe('true');
    expect(record.attributes('data-led-color')).toBe('green');
    expect(tracks[1]!.state).toBe('STOPPED');
  });
});
