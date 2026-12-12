import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserAudioEngine } from '../../src/audio/BrowserAudioEngine';
import { TrackAudio } from '../../src/audio/TrackAudio';
import { Transport } from '../../src/core/Transport';
import { createMockAudioContext } from '../helpers/audioTestUtils';
import { browserMemoryMeasure, browserMemoryRc505Settings, type BrowserMemoryConfiguration } from '../../src/audio/BrowserRc505Memory';
import { defaultRc505Settings, packRc505Settings } from '../../src/audio/rc505Settings';
import { decodeRc505Memory, encodeRc505Memory } from '../../src/audio/Rc505Memory';

function harness() {
  const context = createMockAudioContext();
  context.suspend = vi.fn(async () => { Object.defineProperty(context, 'state', { configurable: true, value: 'suspended' }); });
  context.resume = vi.fn(async () => { Object.defineProperty(context, 'state', { configurable: true, value: 'running' }); });
  const engine = new BrowserAudioEngine({ context, loadDevicePreferences: false, deferTransportBpmChangeSubscription: true });
  const runtime = engine.createRc505MemoryRuntime();
  const seed = (value: number) => {
    const buffers = Array.from({ length: 5 }, (_, index) => {
      const buffer = context.createBuffer(1, 4, 44100); buffer.getChannelData(0).fill(value + index); return buffer;
    });
    expect(TrackAudio.restoreProjectBuffersAtomically(engine.tracks, buffers).ok).toBe(true);
  };
  return { context, engine, runtime, seed };
}

beforeEach(() => { Transport.getInstance().stop(); Transport.getInstance().resetMasterTrack(); Transport.getInstance().setBpm(120); });
afterEach(() => vi.unstubAllGlobals());

