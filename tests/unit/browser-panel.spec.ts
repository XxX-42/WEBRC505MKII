import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BROWSER_PANEL_DEFAULTS, BrowserAudioEngine } from '../../src/audio/BrowserAudioEngine';
import { createMockAudioContext } from '../helpers/audioTestUtils';

function dsp(master = false) {
  let Processor: any;
  runInNewContext(readFileSync('public/worklets/browser-panel.js', 'utf8'), {
    sampleRate: 48000,
    AudioWorkletProcessor: class { port = {}; },
    registerProcessor(name: string, cls: any) {
      expect(name).toBe('rc505-browser-panel-v1');
      Processor = cls;
    },
  });
  const node = new Processor({ processorOptions: { master, values: BROWSER_PANEL_DEFAULTS } });
  return {
    configure(edits: Record<number, number>) {
      node.port.onmessage({ data: Object.assign([...BROWSER_PANEL_DEFAULTS], edits) });
    },
    render(left: Float32Array, right = left) {
      const output = [new Float32Array(left.length), new Float32Array(left.length)];
      expect(node.process([[left, right]], [output])).toBe(true);
      return output;
    },
  };
}

describe('Browser panel signal processing', () => {
  it('bypasses exactly, keeps input stereo and scales only with EQ enabled', () => {
    const input = dsp();
    const l = new Float32Array(127).fill(0.2), r = new Float32Array(127).fill(-0.1);
    expect(input.render(l, r)).toEqual([l, r]);
    input.configure({ 9: -6, 1: 12 });
    expect(input.render(l, r)).toEqual([l, r]);
    input.configure({ 0: 1, 9: -6 });
    const [a, b] = input.render(l, r);
    expect(a[126]).toBeCloseTo(0.1002374);
    expect(b[126]).toBeCloseTo(-0.0501187);
  });

  it.each([
    [40, { 1: 12 }, 12], [12000, { 2: -12 }, -12],
    [625, { 3: 625, 4: 160, 5: 12 }, 12], [4000, { 6: 4000, 7: 5, 8: -12 }, -12],
    [80, { 10: 800 }, -40], [6400, { 11: 630 }, -41],
  ] as const)('shapes a %i Hz sine through an isolated EQ stage', (hz, edits, db) => {
    const input = dsp();
    input.configure({ 0: 1, ...edits });
    const signal = Float32Array.from({ length: 24000 }, (_, i) => Math.sin(2 * Math.PI * hz * i / 48000));
    const energy = (x: Float32Array) => x.subarray(12000).reduce((sum, v) => sum + v * v, 0);
    const measured = 10 * Math.log10(energy(input.render(signal)[0]) / energy(signal));
    expect(Math.abs(measured - db)).toBeLessThan(1);
  });

  it('links both channels for compression and suppresses quiet input', () => {
    const input = dsp();
    input.configure({ 12: 100 });
    const [l, r] = input.render(new Float32Array(8192).fill(0.8), new Float32Array(8192).fill(0.2));
    expect(l.at(-1)).toBeLessThan(0.1);
    expect(l.at(-1)! / r.at(-1)!).toBeCloseTo(4);
    const ns = dsp();
    ns.configure({ 13: 100 });
    expect(ns.render(new Float32Array(8192).fill(0.001))[0].at(-1)).toBeLessThan(1e-5);
  });

  it('gates compression and reverb behind MAIN insert and clears bypassed tails', () => {
    const master = dsp(true);
    const loud = new Float32Array(8192).fill(0.8);
    master.configure({ 14: 40, 15: 40 });
    expect(master.render(loud)[0]).toEqual(loud);
    master.configure({ 14: 40, 16: 1 });
    expect(master.render(loud)[0].at(-1)).toBeLessThan(0.1);
    master.configure({ 15: 40, 16: 1 });
    const impulse = new Float32Array(2048);
    impulse[128] = 1;
    const silence = new Float32Array(2048);
    const [l, r] = master.render(impulse, silence);
    expect(l[128 + 1493]).toBeCloseTo(Math.SQRT1_2 / 16, 6);
    expect(r[128 + 1747]).toBeCloseTo(-Math.SQRT1_2 / 16, 6);
    expect(master.render(silence)[0].some(x => x !== 0)).toBe(true);
    master.configure({ 15: 40 });
    expect(master.render(impulse)[0]).toEqual(impulse);
    master.configure({ 15: 40, 16: 1 });
    expect(master.render(silence)[0]).toEqual(silence);
  });
});

class PanelNode {
  port = { postMessage: vi.fn(), close: vi.fn() };
  connect = vi.fn();
  disconnect = vi.fn();
}

