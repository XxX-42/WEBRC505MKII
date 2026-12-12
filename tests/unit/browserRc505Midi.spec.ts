import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserRc505Midi } from '../../src/audio/BrowserRc505Midi';
import type { MidiSyncConfig } from '../../src/audio/MidiSync';
import { Transport } from '../../src/core/Transport';

const routing: MidiSyncConfig = { inputId: 'in', outputId: 'out', receive: true, send: false, startMode: 'all' };
const clients: BrowserRc505Midi[] = [];
const transport = Transport.getInstance();
const initialTempo = transport.bpm;
let now = 1000;

function input(id: string) {
  const target = new EventTarget();
  return Object.assign(target, {
    id, name: id, state: 'connected',
    emit(status: number) {
      const event = new Event('midimessage');
      Object.defineProperties(event, { data: { value: [status] }, timeStamp: { value: now } });
      target.dispatchEvent(event);
    },
  });
}

function output(id: string) {
  return { id, name: id, state: 'connected', open: vi.fn(async () => {}), close: vi.fn(async () => {}),
    send: vi.fn((_bytes: number[], _at: number) => {}), clear: vi.fn() };
}

function setup() {
  const source = input('in');
  const other = input('spare');
  const destination = output('out');
  const alternate = output('alternate');
  const access = Object.assign(new EventTarget(), {
    inputs: new Map([[source.id, source], [other.id, other]]),
    outputs: new Map([[destination.id, destination], [alternate.id, alternate]]),
  });
  const requestMIDIAccess = vi.fn(async () => access);
  const locks = new Set<string>();
  const request = async (key: string, _: unknown, callback: (lock: object | null) => Promise<void>) => {
    if (locks.has(key)) return callback(null);
    locks.add(key);
    try { await callback({}); } finally { locks.delete(key); }
  };
  vi.stubGlobal('navigator', { requestMIDIAccess, locks: { request } });
  const context = {
    sampleRate: 48000, state: 'running',
    get currentTime() { return now / 1000; },
    getOutputTimestamp: () => ({ contextTime: (now - 5) / 1000, performanceTime: now }),
  };
  const engine = {
    context: context as AudioContext,
    rhythmEngine: {
      isRunning: false,
      start: vi.fn(() => { engine.rhythmEngine.isRunning = true; }),
      stop: vi.fn(() => { engine.rhythmEngine.isRunning = false; }),
    },
    getRc505MidiClock: () => ({
      bpm: transport.bpm, beat: now * transport.bpm / 60000, frame: now * 48,
      running: engine.rhythmEngine.isRunning,
    }),
    setRc505ExternalClock: vi.fn(), playAllTracks: vi.fn(), stopAllTracks: vi.fn(),
  };
  const create = () => {
    const client = new BrowserRc505Midi(engine);
    clients.push(client);
    return client;
  };
  function pulses(bpm: number, count: number) {
    for (let n = 0; n < count; n++) {
      now += 60000 / (24 * bpm);
      source.emit(0xf8);
    }
  }
  function pump(ms: number) {
    now += ms;
    vi.advanceTimersByTime(5);
  }
  return { source, other, destination, alternate, engine, access, requestMIDIAccess, create, context, pulses, pump };
}

