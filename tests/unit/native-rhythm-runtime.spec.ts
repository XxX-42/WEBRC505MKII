import { describe, expect, it, vi } from 'vitest';
import { NativeAudioEngine } from '../../src/audio/NativeAudioEngine';
import { AudioEngine } from '../../src/audio/AudioEngine';
import { NativeRhythmEngine } from '../../src/audio/NativeRhythmEngine';
import type { NativeBridgeClient, NativeLoopTransportConfig, NativeRhythmConfig, NativeStatus } from '../../src/audio/NativeBridgeClient';
import { Transport } from '../../src/core/Transport';
import { nativeRhythmStatus } from '../helpers/nativeRhythmStatus';

function createRuntime(initial = nativeRhythmStatus()) {
  let status: NativeStatus | null = initial;
  let connected = true;
  const setRhythm = vi.fn(async (config: NativeRhythmConfig) => ({ ...status!, nativeRhythm: { ...status!.nativeRhythm!, ...config } }));
  const applyStatus = vi.fn((next: NativeStatus) => { status = next; });
  const reportError = vi.fn();
  const notify = vi.fn();
  const rhythm = new NativeRhythmEngine({
    bridge: () => ({ setRhythm }) as unknown as NativeBridgeClient,
    status: () => status, bridgeAvailable: () => connected,
    applyStatus, reportError, notify,
  });
  return { rhythm, setRhythm, reportError, notify, applyStatus, setStatus: (next: NativeStatus | null) => { status = next; }, disconnect: () => { connected = false; } };
}

