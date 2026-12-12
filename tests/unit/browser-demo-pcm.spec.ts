import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserAudioEngine } from '../../src/audio/BrowserAudioEngine';
import { BrowserWasmRack, type BrowserWasmCommand } from '../../src/audio/wasm/BrowserWasmRack';
import { Transport } from '../../src/core/Transport';
import { createMockAudioContext } from '../helpers/audioTestUtils';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function preview() {
  vi.stubGlobal('AudioWorkletNode', class {
    port = { postMessage() {} };
    connect() {}
    disconnect() {}
  });
  const context = createMockAudioContext();
  const engine = new BrowserAudioEngine({
    context, loadDevicePreferences: false, deferTransportBpmChangeSubscription: true,
    trackTransport: Transport.createIsolated(), historyBudgetBytes: 0,
  });
  const loops = Array.from({ length: 5 }, (_, i) => {
    const loop = context.createBuffer(i === 0 ? 1 : 2, 4097, context.sampleRate);
    loop.getChannelData(0)[4096] = (i + 1) / 8;
    if (i) loop.getChannelData(1)[4096] = -(i + 1) / 8;
    return loop;
  });
  Object.assign(engine, { workletNode: context.createGain(), installWasmMixers: async () => undefined });
  return { context, engine, loops };
}

describe('Browser preview loop initialization', () => {
  it('stages all five PCM buffers before connecting the WASM playback rack', async () => {
    const { context, engine, loops } = preview();
    Object.assign(engine, { wantsWasmTransport: true });
    const node = context.createGain();
    const connect = vi.spyOn(node, 'connect');
    const finalSamples: number[][] = [];
    const command = vi.fn(async (message: BrowserWasmCommand) => {
      if (message.type === 'importSlice') {
        if (message.firstFrame === 4096) finalSamples.push([...new Float32Array(message.scratch, 0, 2)]);
        return { pcm: message.scratch };
      }
      if (message.type === 'finishImport') {
        expect(connect).not.toHaveBeenCalled();
        return { tracks: loops.map(buffer => ({ state: 2, frames: buffer.length })) };
      }
      if (message.type === 'rc505Settings') return { rc505Settings: message.values };
      throw new Error(message.type);
    });
    const rack = { node, command, importProjectPcm: BrowserWasmRack.prototype.importProjectPcm,
      onState: vi.fn(), dispose: vi.fn() } as unknown as BrowserWasmRack;
    const create = vi.spyOn(BrowserWasmRack, 'create').mockResolvedValue(rack);
    await engine.init(() => loops);
    expect(create).toHaveBeenCalledWith(context, 1, true, true, expect.any(SharedArrayBuffer));
    expect(finalSamples).toEqual([[.125, .125], [.25, -.25], [.375, -.375], [.5, -.5], [.625, -.625]]);
    expect(connect).toHaveBeenCalledTimes(5);
    await expect(engine.init(() => loops)).rejects.toThrow('new Browser runtime');
  });

  it('rejects a partial import and disposes the staged rack without attaching a playback tap', async () => {
    const { context, engine, loops } = preview();
    Object.assign(engine, { wantsWasmTransport: true });
    const node = context.createGain();
    const connect = vi.spyOn(node, 'connect');
    const dispose = vi.fn();
    vi.spyOn(BrowserWasmRack, 'create').mockResolvedValue({
      node, dispose, importProjectPcm: async () => [{ state: 2, frames: loops[0]!.length }],
    } as unknown as BrowserWasmRack);
    await expect(engine.init(() => loops)).rejects.toThrow('did not confirm all initial phrases');
    expect(dispose).toHaveBeenCalledOnce();
    expect(connect).not.toHaveBeenCalled();
  });

  it('keeps the JavaScript preview on the private AudioBuffer path', async () => {
    const { engine, loops } = preview();
    Object.assign(engine, { wantsWasmTransport: false });
    const create = vi.spyOn(BrowserWasmRack, 'create');
    await engine.init(() => loops);
    expect(create).not.toHaveBeenCalled();
    expect(engine.tracks.map(track => track.committedLoopDurationSeconds)).toEqual(loops.map(loop => loop.duration));
  });
});
