import { afterEach, describe, expect, it, vi } from 'vitest';
import { NativeAudioEngine } from '../../src/audio/NativeAudioEngine';
import { NativeBridgeClient, NativeBridgeHttpError, NativeBridgeRequestTimeoutError, NativeRhythmScheduleTerminalError, type NativeDeviceCatalog, type NativeStatus } from '../../src/audio/NativeBridgeClient';
import { nativeRhythmStatus } from '../helpers/nativeRhythmStatus';
import { renderedCatalogWrite } from '../helpers/nativeCatalogReadback';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function ack(state: string, applied: number, commit: number) {
  return { ok: true, hostIncarnationId: 'a'.repeat(32),
    nativeRecordPlay: { acceptedStopRequestRevision: 9, stopRequested: [0, 9], stopApplied: [0, applied],
      stopCommittedRevision: [0, commit] },
    nativeTracks: [{ trackId: 2, state, contentRevision: 4, loopLengthSamples: state === 'Empty' ? 0 : 48000 }] };
}

describe('Native STOP callback contract', () => {
  it.each(['Stopped', 'Empty'])('accepts applied STOP without a recording commit for %s', async state => {
    const post = vi.fn().mockResolvedValueOnce(Response.json(ack('Playing', 8, 0)))
      .mockResolvedValueOnce(Response.json(ack(state, 9, 0)));
    vi.stubGlobal('fetch', post);
    const result = await new NativeBridgeClient().stopTrack(2, undefined, true);
    expect(result.nativeStopTrackAcknowledgement).toEqual({ trackId: 2, requestedRevision: 9, appliedRevision: 9, committedRevision: 0 });
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0][0]).toContain('transport/stop?trackId=2');
  });

  it('still requires a matching commit for recording with no tempo token', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(ack('Stopped', 9, 0)))
      .mockResolvedValueOnce(Response.json(ack('Stopped', 9, 9))));
    const status = await new NativeBridgeClient().stopTrack(2, undefined, true, true);
    expect(status.nativeStopTrackAcknowledgement?.committedRevision).toBe(9);
  });

  it('never accepts another host with the same STOP revision', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(ack('Playing', 8, 0)))
      .mockResolvedValueOnce(Response.json({ ...ack('Stopped', 9, 0), hostIncarnationId: 'b'.repeat(32) })));
    await expect(new NativeBridgeClient().stopTrack(2, undefined, true)).rejects.toThrow(/host changed/);
  });
});

function running() {
  const engine = new (NativeAudioEngine as unknown as { new(): NativeAudioEngine })();
  const runtime = engine as unknown as { bridge: NativeBridgeClient; latestStatus: NativeStatus;
    applyStatus(s: NativeStatus, sync: boolean): void; refreshStatus(): Promise<void>;
    hydrateNativeCatalogFromStatus(s: NativeStatus): void; deviceCatalog: NativeDeviceCatalog;
    pollStatus(handle: number): Promise<void>; pollHandle: number | null; statusPollFailures: number;
    dispatchStatusRequest(request: () => Promise<NativeStatus>): Promise<NativeStatus> };
  const status = { ok: true, engineRunning: true, monitoringEnabled: true, state: 'Playing', lastError: '',
    nativeLooperMultiTrackImplemented: true, nativeLooperTrackCount: 5,
    nativeTracks: Array.from({ length: 5 }, (_, i) => ({ trackId: i + 1, state: 'Playing', loopProgress: 0.375, loopLengthSamples: 48000 })) } as unknown as NativeStatus;
  runtime.applyStatus(status, false);
  return { engine, runtime, status };
}

