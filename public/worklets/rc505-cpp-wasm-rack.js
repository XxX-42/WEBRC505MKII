import createRackRuntime from './rc505-browser-rack.mjs';

const maxFrames = 256;
const snapshotFrames = 4096;
const trackCount = 5;
const stateEveryBlocks = 16;
const transport = {
    record: 0, stop: 1, play: 2, overdub: 3, clear: 4, finish: 6,
};
const history = { clear: 0, undo: 1, redo: 2, markSet: 3, markClear: 4 };
const historyBusy = 4;
const operationStatus = ['idle', 'scheduled', 'applied', 'cancelled', 'rejected'];
const historyError = result => result === 2 ? 'The shared 512 MiB PCM history budget cannot retain this loop.'
    : result === 3 ? 'Browser WASM could not allocate the PCM history snapshot.' : undefined;

class Rc505CppWasmRack extends AudioWorkletProcessor {
    constructor({ processorOptions: options }) {
        super();
        this.rack = 0;
        this.failed = false;
        this.initialize(options).catch(error => {
            if (this.rack) this.api.rc505_destroy(this.rack);
            this.rack = 0;
            this.failed = true;
            this.port.postMessage({ type: 'failed', error: error instanceof Error ? error.message : String(error) });
        });
    }

    async initialize(options) {
        let memory;
        const memoryName = WebAssembly.Module.exports(options.module).find(entry => entry.kind === 'memory')?.name;
        const runtime = await createRackRuntime({
            instantiateWasm(imports, receive) {
                const instance = new WebAssembly.Instance(options.module, imports);
                memory = instance.exports[memoryName];
                receive(instance, options.module);
                return instance.exports;
            },
        });
        if (!(memory?.buffer instanceof SharedArrayBuffer)) throw new Error('C++ looper memory is not shared.');
        this.api = { memory };
        for (const key of Object.keys(runtime)) {
            if (key.startsWith('_rc505_')) this.api[key.slice(1)] = runtime[key];
        }
        this.rack = this.api.rc505_create(sampleRate, options.capacitySeconds);
        if (!this.rack) throw new Error('Could not prepare the C++ looper rack');
        this.inputPtr = this.api.rc505_input(this.rack);
        this.outputPtr = this.api.rc505_output(this.rack);
        this.snapshotPtr = this.api.rc505_snapshot(this.rack);
        this.split = options.split === true;
        this.staging = options.staging === true;
        this.rhythmEpoch = options.rhythmPhaseEpochBuffer ? new Int32Array(options.rhythmPhaseEpochBuffer) : null;
        this.gridEpochs = options.gridEpochBuffer ? new Int32Array(options.gridEpochBuffer) : null;
        this.clockReady = false;
        if (this.split) {
            this.processedPtr = this.api.rc505_processed_input(this.rack);
            this.rhythmPtr = this.api.rc505_rhythm_input(this.rack);
            this.trackPtrs = Array.from({ length: trackCount }, (_, track) => this.api.rc505_track_output(this.rack, track));
        }
        this.controlPtr = this.api.rc505_control(this.rack);
        this.buffer = null;
        this.block = 0;
        this.historyRequests = new Array(trackCount).fill(0);
        this.inputGateRequests = new Array(trackCount).fill(null);
        this.recoveryFence = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
        this.refreshViews();
        if (options.recover) this.restoreClosedRack(options.recover);
        this.port.onmessage = ({ data }) => {
            Atomics.store(this.recoveryFence, 0, 1);
            this.command(data);
            if (this.rack) {
                this.api.rc505_recovery_pcm(this.rack);
                Atomics.store(this.recoveryFence, 0, 0);
            }
        };
        const pointer = this.api.rc505_recovery_pcm(this.rack);
        this.port.postMessage({ type: 'ready', ...this.clockState(), tracks: this.trackState(), backend: 'cpp-wasm',
            recovery: { memory, pointer, fence: this.recoveryFence.buffer } });
    }

