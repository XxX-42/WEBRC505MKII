import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserWorkletFX } from '../../src/audio/fx/BrowserWorkletFX';
import { FxProcessor } from '../../src/audio/worklet/FxProcessor';

type Reply = { type: string; revision?: number; frame?: number; parameters?: Record<string, number> };
type Processor = Pick<FxProcessor, 'port' | 'process'>;

function stream(backend: 'js' | 'wasm', algorithm: 'distortion' | 'lpf' | 'flanger' | 'eq' = 'distortion', reportApplied = true) {
  const replies: Reply[] = [];
  const options = { algorithm, reportApplied, bypassed: false, parameters: algorithm === 'distortion' ? { official_dist: 66 } : {} };
  const effectId = { distortion: 'dist', lpf: 'filter.lpf', flanger: 'flanger', eq: 'eq' }[algorithm];
  let processor: Processor;
  const globals = {
    sampleRate: 48000, currentFrame: 0, WebAssembly,
    AudioWorkletProcessor: class { port = { postMessage() {} }; },
    registerProcessor(_name: string, Processor: new (args: object) => Processor) {
      const module = new WebAssembly.Module(readFileSync('public/worklets/rc505-browser-dsp.wasm'));
      processor = new Processor({ processorOptions: { ...options, effectId, module } });
    },
  };
  if (backend === 'js') {
    processor = new FxProcessor({ processorOptions: options });
  } else {
    // Execute the deployed worklet with the actual C++ module. The VM supplies
    // Web Audio globals and inlines the one static worklet import.
    const loader = readFileSync('public/worklets/rc505-wasm-instance.js', 'utf8').replace('export function', 'function');
    const source = readFileSync('public/worklets/rc505-cpp-wasm-fx.js', 'utf8').replace(/^import .*$/m, '');
    runInNewContext(loader + '\n' + source, globals);
  }
  processor!.port.postMessage = data => replies.push(structuredClone(data) as Reply);
  return {
    replies,
    applied: () => replies.filter(reply => reply.type === 'configure-applied'),
    set(revision: number | undefined, parameters: Record<string, number>) {
      processor.port.onmessage!({ data: { type: 'configure', ...(revision === undefined ? {} : { revision }), parameters } });
    },
    render(frames: number) {
      const input = Float32Array.from({ length: frames }, (_, i) => Math.sin(i * Math.PI / 32) * 0.05);
      const output = new Float32Array(frames);
      processor.process([[input]], [[output, new Float32Array(frames)]]);
      globals.currentFrame += frames;
      return output;
    },
  };
}