describe('command failures are not connection failures', () => {
  it('does not lock or refresh an empty panel on repeated ALL START presses', () => {
    const { engine, runtime, status } = running();
    const empty = { ...status, nativeTracks: status.nativeTracks!.map(track => ({
      ...track, state: 'Empty' as const, stateCode: 0, loopLengthSamples: 0, loopProgress: 0,
    })) };
    runtime.applyStatus(empty, false);
    const batch = vi.spyOn(runtime.bridge, 'scheduleNativeTransportBatch');
    const changed = vi.fn();
    const detach = engine.onStatusChange(changed);
    changed.mockClear();
    for (let press = 0; press < 20; press++) engine.playAllTracks();
    expect(batch).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    expect(engine.getUiStatus().ready).toBe(true);
    detach();
  });

  it.each(['setPitch','setLoopTransport','setLoopTransportFx','setOneShot','setReverse','setDubMode','setNativeBounceSettings','clearTrack'] as const)(
    '%s retains track telemetry and input thru on rejection', async method => {
      const { engine, runtime, status } = running();
      vi.spyOn(runtime.bridge, method).mockRejectedValue(new NativeBridgeHttpError('rejected', 409));
      const name = method === 'setDubMode' ? 'setNativeDubMode' : method;
      await expect((engine[name] as (id: number, value: boolean) => Promise<unknown>).call(engine, 2, true)).rejects.toThrow('rejected');
      expect(runtime.latestStatus).toBe(status);
      expect(engine.isNativeReady()).toBe(true);
      expect(engine.monitoringEnabled).toBe(true);
      expect(engine.tracks.map(t => t.state)).toEqual(Array(5).fill('PLAYING'));
    });
  it('adopts the known state of a cancelled schedule and keeps polling', async () => {
    const { runtime, status, engine } = running();
    const next = { ...status, monitoringEnabled: false };
    const error = new NativeRhythmScheduleTerminalError({ action: 'stop', revision: 1, trackId: 2 } as never, next, 'cancelled', 'cancelled');
    await expect(runtime.dispatchStatusRequest(async () => { throw error; })).rejects.toBe(error);
    expect(runtime.latestStatus).toBe(next);
    expect(engine.isNativeReady()).toBe(true);
    expect(engine.monitoringEnabled).toBe(false);
  });
  it('keeps the host after a STOP timeout but marks a failed status poll offline', async () => {
    const { runtime, status, engine } = running();
    await expect(runtime.dispatchStatusRequest(async () => { throw new Error('STOP timed out'); })).rejects.toThrow('STOP timed out');
    expect(runtime.latestStatus).toBe(status);
    vi.spyOn(runtime.bridge, 'getStatus').mockRejectedValue(new Error('unreachable'));
    await runtime.refreshStatus();
    expect(engine.isNativeReady()).toBe(false);
    expect(runtime.latestStatus).toBeNull();
  });
});

