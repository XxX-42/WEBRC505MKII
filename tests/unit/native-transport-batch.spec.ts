import { afterEach, describe, expect, it, vi } from 'vitest';
import { NativeBridgeClient, NativeTransportBatchOutcomeUnknownError, type NativeStatus } from '../../src/audio/NativeBridgeClient';
import { defaultRc505Settings, packRc505Settings } from '../../src/audio/rc505Settings';
import { NativeAudioEngine } from '../../src/audio/NativeAudioEngine';
import { Transport } from '../../src/core/Transport';
import { nativeRhythmStatus } from '../helpers/nativeRhythmStatus';

const host = 'a'.repeat(32);
const intentPlaceholder = '0'.repeat(32);
const initialStatuses = new Map<string, NativeStatus>();

function status(action: 'play' | 'stop', states: string[] = ['Stopped', 'Stopped', 'Empty', 'Empty', 'Empty']): NativeStatus {
  const recording = action === 'stop' && states.some(value => value === 'Recording');
  return {
    ok: true, bridgeHealthy: true, engineRunning: true, backend: 'WASAPI', inputDeviceId: '', outputDeviceId: '',
    inputDeviceName: '', outputDeviceName: '', sampleRate: 48_000, bufferFrames: 128, monitoringEnabled: false,
    state: 'Stopped', inputLatencyMs: 0, outputLatencyMs: 0, roundTripEstimateMs: 0, inputPeak: 0, outputPeak: 0,
    xrunsOrDropouts: 0, lastError: '', hostIncarnationId: host, nativeSampleFrame: 1_000,
    nativeMemory: { version: 1, loopTransports: [], loopSync: [false, false, false, false, false] },
    nativeRecordPlay: { version: 1, recActionAvailable: true, quantizeAvailable: false, recAction: 'REC->PLAY',
      requestedRevision: 0, appliedRevision: 0, finishRequested: [0, 0, 0, 0, 0], finishApplied: [0, 0, 0, 0, 0],
      stopRequested: [0, 0, 0, 0, 0], stopApplied: [0, 0, 0, 0, 0], stopCommittedRevision: [0, 0, 0, 0, 0] },
    nativeLoopFrameScheduling: { version: 1, available: false, batchTransportAvailable: true, requests: Array.from({ length: 5 }, (_, index) => ({
      trackIndex: index, requestedRevision: 0, requestedAbsoluteFrame: 0, requestedPhaseEpoch: 0,
      requestedSettingsRevision: 0, requestedAction: 'play' as const, requestedIntentId: intentPlaceholder,
      batchId: 0, batchMask: 0, stopRevision: 0, provenanceValid: false, provenanceBpm: null, provenanceRevision: 0,
      appliedRevision: 0, appliedAbsoluteFrame: 0, cancelledRevision: 0, faultRevision: 0, fault: 0,
    })) },
    nativeRecordingTempoTokens: states.map((state, index) => ({ trackId: index + 1, valid: state === 'Recording' && recording,
      bpm: state === 'Recording' && recording ? 120 + index : null, revision: state === 'Recording' && recording ? 70 + index : 0 })),
    nativeTracks: states.map((state, index) => ({ trackId: index + 1, state: state as NativeStatus['nativeTracks'][number]['state'],
      stateCode: ({ Empty: 0, Recording: 1, Stopped: 2, Playing: 3, Overdubbing: 4 } as Record<string, number>)[state],
      loopProgress: 0, loopLengthSamples: state === 'Stopped' ? 8_000 : 0, contentRevision: index + 1 })),
  } as NativeStatus;
}

function response(value: unknown, statusCode = 200): Response {
  return new Response(JSON.stringify(value), { status: statusCode, headers: { 'Content-Type': 'application/json' } });
}