describe.each(['js', 'wasm'] as const)('%s FX rendered controls', backend => {
  it('acknowledges an unseeded EQ after its first block, then switches to official control receipts', () => {
    const fx = stream(backend, 'eq');
    fx.set(undefined, { bpm: 120 });
    expect(fx.applied()).toEqual([]);
    fx.render(128);
    expect(fx.applied()).toEqual([{ type: 'configure-applied', algorithm: 'eq', revision: 1, frame: 128, parameters: {} }]);
    fx.set(undefined, { bpm: 115 });
    fx.set(3, { official_level: 63 });
    fx.render(128);
    expect(fx.applied()).toHaveLength(2);
    expect(fx.applied()[1]).toMatchObject({ algorithm: 'eq', revision: 3, frame: 256, parameters: { official_level: 63 } });
  });

  it('does not send unsolicited render messages to clients that never opt in', () => {
    const fx = stream(backend, 'eq', false);
    fx.set(undefined, { bpm: 120 });
    fx.render(128);
    expect(fx.replies.map(reply => reply.type)).toEqual(['configure-ack']);
  });

  it('reports only rendered revisions, with audible changes on identical inputs', () => {
    const fx = stream(backend);
    fx.set(1, { official_dist: 66 });
    fx.render(0);
    expect(fx.applied()).toEqual([]);
    const original = fx.render(4096);
    expect(fx.applied()).toMatchObject([{ revision: 1, frame: 4096, algorithm: 'distortion', parameters: { official_dist: 66 } }]);
    fx.set(2, { official_dist: 45 });
    fx.set(3, { official_dist: 88 });
    fx.set(4, { official_dist: 12 });
    fx.set(2, { official_dist: 45 });
    expect(fx.applied()).toHaveLength(1);
    const changed = fx.render(4096);
    expect(fx.applied()[1]).toMatchObject({ revision: 4, frame: 8192, parameters: { official_dist: 12 } });
    const differences = changed.slice(-256).map((value, i) => Math.abs(value - original[3840 + i]!));
    expect(Math.max(...differences)).toBeGreaterThan(0.01);
    fx.render(64);
    expect(fx.applied()).toHaveLength(2);
    fx.set(5, { bpm: 105 });
    fx.render(97);
    expect(fx.applied()[2]).toMatchObject({ revision: 5, frame: 8353, parameters: { official_dist: 12 } });
  });

  it('never marks a rejected batch as rendered', () => {
    const fx = stream(backend);
    fx.set(1, { official_dist: 55, official_unknown: 44 });
    fx.render(128);
    expect(fx.replies).toContainEqual(expect.objectContaining({ type: 'error', revision: 1 }));
    expect(fx.applied()).toEqual([]);
  });

  it.each([
    ['flanger', { official_rate: -1, official_depth: 72 }],
    ['lpf', { official_cutoff: 45, official_rate: -0.125 }],
    ['eq', { official_lo: -6, official_lo_mid_freq: 500 }],
  ] as const)('retains signed and non-percent %s controls on tempo changes', (algorithm, parameters) => {
    const fx = stream(backend, algorithm);
    fx.set(1, parameters);
    fx.set(2, { bpm: 111 });
    fx.render(128);
    expect(fx.replies.filter(reply => reply.type === 'error')).toEqual([]);
    expect(fx.applied()).toMatchObject([{ algorithm, revision: 2, frame: 128, parameters }]);
  });
});

class Node {
  connect() {}
  disconnect() {}
}
class MockWorklet extends Node {
  static current: MockWorklet;
  port = { postMessage: vi.fn(), onmessage: (_event: { data: unknown }) => {} };
  constructor(_context: AudioContext, _name: string, readonly options: AudioWorkletNodeOptions) {
    super(); MockWorklet.current = this;
  }
  reply(revision: number, value: number, algorithm = 'distortion') {
    this.port.onmessage({ data: {
      type: 'configure-applied', revision, algorithm, frame: 128 * revision, parameters: { official_dist: value },
    } });
  }
}

afterEach(() => vi.unstubAllGlobals());

it('counts legacy packets without changing their shape, then explicitly versions official edits and tempo deltas', async () => {
  vi.stubGlobal('AudioWorkletNode', MockWorklet);
  vi.stubGlobal('location', { search: '?dsp=js' });
  const context = { sampleRate: 48000, audioWorklet: {}, createGain: () => new Node() } as unknown as AudioContext;
  const fx = new BrowserWorkletFX(context, 'DIST', async () => {});
  await fx.ready;
  expect(MockWorklet.current.options.processorOptions?.reportApplied).toBe(true);
  const post = MockWorklet.current.port.postMessage;
  fx.setAmount(0.5);
  expect(post).toHaveBeenLastCalledWith({ type: 'configure', parameters: { driveDb: 18, outputDb: 0, mix: 0.5 } });
  expect(fx.requestedRevision).toBe(2);
  MockWorklet.current.port.onmessage({ data: {
    type: 'configure-applied', revision: 2, frame: 128, algorithm: 'distortion', parameters: {},
  } });
  expect(fx.getAppliedParameterSnapshot()).toEqual({ algorithm: 'distortion', revision: 2, frame: 128, parameters: {} });
  fx.setParam('official_dist', 66);
  expect(post).toHaveBeenLastCalledWith({ type: 'configure', revision: 3, parameters: expect.objectContaining({ official_dist: 66 }) });
  fx.setParam('bpm', 93);
  expect(post).toHaveBeenLastCalledWith({ type: 'configure', revision: 4, parameters: { bpm: 93 } });
  fx.dispose();
});

