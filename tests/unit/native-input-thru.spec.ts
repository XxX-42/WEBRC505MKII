import { afterEach, describe, expect, it, vi } from 'vitest';
import { NativeAudioEngine } from '../../src/audio/NativeAudioEngine';
import { NativeBridgeHttpError, type NativeBridgeClient, type NativeConfig, type NativeStatus } from '../../src/audio/NativeBridgeClient';

const route = {
  backend: 'ASIO', outputBackend: 'ASIO', inputDeviceId: 'in', outputDeviceId: 'out',
  inputChannel: 3, inputChannelCount: 2, outputChannel: 7, outputChannelCount: 2,
  sampleRate: 48000, bufferFrames: 48, nativeLooperStorageBudgetBytes: 768 * 1024 * 1024,
} as const;
const key = 'nativeInputThru.v1';
function setup() {
  const engine = new (NativeAudioEngine as unknown as { new(): NativeAudioEngine })();
  const internal = engine as unknown as {
    bridge: NativeBridgeClient; currentConfig(): NativeConfig; latestStatus: NativeStatus | null;
    applyStatus(status: NativeStatus, syncBpm: boolean): void;
  };
  const status = { ...route, engineRunning: true, monitoringEnabled: false, ok: true, state: 'Empty',
    nativeTracks: [], lastError: '' } as unknown as NativeStatus;
  return { engine, internal, status };
}
afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

describe('Native INPUT THRU', () => {
  it('defaults on even when a cold host and a legacy saved route both report false', () => {
    localStorage.setItem('nativeAudioRoute.v1', JSON.stringify({ ...route, monitoringEnabled: false }));
    const { internal, status } = setup();
    internal.latestStatus = { ...status, engineRunning: false, inputDeviceId: '' };
    expect(internal.currentConfig().monitoringEnabled).toBe(true);
    internal.latestStatus = { ...status, engineRunning: false };
    expect(internal.currentConfig().monitoringEnabled).toBe(true);
  });

  it('uses the new default when moving from a muted old device, retaining a same-route live mute', async () => {
    const { engine, internal, status } = setup();
    internal.applyStatus(status, false);
    const read = vi.spyOn(internal.bridge, 'getStatus').mockResolvedValue(status);
    const apply = vi.spyOn(internal.bridge, 'applyConfig').mockImplementation(async config => ({ ...status, ...config }));
    await engine.configureDeviceStream(route);
    expect(apply).toHaveBeenLastCalledWith({ ...route, monitoringEnabled: false });
    read.mockResolvedValue({ ...status, backend: 'WASAPI', inputDeviceId: 'previous' });
    await engine.configureDeviceStream(route);
    expect(apply).toHaveBeenLastCalledWith({ ...route, monitoringEnabled: true });
    expect(engine.monitoringEnabled).toBe(true);
  });

  it('persists only explicitly confirmed changes across launches', async () => {
    const { engine, internal, status } = setup();
    vi.spyOn(internal.bridge, 'setMonitoring').mockImplementation(async enabled => ({ ...status, monitoringEnabled: enabled }));
    await engine.setMonitoring(false);
    expect(setup().internal.currentConfig().monitoringEnabled).toBe(false);
    await engine.setMonitoring(true);
    expect(setup().internal.currentConfig().monitoringEnabled).toBe(true);
  });

  it.each([200, 409])('keeps the last confirmed switch and engine on a rejected write (%i)', async code => {
    const { engine, internal, status } = setup();
    internal.applyStatus({ ...status, monitoringEnabled: true }, false);
    vi.spyOn(internal.bridge, 'setMonitoring').mockRejectedValue(new NativeBridgeHttpError('busy', code));
    await expect(engine.setMonitoring(false)).rejects.toThrow('busy');
    expect(engine.monitoringEnabled).toBe(true);
    expect(engine.isNativeReady()).toBe(true);
    expect(localStorage.getItem(key)).toBeNull();
  });
});