    restoreClosedRack({ tracks, controls }) {
        const { api, rack } = this;
        if (!this.split || !this.staging || tracks.length !== trackCount || controls.length !== trackCount) {
            throw new Error('C++ recovery requires a detached five-track rack.');
        }
        const copyHistory = (track, pcm, mark) => {
            if (!pcm.length) return;
            const pointer = api.rc505_write_history_recovery(rack, track, mark);
            if (!pointer) throw new Error(`Track ${track + 1} recovery has no history storage.`);
            new Float32Array(api.memory.buffer, pointer, pcm.length).set(pcm);
        };
        for (let track = 0; track < trackCount; ++track) {
            const { state, pcm, undoPcm, markPcm, undoCapacityFrames, undoFirstFrame, historyFlags, markGeneration } = tracks[track];
            const { oneShot, reverse, dubMode, applyFx, source } = controls[track];
            if (state.frames * 2 !== pcm.length || undoPcm.length % 2 || markPcm.length % 2) {
                throw new Error(`Track ${track + 1} recovery PCM has invalid dimensions.`);
            }
            if (!api.rc505_stage_input_fx(rack, track, applyFx) ||
                !api.rc505_track_configuration(rack, track, oneShot, reverse, dubMode, -1)) {
                throw new Error(`Track ${track + 1} recovery rejected its routing or settings.`);
            }
            const pitch = state.pitch;
            if (pitch.mode !== 0 && !api.rc505_configure_track_pitch(rack, track, pitch.mode, pitch.semitones,
                pitch.minimumFrequencyHz, pitch.maximumFrequencyHz, pitch.tonalityLimitHz, 0)) {
                throw new Error(`Track ${track + 1} recovery rejected its playback pitch settings.`);
            }
            if (!this.configureSource(track, source)) throw new Error(`Track ${track + 1} recovery rejected its source reader.`);
            this.refreshViews();
            for (let offset = 0; offset < state.frames; offset += snapshotFrames) {
                const end = Math.min(offset + snapshotFrames, state.frames);
                this.snapshot.set(pcm.subarray(offset * 2, end * 2));
                if (!api.rc505_import_slice(rack, track, offset, end - offset)) {
                    throw new Error(`Track ${track + 1} recovery rejected its loop PCM.`);
                }
            }
            if (!api.rc505_prepare_history_recovery(rack, track, undoCapacityFrames, undoPcm.length / 2,
                undoFirstFrame, markPcm.length / 2, historyFlags, markGeneration)) {
                throw new Error(`Track ${track + 1} recovery rejected its Undo or Mark state.`);
            }
            copyHistory(track, undoPcm, false);
            copyHistory(track, markPcm, true);
        }
        if (!api.rc505_import_commit(rack)) throw new Error('C++ recovery did not publish all five loops.');
        this.staging = false;
    }

    refreshViews() {
        const buffer = this.api.memory.buffer;
        if (buffer === this.buffer) return;
        this.buffer = buffer;
        this.input = new Float32Array(buffer, this.inputPtr, maxFrames * 2);
        this.output = new Float32Array(buffer, this.outputPtr, maxFrames * 2);
        this.snapshot = new Float32Array(buffer, this.snapshotPtr, snapshotFrames * 2);
        if (this.split) {
            this.processed = new Float32Array(buffer, this.processedPtr, maxFrames * 2);
            this.rhythmInput = new Float32Array(buffer, this.rhythmPtr, maxFrames * 2);
            this.playback = this.trackPtrs.map(ptr => new Float32Array(buffer, ptr, maxFrames * 2));
        }
        this.text = new Uint8Array(buffer, this.controlPtr, 128);
    }

    controlString(key) {
        this.refreshViews();
        if (typeof key !== 'string' || key.length >= this.text.length || !/^[a-zA-Z0-9_.]*$/.test(key)) {
            throw new Error('Invalid WASM catalog control');
        }
        for (let i = 0; i < key.length; i++) this.text[i] = key.charCodeAt(i);
        this.text[key.length] = 0;
        return this.controlPtr;
    }

    configureSource(track, { mode, bpm, beats, crossfade, speed, mix, motorReturn, brake }) {
        if (!Number.isInteger(track) || track < 0 || track >= trackCount ||
            !Number.isInteger(mode) || ![bpm, beats, crossfade, speed, mix, motorReturn, brake].every(Number.isFinite)) return false;
        return this.api.rc505_source_configuration(this.rack, track, mode, bpm, beats, crossfade,
            speed, mix, motorReturn, brake);
    }

