import { adoptPanelMemory, editAssignment, editMapping, readPanelMemory, setPanelScope } from '../../src/composables/useRc505PanelBindings';
import { usePanelFocus } from '../../src/composables/usePanelFocus';
import { mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils';
import { nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TrackStrip from '../../src/components/panel/TrackStrip.vue';
import { useRc505Controls } from '../../src/composables/useRc505Controls';

const getInstance = vi.hoisted(() => vi.fn());
vi.mock('../../src/audio/AudioEngine', () => ({ AudioEngine: { getInstance } }));
vi.mock('../../src/composables/useRc505Memory', () => ({
  useRc505Memory: () => ({ state: { busy: false } }),
}));

type Wait = 'FADE' | 'LOOP' | null;
function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

const strips: VueWrapper[] = [];
async function panel(mode: 'native' | 'browser') {
  const tracks = Array.from({ length: 2 }, () => ({
    state: 'PLAYING', pendingStopMode: null as Wait, isAvailable: true, transportEnabled: true,
    track: { playLevel: 100 }, disabledReason: '',
    triggerStop: vi.fn(), clear: vi.fn(), triggerRecord: vi.fn(),
  }));
  let ready = true;
  const listeners = new Set<() => void>();
  const engine = {
    tracks, getMode: () => mode, getMixerControlIdentity: () => mode,
    getTrackCapabilities: () => ({}),
    getTrackHasPhrase: (id: number) => tracks[id - 1]!.state !== 'EMPTY',
    getUiStatus: () => ({ ready, nativeTransportPending: !ready }),
    onStatusChange(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  getInstance.mockReturnValue(engine);
  const controls = useRc505Controls();
  controls.reset();
  controls.setQuickClear(true);
  for (const trackId of [1, 2]) {
    strips.push(mount(TrackStrip, {
      props: { trackId, preview: false },
      global: { stubs: { HardwareFader: true, LoopHalo: true } },
    }));
  }
  const a = tracks[0]!;
  a.clear.mockImplementation(() => { a.pendingStopMode = null; a.state = 'EMPTY'; return true; });
  a.triggerRecord.mockImplementation(() => { a.state = 'RECORDING'; });
  const first = strips[0]!;
  const rec = first.get('[data-panel-control="record-play"]');
  return {
    a, b: tracks[1]!, first, rec, controls,
    stop: first.get('.stop-disc'), other: strips[1]!.get('.stop-disc'),
    async lock(enabled: boolean) {
      ready = !enabled;
      for (const listener of listeners) listener();
      await nextTick();
    },
  };
}

async function click(stop: DOMWrapper<Element>, detail = 1) {
  const pointer = { pointerId: 10, button: 0, isPrimary: true };
  await stop.trigger('pointerdown', pointer);
  const mouse = (type: string) => stop.element.dispatchEvent(new MouseEvent(type, { detail, button: 0, bubbles: true }));
  mouse('mousedown');
  await stop.trigger('pointerup', pointer);
  mouse('click');
  if (detail === 2) mouse('dblclick');
  await nextTick();
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  for (const strip of strips.splice(0)) strip.unmount();
  vi.useRealTimers();
  getInstance.mockReset();
  localStorage.removeItem('webrc505.rc505.quick-clear.v1');
});

describe.each(['native', 'browser'] as const)('%s STOP priority', mode => {
  it('dispatches panel bindings on actual TRACK/FX presses and releases PANEL MODE after the source layer changes', async () => {
    const { first, controls } = await panel(mode);
    setPanelScope(mode, 'play', 'MEMORY');
    try {
      editMapping(mode, 'play', 0, { action: 'TRACK EDIT', track: 2 });
      editMapping(mode, 'play', 5, { action: 'OFF' });
      editAssignment(mode, 0, { enabled: true, source: 5, target: 'PANEL MODE', min: 0, max: 1 });
      await nextTick();
      await click(first.get('[data-track-control="select"]'));
      expect(usePanelFocus().state.currentTrackId).toBe(2);
      const fx = first.get('[data-track-control="fx"]');
      const pointer = { pointerId: 4, button: 0, isPrimary: true };
      await fx.trigger('pointerdown', pointer);
      expect(controls.state.controlLayer).toBe('UNDO_REDO');
      await fx.trigger('pointercancel', pointer);
      expect(controls.state.controlLayer).toBe('NORMAL');
    } finally {
      adoptPanelMemory(mode, readPanelMemory());
      setPanelScope(mode, 'play', 'SYSTEM');
    }
  });
  it.each(['FADE', 'LOOP', null] as const)('clears once on double-click while STOP ACK is late (%s)', async wait => {
    const { a, b, stop, rec, first } = await panel(mode);
    const ack = deferred();
    a.triggerStop.mockReturnValueOnce(ack.promise);
    await click(stop);
    expect(a.triggerStop).toHaveBeenCalledOnce();
    await click(stop, 2);
    expect(a.clear).not.toHaveBeenCalled();
    a.pendingStopMode = wait;
    if (!wait) a.state = 'STOPPED';
    ack.resolve();
    await vi.advanceTimersByTimeAsync(1);
    expect(a.clear).toHaveBeenCalledOnce();
    expect(a.triggerStop).toHaveBeenCalledOnce();
    expect(first.get('.track-state').text()).toBe('EMPTY');
    await rec.trigger('click');
    expect(a.triggerRecord).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(2200);
    expect(a.state).toBe('RECORDING');
    expect(a.clear).toHaveBeenCalledOnce();
    expect(b.clear).not.toHaveBeenCalled();
    expect(b.triggerStop).not.toHaveBeenCalled();
  });

  it.each(['FADE', 'LOOP'] as const)('preempts confirmed %s without waiting for a stale STOP response', async wait => {
    const { a, stop, rec, first, controls } = await panel(mode);
    const ack = deferred();
    a.triggerStop.mockReturnValueOnce(ack.promise);
    await click(stop);
    a.pendingStopMode = wait;
    await vi.advanceTimersByTimeAsync(50);
    expect(first.attributes('data-pending-stop')).toBe(wait);
    expect(rec.attributes('disabled')).toBeDefined();
    await click(stop, 2);
    expect(a.clear).toHaveBeenCalledOnce();
    await rec.trigger('click');
    ack.reject(new Error('STOP superseded'));
    await vi.advanceTimersByTimeAsync(100);
    expect(a.state).toBe('RECORDING');
    expect(controls.state.error).toBe('');
    expect(a.triggerStop).toHaveBeenCalledOnce();
  });

  it.each([true, false])('sends a second STOP with QUICK CLEAR off (pending mode already visible = %s)', async visible => {
    const { a, stop, controls } = await panel(mode);
    controls.setQuickClear(false);
    const ack = deferred();
    a.triggerStop.mockReturnValueOnce(ack.promise);
    await click(stop);
    if (visible) a.pendingStopMode = 'FADE';
    await click(stop, 2);
    expect(a.triggerStop).toHaveBeenCalledTimes(visible ? 2 : 1);
    a.pendingStopMode = 'FADE';
    ack.resolve();
    await vi.advanceTimersByTimeAsync(1);
    expect(a.triggerStop).toHaveBeenCalledTimes(2);
    expect(a.clear).not.toHaveBeenCalled();
  });

  it('honors double-click if playback reaches the loop end between clicks', async () => {
    const { a, stop } = await panel(mode);
    a.triggerStop.mockImplementationOnce(() => { a.pendingStopMode = 'LOOP'; });
    await click(stop);
    await vi.advanceTimersByTimeAsync(50);
    a.pendingStopMode = null;
    a.state = 'STOPPED';
    await vi.advanceTimersByTimeAsync(50);
    await click(stop, 2);
    expect(a.triggerStop).toHaveBeenCalledOnce();
    expect(a.clear).toHaveBeenCalledOnce();
  });

  it('discards the pending clear and repeat if a new recording supersedes STOP', async () => {
    const { a, stop, rec } = await panel(mode);
    const ack = deferred();
    a.triggerStop.mockReturnValueOnce(ack.promise);
    await click(stop);
    await click(stop, 2);
    a.state = 'EMPTY';
    await vi.advanceTimersByTimeAsync(50);
    await rec.trigger('click');
    a.pendingStopMode = 'LOOP';
    ack.resolve();
    await vi.advanceTimersByTimeAsync(50);
    expect(a.state).toBe('RECORDING');
    expect(a.triggerStop).toHaveBeenCalledOnce();
    expect(a.clear).not.toHaveBeenCalled();
  });

  it('keeps separate tracks and the UNDO layer outside double-click handling', async () => {
    const { a, b, stop, other, controls } = await panel(mode);
    await click(stop);
    await click(other);
    controls.toggleUndoLayer();
    await nextTick();
    await click(stop, 2);
    expect(a.triggerStop).toHaveBeenCalledOnce();
    expect(b.triggerStop).toHaveBeenCalledOnce();
    expect(a.clear).not.toHaveBeenCalled();
    expect(b.clear).not.toHaveBeenCalled();
  });
});

it('allows only the originating STOP to queue a clear during a Native take commit', async () => {
  const { a, b, stop, other, lock } = await panel('native');
  const ack = deferred();
  a.state = 'RECORDING';
  a.triggerStop.mockReturnValueOnce(ack.promise);
  await click(stop);
  await lock(true);
  expect(stop.attributes('disabled')).toBeUndefined();
  expect(other.attributes('disabled')).toBeDefined();
  await click(stop, 2);
  a.state = 'STOPPED';
  await lock(false);
  ack.resolve();
  await vi.advanceTimersByTimeAsync(1);
  expect(a.clear).toHaveBeenCalledOnce();
  expect(b.clear).not.toHaveBeenCalled();
});
