import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserAudioEngine } from '../../src/audio/BrowserAudioEngine';
import { configureBrowserRc505 } from '../../src/audio/BrowserRc505Transport';
import { defaultRc505Settings, packRc505Settings } from '../../src/audio/rc505Settings';
import type { BrowserWasmCommand, BrowserWasmRack, BrowserWasmTrackState } from '../../src/audio/wasm/BrowserWasmRack';
import { Transport } from '../../src/core/Transport';
import { createMockAudioContext } from '../helpers/audioTestUtils';

function harness() {
    const context = createMockAudioContext();
    const engine = new BrowserAudioEngine({ context, loadDevicePreferences: false, deferTransportBpmChangeSubscription: true });
    const command = vi.fn(async (request: BrowserWasmCommand) => ({
        rc505Settings: request.type === 'rc505Settings' ? [...request.values] : undefined,
        tracks: [{ revision: 5, frames: 0 }],
    }));
    const rack = {
        command, node: context.createGain(), invalidateGrid: vi.fn(),
        getClock: () => ({ frame: context.currentTime * context.sampleRate - context.sampleRate, beat: 6, bpm: 90 }),
    } as unknown as BrowserWasmRack;
    Object.assign(engine, { wasmRack: rack });
    for (const track of engine.tracks) track.attachWasmTransport(rack);
    const track = engine.tracks[1]!;
    const publish = (patch: Partial<BrowserWasmTrackState>) => track.adoptWasmTransportState({
        state: 0, frames: 0, pending: -1, pitch: { mode: 0 }, operationStatus: 'idle',
        ...patch,
    } as BrowserWasmTrackState);
    publish({});
    return { engine, track, command, rack, publish };
}

beforeEach(() => {
    const clock = Transport.getInstance();
    clock.stop();
    clock.resetMasterTrack();
    clock.setBpm(120);
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); Transport.getInstance().stop(); });