    configureRc505({ values, bpm, beatsPerBar = 4, rhythmOrigin = -1, externalClock = false, originalBpms,
        quantize = false, recToDub = false }) {
        const { api, rack } = this;
        if (!Array.isArray(values) || values.length !== api.rc505_settings_size() ||
            !values.every(value => Number.isInteger(value) && (value | 0) === value) ||
            !Number.isFinite(bpm) || !Number.isFinite(beatsPerBar) || !Number.isSafeInteger(rhythmOrigin) ||
            (originalBpms !== undefined && (!Array.isArray(originalBpms) || originalBpms.length !== trackCount ||
                !originalBpms.every(Number.isFinite)))) return;
        const staged = new Int32Array(api.memory.buffer, api.rc505_settings_buffer(rack), values.length);
        staged.set(values);
        if (!api.rc505_apply_settings(rack, bpm, beatsPerBar, rhythmOrigin, externalClock === true,
            quantize === true, recToDub === true, originalBpms !== undefined, ...(originalBpms ?? [0, 0, 0, 0, 0]))) return;
        return Array.from(staged);
    }

    clockState() {
        const { api, rack } = this;
        return { frame: api.rc505_frame(rack), beat: api.rc505_beat(rack), bpm: api.rc505_bpm(rack) };
    }

    trackState() {
        const { api, rack } = this;
        const totalHistoryBytes = api.rc505_history_total(rack);
        return Array.from({ length: trackCount }, (_, track) => {
            const flags = api.rc505_history_flags(rack, track);
            return {
                state: api.rc505_state(rack, track),
                frames: api.rc505_length(rack, track),
                revision: api.rc505_revision(rack, track) >>> 0,
                playhead: api.rc505_playhead(rack, track),
                pending: api.rc505_pending(rack, track),
                pendingFrame: api.rc505_pending_frame(rack, track),
                stopPending: api.rc505_stop_pending(rack, track),
                originalBpm: api.rc505_original_bpm(rack, track),
                estimatedBpm: api.rc505_estimated_bpm(rack, track),
                tempoRatio: api.rc505_tempo_ratio(rack, track),
                tempoPending: !!api.rc505_tempo_pending(rack, track),
                operationId: api.rc505_operation_id(rack, track),
                operationStatus: operationStatus[api.rc505_operation_status(rack, track)],
                appliedFrame: api.rc505_applied_frame(rack, track),
                autoFinishFrame: api.rc505_auto_finish_frame(rack, track),
                autoRecArmed: !!api.rc505_auto_record_armed(rack, track),
                recordingStart: api.rc505_recording_start(rack, track),
                recordingEnd: api.rc505_recording_end(rack, track),
                recordingAligned: !!api.rc505_recording_aligned(rack, track),
                gridLost: !!api.rc505_grid_lost(rack, track),
                peak: api.rc505_peak(rack, track),
                rms: api.rc505_rms(rack, track),
                canUndo: !!(flags & 1),
                canRedo: !!(flags & 2),
                historyBusy: !!(flags & historyBusy),
                hasMark: !!(flags & 8),
                canSetMark: !!(flags & 16),
                committedOverdub: !!(flags & 32),
                historyBytes: api.rc505_history_retained(rack, track),
                markBytes: api.rc505_mark_retained(rack, track),
                markGeneration: api.rc505_mark_generation(rack, track),
                totalHistoryBytes,
                sourceMode: api.rc505_source_mode(rack, track),
                sourceStatus: api.rc505_source_status(rack, track),
                pitch: {
                    mode: api.rc505_track_pitch_mode(rack, track),
                    status: api.rc505_track_pitch_status(rack, track),
                    latency: api.rc505_track_pitch_latency(rack, track),
                    semitones: api.rc505_track_pitch_semitones(rack, track),
                    minimumFrequencyHz: api.rc505_track_pitch_minimum(rack, track),
                    maximumFrequencyHz: api.rc505_track_pitch_maximum(rack, track),
                    tonalityLimitHz: api.rc505_track_pitch_tonality(rack, track),
                },
            };
        });
    }

