import { afterEach, describe, expect, it, vi } from 'vitest';
import { NativeAudioEngine } from '../../src/audio/NativeAudioEngine';
import { NativeBridgeClient, type NativeStatus } from '../../src/audio/NativeBridgeClient';
import { defaultRc505Settings, packRc505Settings } from '../../src/audio/rc505Settings';

const host = 'a'.repeat(32);
function status(): NativeStatus {
  const settings = defaultRc505Settings();
  settings.tracks[1]!.loopSync = 1;
  return {
    ok: true, hostIncarnationId: host, engineRunning: true, nativeSampleFrame: 100, sampleRate: 48000,
    bridgeHealthy: true, backend: 'WASAPI', inputDeviceId: '', outputDeviceId: '', inputDeviceName: '', outputDeviceName: '',
    bufferFrames: 128, monitoringEnabled: false, state: 'Empty', inputLatencyMs: 0, outputLatencyMs: 0,
    roundTripEstimateMs: 0, inputPeak: 0, outputPeak: 0, xrunsOrDropouts: 0, lastError: '', loopProgress: 0,
    rc505Settings: packRc505Settings(settings), rc505SettingsRequestedRevision: 3, rc505SettingsAppliedRevision: 3,
    nativeLooperTrackCount: 5, nativeLooperMultiTrackImplemented: true, nativeLooperMaxRecordSeconds: 90,
    nativeMemory: { version: 1, loopTransports: [], loopSync: [false, true, false, false, false] },
    nativeRecordPlay: { version: 1, recActionAvailable: true, quantizeAvailable: true,
      recAction: 'REC->DUB', quantize: 'OFF', requestedRevision: 2, appliedRevision: 2,
      finishRequested: [0, 0], finishApplied: [0, 0] },
    nativeTracks: [{ trackId: 2, state: 'Recording', loopProgress: 0, contentRevision: 1, loopLengthSamples: 48000 }],
  };
}