it('ignores stale rejections and rolls the current edit back once to the last rendered control', async () => {
  vi.stubGlobal('AudioWorkletNode', MockWorklet);
  vi.stubGlobal('location', { search: '?dsp=js' });
  const context = { sampleRate: 48000, audioWorklet: {}, createGain: () => new Node() } as unknown as AudioContext;
  const failure = vi.fn();
  const fx = new BrowserWorkletFX(context, 'DIST', async () => {}, failure, { official_dist: 66 });
  await fx.ready;
  const node = MockWorklet.current;
  const reject = (revision: number) => node.port.onmessage({ data: { type: 'error', revision, rejected: true, message: 'rejected' } });
  node.reply(1, 66);
  fx.setParam('official_dist', 35);
  fx.setParam('official_dist', 48);
  reject(2);
  expect(failure).not.toHaveBeenCalled();
  reject(3);
  expect(fx.getParameterSnapshot().official_dist).toBe(66);
  expect(node.port.postMessage).toHaveBeenLastCalledWith({ type: 'configure', revision: 4, parameters: { official_dist: 66 } });
  expect(fx.getAppliedParameterSnapshot()?.revision).toBe(1);
  reject(4);
  expect(fx.requestedRevision).toBe(4);
  expect(fx.error).toBe('rejected');
  fx.dispose();
});

it('keeps submitted and rendered values separate across delayed replies and DIST → EQ → DIST', async () => {
  vi.stubGlobal('AudioWorkletNode', MockWorklet);
  vi.stubGlobal('location', { search: '?dsp=js' });
  const context = { sampleRate: 48000, audioWorklet: {}, createGain: () => new Node() } as unknown as AudioContext;
  const load = async (name: 'DIST' | 'EQ') => {
    const fx = new BrowserWorkletFX(context, name, async () => {}, undefined, name === 'DIST' ? { official_dist: 66 } : {});
    await fx.ready;
    return fx;
  };
  const first = await load('DIST');
  const old = MockWorklet.current;
  expect(first.getAppliedParameterSnapshot()).toBeNull();
  old.reply(1, 66);
  for (const value of [45, 62, 78, 49]) {
    first.setParam('official_dist', value);
    first.setParam('official_dist', value); // shared-bank replay
  }
  expect(old.port.postMessage).toHaveBeenLastCalledWith({
    type: 'configure', revision: 5, parameters: { official_dist: 49 },
  });
  expect(first.getParameterSnapshot().official_dist).toBe(49);
  expect(first.requestedRevision).toBe(5);
  expect(first.getAppliedParameterSnapshot()).toMatchObject({ revision: 1, parameters: { official_dist: 66 } });
  old.reply(4, 78);
  old.reply(5, 49, 'eq');
  expect(first.getAppliedParameterSnapshot()?.revision).toBe(1);
  old.reply(5, 49);
  old.reply(3, 62);
  expect(first.getAppliedParameterSnapshot()).toMatchObject({ revision: 5, parameters: { official_dist: 49 } });
  first.dispose();
  const eq = await load('EQ');
  old.reply(5, 49);
  expect(eq.getAppliedParameterSnapshot()).toBeNull();
  eq.dispose();
  const next = await load('DIST');
  old.reply(1, 90);
  expect(next.getAppliedParameterSnapshot()).toBeNull();
  MockWorklet.current.reply(1, 66);
  expect(next.getAppliedParameterSnapshot()?.parameters.official_dist).toBe(66);
  expect(first.getAppliedParameterSnapshot()).toBeNull();
  next.dispose();
});