    syncGridEpochs() {
        const epochs = this.gridEpochs;
        if (!epochs) return;
        const phase = this.rhythmEpoch;
        const ticket = phase?.length >= 6 ? Atomics.load(phase, 4) : 0;
        const epoch = phase ? Atomics.load(phase, 0) : 0;
        const currentRhythm = !ticket || (Atomics.load(phase, 5) === ticket && Atomics.load(phase, 4) === ticket) ? epoch : 0;
        this.api.rc505_set_grid_epochs(this.rack, currentRhythm,
            Atomics.load(epochs, 0), Atomics.load(epochs, 1), Atomics.load(epochs, 2),
            Atomics.load(epochs, 3), Atomics.load(epochs, 4), Atomics.load(epochs, 5));
    }

    command(message) {
        if (!this.rack || !message) return;
        const { api, rack } = this;
        let ok = false;
        let error;
        let pcm;
        let rc505Settings;
        try {
            switch (message.type) {
                case 'dispose':
                    api.rc505_destroy(rack);
                    this.rack = 0;
                    return;
                case 'rc505Settings':
                    rc505Settings = this.configureRc505(message);
                    ok = !!rc505Settings;
                    if (!ok) error = 'C++ rejected the track sync or playback settings.';
                    break;
                case 'transport':
                    if (Object.hasOwn(transport, message.action) && Number.isInteger(message.track) &&
                        message.track >= 0 && message.track < trackCount) {
                        this.syncGridEpochs();
                        ok = message.sampleFrame === undefined
                            ? api.rc505_transport(rack, message.track, transport[message.action], message.bounceMask ?? 0,
                                message.overdub === true, message.forceImmediate === true, message.id)
                            : api.rc505_schedule(rack, message.track, transport[message.action], message.sampleFrame);
                        if (!ok && (message.action === 'overdub' || message.action === 'finish')) {
                            error = historyError(api.rc505_history_result(rack, message.track));
                        }
                    }
                    break;
                case 'history': {
                    const { track, action } = message;
                    if (!Number.isInteger(track) || track < 0 || track >= trackCount || !Object.hasOwn(history, action)) break;
                    const result = api.rc505_history_begin(rack, track, history[action]);
                    ok = result === 1;
                    error = historyError(result);
                    if (ok && (api.rc505_history_flags(rack, track) & historyBusy)) {
                        this.historyRequests[track] = message.id;
                        this.port.postMessage({ type: 'state', ...this.clockState(), tracks: this.trackState() });
                        return;
                    }
                    break;
                }
                case 'autoRecord': {
                    const { track, threshold, trackEpoch } = message;
                    if (!this.clockReady || !this.gridEpochs || !Number.isInteger(track) || track < 0 || track >= trackCount) break;
                    this.syncGridEpochs();
                    ok = api.rc505_arm_auto_record(rack, track, threshold, trackEpoch, message.bounceMask ?? 0, message.id);
                    break;
                }
                case 'transportBatch':
                    if ((message.action === 'play' || message.action === 'stop') &&
                        Array.isArray(message.tracks) && message.tracks.length > 0 &&
                        message.tracks.every(track => Number.isInteger(track) && track >= 0 && track < trackCount) &&
                        new Set(message.tracks).size === message.tracks.length) {
                        this.syncGridEpochs();
                        const mask = message.tracks.reduce((bits, track) => bits | (1 << track), 0);
                        ok = api.rc505_batch(rack, mask, message.action === 'play', message.all !== false,
                            message.forceImmediate === true, message.id);
                        if (!ok) error = 'Track state changed before the ALL command could be applied.';
                    }
                    break;
                case 'quantized': {
                    if (!this.clockReady || !this.gridEpochs || !Number.isInteger(message.track) || message.track < 0 ||
                        message.track >= trackCount || !['record', 'finish'].includes(message.action)) break;
                    const { grid, track, action, overdub } = message;
                    const op = transport[action];
                    this.syncGridEpochs();
                    if (Atomics.load(this.gridEpochs, track + 1) !== message.trackEpoch ||
                        (grid.kind === 'master' && Atomics.load(this.gridEpochs, 0) !== message.masterEpoch)) {
                        error = 'The loop clock settings changed before the quantized command was received.';
                        break;
                    }
                    ok = grid.kind === 'rhythm'
                        ? api.rc505_schedule_rhythm(rack, track, op, overdub, grid.epoch,
                            grid.originFrame, grid.numerator, grid.bpm, message.bounceMask ?? 0)
                        : api.rc505_schedule_master(rack, track, op, overdub, grid.track, grid.measures, message.bounceMask ?? 0);
                    if (!ok) error = historyError(api.rc505_history_result(rack, track))
                        ?? 'The audio clock changed before the quantized command could be scheduled.';
                    break;
                }
                case 'trackConfig':
                    ok = api.rc505_track_configuration(rack, message.track, message.oneShot, message.reverse,
                        message.dubMode, -1);
                    break;
                case 'pitchConfig': {
                    const { track, mode, semitones, minimumFrequencyHz, maximumFrequencyHz, tonalityLimitHz } = message;
                    ok = Number.isInteger(track) && Number.isInteger(mode) && api.rc505_configure_track_pitch(
                        rack, track, mode, semitones, minimumFrequencyHz, maximumFrequencyHz, tonalityLimitHz,
                        message.disableMode ?? 0);
                    if (!ok) error = 'The C++ track pitch processor rejected these settings.';
                    break;
                }
                case 'sourceConfig':
                    ok = this.configureSource(message.track, message);
                    if (!ok) error = 'The C++ loop source reader rejected these settings.';
                    break;
                case 'stageInputFx':
                    ok = this.staging && api.rc505_stage_input_fx(rack, message.track, message.enabled);
                    break;
                case 'scheduleInputFx': {
                    const { id, track, enabled, sampleFrame } = message;
                    if (!this.clockReady || !Number.isInteger(track) || track < 0 || track >= trackCount ||
                        typeof enabled !== 'boolean' || !Number.isSafeInteger(sampleFrame)) break;
                    ok = api.rc505_schedule_input_fx(rack, track, enabled, sampleFrame);
                    if (ok) {
                        this.inputGateRequests[track] = { id, sampleFrame };
                        return;
                    }
                    error = 'The C++ input route could not reserve its requested sample frame.';
                    break;
                }
                case 'inspect':
                    ok = true;
                    break;
                case 'importSlice': {
                    const { track, firstFrame, frames, scratch } = message;
                    if (!this.staging || !Number.isInteger(track) || track < 0 || track >= trackCount ||
                        !Number.isSafeInteger(firstFrame) || firstFrame < 0 || firstFrame > 0xffffffff ||
                        !Number.isInteger(frames) || frames <= 0 || frames > snapshotFrames ||
                        !(scratch instanceof ArrayBuffer) || scratch.byteLength !== snapshotFrames * 2 * 4) break;
                    this.refreshViews();
                    const source = new Float32Array(scratch, 0, frames * 2);
                    if (!source.every(Number.isFinite)) break;
                    this.snapshot.set(source);
                    ok = api.rc505_import_slice(rack, track, firstFrame, frames);
                    if (ok) pcm = scratch;
                    break;
                }
                case 'finishImport':
                    ok = this.staging && api.rc505_import_commit(rack);
                    if (ok) this.staging = false;
                    break;
                case 'snapshot': {
                    const { track, revision, firstFrame, frames, scratch } = message;
                    if (!Number.isInteger(firstFrame) || firstFrame < 0 ||
                        !Number.isInteger(frames) || frames <= 0 || frames > snapshotFrames ||
                        !(scratch instanceof ArrayBuffer) || scratch.byteLength !== snapshotFrames * 2 * 4) break;
                    ok = api.rc505_snapshot_slice(rack, track, revision, firstFrame, frames);
                    if (!ok) {
                        error = 'The track changed while project audio was being exported.';
                        break;
                    }
                    this.refreshViews();
                    new Float32Array(scratch).set(this.snapshot);
                    pcm = scratch;
                    break;
                }
                case 'monitor':
                    api.rc505_monitor(rack, message.enabled);
                    ok = true;
                    break;
                case 'mix':
                    ok = api.rc505_mix(rack, message.track, message.gain, message.pan, message.applyShared);
                    break;
                case 'master':
                    ok = api.rc505_master(rack, message.gain);
                    break;
                case 'rhythm':
                    ok = api.rc505_rhythm(rack, message.bpm, message.pattern, message.kit, message.level, message.enabled);
                    break;
                case 'effect':
                    ok = api.rc505_effect(rack, message.bank, message.slot,
                        this.controlString(message.effectId), message.bypassed);
                    break;
                case 'parameter':
                    ok = api.rc505_parameter(rack, message.bank, message.slot,
                        this.controlString(message.key), message.value);
                    break;
                case 'bypass':
                    ok = api.rc505_bypass(rack, message.bank, message.slot, message.bypassed);
                    break;
            }
        } catch (failure) {
            error = failure.message;
        }
        const receipt = { type: 'ack', id: message.id, ok: !!ok, error, ...this.clockState(),
            tracks: this.trackState(), pcm, rc505Settings };
        if (pcm) this.port.postMessage(receipt, [pcm]);
        else this.port.postMessage(receipt);
    }