beforeEach(() => {
  now = 1000;
  transport.bpm = 120;
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  for (const client of clients.splice(0)) client.dispose();
  transport.bpm = initialTempo;
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('engine-owned Browser MIDI sync with virtual ports', () => {
  it('preserves the sounding click and moves the next attack in the deployed C++ WASM rhythm worklet', () => {
    type Rhythm = { command(message: object): void; process(inputs: unknown[], outputs: Float32Array[][]): boolean };
    const messages: Array<{ epoch: number; bpm: number; nextMeasureFrame: number }> = [];
    let worklet: Rhythm;
    const phaseEpochBuffer = new SharedArrayBuffer(24);
    Atomics.store(new Int32Array(phaseEpochBuffer), 4, 1);
    const globals = {
      sampleRate: 48000, currentFrame: 96000, WebAssembly,
      AudioWorkletProcessor: class { port = { postMessage: (value: typeof messages[number]) => messages.push(value) }; },
      registerProcessor(_name: string, Processor: new (args: object) => Rhythm) {
        const module = new WebAssembly.Module(readFileSync('public/worklets/rc505-browser-dsp.wasm'));
        worklet = new Processor({ processorOptions: { module, phaseEpochBuffer } });
      },
    };
    const loader = readFileSync('public/worklets/rc505-wasm-instance.js', 'utf8').replace('export function', 'function');
    const script = readFileSync('public/worklets/rc505-cpp-wasm-rhythm.js', 'utf8').replace(/^import .*$/m, '');
    runInNewContext(loader + '\n' + script, globals);
    function render(frames: number) {
      const samples = new Float32Array(frames);
      expect(worklet.process([], [[samples]])).toBe(true);
      globals.currentFrame += frames;
      return samples;
    }
    worklet!.command({ type: 'start', requestId: 1, startLeadFrames: 128, bpm: 120, patternIndex: 210,
      kitIndex: 1, variation: 0, section: 0, swingPercent: 50, quantizeGrid: 0 });
    expect(render(1128).some(sample => sample !== 0)).toBe(true);
    worklet!.command({ type: 'tempo', requestId: 1, bpm: 60 });
    const after = render(46000);
    expect(after[0]).not.toBe(0);
    expect(after.subarray(15000).every(sample => sample === 0)).toBe(true);
    expect(globals.currentFrame).toBe(143128);
    expect(render(128).some(sample => sample !== 0)).toBe(true);
    expect(messages).toHaveLength(2);
    expect(messages[1]).toMatchObject({ epoch: messages[0]!.epoch, bpm: 60, nextMeasureFrame: 287128 });
    worklet!.command({ type: 'dispose' });
  });
  it('requests access on demand, never retries a denied permission during UI polling', async () => {
    const { create, requestMIDIAccess } = setup();
    const client = create();
    expect(requestMIDIAccess).not.toHaveBeenCalled();
    requestMIDIAccess.mockRejectedValueOnce(new Error('permission denied'));
    expect((await client.read()).error).toBe('permission denied');
    await client.read();
    expect(requestMIDIAccess).toHaveBeenCalledOnce();
    await client.requestAccess();
    expect((await client.read()).inputs).toHaveLength(2);
    expect(requestMIDIAccess).toHaveBeenCalledTimes(2);
  });

  it('follows only selected F8 without inventing a downbeat, and treats FA/FC separately', async () => {
    const { create, other, source, pulses, engine, destination } = setup();
    const client = create();
    await client.configure({ ...routing, startMode: 'off' });
    other.emit(0xfa);
    source.emit(0xfa);
    pulses(100, 12);
    expect(transport.bpm).toBeCloseTo(100, 0);
    expect(engine.setRc505ExternalClock).toHaveBeenCalledWith(true, undefined);
    expect(engine.rhythmEngine.start).not.toHaveBeenCalled();
    expect(await client.read()).toMatchObject({ clock: 'locked', pulsesIn: 12, startsIn: 1, transmitting: false });
    await client.configure({ ...routing, startMode: 'rhythm' });
    source.emit(0xfa);
    expect(engine.rhythmEngine.start).toHaveBeenCalledOnce();
    expect(engine.playAllTracks).not.toHaveBeenCalled();
    expect(engine.setRc505ExternalClock).toHaveBeenLastCalledWith(true, Math.round((now - 5) * 48));
    source.emit(0xfc);
    expect(engine.rhythmEngine.stop).toHaveBeenCalledOnce();
    expect(engine.stopAllTracks).not.toHaveBeenCalled();
    await client.configure(routing);
    source.emit(0xfa);
    source.emit(0xfa);
    pulses(100, 8);
    source.emit(0xfc);
    source.emit(0xfc);
    pulses(100, 8);
    expect(engine.playAllTracks).toHaveBeenCalledOnce();
    expect(engine.stopAllTracks).toHaveBeenCalledOnce();
    expect(engine.stopAllTracks).toHaveBeenCalledWith(false, true);
    expect(engine.rhythmEngine.start).toHaveBeenCalledTimes(2);
    expect(destination.send).not.toHaveBeenCalled();
  });

  it('holds through missing ticks and hot unplug, then slews back without restarting playback', async () => {
    const { create, source, access, pulses, engine } = setup();
    const client = create();
    await client.configure(routing);
    source.emit(0xfa);
    pulses(120, 12);
    now += 60000 / (120 * 24);
    pulses(120, 2);
    expect((await client.read()).clock).toBe('locked');
    now += 505;
    vi.advanceTimersByTime(50);
    expect(await client.read()).toMatchObject({ clock: 'hold', receiving: true });
    expect(transport.bpm).toBe(120);
    source.state = 'disconnected';
    access.dispatchEvent(new Event('statechange'));
    expect(await client.read()).toMatchObject({ clock: 'hold', receiving: false });
    source.state = 'connected';
    access.dispatchEvent(new Event('statechange'));
    pulses(95, 7);
    expect((await client.read()).clock).toBe('relocking');
    expect(transport.bpm).toBeGreaterThanOrEqual(117.6);
    pulses(95, 96);
    expect((await client.read()).clock).toBe('locked');
    expect(Math.abs(transport.bpm - 95)).toBeLessThan(1);
    expect(engine.rhythmEngine.start).toHaveBeenCalledOnce();
    expect(engine.stopAllTracks).not.toHaveBeenCalled();
    expect(engine.setRc505ExternalClock.mock.calls.every(([active]) => active)).toBe(true);
    client.disconnect();
    expect(engine.setRc505ExternalClock).toHaveBeenLastCalledWith(false);
    source.emit(0xfc);
    expect(engine.stopAllTracks).not.toHaveBeenCalled();
  });

  it('schedules 24 PPQN on output timestamps, skips late pulses and clears old ports', async () => {
    const { create, source, engine, destination, alternate, pump, context } = setup();
    const client = create();
    const tx = { ...routing, send: true, receive: false };
    await client.configure(tx);
    source.emit(0xfa);
    expect(engine.playAllTracks).not.toHaveBeenCalled();
    expect(destination.send.mock.calls[0]?.[1]).toBeCloseTo(1005);
    for (let i = 0; i < 100; i++) pump(5);
    const times = destination.send.mock.calls.map(([, at]) => at);
    expect(times).toHaveLength(25);
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeCloseTo(500 / 24);
    destination.send.mockClear();
    pump(3000);
    expect(destination.send.mock.calls.length).toBeLessThanOrEqual(1);
    expect(destination.send.mock.calls.every(([, at]) => at >= now && at <= now + 15)).toBe(true);
    engine.rhythmEngine.isRunning = true;
    pump(5);
    engine.rhythmEngine.isRunning = false;
    pump(5);
    expect(await client.read()).toMatchObject({ startsOut: 1, stopsOut: 1 });
    await client.configure({ ...tx, outputId: 'alternate' });
    expect(destination.clear).toHaveBeenCalled();
    destination.send.mockClear();
    for (let i = 0; i < 10; i++) pump(5);
    expect(destination.send).not.toHaveBeenCalled();
    expect(alternate.send).toHaveBeenCalled();
    context.state = 'suspended';
    pump(5);
    expect(alternate.clear).toHaveBeenCalled();
    await client.configure({ ...tx, send: false });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('prevents concurrent transmission and same-device clock loops without disabling RX', async () => {
    const { create, destination, source, pulses } = setup();
    const client = create();
    const tx = { ...routing, send: true };
    await client.configure(tx);
    pulses(120, 8);
    expect(await client.read()).toMatchObject({ transmitting: true, receiving: true, pulsesIn: 8 });
    expect(await create().configure(tx)).toMatchObject({ transmitting: false, error: expect.stringContaining('another tab') });
    destination.name = source.name;
    expect(await client.configure(tx)).toMatchObject({ transmitting: false, receiving: true, error: expect.stringContaining('feedback') });
    expect(await client.configure({ ...tx, outputId: '' })).toMatchObject({ transmitting: false, receiving: true });
  });
});