function mockBatch(action: 'play' | 'stop', loseScheduleResponse = false, hostRestarts = false,
    afterAck: 'mutate' | 'replace' | 'fail' | null = null) {
  let latest = status(action, action === 'play'
    ? ['Stopped', 'Stopped', 'Empty', 'Empty', 'Empty']
    : ['Recording', 'Recording', 'Empty', 'Empty', 'Empty']);
  const posts: Array<{ path: string; body: Record<string, unknown> }> = [];
  let cancelled = false;
  let ackRead = false;
  const batchContentRevisions = [0, 0, 0, 0, 0];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'GET' && url.pathname === '/v1/status') {
      if (ackRead && afterAck === 'fail') { afterAck = null; throw new Error('status unavailable'); }
      if (ackRead && afterAck === 'mutate') {
        latest.nativeTracks![0] = { ...latest.nativeTracks![0]!, state: 'Stopped', stateCode: 2 };
        latest.nativeLoopFrameScheduling!.requests![0]!.requestedRevision += 1;
        afterAck = null;
      }
      if (ackRead && afterAck === 'replace') {
        latest.nativeTracks![0] = { ...latest.nativeTracks![0]!, contentRevision: 999, state: 'Recording', stateCode: 1 };
        latest.nativeRecordPlay!.stopCommittedRevision![0] = 999;
        afterAck = null;
      }
      if (hostRestarts && posts.length > 0) latest = { ...latest, hostIncarnationId: 'b'.repeat(32) };
      return response(latest);
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    posts.push({ path: url.pathname, body });
    if (url.pathname === '/v1/transport/batch-schedule') {
      const revisions = body.expectedScheduleRevisions as number[];
      const stopRevisions = body.expectedStopRevisions as number[];
      const mask = body.trackMask as number;
      const actionValue = body.action as 'play' | 'stop';
      const requested = latest.nativeLoopFrameScheduling!.requests!.map(item => ({ ...item }));
      const acceptedRevisions = [0, 0, 0, 0, 0];
      for (let index = 0; index < 5; index += 1) {
        if ((mask & (1 << index)) === 0) continue;
        const revision = revisions[index]! + 1;
        acceptedRevisions[index] = revision;
        const appliedState = actionValue === 'play' ? 'Playing' : 'Stopped';
        requested[index] = { ...requested[index]!, requestedRevision: revision,
          requestedAbsoluteFrame: body.absoluteFrame as number, requestedAction: actionValue,
          requestedIntentId: body.intentId as string, batchId: 77, batchMask: mask,
          appliedRevision: revision, appliedAbsoluteFrame: body.absoluteFrame as number,
          stopRevision: actionValue === 'stop' ? stopRevisions[index]! + 1 : 0,
          provenanceValid: actionValue === 'stop' && index < 2,
          provenanceBpm: actionValue === 'stop' && index < 2 ? 120 + index : null,
          provenanceRevision: actionValue === 'stop' && index < 2 ? 70 + index : 0 };
        latest.nativeTracks![index] = { ...latest.nativeTracks![index]!, state: appliedState,
          stateCode: appliedState === 'Playing' ? 3 : 2 };
        if (actionValue === 'stop' && index < 2) batchContentRevisions[index] = latest.nativeTracks![index]!.contentRevision!;
        if (actionValue === 'stop' && index < 2) {
          latest.nativeRecordPlay!.stopCommittedRevision[index] = stopRevisions[index]! + 1;
        }
      }
      latest = { ...latest, nativeLoopFrameScheduling: { ...latest.nativeLoopFrameScheduling!, requests: requested,
        acceptedBatchId: 77, acceptedBatchMask: mask, acceptedBatchIntentId: body.intentId as string,
        acceptedBatchRevisions: acceptedRevisions } };
      if (loseScheduleResponse) throw new Error('simulated lost schedule response');
      return response(latest);
    }
    if (url.pathname === '/v1/transport/batch-status') {
      ackRead = true;
      const mask = body.trackMask as number;
      const members = latest.nativeLoopFrameScheduling!.requests!.flatMap((item, index) =>
        (mask & (1 << index)) === 0 ? [] : [{ trackId: index + 1, revision: item.requestedRevision,
          requestedAbsoluteFrame: item.requestedAbsoluteFrame, action: item.requestedAction,
          stopRevision: item.stopRevision ?? 0, appliedRevision: item.requestedRevision,
          appliedContentRevision: batchContentRevisions[index],
          appliedAbsoluteFrame: item.requestedAbsoluteFrame, cancelledRevision: 0, faultRevision: 0, fault: 0 }]);
      return response({ ok: true, state: cancelled ? 4 : 5, hostIncarnationId: host, batchId: 77, trackMask: mask,
        intentId: body.intentId, members });
    }
    if (url.pathname === '/v1/transport/batch-cancel') {
      cancelled = true;
      return response(latest);
    }
    throw new Error(`Unexpected Native mock request: ${method} ${url.pathname}`);
  }));
  return { posts, initial: latest, replaceCurrentTake: () => {
    latest.nativeTracks![0] = { ...latest.nativeTracks![0]!, contentRevision: 999, state: 'Recording', stateCode: 1 };
    latest.nativeRecordPlay!.stopCommittedRevision![0] = 999;
  } };
}

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.removeItem('webrc.nativeTransportBatchReceipt.v1');
});

