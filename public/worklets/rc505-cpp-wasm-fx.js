const MAX_RENDER_FRAMES = 256;
const CONTROL_BYTES = 128;
const ROBOT_MODE_REASONS = [
    'stable-voiced', 'unvoiced', 'unstable-f0', 'low-confidence',
    'source-frequency-out-of-range', 'source-frequency-out-of-range',
    'target-shift-out-of-range', 'formant-control-active', 'formant-control-active', 'low-confidence',
];

class Rc505CppWasmFx extends AudioWorkletProcessor {
    constructor({ processorOptions: options }) {
        super();
        this.dsp = instantiateRc505Dsp(options.module);
        this.handle = this.dsp.rc505_stream_create(sampleRate);
        if (!this.handle) throw new Error('Could not prepare C++ FX');
        this.samplePointer = this.dsp.rc505_stream_samples(this.handle);
        this.hasCarrierInput = options.effectId === 'vocoder';
        this.reportsHarmony = options.effectId === 'hrm_auto_m';
        this.reportsRobot = options.effectId === 'robot';
        this.robotMode = -1;
        this.acceptsMidi = this.reportsHarmony || options.effectId === 'osc_voc_m';
        this.effectId = options.effectId;
        this.algorithm = options.algorithm ?? options.effectId;
        this.reportApplied = options.reportApplied === true;
        this.lastRevision = 0;
        this.pendingApplied = null;
        this.officialControls = {};
        this.held = 0;
        this.voices = 0;
        this.targets = [-128, -128];
        this.carrierPointer = this.hasCarrierInput ? this.dsp.rc505_stream_carrier_samples(this.handle) : 0;
        this.controlPointer = this.dsp.rc505_stream_control(this.handle);
        this.buffer = null;
        this.setControl(options.effectId);
        if (!this.dsp.rc505_stream_effect(this.handle)) throw new Error(`Could not prepare ${options.effectId}`);
        this.configure(options.parameters, 0);
        this.dsp.rc505_stream_bypass(this.handle, options.bypassed, 0);
        if (this.acceptsMidi) this.dsp.rc505_stream_midi_clock(this.handle, currentFrame);
        this.port.onmessage = ({ data }) => {
            if (!this.handle) return;
            if (data?.type === 'configure') {
                const revision = data.revision ?? (this.reportApplied ? this.lastRevision + 1 : undefined);
                this.configure(data.parameters, 128, revision);
            }
            else if (data?.type === 'set-bypass') {
                this.dsp.rc505_stream_bypass(this.handle, data.value, data.rampFrames ?? 128);
            } else if (data?.type === 'dispose') {
                if (this.handle) this.dsp.rc505_stream_destroy(this.handle);
                this.handle = 0;
                this.dsp = this.samples = this.carrier = this.control = this.buffer = null;
                this.port.postMessage({ type: 'disposed' });
            } else if (data?.type === 'reset' && this.handle) {
                this.dsp.rc505_stream_reset(this.handle);
                if (this.acceptsMidi) this.dsp.rc505_stream_midi_clock(this.handle, currentFrame);
            } else if (this.acceptsMidi && this.handle) {
                this.scheduleMidi(data);
            }
        };
        this.port.postMessage({
            type: 'ready', backend: 'cpp-wasm',
            latencySamples: this.dsp.rc505_stream_latency(this.handle),
            heapBytes: this.dsp.memory.buffer.byteLength,
        });
        if (this.reportsRobot) this.reportRobot(currentFrame);
    }

    scheduleMidi(event) {
        const type = event?.type === 'midi-note-on' ? 1 :
            event?.type === 'midi-note-off' ? 2 : event?.type === 'midi-all-notes-off' ? 3 : 0;
        if (!type) return;
        if (this.dsp.rc505_stream_midi_event(this.handle, event.frame, type,
            event.channel ?? 1, event.note ?? 0, event.velocity ?? 0)) {
            this.port.postMessage({ type: 'midi-event-queued', frame: event.frame, ...(type === 3 ? { panic: true } : {}) });
        } else {
            this.port.postMessage({ type: 'midi-rejected', message: `C++ ${this.effectId} MIDI event was rejected.` });
        }
    }

    reportHarmony(frame) {
        const activeNoteCount = this.dsp.rc505_stream_hrm_held(this.handle);
        const voiceCount = this.dsp.rc505_stream_hrm_voices(this.handle);
        const target1 = this.dsp.rc505_stream_hrm_target(this.handle, 0);
        const target2 = this.dsp.rc505_stream_hrm_target(this.handle, 1);
        if (activeNoteCount === this.held && voiceCount === this.voices &&
            Math.abs(target1 - this.targets[0]) < 0.01 && Math.abs(target2 - this.targets[1]) < 0.01) return;
        this.held = activeNoteCount;
        this.voices = voiceCount;
        this.targets[0] = target1;
        this.targets[1] = target2;
        this.port.postMessage({ type: 'hrm-auto-target', frame, activeNoteCount, voiceCount, target1, target2 });
    }