describe('Native live command failure isolation', () => {
  // No timer or network. Exercise the same poll gate as a running host.
  const handle = 0x7ffffffe;
  function activeHost() {
    const { engine, runtime, status } = running();
    runtime.pollHandle = handle;
    const read = vi.spyOn(runtime.bridge, 'getStatus').mockRejectedValue(new Error('missed status read'));
    function expectPlaying(snapshot: NativeStatus) {
      expect(runtime.latestStatus).toBe(snapshot);
      expect(runtime.pollHandle).toBe(handle);
      expect(engine.isNativeReady()).toBe(true);
      expect(engine.monitoringEnabled).toBe(true);
      expect(engine.tracks.map(track => track.state)).toEqual(Array(5).fill('PLAYING'));
      expect(Array.from(engine.trackPositions)).toEqual(Array(5).fill(0.375));
    }
    return { engine, runtime, status, read, expectPlaying };
  }

  it('shows an unreachable rhythm command without retiring five live tracks or their poll', async () => {
    const { engine, runtime, status, expectPlaying } = activeHost();
    const live = { ...nativeRhythmStatus(), ...status };
    runtime.applyStatus(live, false);
    const write = vi.spyOn(runtime.bridge, 'setRhythm').mockRejectedValue(new Error('Native bridge is unreachable at loopback'));
    await expect(engine.rhythmEngine.setVolume(42)).resolves.toBe(false);
    expect(write).toHaveBeenCalledOnce();
    expect(engine.rhythmEngine.error).toContain('unreachable');
    expect(engine.getUiStatus().lastError).toContain('unreachable');
    expectPlaying(live);
  });

  it('keeps an uncertain FX write pending across a missed read without replay or global reset', async () => {
    const { engine, runtime, status, read, expectPlaying } = activeHost();
    const live = { ...status, nativeFx: {
      catalogGraphAvailable: true, parameterSchemaVersion: 1, catalogParameterReplacement: true,
      liveSharedCatalogReplacement: true, implementedCatalogEffects: ['pitch_bend'],
      catalogEffectAvailability: [{ effectId: 'pitch_bend', input: true, track: true, parameters: [],
        legacyParameterAliases: [], officialParameters: [{ id: 'official_bend', minimum: 0, maximum: 100,
          defaultValue: 50, smoothingMs: 0, discrete: false, label: 'BEND' }] }],
      catalogSlots: (['A', 'B', 'C', 'D'] as const).map(slot => renderedCatalogWrite({
        path: 'track', slot, effectId: 'pitch_bend', bypassed: false, parameters: { official_bend: 50, range: 12 },
      })),
    } } as unknown as NativeStatus;
    runtime.applyStatus(live, false);
    runtime.hydrateNativeCatalogFromStatus(live);
    const write = vi.spyOn(runtime.bridge, 'setCatalogSlot').mockRejectedValue(
      new NativeBridgeRequestTimeoutError('/v1/native-fx/catalog-slot', 'POST', 100, null, new Error('no readback')));
    engine.setFxActive('track', 0, false);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(write).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledOnce();
    expect(runtime.statusPollFailures).toBe(1);
    expect(engine.getCatalogFxSlotStatus('track', 0)).toMatchObject({ pendingApply: true, outcomeUnknown: true });
    expectPlaying(live);
    read.mockResolvedValueOnce(live);
    await runtime.pollStatus(handle);
    expect(write).toHaveBeenCalledOnce();
    expectPlaying(live);
  });

  it('retains the running route when a buffer edit is rejected and its guarded read misses', async () => {
    const { engine, runtime, status, read, expectPlaying } = activeHost();
    runtime.deviceCatalog = { ok: true, backends: ['WASAPI'], inputsByBackend: {}, outputsByBackend: {},
      defaultInputIdByBackend: {}, defaultOutputIdByBackend: {}, bufferOptions: [128, 256] };
    const apply = vi.spyOn(runtime.bridge, 'applyConfig').mockRejectedValue(new NativeBridgeHttpError('buffer rejected', 409));
    const start = vi.spyOn(runtime.bridge, 'startEngine').mockRejectedValue(new Error('unexpected restart'));
    await expect(engine.setBufferFrames(256)).rejects.toThrow('buffer rejected');
    expect(apply).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledOnce();
    expect(runtime.statusPollFailures).toBe(1);
    expectPlaying(status);
  });

  it('counts only consecutive misses after the last command ACK and still disconnects on two misses', async () => {
    const { engine, runtime, status, expectPlaying } = activeHost();
    await runtime.pollStatus(handle);
    expect(runtime.statusPollFailures).toBe(1);
    const acknowledged = { ...status };
    await runtime.dispatchStatusRequest(async () => acknowledged);
    expect(runtime.statusPollFailures).toBe(0);
    await runtime.pollStatus(handle);
    expectPlaying(acknowledged);
    await runtime.pollStatus(handle);
    expect(runtime.pollHandle).toBeNull();
    expect(runtime.latestStatus).toBeNull();
    expect(engine.isNativeReady()).toBe(false);
    expect(engine.monitoringEnabled).toBe(false);
    expect(Array.from(engine.trackPositions)).toEqual(Array(5).fill(0));
  });
});
