import { instantiateRc505Dsp } from './rc505-wasm-instance.js';

const MAX_BLOCK_FRAMES = 256;

class Rc505CppWasmRhythm extends AudioWorkletProcessor {
    constructor({ processorOptions: { module, phaseEpochBuffer } }) {
        super();
        this.api = instantiateRc505Dsp(module);
        this.rhythm = this.api.rc505_rhythm_stream_create(sampleRate);
        if (!this.rhythm) throw new Error('Could not create the C++ rhythm engine');
        this.output = new Float32Array(this.api.memory.buffer,
            this.api.rc505_rhythm_stream_output(this.rhythm), MAX_BLOCK_FRAMES);
        this.phase = new Int32Array(phaseEpochBuffer);
        this.request = 0;
        this.bpm = 0;
        this.lastEnd = 0;
        this.port.onmessage = ({ data }) => this.command(data);
    }

    command(message) {
        if (!this.rhythm || !message) return;
        if (message.type === 'dispose') {
            this.api.rc505_rhythm_stream_destroy(this.rhythm);
            this.rhythm = 0;
            return;
        }
        const { requestId } = message;
        if (!requestId || requestId !== Atomics.load(this.phase, 4)) return;
        if (message.type === 'stop') {
            this.invalidate(requestId, 2, currentFrame);
        } else if (message.type === 'tempo' && this.request === requestId) {
            if (this.api.rc505_rhythm_stream_tempo(this.rhythm, message.bpm, Math.max(currentFrame, this.lastEnd))) {
                this.bpm = message.bpm;
            }
        } else if (message.type === 'start') {
            this.request = requestId;
            this.bpm = message.bpm;
            const origin = Math.max(currentFrame, this.lastEnd) + message.startLeadFrames;
            if (!this.api.rc505_rhythm_stream_start(this.rhythm, origin, this.bpm, message.patternIndex,
                message.kitIndex, message.variation, message.section, message.swingPercent, message.quantizeGrid)) {
                this.invalidate(requestId, 11, currentFrame);
            }
        }
    }

    publish(requestId, epoch, reason, frame) {
        if (requestId !== Atomics.load(this.phase, 4)) return false;
        Atomics.store(this.phase, 1, reason);
        Atomics.store(this.phase, 2, frame >>> 0);
        Atomics.store(this.phase, 3, Math.floor(frame / 0x1_0000_0000));
        Atomics.store(this.phase, 5, requestId);
        Atomics.store(this.phase, 0, epoch);
        return requestId === Atomics.load(this.phase, 4);
    }

    stop() {
        this.api.rc505_rhythm_stream_stop(this.rhythm);
        this.request = 0;
    }

    invalidate(requestId, reasonCode, frame) {
        this.stop();
        if (this.publish(requestId, 0, reasonCode, frame)) {
            this.port.postMessage({ type: 'measure-phase', available: false, requestId,
                epoch: this.api.rc505_rhythm_stream_epoch(this.rhythm), reasonCode });
        }
    }

    process(_inputs, outputs) {
        if (!this.rhythm) return false;
        const output = outputs[0]?.[0];
        if (!output) return true;
        this.lastEnd = currentFrame + output.length;
        if (!this.request) return true;
        if (this.request !== Atomics.load(this.phase, 4)) {
            this.stop();
            return true;
        }
        for (let offset = 0; offset < output.length; offset += MAX_BLOCK_FRAMES) {
            const frames = Math.min(MAX_BLOCK_FRAMES, output.length - offset);
            const frame = currentFrame + offset;
            const result = this.api.rc505_rhythm_stream_render(this.rhythm, frame, frames);
            if (result < 1) {
                this.invalidate(this.request, result === -1 ? 9 : 10, frame);
                break;
            }
            if (result === 2) {
                const epoch = this.api.rc505_rhythm_stream_epoch(this.rhythm);
                if (!this.publish(this.request, epoch, 0, 0)) break;
                // Project a full bar from the exact next boundary. Early tempo
                // changes may put the virtual previous bar before context zero.
                const stepsPerBar = this.api.rc505_rhythm_stream_steps(this.rhythm);
                const period = Math.round(stepsPerBar * sampleRate * 15 / this.bpm);
                const next = this.api.rc505_rhythm_stream_next_measure(this.rhythm);
                const originFrame = next >= period ? next - period : next;
                this.port.postMessage({ type: 'measure-phase', backend: 'cpp-wasm', available: true,
                    requestId: this.request, epoch, bpm: this.bpm, sampleRate,
                    originFrame, nextMeasureFrame: originFrame + period, stepsPerBar });
            }
            for (let i = 0; i < frames; i++) output[offset + i] = this.output[i];
        }
        return true;
    }
}

registerProcessor('rc505-cpp-wasm-rhythm', Rc505CppWasmRhythm);