function running(current: NativeStatus) {
  const engine = new (NativeAudioEngine as unknown as { new(): NativeAudioEngine })();
  const runtime = engine as unknown as { bridge: NativeBridgeClient; applyStatus(s: NativeStatus, sync: boolean): void };
  runtime.applyStatus(current, false);
  return { engine, bridge: runtime.bridge, proxy: engine.tracks[1]! };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Native shared RC-505 clock', () => {
  it('sends one host-bound settings write and waits for the exact callback revision and values', async () => {
    vi.useFakeTimers();
    const current = status();
    const { engine, proxy } = running(current);
    const settings = engine.getRc505Settings()!;
    settings.tracks[1]!.startMode = 1;
    settings.tracks[1]!.stopMode = 2;
    const values = packRc505Settings(settings);
    const accepted = { ...current, rc505SettingsAcceptedRevision: 4, rc505SettingsRequestedRevision: 4 };
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(accepted))
      .mockResolvedValueOnce(Response.json({ ...accepted, rc505Settings: values, rc505SettingsAppliedRevision: 4 }));
    vi.stubGlobal('fetch', fetch);
    const done = engine.setRc505Settings(settings);
    await vi.advanceTimersByTimeAsync(1);
    expect(engine.getRc505Settings()?.tracks[1]?.startMode).toBe(0);
    await vi.advanceTimersByTimeAsync(20);
    expect(await done).toBe(true);
    expect(engine.getRc505MaxRecordSeconds()).toBe(90);
    expect(proxy.track).toMatchObject({ startMode: 'FADE', stopMode: 'LOOP', loopSyncSw: 'ON' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0]![0]).toContain('/v1/rc505-settings');
    expect(fetch.mock.calls[0]![1]).toMatchObject({ method: 'POST', headers: { 'X-Native-Host-Incarnation': host },
      body: JSON.stringify({ values }) });
    expect(fetch.mock.calls[1]![0]).toContain('/v1/status');
  });

  it.each(['host', 'revision', 'values'])('does not accept a different %s as the submitted settings', async mismatch => {
    const current = status();
    const { engine } = running(current);
    const settings = engine.getRc505Settings()!;
    settings.fadeOut = 12;
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({
      ...current, rc505SettingsAcceptedRevision: 4, rc505SettingsRequestedRevision: mismatch === 'revision' ? 5 : 4,
      rc505SettingsAppliedRevision: 4, hostIncarnationId: mismatch === 'host' ? 'b'.repeat(32) : host,
      rc505Settings: mismatch === 'values' ? current.rc505Settings : packRc505Settings(settings),
    }));
    vi.stubGlobal('fetch', fetch);
    expect(await engine.setRc505Settings(settings)).toBe(false);
    expect(fetch).toHaveBeenCalledOnce();
    expect(engine.getRc505Settings()?.fadeOut).toBe(2);
  });

  it('enables LOOP SYNC on an existing take without Rhythm, requantization or a clear request', async () => {
    const current = status();
    current.nativeTracks![0]!.state = 'Stopped';
    current.nativeTracks![0]!.trackId = 1;
    const { engine } = running(current);
    const fetch = vi.fn(async (_url: string, init: RequestInit) => Response.json({ ...current,
      rc505Settings: JSON.parse(String(init.body)).values, rc505SettingsAcceptedRevision: 4,
      rc505SettingsRequestedRevision: 4, rc505SettingsAppliedRevision: 4 }));
    vi.stubGlobal('fetch', fetch);
    await engine.setTrackLoopSync(1, true);
    expect(engine.getTrackLoopSync(1)).toBe(true);
    expect(engine.getRhythmSyncPlayAvailability(1).available).toBe(true);
    expect(engine.getRecordPlaySettings()).toMatchObject({ quantize: 'OFF', recAction: 'REC->DUB' });
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0]![0]).toContain('/v1/rc505-settings');
  });

  it.each(['normal', 'reverse', 'one-shot'])('finishes %s synchronized REC at 40 BPM without a five-second failure', async mode => {
    vi.useFakeTimers();
    const current = status();
    const { proxy, engine } = running(current);
    const start = Date.now();
    const requests: string[] = [];
    const target = current.nativeSampleFrame! + 6 * current.sampleRate;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (init.method === 'POST') requests.push(new URL(url).pathname);
      const elapsed = Date.now() - start;
      const done = elapsed >= 6000;
      const result = { ...current, nativeSampleFrame: 100 + elapsed * 48,
        rc505PendingFrame: [0, done ? 0 : target],
        nativeRecordPlay: { ...current.nativeRecordPlay, acceptedFinishRequestRevision: 7,
          finishRequested: [0, 7], finishApplied: [0, done ? 7 : 0] },
        nativeTracks: [{ ...current.nativeTracks![0], loopTransportAppliedOneShot: mode === 'one-shot',
          loopTransportAppliedReverse: mode === 'reverse',
          state: done ? mode === 'normal' ? 'Overdubbing' : 'Playing' : 'Recording' }] };
      return Response.json(result);
    }));
    expect(engine.getRhythmSyncPhaseAvailability(2).available).toBe(true);
    const finish = proxy.triggerRecord();
    await vi.advanceTimersByTimeAsync(6010);
    await finish;
    expect(requests).toEqual(['/v1/transport/finish-record']);
    expect(proxy.state).toBe(mode === 'normal' ? 'OVERDUBBING' : 'PLAYING');
  });

  it.each([1, 2])('accepts a pending stop (%s), inhibits overdub and permits a second STOP', async mode => {
    const current = status();
    current.nativeTracks![0]!.state = 'Playing';
    current.nativeTempoRecordProvenanceVersion = 1;
    const { proxy } = running(current);
    const ack = (revision: number, pending: boolean) => Response.json({ ...current,
      rc505PendingStopMode: [0, pending ? mode : 0], nativeTracks: [{ ...current.nativeTracks![0],
        state: pending ? 'Playing' : 'Stopped' }], nativeRecordPlay: { ...current.nativeRecordPlay,
        acceptedStopRequestRevision: revision, stopRequested: [0, revision], stopApplied: [0, revision], stopCommittedRevision: [0, 0] } });
    const fetch = vi.fn().mockResolvedValueOnce(ack(1, true)).mockResolvedValueOnce(ack(2, false));
    vi.stubGlobal('fetch', fetch);
    await proxy.triggerStop();
    expect(proxy.pendingStopMode).toBe(mode === 1 ? 'FADE' : 'LOOP');
    await proxy.triggerRecord();
    await proxy.triggerStop();
    expect(proxy.state).toBe('STOPPED');
    expect(proxy.pendingStopMode).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [url] of fetch.mock.calls) expect(url).toContain('/v1/transport/stop?trackId=2');
  });

  it('ignores a stale STOP after clear and immediate re-record', async () => {
    const current = status();
    current.nativeTracks![0]!.state = 'Playing';
    const { proxy, bridge } = running(current);
    const next = (state: NativeStatus['state']) => ({ ...current, nativeTracks: [{ ...current.nativeTracks![0]!, state }] });
    let resolve!: (status: NativeStatus) => void;
    vi.spyOn(bridge, 'stopTrack').mockReturnValue(new Promise(done => { resolve = done; }));
    vi.spyOn(bridge, 'clearTrack').mockResolvedValue(next('Empty'));
    vi.spyOn(bridge, 'recordTrack').mockResolvedValue(next('Recording'));
    const stopped = proxy.triggerStop();
    await proxy.clear();
    await proxy.triggerRecord();
    resolve(next('Stopped'));
    await stopped;
    expect(proxy.state).toBe('RECORDING');
  });
});