describe('Browser semantic Memory', () => {
  it('migrates only the legacy Browser settings and leaves the input unchanged', async () => {
    const { engine } = harness();
    const saved = engine.captureMemoryConfiguration();
    delete saved.rc505Settings;
    saved.tracks[1] = { ...saved.tracks[1]!, settings: { ...saved.tracks[1]!.settings, startMode: 'FADE', stopMode: 'LOOP',
      measure: { type: 'NOTE', value: '1/8' }, loopSyncSw: 'ON', tempoSyncSw: 'OFF' } };
    const before = structuredClone(saved);
    const result = browserMemoryRc505Settings(saved);
    expect(result.tracks[1]).toMatchObject({ startMode: 1, stopMode: 2, measure: -4, loopSync: 1, loopMode: 1, tempoSync: 0 });
    expect(browserMemoryMeasure(result.tracks[1]!.measure)).toEqual(saved.tracks[1]!.settings.measure);
    expect(saved).toEqual(before);
    saved.tracks[1] = { ...saved.tracks[1]!, settings: { ...saved.tracks[1]!.settings, measure: { type: 'NOTE', value: '99999' } } };
    expect(() => browserMemoryRc505Settings(saved)).toThrow(/invalid RC-505/);
  });

  it('binds Browser scheduler settings to supported fields and rejects contradictions before preparing audio', async () => {
    const { runtime, engine, seed } = harness(); seed(1);
    const state = engine.captureMemoryConfiguration();
    const playback = defaultRc505Settings();
    playback.fadeIn = -5; playback.allStop = 17;
    Object.assign(playback.tracks[1]!, { stopMode: 2, measure: 32, playMode: 1, speed: 2, inputMask: 65 });
    state.tracks.forEach((track, i) => {
      const setting = playback.tracks[i]!;
      state.tracks[i] = { ...track, settings: { ...track.settings, measure: browserMemoryMeasure(setting.measure), tempoSyncSw: 'OFF',
        loopSyncSw: 'OFF', startMode: 'IMMEDIATE', stopMode: i === 1 ? 'LOOP' : 'IMMEDIATE' } };
    });
    state.rc505Settings = packRc505Settings(playback);
    vi.spyOn(engine, 'captureMemoryConfiguration').mockReturnValue(state);
    const doc = await decodeRc505Memory(await encodeRc505Memory(await runtime.capture()));
    expect(doc.semantics.fields['track.2.stopMode']?.value).toBe('LOOP');
    expect(doc.semantics.fields['track.2.inputMask']?.value).toBe(65);
    expect(doc.semantics.fields['play.fadeIn']?.value).toBe(-5);
    const saved = doc.extensions.WEBRC.browserMemory as unknown as BrowserMemoryConfiguration;
    expect(browserMemoryRc505Settings(saved)).toEqual(playback);
    await expect(runtime.prepare(doc, runtime.revision())).rejects.toThrow(/needs the Browser WASM/);
    const prepare = vi.spyOn(engine, 'prepareMemoryConfiguration');
    saved.rc505Settings![11] = 1;
    await expect(runtime.prepare(doc, runtime.revision())).rejects.toThrow(/disagree/);
    saved.rc505Settings![11] = 2;
    saved.rc505Settings![19] = 128;
    await expect(runtime.prepare(doc, runtime.revision())).rejects.toThrow(/invalid RC-505/);
    saved.rc505Settings![19] = 65;
    delete doc.semantics.fields['play.allStop'];
    await expect(runtime.prepare(doc, runtime.revision())).rejects.toThrow(/play.allStop/);
    expect(prepare).not.toHaveBeenCalled();
  });
  it('keeps Rhythm epoch edges on the candidate Memory capture node through rollback and disposal', async () => {
    const { engine, context } = harness();
    (engine as any).trackFxApplyApplied.fill(false);
    const created: Array<{ instance: any; name: string; options: AudioWorkletNodeOptions; disconnect: ReturnType<typeof vi.fn>; port: any }> = [];
    class FakeWorkletNode {
      port: any;
      onprocessorerror: (() => void) | null = null;
      constructor(_context: AudioContext, public name: string, public options: AudioWorkletNodeOptions) {
        this.port = {
          onmessage: null as ((event: { data: any }) => void) | null,
          close: vi.fn(),
          postMessage: vi.fn((message: any) => queueMicrotask(() => {
            if (message.type === 'SET_TRACK_FX_APPLY') this.port.onmessage?.({ data: {
              type: 'TRACK_FX_APPLY_ACK', trackIndex: message.trackIndex, route: name === 'rc505-track-fx-router' ? 'track' : 'input',
              revision: message.revision, enabled: message.enabled, requestedFrame: message.applyFrame, appliedFrame: message.applyFrame, ok: true,
            } });
          })),
        };
        const record = { instance: this as any, name, options, disconnect: vi.fn(), port: this.port };
        created.push(record);
      }
      connect = vi.fn();
      disconnect = vi.fn();
    }
    vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
    const oldCapture = new FakeWorkletNode(context, 'old-capture', { numberOfInputs: 8 } as AudioWorkletNodeOptions) as unknown as AudioWorkletNode;
    (engine as any).inputCaptureNode = oldCapture;
    const rhythmOutput = engine.rhythmEngine.outputNode as any;
    vi.spyOn(rhythmOutput, 'connect');
    vi.spyOn(rhythmOutput, 'disconnect');
    vi.spyOn(engine as any, 'connectBouncePlaybackSources').mockReturnValue([null, null, null, null, null]);
    for (const track of engine.tracks) {
      vi.spyOn(track, 'prepareMemoryTrackFxRouter').mockReturnValue({
        commit: vi.fn(), rollback: vi.fn(), retire: vi.fn(),
      } as any);
    }
    const stageOutput = context.createGain();
    const gate = await (engine as any).prepareMemoryGatePair([true, true, true, true, true], stageOutput);
    expect(created.map((node) => node.name)).toContain('rc505-input-capture');
    const captureRecord = created.find((node) => node.name === 'rc505-input-capture')!;
    const capture = captureRecord.instance;
    expect(capture.options.numberOfInputs).toBe(8);
    expect((capture.options.processorOptions as any).rhythmPhaseEpochBuffer).toBe(engine.rhythmPhaseEpochBuffer);
    expect(rhythmOutput.connect).toHaveBeenCalledWith(capture, 0, 7);

    gate.commit();
    expect(rhythmOutput.disconnect).toHaveBeenCalledWith(oldCapture);
    gate.rollback();
    expect(rhythmOutput.connect).toHaveBeenCalledWith(oldCapture, 0, 7);
    gate.dispose();
    expect(rhythmOutput.disconnect).toHaveBeenCalledWith(capture);
    expect(capture.disconnect).toHaveBeenCalled();
  });

  it('advertises the implemented Browser AutoRec capability independently of its current switch', () => {
    const { engine } = harness();
    expect(engine.getBrowserAutoRecSettings().enabled).toBe(false);
    expect(engine.getRecordPlaySettings().autoRecAvailable).toBe(true);
    expect(engine.getRecordPlaySettings().bounceAvailable).toBe(true);
  });
  it('rejects Bounce route changes during recording and keeps the confirmed configuration', () => {
    const { engine } = harness();
    const before = engine.getBrowserBounceSettings();
    engine.tracks[0]!.state = 'RECORDING';
    expect(() => engine.setBrowserBounceSettings({ ...before, bounceSw: true })).toThrow(/Finish or cancel/);
    expect(engine.getBrowserBounceSettings()).toEqual(before);
    engine.tracks[0]!.state = 'STOPPED';
    engine.setBrowserBounceSettings({ ...before, bounceSw: true });
    expect(engine.getBrowserBounceSettings().bounceSw).toBe(true);
  });
  it('uses independent stereo analyser channels for nonzero pre-shared-FX meters', () => {
    const { engine } = harness();
    const track = engine.tracks[0] as any;
    track.sharedTrackFxMeterLeft.samples = Float32Array.of(0.25, -0.25);
    track.sharedTrackFxMeterRight.samples = Float32Array.of(0.75, -0.75);
    expect(track.getPostFaderPreSharedTrackFxMeter()).toEqual({ peak: 0.75, rms: Math.sqrt((0.25 ** 2 + 0.75 ** 2) / 2), stereo: [0.25, 0.75] });
    const other = engine.tracks[1] as any;
    expect(other.getPostFaderPreSharedTrackFxMeter()).toEqual({ peak: 0, rms: 0, stereo: [0, 0] });
  });
  it('captures five PCM tracks, settings, private/shared banks and acknowledged gates', async () => {
    const { runtime, engine, seed } = harness(); seed(1);
    engine.tracks[2]!.track.pan = -23;
    const doc = await runtime.capture();
    expect(doc.semantics.fields['track.3.pan']?.value).toBe('L23');
    const state = doc.extensions.WEBRC.browserMemory as any;
    expect(state.tracks).toHaveLength(5); expect(state.fx.privateTracks).toHaveLength(5);
    expect(state.trackFxApply).toEqual([true, true, true, true, true]);
    expect(doc.archive.byteLength).toBeGreaterThan(100);
  });

  it('captures and restores each track DUB MODE as supported Memory semantics', async () => {
    const { runtime, engine, seed } = harness(); seed(1);
    engine.tracks[2]!.track.dubMode = 'REPLACE2';
    const document = await runtime.capture();
    expect(document.semantics.fields['track.3.dubMode']).toEqual({ availability: 'supported', value: 'REPLACE2' });
    expect((document.extensions.WEBRC.browserMemory as any).tracks[2].settings.dubMode).toBe('REPLACE2');

    engine.tracks[2]!.track.dubMode = 'OVERDUB';
    const candidate = await runtime.prepare(document, runtime.revision());
    await candidate.commit(); await candidate.dispose();
    expect(engine.tracks[2]!.track.dubMode).toBe('REPLACE2');
  });

  it.each(['track.1.pan', 'record.recAction', 'mixer.main'])('rejects a %s semantic/configuration contradiction before preparation', async (address) => {
    const { runtime, engine, seed } = harness(); seed(1);
    const document = await runtime.capture();
    document.semantics.fields[address]!.value = 'inconsistent';
    const prepare = vi.spyOn(engine, 'prepareMemoryConfiguration');
    await expect(runtime.prepare(document, runtime.revision())).rejects.toThrow(/disagrees/);
    expect(prepare).not.toHaveBeenCalled();
  });

  it('holds Browser Memory writes while a scheduler request is pending', async () => {
    const { runtime, engine } = harness();
    const pending = vi.spyOn(engine, 'hasPendingRc505Settings').mockReturnValue(true);
    expect(runtime.canSwitch().allowed).toBe(false);
    await expect(runtime.capture()).rejects.toThrow(/scheduled track actions/);
    pending.mockReturnValue(false);
    expect(runtime.canSwitch().allowed).toBe(true);
  });

  it('rejects unknown supported claims but preserves unavailable fields and foreign WEBRC metadata', async () => {
    const { runtime, seed } = harness(); seed(1);
    const document = await runtime.capture();
    document.semantics.fields['routing.hardwareOutput'] = { availability: 'supported', value: 7 };
    await expect(runtime.prepare(document, runtime.revision())).rejects.toThrow(/unsupported semantic/);
    document.semantics.fields['routing.hardwareOutput'] = { availability: 'unknown', value: null, reason: 'Hardware output not exposed by Browser.' };
    document.extensions.WEBRC.customAuthor = { label: 'preserve' };
    const candidate = await runtime.prepare(document, runtime.revision()); await candidate.commit(); await candidate.dispose();
    const captured = await runtime.capture();
    expect(captured.semantics.fields['routing.hardwareOutput']).toEqual(document.semantics.fields['routing.hardwareOutput']);
    expect(captured.extensions.WEBRC.customAuthor).toEqual({ label: 'preserve' });
  });

  it('rejects settings ABA edits after preparation and retains all five PCM identities', async () => {
    const { runtime, engine, seed } = harness(); seed(1);
    const doc = await runtime.capture(); seed(9);
    const before = engine.tracks.map((track) => track.getRecoverySnapshot().buffer);
    const candidate = await runtime.prepare(doc, runtime.revision());
    engine.setMonitoring(true);
    const revision = runtime.revision();
    engine.tracks[0]!.track.playLevel = 20; engine.tracks[0]!.track.playLevel = 100;
    expect(runtime.revision()).not.toBe(revision);
    await expect(candidate.commit()).rejects.toThrow(/changed/);
    expect(engine.tracks.map((track) => track.getRecoverySnapshot().buffer)).toEqual(before);
    expect(engine.monitoringEnabled).toBe(true);
    await candidate.dispose();
  });

  it('mutes the existing input monitor only after Memory commits', async () => {
    const { runtime, engine, context, seed } = harness();
    seed(1);
    const doc = await runtime.capture();
    engine.setMonitoring(true);
    const resumed = context.resume;
    context.resume = vi.fn(async () => {
      expect(engine.monitoringEnabled).toBe(false);
      await resumed.call(context);
    });
    const candidate = await runtime.prepare(doc, runtime.revision());
    expect(engine.monitoringEnabled).toBe(true);
    await candidate.commit();
    await candidate.dispose();
    expect(context.resume).toHaveBeenCalledOnce();
    expect(engine.monitoringEnabled).toBe(false);
  });

  it('publishes prepared settings and all PCM behind a suspension fence without replacing tracks', async () => {
    const { runtime, engine, context, seed } = harness(); seed(1);
    engine.tracks[1]!.track.playLevel = 42;
    engine.setMixerLevel('MAIN', 47); engine.setMixerLevel('MASTER', 83);
    engine.setRecordPlaySettings({ recAction: 'REC->DUB', quantize: 'OFF' });
    const doc = await runtime.capture(); seed(9); engine.tracks[1]!.track.playLevel = 91;
    engine.setMixerLevel('MAIN', 100); engine.setMixerLevel('MASTER', 100);
    engine.setRecordPlaySettings({ recAction: 'REC->PLAY', quantize: 'MEASURE' });
    const identities = engine.tracks.slice();
    const candidate = await runtime.prepare(doc, runtime.revision());
    await candidate.commit(); await candidate.dispose();
    expect(engine.tracks).toEqual(identities);
    expect(engine.tracks[1]!.track.playLevel).toBe(42);
    expect(engine.getMixerState()).toMatchObject({ main: 47, master: 83 });
    expect(engine.getRecordPlaySettings()).toMatchObject({ recAction: 'REC->DUB', quantize: 'OFF' });
    expect(engine.tracks.map((track) => track.getProjectPcmSnapshot()!.channelData[0]![0])).toEqual([1, 2, 3, 4, 5]);
    expect(engine.tracks.every((track) => !track.canUndo && !track.canRedo)).toBe(true);
    expect(context.suspend).toHaveBeenCalledOnce(); expect(context.resume).toHaveBeenCalledOnce();
  });

  it('keeps incumbent PCM and parameters on allocation and graph-publication failures', async () => {
    const { runtime, engine, context, seed } = harness(); seed(1);
    const doc = await runtime.capture(); seed(9); engine.tracks[0]!.track.playLevel = 77;
    const before = engine.tracks.map((track) => track.getRecoverySnapshot().buffer);
    const allocate = context.createBuffer;
    context.createBuffer = vi.fn(() => { throw new Error('allocation budget'); });
    await expect(runtime.prepare(doc, runtime.revision())).rejects.toThrow('allocation budget');
    context.createBuffer = allocate;
    const candidate = await runtime.prepare(doc, runtime.revision());
    vi.spyOn(engine.tracks[2]!, 'replaceTrackFxInsert').mockImplementationOnce(() => { throw new Error('graph connection failure'); });
    await expect(candidate.commit()).rejects.toThrow('graph connection failure');
    expect(engine.tracks.map((track) => track.getRecoverySnapshot().buffer)).toEqual(before);
    expect(engine.tracks[0]!.track.playLevel).toBe(77);
    await candidate.dispose();
  });

  it('recalls CENTER/L/R pans through the Track setter and restores them on a late publication rejection', async () => {
    const { runtime, engine, seed } = harness(); seed(1);
    [0, -50, 31, -12, 50].forEach((pan, index) => { engine.tracks[index]!.track.pan = pan; });
    Transport.getInstance().setBpm(130);
    const document = await runtime.capture();
    [15, 0, -20, 22, -50].forEach((pan, index) => { engine.tracks[index]!.track.pan = pan; });
    Transport.getInstance().setBpm(140);
    const beforePcm = engine.tracks.map((track) => track.getRecoverySnapshot().buffer);
    const candidate = await runtime.prepare(document, runtime.revision());
    const restore = vi.spyOn(TrackAudio, 'restoreProjectBuffersAtomically').mockReturnValueOnce({ ok: false, reason: 'injected publication rejection' });
    await expect(candidate.commit()).rejects.toThrow('injected publication rejection');
    expect(engine.tracks.map((track) => track.track.pan)).toEqual(['R15', 'CENTER', 'L20', 'R22', 'L50']);
    expect(engine.tracks.map((track) => track.getRecoverySnapshot().buffer)).toEqual(beforePcm);
    expect(Transport.getInstance().bpm).toBe(140);
    restore.mockRestore(); await candidate.dispose();
    const valid = await runtime.prepare(document, runtime.revision());
    await valid.commit(); await valid.dispose();
    expect(engine.tracks.map((track) => track.track.pan)).toEqual(['CENTER', 'L50', 'R31', 'L12', 'R50']);
    expect(Transport.getInstance().bpm).toBe(130);
  });

  it.each(['bpm-change', 'time-signature-change'])('restores transport even when %s observers keep throwing', async (event) => {
    const { runtime, engine, seed } = harness(); seed(1);
    const transport = Transport.getInstance();
    transport.timeSignature = [3, 4]; transport.setBpm(130);
    const document = await runtime.capture();
    transport.timeSignature = [4, 4]; transport.setBpm(140); seed(9);
    const before = engine.tracks.map((track) => track.getRecoverySnapshot().buffer);
    const candidate = await runtime.prepare(document, runtime.revision());
    const throwing = () => { throw new Error('observer keeps throwing'); };
    transport.on(event, throwing);
    try {
      await expect(candidate.commit()).rejects.toThrow('observer keeps throwing');
      expect(transport.bpm).toBe(140); expect(transport.timeSignature).toEqual([4, 4]);
      expect(engine.tracks.map((track) => track.getRecoverySnapshot().buffer)).toEqual(before);
    } finally { transport.off(event, throwing); await candidate.dispose(); }
  });

  it('fails closed without a render adapter instead of mutating incumbent gates', async () => {
    const { runtime, engine, seed } = harness(); seed(1);
    const doc = await runtime.capture(); (doc.extensions.WEBRC.browserMemory as any).trackFxApply[0] = false;
    const before = runtime.revision();
    await expect(runtime.prepare(doc, before)).rejects.toThrow(/AudioWorklet/);
    expect(runtime.revision()).toBe(before); expect(engine.getTrackFxApply(1)[0]!.applied).toBe(true);
  });

  it('prepares different gates on replacement worklets and publishes both paths with the PCM', async () => {
    const nodes: any[] = [];
    class Worklet {
      onprocessorerror = null;
      port = { onmessage: null as null | ((event: any) => void), close: vi.fn(), postMessage: (message: any) => {
        if (message.type !== 'SET_TRACK_FX_APPLY') return;
        queueMicrotask(() => this.port.onmessage?.({ data: { type: 'TRACK_FX_APPLY_ACK', route: this.name.includes('input') ? 'input' : 'track',
          trackIndex: message.trackIndex, revision: message.revision, enabled: message.enabled,
          requestedFrame: message.applyFrame, appliedFrame: message.applyFrame, ok: true } }));
      } };
      constructor(_context: AudioContext, readonly name: string) { nodes.push(this); }
      connect() {} disconnect() {}
    }
    vi.stubGlobal('AudioWorkletNode', Worklet);
    const { runtime, engine, seed } = harness(); seed(1);
    const doc = await runtime.capture(); (doc.extensions.WEBRC.browserMemory as any).trackFxApply = [false, true, false, true, false];
    seed(9);
    const before = runtime.revision();
    const candidate = await runtime.prepare(doc, before);
    expect(runtime.revision()).toBe(before);
    expect(engine.getTrackFxApply().map((gate) => gate.applied)).toEqual([true, true, true, true, true]);
    await candidate.commit(); await candidate.dispose();
    expect(engine.getTrackFxApply().map((gate) => gate.applied)).toEqual([false, true, false, true, false]);
    expect(engine.getTrackFxApply().every((gate) => !gate.pending && gate.inputAppliedRevision === gate.trackAppliedRevision)).toBe(true);
    expect(engine.tracks[0]!.getProjectPcmSnapshot()!.channelData[0]![0]).toBe(1);
    expect(nodes).toHaveLength(2);
  });

  it('rejects a staged gate processor failure after readiness without publishing PCM or gates', async () => {
    const nodes: any[] = [];
    class Worklet {
      onprocessorerror: null | (() => void) = null;
      port = { onmessage: null as null | ((event: any) => void), close: vi.fn(), postMessage: (message: any) => {
        if (message.type === 'SET_TRACK_FX_APPLY') queueMicrotask(() => this.port.onmessage?.({ data: {
          ...message, type: 'TRACK_FX_APPLY_ACK', route: this.name.includes('input') ? 'input' : 'track',
          requestedFrame: message.applyFrame, appliedFrame: message.applyFrame, ok: true,
        } }));
      } };
      constructor(_context: AudioContext, readonly name: string) { nodes.push(this); }
      connect() {} disconnect() {}
    }
    vi.stubGlobal('AudioWorkletNode', Worklet);
    const { runtime, engine, seed } = harness(); seed(1);
    const document = await runtime.capture(); (document.extensions.WEBRC.browserMemory as any).trackFxApply[0] = false;
    seed(9); const before = runtime.revision();
    const pcm = engine.tracks.map((track) => track.getRecoverySnapshot().buffer);
    const candidate = await runtime.prepare(document, before);
    nodes[1].onprocessorerror();
    await expect(candidate.commit()).rejects.toThrow(/processor failed/);
    expect(runtime.revision()).toBe(before); expect(engine.getTrackFxApply(1)[0]!.applied).toBe(true);
    expect(engine.tracks.map((track) => track.getRecoverySnapshot().buffer)).toEqual(pcm);
    await candidate.dispose(); expect(nodes.every((node) => node.port.close.mock.calls.length === 1)).toBe(true);
  });
});