    process(inputs, outputs) {
        if (!this.rack) return !this.failed;
        if (this.staging) return true;
        const output = outputs[0];
        if (!output?.[0]) return true;
        Atomics.store(this.recoveryFence, 0, 1);
        if (this.split) {
            if (!this.clockReady || this.api.rc505_frame(this.rack) !== currentFrame) this.api.rc505_align_clock(this.rack, currentFrame);
            this.clockReady = true;
            this.syncGridEpochs();
        }
        const input = inputs[0];
        const processed = this.split ? inputs[1] : null;
        const rhythm = this.split ? inputs[2] : null;
        const left = output[0];
        const right = output[1];
        this.refreshViews();
        for (let offset = 0; offset < left.length; offset += maxFrames) {
            const frames = Math.min(left.length - offset, maxFrames);
            for (let i = 0; i < frames; i++) {
                this.input[2 * i] = input?.[0]?.[offset + i] ?? 0;
                this.input[2 * i + 1] = (input?.[1] ?? input?.[0])?.[offset + i] ?? 0;
                if (this.split) {
                    this.processed[2 * i] = processed?.[0]?.[offset + i] ?? 0;
                    this.processed[2 * i + 1] = (processed?.[1] ?? processed?.[0])?.[offset + i] ?? 0;
                    this.rhythmInput[2 * i] = rhythm?.[0]?.[offset + i] ?? 0;
                    this.rhythmInput[2 * i + 1] = (rhythm?.[1] ?? rhythm?.[0])?.[offset + i] ?? 0;
                }
            }
            if (this.split) {
                this.api.rc505_render_tracks(this.rack, frames);
                for (let track = 0; track < trackCount; track++) {
                    const target = outputs[track];
                    if (!target?.[0]) continue;
                    const samples = this.playback[track];
                    for (let i = 0; i < frames; i++) {
                        target[0][offset + i] = samples[2 * i];
                        if (target[1]) target[1][offset + i] = samples[2 * i + 1];
                    }
                }
            } else {
                this.api.rc505_render(this.rack, frames);
                for (let i = 0; i < frames; i++) {
                    left[offset + i] = this.output[2 * i];
                    if (right) right[offset + i] = this.output[2 * i + 1];
                }
            }
        }
        this.api.rc505_recovery_pcm(this.rack);
        Atomics.store(this.recoveryFence, 0, 0);
        for (let track = 0; track < trackCount; track++) {
            const gate = this.inputGateRequests[track];
            if (gate && !this.api.rc505_input_fx_pending(this.rack, track)) {
                this.inputGateRequests[track] = null;
                const appliedFrame = this.api.rc505_input_fx_applied_frame(this.rack, track);
                const ok = appliedFrame === gate.sampleFrame;
                this.port.postMessage({ type: 'ack', id: gate.id, ok, appliedFrame,
                    error: ok ? undefined : 'The C++ input route missed its requested sample frame.',
                    ...this.clockState(), tracks: this.trackState() });
            }
            const id = this.historyRequests[track];
            if (!id || (this.api.rc505_history_flags(this.rack, track) & historyBusy)) continue;
            this.historyRequests[track] = 0;
            const ok = !!this.api.rc505_history_succeeded(this.rack, track);
            this.port.postMessage({ type: 'ack', id, ok, error: ok ? undefined : 'PCM history copy could not finish.',
                ...this.clockState(), tracks: this.trackState() });
        }
        if (++this.block === stateEveryBlocks) {
            this.port.postMessage({ type: 'state', ...this.clockState(), tracks: this.trackState() });
            this.block = 0;
        }
        return true;
    }
}

registerProcessor('rc505-cpp-wasm-rack', Rc505CppWasmRack);