describe('Browser panel routing', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('rejects fractional and out-of-domain edits and retains a copy of valid controls', () => {
    const context = createMockAudioContext();
    const add = vi.spyOn(context.audioWorklet!, 'addModule');
    const engine = new BrowserAudioEngine({ context });
    expect(engine.getPanelValues()).toEqual(BROWSER_PANEL_DEFAULTS);
    for (const [index, value] of [[-1, 0], [17, 1], [0, 2], [4, 4], [10, 19], [11, 629], [12, NaN], [14, 41], [16, 0.5]]) {
      expect(() => engine.setPanelValue(index, value)).toThrow(RangeError);
    }
    engine.setPanelValue(11, 630);
    engine.setPanelValue(14, 40);
    expect(add).not.toHaveBeenCalled();
    const snapshot = engine.getPanelValues()!;
    engine.setPanelValue(14, 10);
    expect(snapshot[14]).toBe(40);
  });

  it('inserts after input trim and before master volume, preserves mute, rolls back faults', async () => {
    vi.stubGlobal('AudioWorkletNode', PanelNode);
    const context = createMockAudioContext();
    const engine = new BrowserAudioEngine({ context });
    const b = engine as any;
    const source = context.createGain(), input = context.createGain();
    const track = { enabled: true, readyState: 'live', muted: false };
    Object.assign(b, { currentMediaSource: source, currentInputStream: input,
      currentMediaStream: { getAudioTracks: () => [track] }, wantsWasmTransport: false });
    const add = vi.spyOn(context.audioWorklet!, 'addModule');
    const disconnect = vi.spyOn(engine.mainGainNode, 'disconnect');
    const reconnect = vi.spyOn(engine.mainGainNode, 'connect');
    engine.setMixerLevel('INPUT', 70);
    engine.setPanelValue(12, 50);
    engine.setPanelValue(14, 20);
    engine.setPanelValue(16, 1);
    await b.panelLoading;
    expect(add).toHaveBeenCalledExactlyOnceWith('/worklets/browser-panel.js?v=1');
    expect(b.panelInput.trim.gain.value).toBe(0.7);
    expect(b.panelInput.node.connect).toHaveBeenCalledWith(input);
    expect(disconnect).toHaveBeenCalledWith(engine.masterGainNode);
    expect(b.panelMaster.node.connect).toHaveBeenCalledWith(engine.masterGainNode);
    engine.setMixerInputMute(true);
    expect(track.enabled).toBe(false);
    expect(input.gain.value).toBe(0);
    engine.setMixerLevel('INPUT', 50);
    engine.setMixerInputMute(false);
    expect(input.gain.value).toBe(1);
    engine.setPanelValue(15, 20);
    expect(b.panelMaster.node.port.postMessage).toHaveBeenCalledWith(engine.getPanelValues());
    b.panelMaster.node.onprocessorerror();
    expect(input.gain.value).toBe(0.5);
    expect(reconnect).toHaveBeenCalledWith(engine.masterGainNode);
    expect(engine.getPanelValues()).toEqual(BROWSER_PANEL_DEFAULTS);
  });

  it('keeps the C++ master sum live and moves its final gain after the reverb tail', async () => {
    vi.stubGlobal('AudioWorkletNode', PanelNode);
    const context = createMockAudioContext();
    const engine = new BrowserAudioEngine({ context });
    const b = engine as any;
    const master = context.createGain();
    const outputGain = context.createGain().gain;
    outputGain.value = 0.4;
    b.wasmMixers = { master, outputGain };
    const connect = vi.spyOn(master, 'connect');
    engine.setPanelValue(15, 40);
    engine.setPanelValue(16, 1);
    await b.panelLoading;
    expect(connect).toHaveBeenCalledWith(b.panelMaster.node);
    expect(outputGain.value).toBe(1);
    expect(engine.masterOutputGain).toBe(engine.masterGainNode.gain);
    expect(engine.masterOutputGain.value).toBe(0.4);
    engine.setMixerLevel('MASTER', 0);
    expect(engine.masterGainNode.gain.value).toBe(0);
    b.panelMaster.node.onprocessorerror();
    expect(outputGain.value).toBe(0);
    expect(connect).toHaveBeenCalledWith(engine.masterGainNode);
  });

  it('leaves the graph alone if loading fails, reports bypass and retries the next edit', async () => {
    vi.stubGlobal('AudioWorkletNode', PanelNode);
    const context = createMockAudioContext();
    const engine = new BrowserAudioEngine({ context });
    const b = engine as any;
    b.wantsWasmTransport = false;
    const disconnect = vi.spyOn(engine.mainGainNode, 'disconnect');
    vi.spyOn(context.audioWorklet!, 'addModule').mockRejectedValueOnce(new Error('unavailable'));
    engine.setPanelValue(15, 40);
    engine.setPanelValue(16, 1);
    await b.panelLoading;
    expect(disconnect).not.toHaveBeenCalled();
    expect(engine.getPanelValues()).toEqual(BROWSER_PANEL_DEFAULTS);
    expect(engine.getUiStatus().lastError).toContain('Browser panel bypassed');
    engine.setPanelValue(15, 1);
    engine.setPanelValue(16, 1);
    await b.panelLoading;
    expect(disconnect).toHaveBeenCalledWith(engine.masterGainNode);
    expect(engine.getUiStatus().lastError).toBe('');
  });
});