describe('Browser AutoRec authored Memory settings', () => {
  it('captures, restores and validates AutoRec semantic settings independently of live arms', async () => {
    const { engine, runtime, seed } = harness(); seed(1);
    engine.setBrowserAutoRecSettings({ enabled: true, sensitivity: 73 });
    const document = await runtime.capture();
    expect(document.semantics.fields['record.autoRecSw']).toMatchObject({ availability: 'supported', value: true });
    expect(document.semantics.fields['record.autoRecSens']).toMatchObject({ availability: 'supported', value: 73 });
    engine.setBrowserAutoRecSettings({ enabled: false, sensitivity: 50 });
    const candidate = await runtime.prepare(document, runtime.revision()); await candidate.commit(); await candidate.dispose();
    expect(engine.getBrowserAutoRecSettings()).toEqual({ enabled: true, sensitivity: 73 });
    document.semantics.fields['record.autoRecSens']!.value = 5;
    await expect(runtime.prepare(document, runtime.revision())).rejects.toThrow(/disagrees/);
  });
  it('opens older Memory envelopes with AutoRec disabled and rejects stale prepared settings', async () => {
    const { engine, runtime, seed } = harness(); seed(1);
    const document = await runtime.capture();
    delete (document.extensions.WEBRC.browserMemory as any).autoRec;
    delete document.semantics.fields['record.autoRecSw']; delete document.semantics.fields['record.autoRecSens'];
    engine.setBrowserAutoRecSettings({ enabled: true, sensitivity: 10 });
    const candidate = await runtime.prepare(document, runtime.revision()); await candidate.commit(); await candidate.dispose();
    expect(engine.getBrowserAutoRecSettings()).toEqual({ enabled: false, sensitivity: 50 });
    const stale = await runtime.prepare(document, runtime.revision());
    engine.setBrowserAutoRecSettings({ enabled: true, sensitivity: 20 });
    await expect(stale.commit()).rejects.toThrow(/changed/); await stale.dispose();
  });
});