describe('Native ALL atomic transport batches', () => {
  it.each(['play', 'stop'] as const)('ALL %s accepts one synchronized participant in one batch', async action => {
    const { initial, posts } = mockBatch(action);
    const settings = defaultRc505Settings();
    settings.allStart = action === 'play' ? 2 : 1;
    settings.allStop = action === 'stop' ? 2 : 1;
    settings.tracks[1]!.loopSync = 1;
    initial.nativeMemory!.loopSync![1] = true;
    initial.rc505Settings = packRc505Settings(settings);
    const result = await new NativeBridgeClient().scheduleNativeTransportBatch(action);
    expect(posts.map(post => post.path)).toEqual(['/v1/transport/batch-schedule', '/v1/transport/batch-status']);
    expect(result.nativeTransportBatchAcknowledgement).toMatchObject({ trackMask: 2, action });
    expect(result.nativeTracks![0]!.state).toBe(action === 'play' ? 'Stopped' : 'Recording');
    if (action === 'stop') {
      const reloaded = new NativeBridgeClient().getPendingNativeTransportBatch();
      expect(reloaded?.trackMask).toBe(2);
      expect(reloaded?.tempoHandoff?.[1]?.contentRevision).toBe(2);
    }
  });

  it('waits six seconds for the latest selected start frame and verifies the exact batch ACK', async () => {
    vi.useFakeTimers();
    try {
      const { initial, posts } = mockBatch('play');
      const settings = defaultRc505Settings();
      settings.tracks[0]!.loopSync = settings.tracks[1]!.loopSync = 1;
      initial.nativeMemory!.loopSync = [true, true, false, false, false];
      initial.rc505Settings = packRc505Settings(settings);
      initial.rc505NextStartFrame = [145000, 289000, 865000, 0, 0];
      const start = Date.now();
      const transport = vi.mocked(globalThis.fetch).getMockImplementation()!;
      vi.mocked(globalThis.fetch).mockImplementation(async (url, init) => {
        const response = await transport(url, init);
        if (new URL(String(url)).pathname.endsWith('/batch-status') && Date.now() - start < 6000) {
          return Response.json({ ...await response.json(), state: 1 });
        }
        return response;
      });
      const pending = new NativeBridgeClient().scheduleNativeTransportBatch('play');
      const done = expect(pending).resolves.toMatchObject({
        nativeTransportBatchAcknowledgement: { trackMask: 3, appliedAbsoluteFrame: 289000 },
      });
      await vi.advanceTimersByTimeAsync(6100);
      await done;
      expect(posts[0]!.body.absoluteFrame).toBe(289000);
      expect(posts.filter(post => post.path.endsWith('/batch-schedule'))).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it('rejects a stale musical boundary without submitting an unsynchronized fallback', async () => {
    const { initial, posts } = mockBatch('play');
    initial.rc505NextStartFrame = [1001, 0, 0, 0, 0];
    await expect(new NativeBridgeClient().scheduleNativeTransportBatch('play')).rejects.toThrow(/boundary is too close/);
    expect(posts).toEqual([]);
  });

  it('does not defer ALL STOP to the next aligned playback frame', async () => {
    const { initial, posts } = mockBatch('stop');
    initial.rc505NextStartFrame = [145000, 289000, 0, 0, 0];
    await new NativeBridgeClient().scheduleNativeTransportBatch('stop');
    expect(posts[0]!.body.absoluteFrame).toBeLessThan(145000);
  });

  it('selects the first eligible SINGLE and keeps MULTI tracks in the same batch', async () => {
    const { initial, posts } = mockBatch('play');
    const settings = defaultRc505Settings();
    settings.tracks[0]!.playMode = settings.tracks[1]!.playMode = 1;
    initial.nativeTracks![2] = { ...initial.nativeTracks![0]!, trackId: 3 };
    initial.rc505Settings = packRc505Settings(settings);
    const result = await new NativeBridgeClient().scheduleNativeTransportBatch('play');
    expect(posts[0]!.body.trackMask).toBe(5);
    expect(result.nativeTransportBatchAcknowledgement?.trackMask).toBe(5);
  });

  it('treats zero eligible tracks as a no-op without a rejection or retained receipt', async () => {
    const { initial, posts } = mockBatch('play');
    initial.rc505Settings = packRc505Settings({ ...defaultRc505Settings(), allStart: 0 });
    const bridge = new NativeBridgeClient();
    expect((await bridge.scheduleNativeTransportBatch('play')).nativeTransportBatchNoTargets).toBe(true);
    expect(posts).toEqual([]);
    expect(bridge.getPendingNativeTransportBatch()).toBeNull();
  });

  it.each(['play', 'stop'] as const)('ALL %s never falls back to individual requests on unsafe status', async (action) => {
    const cases = [
      { name: 'missing batch capability', change: (value: NativeStatus) => { value.nativeLoopFrameScheduling!.batchTransportAvailable = false; } },
      { name: 'incomplete track status', change: (value: NativeStatus) => { value.nativeTracks!.pop(); } },
      { name: 'single eligible track', change: (value: NativeStatus) => { value.nativeTracks![1] = { ...value.nativeTracks![1]!, state: 'Empty', stateCode: 0 }; } },
      { name: 'enabled loop sync', change: (value: NativeStatus) => { value.nativeMemory!.loopSync[0] = true; } },
      { name: 'unknown loop sync', change: (value: NativeStatus) => { (value.nativeMemory!.loopSync as unknown[])[0] = undefined; } },
      { name: 'missing state and code', change: (value: NativeStatus) => { delete (value.nativeTracks![0] as any).state; delete (value.nativeTracks![0] as any).stateCode; } },
      { name: 'inconsistent state', change: (value: NativeStatus) => { value.nativeTracks![0]!.stateCode = 0; } },
      ...(action === 'stop' ? [{ name: 'missing recording token', change: (value: NativeStatus) => { value.nativeRecordingTempoTokens![0]!.valid = false; } }] : []),
    ];
    for (const scenario of cases) {
      const current = status(action, action === 'play' ? ['Stopped', 'Stopped', 'Empty', 'Empty', 'Empty']
        : ['Recording', 'Recording', 'Empty', 'Empty', 'Empty']);
      scenario.change(current);
      const posts: string[] = [];
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if ((init?.method ?? 'GET').toUpperCase() !== 'GET') posts.push(new URL(String(input)).pathname);
        return response(current);
      }));
      const engine = Object.create(NativeAudioEngine.prototype) as any;
      engine.bridge = new NativeBridgeClient('http://native.test');
      engine.emitAll = vi.fn();
      engine.assertNoUnresolvedNativeTransportBatch = vi.fn(() => true);
      engine[action === 'play' ? 'playAllTracks' : 'stopAllTracks']();
      await engine.nativeTransportBatchSettled;
      expect(posts, scenario.name).toEqual([]);
      expect(engine.lastError, scenario.name).toMatch(/Native ALL (PLAY|STOP) failed:/);
    }
  });

  it('retains a rejected ALL notice across status polls and clears it on the next ALL attempt', async () => {
    const current = status('play');
    current.nativeLoopFrameScheduling!.batchTransportAvailable = false;
    vi.stubGlobal('fetch', vi.fn(async () => response(current)));
    const engine = new (NativeAudioEngine as any)();
    engine.bridge = new NativeBridgeClient('http://native.test');
    engine.assertNoUnresolvedNativeTransportBatch = vi.fn(() => true);
    engine.emitAll = vi.fn();
    engine.playAllTracks();
    await engine.nativeTransportBatchSettled;
    const notice = engine.lastError;
    expect(notice).toMatch(/Native ALL PLAY failed/);
    engine.applyStatus(current, false);
    expect(engine.lastError).toBe(notice);
    engine.bridge.scheduleNativeTransportBatch = vi.fn(async () => ({ nativeTransportBatchAcknowledgement: {
      action: 'play', trackMask: 3, revisions: [1, 1, 0, 0, 0], appliedAbsoluteFrame: 2000 } }));
    engine.applyStatus = vi.fn();
    engine.completeNativeBatchTempoHandoff = vi.fn(async () => '');
    engine.playAllTracks();
    await engine.nativeTransportBatchSettled;
    expect(engine.lastError).toBe('');
    expect(engine.nativeAllRejectedNotice).toBe('');
  });

  it('fails closed when a persisted batch receipt is malformed', async () => {
    sessionStorage.setItem('webrc.nativeTransportBatchReceipt.v1', '{invalid');
    const client = new NativeBridgeClient('http://native.test');
    expect(client.getPendingNativeTransportBatch()).not.toBeNull();
    await expect(client.scheduleNativeTransportBatch('play')).rejects.toThrow(/receipt is invalid/);
    await expect(client.reconcilePendingNativeTransportBatch()).rejects.toThrow(/receipt is invalid/);
  });
  it.each(['throw', 'silent'] as const)('does not send a batch if receipt persistence %s fails', async (mode) => {
    const { posts } = mockBatch('play');
    const client = new NativeBridgeClient('http://native.test');
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      if (mode === 'throw') throw new Error('storage unavailable');
    });
    try {
      await expect(client.scheduleNativeTransportBatch('play')).rejects.toThrow(/identity could not be persisted/);
      expect(posts).toHaveLength(0);
    } finally { write.mockRestore(); }
  });

  it('preserves the user BPM when host status differs and FX initialization fails', async () => {
    const engine = new (NativeAudioEngine as any)();
    const transport = Transport.getInstance();
    const originalBpm = transport.bpm;
    transport.bpm = 97;
    engine.emitAll = vi.fn();
    engine.initializeNative = vi.fn(async () => {
      engine.applyStatus(nativeRhythmStatus({ bpm: 143 }));
      throw new Error('FX initialization failed');
    });
    try {
      await expect(engine.init()).rejects.toThrow('FX initialization failed');
      expect(transport.bpm).toBe(97);
    } finally { transport.bpm = originalBpm; }
  });

  it('blocks transport while a host batch owned by another tab is pending', () => {
    const engine = new (NativeAudioEngine as any)();
    const remote = status('play');
    Object.assign(remote.nativeLoopFrameScheduling!.requests![0]!, { batchMask: 3, requestedRevision: 1 });
    engine.latestStatus = remote;
    engine.bridgeAvailable = true;
    engine.engineRunning = true;
    expect(engine.getUiStatus()).toMatchObject({ ready: false, message: 'NATIVE HOST BATCH PENDING' });
    expect(engine.assertNoUnresolvedNativeTransportBatch('play')).toBe(false);
    remote.nativeLoopFrameScheduling!.requests![0]!.appliedRevision = 1;
    expect(engine.isNativeReady()).toBe(true);
  });

  it('does not synchronize host tempo while batch handoff is unresolved', async () => {
    const ack = { nativeTransportBatchAcknowledgement: { action: 'stop', trackMask: 3,
      revisions: [1, 1, 0, 0, 0], appliedAbsoluteFrame: 100 } };
    const engine = Object.create(NativeAudioEngine.prototype) as any;
    engine.bridge = { scheduleNativeTransportBatch: vi.fn(async () => ack), getPendingNativeTransportBatch: vi.fn(() => null) };
    engine.applyStatus = vi.fn();
    engine.emitAll = vi.fn();
    engine.completeNativeBatchTempoHandoff = vi.fn(async () => { throw new Error('handoff unavailable'); });
    await engine.scheduleNativeAllTransport('stop');
    expect(engine.applyStatus).toHaveBeenCalledWith(ack, false);
    expect(engine.lastError).toContain('handoff unavailable');
  });

  it('posts a shared PLAY frame and waits for exact all-member ACKs', async () => {
    mockBatch('play');
    const client = new NativeBridgeClient('http://native.test');
    const result = await client.scheduleNativeTransportBatch('play');
    expect(result.nativeTransportBatchAcknowledgement).toMatchObject({ action: 'play', batchId: 77, trackMask: 3 });
    expect(client.getPendingNativeTransportBatch()).toBeNull();
  });

  it('budgets status age, GET round trip, and four callback blocks into the ALL frame', async () => {
    const { posts } = mockBatch('play');
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const fetchMock = vi.mocked(globalThis.fetch);
    const originalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? 'GET').toUpperCase() === 'GET' && new URL(String(input)).pathname === '/v1/status') now += 10;
      return originalFetch(input, init);
    });
    const client = new NativeBridgeClient('http://native.test');
    // The GET takes 10 ms. Its round trip is budgeted again for the POST,
    // along with four 128-frame blocks (10.67 ms at 48 kHz).
    await client.scheduleNativeTransportBatch('play');
    const schedule = posts.find(item => item.path === '/v1/transport/batch-schedule');
    expect(schedule?.body.absoluteFrame).toBeGreaterThanOrEqual(1_000 + Math.ceil(30.67 / (128 * 1000 / 48_000)) * 128);
  });

  it('does not submit an ALL batch when the clock observation exceeds the latency budget', async () => {
    const { posts } = mockBatch('play');
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const originalFetch = vi.mocked(globalThis.fetch).getMockImplementation()!;
    vi.mocked(globalThis.fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? 'GET').toUpperCase() === 'GET' && new URL(String(input)).pathname === '/v1/status') now += 130;
      return originalFetch(input, init);
    });
    const client = new NativeBridgeClient('http://native.test');
    await expect(client.scheduleNativeTransportBatch('play')).rejects.toThrow(/clock observation is too old/);
    expect(posts.filter(item => item.path === '/v1/transport/batch-schedule')).toHaveLength(0);
  });

  it('rejects an ALL lead that fits the raw cap but exceeds it after block alignment', async () => {
    const { posts } = mockBatch('play');
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const originalFetch = vi.mocked(globalThis.fetch).getMockImplementation()!;
    vi.mocked(globalThis.fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? 'GET').toUpperCase() === 'GET' && new URL(String(input)).pathname === '/v1/status') now += 119;
      return originalFetch(input, init);
    });
    const client = new NativeBridgeClient('http://native.test');
    // Raw lead is 119 + 119 + 10.67 = 248.67 ms. Rounding to the next
    // 128-frame block would exceed the 250 ms scheduling limit.
    await expect(client.scheduleNativeTransportBatch('play')).rejects.toThrow(/clock observation is too old/);
    expect(posts.filter(item => item.path === '/v1/transport/batch-schedule')).toHaveLength(0);
  });

  it('accepts an archived ACK even when later track state and schedule have changed', async () => {
    mockBatch('play', false, false, 'mutate');
    const client = new NativeBridgeClient('http://native.test');
    const result = await client.scheduleNativeTransportBatch('play');
    expect(result.nativeTracks![0]!.state).toBe('Stopped');
    expect(result.nativeTransportBatchAcknowledgement?.revisions[0]).toBe(1);
    expect(client.getPendingNativeTransportBatch()).toBeNull();
  });

  it('retains the exact receipt across a status failure after the ACK', async () => {
    const { posts } = mockBatch('stop', false, false, 'fail');
    const client = new NativeBridgeClient('http://native.test');
    await expect(client.scheduleNativeTransportBatch('stop')).rejects.toBeInstanceOf(NativeTransportBatchOutcomeUnknownError);
    const pending = client.getPendingNativeTransportBatch();
    expect(pending?.recordingTempoTokens[0]).toEqual({ bpm: 120, revision: 70 });
    const restored = new NativeBridgeClient('http://native.test');
    expect(restored.getPendingNativeTransportBatch()).toEqual(pending);
    const result = await restored.reconcilePendingNativeTransportBatch();
    expect(result.nativeTransportBatchAcknowledgement?.recordingTempoTokens[0]).toEqual({ bpm: 120, revision: 70 });
    expect(posts.filter(item => item.path === '/v1/transport/batch-schedule')).toHaveLength(1);
  });

  it('retains original take identities through confirm and release failures without replaying or touching a later take', async () => {
    const { posts, replaceCurrentTake } = mockBatch('stop');
    const client = new NativeBridgeClient('http://native.test');
    await client.scheduleNativeTransportBatch('stop');
    const original = client.getPendingNativeTransportBatch();
    expect(original?.tempoHandoff?.[0]).toMatchObject({ contentRevision: 1, stopRevision: 1, confirmed: false });
    const restored = new NativeBridgeClient('http://native.test');
    const recovered = await restored.reconcilePendingNativeTransportBatch();
    expect(restored.getPendingNativeTransportBatch()?.tempoHandoff?.[0]?.contentRevision).toBe(1);

    let retained = false;
    const confirmation = vi.spyOn(restored, 'confirmTrackTempoProvenance')
      .mockImplementationOnce(async () => { retained = true; throw new Error('lost confirmation response'); })
      .mockImplementation(async () => { retained = true; return recovered; });
    vi.spyOn(restored, 'getRetainedTrackTempoConfirmations').mockImplementation(() => retained
      ? [{ trackId: 1, releasePending: false, rejected: false }] : []);
    const release = vi.spyOn(restored, 'releaseTrackTempoConfirmation')
      .mockRejectedValueOnce(new Error('lost release response'))
      .mockImplementation(async () => { retained = false; });
    const engine = Object.create(NativeAudioEngine.prototype) as any;
    engine.bridge = restored;
    engine.applyStatus = vi.fn();
    await expect(engine.completeNativeBatchTempoHandoff()).rejects.toThrow('lost confirmation response');
    expect(restored.getPendingNativeTransportBatch()?.tempoHandoff?.[0]?.confirmed).toBe(false);
    replaceCurrentTake();
    await expect(engine.completeNativeBatchTempoHandoff()).rejects.toThrow('lost release response');
    expect(restored.getPendingNativeTransportBatch()?.tempoHandoff?.[0]).toMatchObject({ confirmed: true, releaseStarted: true });
    // Track 2 will also require confirmation; keep the fake identity available per track.
    vi.mocked(restored.getRetainedTrackTempoConfirmations).mockImplementation(() => retained
      ? [{ trackId: 1, releasePending: false, rejected: false }, { trackId: 2, releasePending: false, rejected: false }] : []);
    await engine.completeNativeBatchTempoHandoff();
    expect(confirmation.mock.calls.filter(call => call[0] === 1)).toHaveLength(2);
    expect(confirmation.mock.calls[0]?.slice(0, 2)).toEqual([1, 1]);
    expect(release.mock.calls.filter(call => call[0] === 1)).toHaveLength(2);
    expect(restored.getPendingNativeTransportBatch()).toBeNull();
    expect(posts.filter(item => item.path === '/v1/transport/batch-schedule')).toHaveLength(1);
  });

  it('finishes a superseded take without confirming its tempo onto later PCM', async () => {
    mockBatch('stop', false, false, 'replace');
    const client = new NativeBridgeClient('http://native.test');
    await client.scheduleNativeTransportBatch('stop');
    expect(client.getPendingNativeTransportBatch()?.tempoHandoff?.[0]?.contentRevision).toBe(1);
    const restored = new NativeBridgeClient('http://native.test');
    const recovered = await restored.reconcilePendingNativeTransportBatch();
    let retained = false;
    const confirm = vi.spyOn(restored, 'confirmTrackTempoProvenance').mockImplementation(async () => { retained = true; return recovered; });
    vi.spyOn(restored, 'getRetainedTrackTempoConfirmations').mockImplementation(() => retained
      ? [{ trackId: 2, releasePending: false, rejected: false }] : []);
    vi.spyOn(restored, 'releaseTrackTempoConfirmation').mockImplementation(async () => { retained = false; });
    const engine = Object.create(NativeAudioEngine.prototype) as any;
    engine.bridge = restored;
    engine.applyStatus = vi.fn();
    const notice = await engine.completeNativeBatchTempoHandoff();
    expect(notice).toMatch(/Track 1 was subsequently edited/);
    expect(confirm.mock.calls.some(call => call[0] === 1)).toBe(false);
    expect(confirm.mock.calls.some(call => call[0] === 2)).toBe(true);
    expect(restored.getPendingNativeTransportBatch()).toBeNull();
  });

  it('releases a rejected exact receipt when the take changes during confirmation', async () => {
    const { replaceCurrentTake } = mockBatch('stop');
    const client = new NativeBridgeClient('http://native.test');
    const current = await client.scheduleNativeTransportBatch('stop');
    let retainedTrack = 0;
    let rejected = false;
    vi.spyOn(client, 'getRetainedTrackTempoConfirmations').mockImplementation(() => retainedTrack
      ? [{ trackId: retainedTrack, releasePending: false, rejected }] : []);
    const confirm = vi.spyOn(client, 'confirmTrackTempoProvenance').mockImplementation(async (trackId) => {
      retainedTrack = trackId;
      if (trackId === 1) { rejected = true; replaceCurrentTake(); throw new Error('rejected'); }
      rejected = false;
      return current;
    });
    const release = vi.spyOn(client, 'releaseTrackTempoConfirmation').mockImplementation(async () => { retainedTrack = 0; });
    const engine = Object.create(NativeAudioEngine.prototype) as any;
    engine.bridge = client;
    engine.applyStatus = vi.fn();
    expect(await engine.completeNativeBatchTempoHandoff()).toMatch(/Track 1 was subsequently edited/);
    expect(confirm.mock.calls.filter(call => call[0] === 1)).toHaveLength(1);
    expect(release.mock.calls.map(call => call[0])).toEqual([1, 2]);
    expect(client.getPendingNativeTransportBatch()).toBeNull();
  });

  it('releases a rejected tempo receipt and preserves PCM with unknown provenance', async () => {
    mockBatch('stop');
    const client = new NativeBridgeClient('http://native.test');
    const current = await client.scheduleNativeTransportBatch('stop');
    let retainedTrack = 0;
    vi.spyOn(client, 'getRetainedTrackTempoConfirmations').mockImplementation(() => retainedTrack
      ? [{ trackId: retainedTrack, releasePending: false, rejected: retainedTrack === 1 }] : []);
    vi.spyOn(client, 'confirmTrackTempoProvenance').mockImplementation(async (trackId) => {
      retainedTrack = trackId;
      if (trackId === 1) throw new Error('rejected');
      return current;
    });
    const release = vi.spyOn(client, 'releaseTrackTempoConfirmation').mockImplementation(async () => { retainedTrack = 0; });
    const engine = Object.create(NativeAudioEngine.prototype) as any;
    engine.bridge = client;
    engine.applyStatus = vi.fn();
    expect(await engine.completeNativeBatchTempoHandoff()).toMatch(/Track 1.*rejected/);
    expect(release.mock.calls.map(call => call[0])).toEqual([1, 2]);
    expect(client.getPendingNativeTransportBatch()).toBeNull();
  });

  it('reconciles a lost schedule response by its one exact intent without replaying', async () => {
    const { posts } = mockBatch('stop', true);
    const client = new NativeBridgeClient('http://native.test');
    const result = await client.scheduleNativeTransportBatch('stop');
    expect(result.nativeTransportBatchAcknowledgement?.recordingTempoTokens.slice(0, 2)).toEqual([
      { bpm: 120, revision: 70 }, { bpm: 121, revision: 71 },
    ]);
    expect(posts.filter(item => item.path === '/v1/transport/batch-schedule')).toHaveLength(1);
    expect(posts.find(item => item.path === '/v1/transport/batch-schedule')?.body).toMatchObject({
      trackMask: 3, provenanceMask: 3, provenanceRevisions: [70, 71, 0, 0, 0],
    });
  });

  it('keeps a receipt unknown and blocks replay when the host incarnation changes', async () => {
    mockBatch('play', true, true);
    const client = new NativeBridgeClient('http://native.test');
    await expect(client.scheduleNativeTransportBatch('play')).rejects.toBeInstanceOf(NativeTransportBatchOutcomeUnknownError);
    expect(client.getPendingNativeTransportBatch()?.batchId).toBeNull();
    await expect(client.scheduleNativeTransportBatch('play')).rejects.toBeInstanceOf(NativeTransportBatchOutcomeUnknownError);
  });

  it('cancels by the complete exact batch identity and waits for the group cancellation ACK', async () => {
    const { posts } = mockBatch('play');
    const client = new NativeBridgeClient('http://native.test');
    const receipt = { batchId: 77, trackMask: 3, action: 'play' as const, intentId: 'c'.repeat(32),
      hostIncarnationId: host, absoluteFrame: 25_000, revisions: [1, 1, 0, 0, 0],
      recordingTempoTokens: [null, null, null, null, null] };
    await client.cancelNativeTransportBatch(receipt);
    expect(posts.find(item => item.path === '/v1/transport/batch-cancel')?.body).toEqual({
      hostIncarnationId: host, batchId: 77, trackMask: 3, intentId: receipt.intentId, revisions: receipt.revisions,
    });
    expect(client.getPendingNativeTransportBatch()).toBeNull();
  });
});