describe('Native rhythm runtime adapter', () => {
  it('reads BEAT from host meter metadata without using stale or invalid values', () => {
    const status = nativeRhythmStatus();
    const rhythm = status.nativeRhythm!;
    rhythm.meterNumerator = 7;
    rhythm.meterDenominator = 8;
    const runtime = createRuntime(status);
    expect(runtime.rhythm.meterLabel).toBe('7/8');
    rhythm.meterDenominator = 0;
    expect(runtime.rhythm.meterLabel).toBeNull();
    rhythm.meterDenominator = 8;
    runtime.setStatus({ ...status, bridgeHealthy: false });
    expect(runtime.rhythm.meterLabel).toBeNull();
    runtime.setStatus({ ...status, nativeRhythm: undefined });
    expect(runtime.rhythm.meterLabel).toBeNull();
    runtime.setStatus(status);
    runtime.disconnect();
    expect(runtime.rhythm.meterLabel).toBeNull();
    expect(runtime.setRhythm).not.toHaveBeenCalled();
  });

  it('does not apply a stale BPM response from a host that restarted during the request', async () => {
    const runtime = createRuntime(nativeRhythmStatus());
    runtime.setStatus({ ...nativeRhythmStatus(), hostIncarnationId: 'a'.repeat(32) } as NativeStatus);
    runtime.setRhythm.mockImplementationOnce(async (config) => ({
      ...nativeRhythmStatus(), hostIncarnationId: 'c'.repeat(32),
      nativeRhythm: { ...nativeRhythmStatus().nativeRhythm!, ...config },
    } as NativeStatus));
    await expect(runtime.rhythm.setBpm(110, 'a'.repeat(32))).resolves.toBe(false);
    expect(runtime.applyStatus).not.toHaveBeenCalled();
  });

  it('routes all Browser-compatible selections and preserves legacy pattern indices', async () => {
    const { rhythm, setRhythm } = createRuntime();
    for (const [legacy, patternIndex] of [['ROCK', 106], ['TECHNO', 198], ['METRONOME', 210]] as const) {
      await expect(rhythm.setPattern(legacy)).resolves.toBe(true);
      expect(setRhythm.mock.calls.at(-1)?.[0]).toMatchObject({ patternIndex });
      expect(rhythm.patternMetadata.globalIndex).toBe(patternIndex);
    }
    await rhythm.setSettings({ patternIndex: 240, kitIndex: 16, variation: 'D', section: 'fill', swingPercent: 75, quantizeGrid: '1/4' });
    await rhythm.setVolume(0);
    await rhythm.setBpm(143);
    expect(rhythm.settings).toEqual({ enabled: false, bpm: 143, patternIndex: 240, kitIndex: 16, variation: 'D', section: 'fill', swingPercent: 75, quantizeGrid: '1/4', volume: 0 });
    await rhythm.setKit('STUDIO');
    await rhythm.setVariation('B');
    await rhythm.setSection('intro');
    await rhythm.setSwingPercent(67);
    await rhythm.setQuantizeGrid('1/8');
    expect(rhythm.settings).toMatchObject({ kitIndex: 1, variation: 'B', section: 'intro', swingPercent: 67, quantizeGrid: '1/8' });
    await rhythm.start();
    expect(rhythm.isRunning).toBe(true);
    expect(setRhythm.mock.calls.at(-1)?.[0]).toMatchObject({ enabled: true, bpm: Transport.getInstance().bpm });
    await rhythm.stop();
    expect(rhythm.isRunning).toBe(false);
  });

  it('fails closed for missing, unavailable, unhealthy, disconnected and old/incomplete statuses', async () => {
    const runtime = createRuntime();
    const unavailable = nativeRhythmStatus();
    unavailable.nativeRhythm!.available = false;
    unavailable.nativeRhythm!.statusNote = 'Native rhythm DSP was not built.';
    runtime.setStatus(unavailable);
    expect(runtime.rhythm.available).toBe(false);
    await expect(runtime.rhythm.start()).resolves.toBe(false);
    expect(runtime.rhythm.error).toContain('DSP was not built');
    runtime.setStatus({ ...nativeRhythmStatus(), nativeRhythm: undefined });
    expect(runtime.rhythm.available).toBe(false);
    const incomplete = nativeRhythmStatus();
    delete (incomplete.nativeRhythm as Partial<NativeRhythmConfig>).swingPercent;
    runtime.setStatus(incomplete);
    expect(runtime.rhythm.available).toBe(false);
    expect(runtime.rhythm.unavailableReason).toContain('does not report');
    runtime.setStatus({ ...nativeRhythmStatus(), bridgeHealthy: false });
    expect(runtime.rhythm.available).toBe(false);
    runtime.setStatus(nativeRhythmStatus({ enabled: true }));
    expect(runtime.rhythm.isRunning).toBe(true);
    runtime.disconnect();
    expect(runtime.rhythm.available).toBe(false);
    expect(runtime.rhythm.isRunning).toBe(false);
    expect(runtime.setRhythm).not.toHaveBeenCalled();
  });

  it('keeps confirmed status readable for a pending tempo receipt but requires the receipt schema to edit', () => {
    const runtime = createRuntime(nativeRhythmStatus({ enabled: true, patternIndex: 198 }));
    const pending = nativeRhythmStatus({ enabled: true, patternIndex: 198 });
    pending.nativeRhythm!.tempoRequestedRevision = 4;
    pending.nativeRhythm!.tempoAppliedRevision = 3;
    pending.nativeRhythm!.tempoRequestIntentId = 'd'.repeat(32);
    runtime.setStatus(pending);
    expect(runtime.rhythm.available).toBe(true);
    expect(runtime.rhythm.settings).toMatchObject({ enabled: true, patternIndex: 198 });
    expect(runtime.rhythm.isRunning).toBe(true);

    const olderHost = nativeRhythmStatus({ enabled: true, patternIndex: 198 });
    delete olderHost.hostIncarnationId;
    delete olderHost.nativeRhythm!.tempoRequestReceiptVersion;
    delete olderHost.nativeRhythm!.tempoRequestIntentId;
    delete olderHost.nativeRhythm!.configRequestIntentId;
    delete olderHost.nativeRhythm!.configRequestedRevision;
    delete olderHost.nativeRhythm!.tempoRequestedRevision;
    delete olderHost.nativeRhythm!.tempoAppliedRevision;
    delete olderHost.nativeRhythm!.tempoAppliedValid;
    runtime.setStatus(olderHost);
    expect(runtime.rhythm.available).toBe(false);
    expect(runtime.rhythm.settings).toMatchObject({ enabled: true, patternIndex: 198 });
    expect(runtime.rhythm.isRunning).toBe(true);
    expect(runtime.rhythm.unavailableReason).toContain('revisioned rhythm configuration receipts');
  });

  it.each(['tempoRequestReceiptVersion', 'tempoRequestIntentId', 'configRequestIntentId',
    'configRequestedRevision', 'tempoRequestedRevision', 'tempoAppliedRevision', 'tempoAppliedValid'] as const)(
    'fails closed when the host omits receipt field %s', (field) => {
      const status = nativeRhythmStatus();
      delete (status.nativeRhythm as unknown as Record<string, unknown>)[field];
      const runtime = createRuntime(status);
      expect(runtime.rhythm.available).toBe(false);
      expect(runtime.rhythm.unavailableReason).toContain('revisioned rhythm configuration receipts');
    });

  it('does not optimistically claim playback and serializes rapid edits against their preceding ACK', async () => {
    const runtime = createRuntime();
    let acknowledge!: (status: NativeStatus) => void;
    runtime.setRhythm.mockImplementationOnce(() => new Promise((resolve) => { acknowledge = resolve; }));
    const start = runtime.rhythm.start();
    const select = runtime.rhythm.setCatalogPattern(240);
    const volume = runtime.rhythm.setVolume(100);
    await Promise.resolve();
    expect(runtime.rhythm.isRunning).toBe(false);
    expect(runtime.setRhythm).toHaveBeenCalledTimes(1);
    acknowledge(nativeRhythmStatus({ enabled: true }));
    await expect(start).resolves.toBe(true);
    await expect(select).resolves.toBe(true);
    await expect(volume).resolves.toBe(true);
    expect(runtime.setRhythm.mock.calls[2]?.[0]).toMatchObject({ enabled: true, patternIndex: 240, volume: 100 });
    expect(runtime.rhythm.isRunning).toBe(true);
  });

  it('surfaces rejected/unsupported settings and errors without poisoning later commands', async () => {
    const runtime = createRuntime();
    runtime.setRhythm.mockRejectedValueOnce(new Error('Native host rejected live rhythm changes'));
    await expect(runtime.rhythm.start()).resolves.toBe(false);
    expect(runtime.rhythm.isRunning).toBe(false);
    expect(runtime.rhythm.error).toContain('rejected live');
    expect(runtime.reportError).toHaveBeenCalledOnce();
    await expect(runtime.rhythm.setVolume(101)).resolves.toBe(false);
    expect(runtime.setRhythm).toHaveBeenCalledOnce();
    await expect(runtime.rhythm.setVolume(77)).resolves.toBe(true);
    expect(runtime.rhythm.error).toBe('');
    runtime.setRhythm.mockResolvedValueOnce(nativeRhythmStatus({ volume: 12 }));
    await expect(runtime.rhythm.setVolume(20)).resolves.toBe(false);
    expect(runtime.rhythm.volume).toBe(12);
    expect(runtime.rhythm.error).toContain('not acknowledged');
  });

  it('wires capabilities and live shared BPM changes to the same Native client without ACK echoes', async () => {
    const engine = NativeAudioEngine.getInstance();
    const internals = engine as unknown as { bridge: NativeBridgeClient; applyStatus(status: NativeStatus): void;
      bindTempoHostFromConnection(status: NativeStatus): void; bridgeAvailable: boolean; latestStatus: NativeStatus | null; localTempoIntent: unknown };
    const host = 'a'.repeat(32);
    let revision = 0;
    const modern = (config: Partial<NativeRhythmConfig>, value: number) => {
      const base = nativeRhythmStatus(config);
      return { ...base, hostIncarnationId: host, nativeRhythm: { ...base.nativeRhythm!, tempoRequestReceiptVersion: 1,
        tempoRequestIntentId: value ? 'b'.repeat(32) : '0'.repeat(32), tempoRequestedRevision: value,
        tempoAppliedRevision: value, tempoAppliedValid: true } };
    };
    const setRhythm = vi.fn(async (config: NativeRhythmConfig) => modern(config, ++revision));
    internals.bridge = { setRhythm, hasUnresolvedNativeAutoRecOperation: vi.fn(() => false), getPendingNativeTransportBatch: vi.fn(() => null),
      getPendingRhythmTempoIdentity: vi.fn(() => null) } as unknown as NativeBridgeClient;
    const initial = modern({ bpm: 91 }, 0);
    internals.bindTempoHostFromConnection(initial);
    internals.applyStatus(initial);
    expect(engine.supportsRhythm()).toBe(true);
    const facade = AudioEngine.getInstance();
    facade.setMode('native');
    expect(facade.getCapabilities()).toMatchObject({ supportsRhythm: true, rhythmReason: '' });
    expect(Transport.getInstance().bpm).toBe(91);
    expect(setRhythm).not.toHaveBeenCalled();
    Transport.getInstance().setBpm(137);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(setRhythm).toHaveBeenCalledOnce();
    expect(setRhythm.mock.calls.some(([config]) => config.bpm === 137)).toBe(true);
    setRhythm.mockRejectedValueOnce(new Error('Native rhythm BPM change rejected'));
    Transport.getInstance().setBpm(149);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(Transport.getInstance().bpm).toBe(149);
    expect(engine.rhythmEngine.error).toContain('BPM change rejected');
    expect(setRhythm).toHaveBeenCalledTimes(2);
    internals.bridgeAvailable = false;
    expect(engine.supportsRhythm()).toBe(false);
    expect(facade.getCapabilities()).toMatchObject({ supportsRhythm: false, rhythmReason: expect.stringContaining('Connect the Native bridge') });
    internals.latestStatus = null;
    Transport.getInstance().setBpm(120);
    internals.localTempoIntent = null;
  });

  it('routes per-track Native loop transport through AudioEngine and refreshes status from the host ACK', async () => {
    const status: NativeStatus = {
      ...nativeRhythmStatus(),
      nativeTracks: [{ trackId: 3, state: 'Stopped', loopProgress: 1, loopTransportStatus: 'waitingForPlayback' }],
    };
    const setLoopTransportFx = vi.fn(async (_trackId: number, _config: NativeLoopTransportConfig) => status);
    const engine = NativeAudioEngine.getInstance();
    const internals = engine as unknown as { bridge: NativeBridgeClient; bridgeAvailable: boolean; latestStatus: NativeStatus | null };
    internals.bridge = { setLoopTransportFx, hasUnresolvedNativeAutoRecOperation: vi.fn(() => false), getPendingNativeTransportBatch: vi.fn(() => null) } as unknown as NativeBridgeClient;
    internals.bridgeAvailable = true;
    const facade = AudioEngine.getInstance();
    facade.setMode('native');
    const config: NativeLoopTransportConfig = {
      mode: 'beatShift', beatOffsetBeats: 0.5, bpm: 120, crossfadeMs: 5,
      vinylSpeedPercent: 0, motorReturnSeconds: 1, brakePercent: 0, vinylMixPercent: 100,
    };

    await expect(facade.setNativeLoopTransport(3, config)).resolves.toBe(status);

    expect(setLoopTransportFx).toHaveBeenCalledWith(3, config);
    expect(facade.getNativeLoopTransportStatus(3)).toBe('waitingForPlayback');
    expect(facade.getNativeLoopTransportStatus(6)).toBeNull();
    setLoopTransportFx.mockRejectedValueOnce(new Error('Native loop-transport update was rejected'));
    await expect(facade.setNativeLoopTransport(3, config)).rejects.toThrow('Native loop-transport update was rejected');
  });
});