    reportRobot(frame) {
        const mode = this.dsp.rc505_stream_robot_mode(this.handle);
        if (mode === this.robotMode) return;
        this.robotMode = mode;
        this.port.postMessage({
            type: 'robot-mode', frame,
            mode: mode === 0 ? 'psola' : 'signalsmith',
            reason: ROBOT_MODE_REASONS[mode],
            trackerLatencyFrames: this.dsp.rc505_stream_robot_tracker_latency(this.handle),
            psolaLatencySamples: this.dsp.rc505_stream_robot_psola_latency(this.handle),
            signalsmithLatencySamples: this.dsp.rc505_stream_robot_spectral_latency(this.handle),
        });
    }

    refreshViews() {
        const buffer = this.dsp.memory.buffer;
        if (buffer === this.buffer) return;
        this.buffer = buffer;
        this.samples = new Float32Array(buffer, this.samplePointer, MAX_RENDER_FRAMES * 2);
        if (this.hasCarrierInput) this.carrier = new Float32Array(buffer, this.carrierPointer, MAX_RENDER_FRAMES * 2);
        this.control = new Uint8Array(buffer, this.controlPointer, CONTROL_BYTES);
    }

    setControl(key) {
        this.refreshViews();
        if (key.length >= CONTROL_BYTES || !/^[a-zA-Z0-9_.-]+$/.test(key)) return false;
        for (let i = 0; i < key.length; i++) this.control[i] = key.charCodeAt(i);
        this.control[key.length] = 0;
        return true;
    }

    configure(params, rampFrames, revision) {
        if (revision !== undefined) {
            if (!Number.isSafeInteger(revision) || revision <= this.lastRevision) return;
            this.lastRevision = revision;
        }
        this.pendingApplied = null;
        const keys = [];
        let rejected = false;
        for (const [key, value] of Object.entries(params ?? {})) {
            if (!Number.isFinite(value) || !this.setControl(key) ||
                !this.dsp.rc505_stream_parameter(this.handle, value, rampFrames)) {
                rejected = true;
                this.port.postMessage({ type: 'error', revision, rejected: true, message: `C++ FX rejected ${key}` });
            } else {
                keys.push(key);
                // Only record validated selections accepted by the C++ setter.
                // A variant change resets its official program in the DSP.
                if (key.startsWith('official_')) {
                    if (key === 'official_variant' && this.officialControls[key] !== value) this.officialControls = {};
                    this.officialControls[key] = Math.fround(value);
                }
            }
        }
        if (rejected) return;
        if (revision !== undefined) this.pendingApplied = {
            type: 'configure-applied', revision, algorithm: this.algorithm,
            frame: 0, parameters: this.officialControls,
        };
        if (rampFrames) this.port.postMessage({ type: 'configure-ack', revision, parameterKeys: keys });
    }

    process(inputs, outputs) {
        if (!this.handle) return false;
        const output = outputs[0];
        if (!output?.[0]) return true;
        const input = inputs[0];
        const inLeft = input?.[0];
        const inRight = input?.[1] ?? inLeft;
        const carrierLeft = inputs[1]?.[0];
        const carrierRight = inputs[1]?.[1] ?? carrierLeft;
        const outLeft = output[0];
        const outRight = output[1];
        const channels = outRight ? 2 : 1;
        this.refreshViews();
        const samples = this.samples;
        for (let offset = 0; offset < outLeft.length; offset += MAX_RENDER_FRAMES) {
            const frames = Math.min(outLeft.length - offset, MAX_RENDER_FRAMES);
            if (this.acceptsMidi && !this.dsp.rc505_stream_midi_clock(this.handle, currentFrame + offset)) return true;
            for (let i = 0; i < frames; i++) {
                samples[i * channels] = inLeft?.[offset + i] ?? 0;
                if (outRight) samples[i * channels + 1] = inRight?.[offset + i] ?? 0;
            }
            if (this.hasCarrierInput) {
                if (carrierLeft) {
                    for (let i = 0; i < frames; i++) {
                        this.carrier[2 * i] = carrierLeft[offset + i] ?? 0;
                        this.carrier[2 * i + 1] = carrierRight[offset + i] ?? 0;
                    }
                }
                this.dsp.rc505_stream_bind_carrier(this.handle, carrierLeft ? frames : 0);
            }
            if (!this.dsp.rc505_stream_render(this.handle, frames, channels)) {
                if (this.pendingApplied) {
                    this.port.postMessage({ type: 'error', revision: this.pendingApplied.revision, message: 'C++ FX render failed' });
                    this.pendingApplied = null;
                }
                return true;
            }
            if (this.reportsHarmony) this.reportHarmony(currentFrame + offset + frames);
            if (this.reportsRobot) this.reportRobot(currentFrame + offset + frames);
            for (let i = 0; i < frames; i++) {
                outLeft[offset + i] = samples[i * channels];
                if (outRight) outRight[offset + i] = samples[i * channels + 1];
            }
        }
        if (outLeft.length && this.pendingApplied) {
            this.pendingApplied.frame = currentFrame + outLeft.length;
            this.port.postMessage(this.pendingApplied);
            this.pendingApplied = null;
        }
        return true;
    }
}

registerProcessor('rc505-cpp-wasm-fx', Rc505CppWasmFx);
import { instantiateRc505Dsp } from './rc505-wasm-instance.js';