describe('Browser Bounce authored Memory settings', () => {
  it('captures and restores the master switch and independent destination/source switches', async () => {
    const { engine, runtime, seed } = harness(); seed(1);
    engine.setBrowserBounceSettings({ bounceSw: true,
      bounceIn: [true, false, true, false, false], bounceTrack: [false, true, true, false, true] });
    const document = await runtime.capture();
    expect(document.semantics.fields['record.bounceSw']).toMatchObject({ availability: 'supported', value: true });
    expect(document.semantics.fields['track.1.bounceIn']).toMatchObject({ availability: 'supported', value: true });
    expect(document.semantics.fields['track.2.bounceTrack']).toMatchObject({ availability: 'supported', value: true });
    engine.setBrowserBounceSettings({ bounceSw: false,
      bounceIn: [false, false, false, false, false], bounceTrack: [false, false, false, false, false] });
    const candidate = await runtime.prepare(document, runtime.revision()); await candidate.commit(); await candidate.dispose();
    expect(engine.getBrowserBounceSettings()).toEqual({ bounceSw: true,
      bounceIn: [true, false, true, false, false], bounceTrack: [false, true, true, false, true] });
    document.semantics.fields['track.1.bounceIn']!.value = false;
    await expect(runtime.prepare(document, runtime.revision())).rejects.toThrow(/disagrees/);
  });

  it('opens legacy Memory without Bounce by defaulting every control off', async () => {
    const { engine, runtime, seed } = harness(); seed(1);
    const document = await runtime.capture();
    delete (document.extensions.WEBRC.browserMemory as any).bounce;
    for (const name of Object.keys(document.semantics.fields)) if (name.includes('bounce')) delete document.semantics.fields[name];
    engine.setBrowserBounceSettings({ bounceSw: true,
      bounceIn: [true, true, true, true, true], bounceTrack: [true, true, true, true, true] });
    const candidate = await runtime.prepare(document, runtime.revision()); await candidate.commit(); await candidate.dispose();
    expect(engine.getBrowserBounceSettings()).toEqual({ bounceSw: false,
      bounceIn: [false, false, false, false, false], bounceTrack: [false, false, false, false, false] });
  });
});