describe('WASM RC-505 Browser control adapter', () => {
    it('publishes only confirmed settings and keeps the older Memory fields consistent', async () => {
        const { engine, track, command } = harness();
        const settings = engine.getRc505Settings()!;
        Object.assign(settings.tracks[1]!, { startMode: 1, stopMode: 2, loopSync: 1, tempoSync: 1, measure: -3 });
        expect(engine.getRc505Settings()).toEqual(defaultRc505Settings());
        const pending = engine.setRc505Settings(settings);
        expect(engine.hasPendingRc505Settings()).toBe(true);
        expect(track.track.startMode).toBe('IMMEDIATE');
        expect(await pending).toBe(true);
        expect(engine.hasPendingRc505Settings()).toBe(false);
        expect(track.track).toMatchObject({ startMode: 'FADE', stopMode: 'LOOP', loopSyncSw: 'ON', tempoSyncSw: 'ON',
            measure: { type: 'NOTE', value: '1/4' } });
        expect(engine.captureMemoryConfiguration().rc505Settings).toEqual(packRc505Settings(settings));
        const invalid = { ...settings, allStart: 32 };
        expect(await engine.setRc505Settings(invalid)).toBe(false);
        expect(command).toHaveBeenCalledOnce();
        command.mockResolvedValueOnce({ rc505Settings: [], tracks: [] });
        await expect(engine.setRc505Settings(defaultRc505Settings())).rejects.toThrow(/confirm/);
        expect(engine.getRc505Settings()).toEqual(settings);
    });

    it('serializes REC and playback changes before coalesced external-clock updates', async () => {
        const { engine, command } = harness();
        const settings = { ...defaultRc505Settings(), fadeIn: 6 };
        const applied = engine.setRc505Settings(settings);
        const rec = engine.setRecordPlaySettings({ recAction: 'REC->DUB', quantize: 'OFF' });
        engine.setRc505ExternalClock(true, 1030);
        engine.setRc505ExternalClock(true, 1048);
        expect(command).toHaveBeenCalledOnce();
        await Promise.all([applied, rec]);
        expect(command).toHaveBeenCalledTimes(3);
        expect(command).toHaveBeenLastCalledWith(expect.objectContaining({
            type: 'rc505Settings', values: packRc505Settings(settings), externalClock: true, rhythmOrigin: 1048,
            recToDub: true, quantize: false, bpm: 120, beatsPerBar: 4,
        }));
        expect(engine.getRecordPlaySettings().recAction).toBe('REC->DUB');
    });

    it('carries known tempos only during import and keeps legacy unknown tempos distinct', async () => {
        const { rack, command, publish, track } = harness();
        await configureBrowserRc505(rack, defaultRc505Settings(), { recAction: 'REC->PLAY', quantize: 'MEASURE' },
            { bpm: 112.3, beatsPerBar: 3.5 }, [0, 90, 0, 133.3, 0]);
        expect(command).toHaveBeenCalledWith(expect.objectContaining({
            originalBpms: [0, 90, 0, 133.3, 0], bpm: 112.3, beatsPerBar: 3.5,
        }));
        publish({ state: 2, frames: 44100, originalBpm: 90 });
        expect(track.originalRecordingBpm).toBe(90);
        publish({ state: 2, frames: 44100, originalBpm: 0 });
        expect(track.originalRecordingBpm).toBeNull();
    });

    it('ignores an acknowledgement from a rack replaced before its reply', async () => {
        const { engine, track } = harness();
        const settings = defaultRc505Settings();
        settings.tracks[1]!.startMode = 1;
        const update = engine.setRc505Settings(settings);
        Object.assign(engine, { wasmRack: null });
        await expect(update).rejects.toThrow(/rack changed/);
        expect(track.track.startMode).toBe('IMMEDIATE');
        expect(engine.getRc505Settings()).toBeNull();
        expect(await engine.setRc505Settings(settings)).toBe(false);
    });

    it('adopts the renderer estimate once on first free take and leaves subsequent tempo changes intact', () => {
        const { track, publish } = harness();
        const clock = Transport.getInstance();
        publish({ state: 1 });
        const first = { state: 3, frames: 96000, originalBpm: 110.25, estimatedBpm: 110.25 } as const;
        publish(first);
        expect(clock.bpm).toBe(110.25);
        expect(track.originalRecordingBpm).toBe(110.25);
        clock.setBpm(132);
        publish(first);
        expect(clock.bpm).toBe(132);
        expect(track.originalRecordingBpm).toBe(110.25);
    });

    it('only uses an acknowledged rhythm epoch for an absolute frame anchor', async () => {
        const { engine, command } = harness();
        vi.spyOn(engine.rhythmEngine, 'isRunning', 'get').mockReturnValue(true);
        vi.spyOn(engine.rhythmEngine, 'measurePhaseSnapshot', 'get').mockReturnValue({
            epoch: 7, stepsPerBar: 14, originFrame: 1024,
        } as NonNullable<typeof engine.rhythmEngine.measurePhaseSnapshot>);
        const current = vi.spyOn(engine, 'isBrowserRhythmPhaseEpochCurrent').mockReturnValue(false);
        await engine.setRc505Settings(defaultRc505Settings());
        expect(command).toHaveBeenLastCalledWith(expect.objectContaining({ rhythmOrigin: -1, beatsPerBar: 4 }));
        current.mockReturnValue(true);
        await engine.setRc505Settings(defaultRc505Settings());
        expect(command).toHaveBeenLastCalledWith(expect.objectContaining({ rhythmOrigin: 1024, beatsPerBar: 3.5 }));
    });

    it('leaves quantization and slow bar scheduling to C++ and permits rhythm-only recording without a microphone', async () => {
        vi.useFakeTimers();
        const { engine, command, publish, track } = harness();
        Transport.getInstance().setBpm(40);
        const input = vi.spyOn(engine, 'getInputStream').mockRejectedValue(new Error('no device'));
        const settings = defaultRc505Settings();
        Object.assign(settings.tracks[1]!, { inputMask: 64, loopSync: 1, loopMode: 1 });
        await engine.setRc505Settings(settings);
        await track.triggerRecord();
        expect(input).not.toHaveBeenCalled();
        expect(command).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'transport', track: 1, action: 'record' }));
        publish({ pending: 0, pendingFrame: 264600, operationId: 9, operationStatus: 'scheduled' });
        vi.advanceTimersByTime(6100);
        expect(track.state).toBe('REC_STANDBY');
        expect(engine.hasPendingRc505Settings()).toBe(true);
        publish({ state: 1, operationId: 9, operationStatus: 'applied', appliedFrame: 264600 });
        expect(track.state).toBe('RECORDING');
        const sent = command.mock.calls.length;
        track.handleInputUnavailable('Disconnected unused microphone');
        expect(command).toHaveBeenCalledTimes(sent);
        await track.triggerRecord();
        expect(command).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'transport', action: 'finish' }));
        publish({ state: 3, frames: 264600, originalBpm: 40 });
        expect(track.originalRecordingBpm).toBe(40);
        expect(Transport.getInstance().bpm).toBe(40);
        expect(engine.getRc505MidiClock()).toMatchObject({ beat: 7.5, bpm: 90, running: true });
    });

    it('passes ALL masks in both directions even when the UI still sees a scheduled PLAY', async () => {
        const { engine, command, publish } = harness();
        await engine.setRc505Settings({ ...defaultRc505Settings(), allStart: 3, allStop: 2 });
        for (const track of engine.tracks) track.state = 'STOPPED';
        engine.playAllTracks();
        expect(command).toHaveBeenLastCalledWith({ type: 'transportBatch', action: 'play', tracks: [0, 1], forceImmediate: false, all: true });
        publish({ state: 2, frames: 50, operationStatus: 'scheduled', pendingFrame: 265000 });
        engine.stopAllTracks(true);
        expect(command).toHaveBeenLastCalledWith({ type: 'transportBatch', action: 'stop', tracks: [1], forceImmediate: true, all: true });
        engine.playAllTracks(true, false);
        expect(command).toHaveBeenLastCalledWith({ type: 'transportBatch', action: 'play', tracks: [0, 1, 2, 3, 4], forceImmediate: true, all: false });
    });

    it.each([[1, 'FADE'], [2, 'LOOP']] as const)('reports pending stop %i and prevents overdub before requesting input', async (mode, label) => {
        const { engine, track, publish, command } = harness();
        const input = vi.spyOn(engine, 'getInputStream');
        publish({ state: 3, frames: 22050, stopPending: mode });
        expect(track.pendingStopMode).toBe(label);
        await expect(track.triggerRecord()).rejects.toThrow(/stopping/);
        expect(input).not.toHaveBeenCalled();
        await track.triggerStop();
        expect(command).toHaveBeenLastCalledWith({ type: 'transport', track: 1, action: 'stop' });
    });

    it('does not let a delayed pre-play configuration start audio after clear and re-record', async () => {
        const { track, engine, command, publish } = harness();
        const settings = defaultRc505Settings();
        settings.tracks[1]!.inputMask = 64;
        await engine.setRc505Settings(settings);
        publish({ state: 2, frames: 16000 });
        let release!: () => void;
        command.mockImplementationOnce(() => new Promise(resolve => {
            release = () => resolve({ rc505Settings: undefined, tracks: [] });
        }));
        const play = track.play();
        await track.clear();
        publish({ state: 0 });
        await track.triggerRecord();
        release();
        await play;
        expect(command.mock.calls.filter(([q]) => q.type === 'transport').map(([q]) => q)).toEqual([
            expect.objectContaining({ action: 'record' }),
        ]);
    });

    it('keeps old track modes when rejected and reports approved one-shot and dub modes immediately', async () => {
        const { track, command } = harness();
        command.mockRejectedValueOnce(new Error('busy'));
        await expect(track.setWasmTrackMode({ oneShot: 'ON' })).rejects.toThrow(/busy/);
        expect(track.track.oneShot).toBe('OFF');
        await track.setWasmTrackMode({ oneShot: 'ON', dubMode: 'REPLACE2' });
        expect(command).toHaveBeenLastCalledWith({ type: 'trackConfig', track: 1, reverse: false, oneShot: true, dubMode: 2 });
        expect(track.track).toMatchObject({ oneShot: 'ON', dubMode: 'REPLACE2' });
    });
});
