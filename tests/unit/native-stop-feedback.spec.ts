import { afterEach, describe, expect, it, vi } from 'vitest';
import { NativeAudioEngine } from '../../src/audio/NativeAudioEngine';
import { NativeBridgeClient, NativeBridgeHttpError, NativeRhythmScheduleTerminalError, type NativeStatus } from '../../src/audio/NativeBridgeClient';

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
    dispatchStatusRequest(request: () => Promise<NativeStatus>): Promise<NativeStatus> };
  const status = { ok: true, engineRunning: true, monitoringEnabled: true, state: 'Playing', lastError: '',
    nativeTracks: Array.from({ length: 5 }, (_, i) => ({ trackId: i + 1, state: 'Playing', loopLengthSamples: 48000 })) } as unknown as NativeStatus;
  runtime.applyStatus(status, false);
  return { engine, runtime, status };
}

describe('command failures are not connection failures', () => {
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
