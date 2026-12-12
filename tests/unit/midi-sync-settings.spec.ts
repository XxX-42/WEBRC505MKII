import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MidiSyncState, MidiSyncConfig } from '../../src/audio/MidiSync';
import { NativeMidiSync } from '../../src/audio/NativeMidiSync';
import MidiSyncSettings from '../../src/components/MidiSyncSettings.vue';
import { getRc505RootPage } from '../../src/ui/rc505/rc505DisplayStateMachine';

function state(overrides: Partial<MidiSyncState> = {}): MidiSyncState {
  return {
    inputId: '', outputId: '', send: false, receive: false, startMode: 'off',
    inputs: [{ id: 'in', name: 'RC-505' }],
    outputs: [{ id: 'out', name: 'Synth' }, { id: 'return', name: 'RC-505' }],
    clock: 'off', bpm: null, receiving: false, transmitting: false, error: null, ...overrides,
  };
}
const selector = (key: string) => `[data-testid="midi-${key}"]`;
enableAutoUnmount(afterEach);

describe('Classic MIDI settings', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    Object.assign(HTMLDialogElement.prototype, { showModal: vi.fn(), close: vi.fn() });
  });
  afterEach(() => { vi.useRealTimers(); });

  async function panel(initial: MidiSyncState = state()) {
    const service = {
      read: vi.fn().mockResolvedValue(initial),
      configure: vi.fn(async (value: MidiSyncConfig) => ({ ...initial, ...value })),
      requestAccess: vi.fn(),
    };
    const wrapper = mount(MidiSyncSettings, { props: { service, mode: 'browser' } });
    await flushPromises();
    return { wrapper, service };
  }

  it('enables MENU page 2 K4 and never starts a route by opening, refreshing or leaving', async () => {
    expect(getRc505RootPage('menu', 1)[3]).toEqual({ id: 'midi', label: 'MIDI', target: 'menu' });
    const { wrapper, service } = await panel();
    expect(wrapper.get(selector('send')).attributes('disabled')).toBeDefined();
    await wrapper.get(selector('output')).setValue('out');
    await wrapper.get(selector('send')).setValue(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(service.read).toHaveBeenCalledTimes(2);
    expect((wrapper.get(selector('send')).element as HTMLInputElement).checked).toBe(true);
    await wrapper.get('header button').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);
    wrapper.unmount();
    await vi.advanceTimersByTimeAsync(2000);
    expect(service.read).toHaveBeenCalledTimes(2);
    expect(service.configure).not.toHaveBeenCalled();
  });

  it('edits receive and send independently, protects against feedback, and distinguishes intent from active state', async () => {
    const { wrapper, service } = await panel();
    await wrapper.get(selector('input')).setValue('in');
    await wrapper.get(selector('receive')).setValue(true);
    await wrapper.get('#midi-start').setValue('rhythm');
    await wrapper.get(selector('output')).setValue('return');
    await wrapper.get(selector('send')).setValue(true);
    expect(wrapper.get(selector('apply')).attributes('disabled')).toBeDefined();
    await wrapper.get(selector('output')).setValue('out');
    expect((wrapper.get(selector('send')).element as HTMLInputElement).checked).toBe(false);
    await wrapper.get(selector('send')).setValue(true);
    await wrapper.get(selector('apply')).trigger('click');
    await flushPromises();
    expect(service.configure).toHaveBeenCalledWith(
      { inputId: 'in', outputId: 'out', send: true, receive: true, startMode: 'rhythm' }, state());
    expect(wrapper.get(selector('live')).text()).toContain('OUT OFF');
    service.read.mockResolvedValue(state({ inputId: 'in', receive: true, clock: 'hold', bpm: 120, pulsesIn: 48, startsIn: 1, stopsIn: 0 }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(wrapper.get(selector('live')).text()).toContain('120.00 BPM');
    expect(wrapper.text()).toContain('CLK 48 · START 1 · STOP 0');
  });

  it('requires an explicit action to reclaim an output previously held by another tab', async () => {
    const { wrapper, service } = await panel(state({ outputId: 'out', send: true, error: 'Port busy' }));
    await vi.advanceTimersByTimeAsync(3000);
    expect(service.configure).not.toHaveBeenCalled();
    service.configure.mockResolvedValueOnce(state({ outputId: 'out', send: true, transmitting: true }));
    await wrapper.get(selector('apply')).trigger('click');
    await flushPromises();
    expect(service.configure).toHaveBeenCalledOnce();
    expect(wrapper.get(selector('live')).text()).toContain('OUT ON');
    expect(wrapper.get(selector('apply')).attributes('disabled')).toBeDefined();
  });

  it('does not restore a stale read across an apply or overwrite edits made by a different client', async () => {
    const { wrapper, service } = await panel();
    let resolveRead!: (result: MidiSyncState) => void;
    service.read.mockReturnValueOnce(new Promise(resolve => { resolveRead = resolve; }));
    await vi.advanceTimersByTimeAsync(1000);
    await wrapper.get(selector('input')).setValue('in');
    await wrapper.get(selector('apply')).trigger('click');
    await flushPromises();
    resolveRead(state());
    await flushPromises();
    expect((wrapper.get(selector('input')).element as HTMLSelectElement).value).toBe('in');
    await wrapper.get(selector('receive')).setValue(true);
    service.read.mockResolvedValue(state({ outputId: 'out', send: true, revision: 2 }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(wrapper.get(selector('apply')).attributes('disabled')).toBeDefined();
    await wrapper.get('footer button:first-child').trigger('click');
    expect((wrapper.get(selector('send')).element as HTMLInputElement).checked).toBe(true);
    expect(service.configure).toHaveBeenCalledTimes(1);
  });

  it('reads back unknown writes without replay, and requires an explicit permissions retry', async () => {
    const { wrapper, service } = await panel();
    service.configure.mockRejectedValueOnce(new Error('Timeout'));
    service.read.mockRejectedValueOnce(new Error('Permission denied'));
    await wrapper.get(selector('input')).setValue('in');
    await wrapper.get(selector('apply')).trigger('click');
    await flushPromises();
    await vi.advanceTimersByTimeAsync(3000);
    expect(service.read).toHaveBeenCalledTimes(2);
    expect(service.configure).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).toContain('Permission denied');
    service.read.mockResolvedValue(state({ inputId: 'in' }));
    await wrapper.get('footer button:first-child').trigger('click');
    await flushPromises();
    expect(service.requestAccess).toHaveBeenCalledOnce();
    expect(wrapper.find('[role=alert]').exists()).toBe(false);
    expect(wrapper.get(selector('apply')).attributes('disabled')).toBeDefined();
  });
});

describe('Native MIDI bridge', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it('sends only routing fields with the original host identity and revision', async () => {
    const expected = state({ hostIncarnationId: 'host1', revision: 4 });
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, ...expected }))
      .mockResolvedValueOnce(Response.json({ ...expected, outputId: 'out', send: true, revision: 5 }));
    vi.stubGlobal('fetch', fetch);
    const service = new NativeMidiSync();
    const baseline = await service.read();
    expect(fetch.mock.calls[0]![0]).toMatch(/\/v1\/midi\/sync$/);
    const result = await service.configure({ ...baseline, outputId: 'out', send: true }, baseline);
    const request = fetch.mock.calls[1]![1];
    expect(request.method).toBe('POST');
    expect(request.headers['X-Native-Host-Incarnation']).toBe('host1');
    expect(JSON.parse(request.body)).toEqual({ inputId: '', outputId: 'out', receive: false, send: true, startMode: 'off', revision: 4 });
    expect(result.revision).toBe(5);
  });

  it('rejects missing output, incompatible bridge and host conflict without implicit retry', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ error: 'stale revision' }, { status: 409 }));
    vi.stubGlobal('fetch', fetch);
    const service = new NativeMidiSync();
    await expect(service.configure(state({ send: true }))).rejects.toThrow('Select a port');
    await expect(service.read()).rejects.toThrow('Invalid Native');
    await expect(service.configure(state({ send: true, outputId: 'out' }))).rejects.toThrow('stale revision');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
