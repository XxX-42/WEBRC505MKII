import { instantiateRc505Dsp } from './rc505-wasm-instance.js';

const BLOCK_FRAMES = 256;

class Rc505CppWasmPitch extends AudioWorkletProcessor {
    constructor({ processorOptions: { module, channels } }) {
        super();
        this.channels = channels;
        try {
            this.api = instantiateRc505Dsp(module);
            this.heapBytes = this.api.memory.buffer.byteLength;
            this.voice = this.api.rc505_pitch_create(sampleRate, channels);
            if (!this.voice) throw new Error('The 24 ms C++ pitch voice could not be allocated');
            this.samples = new Float32Array(this.api.memory.buffer,
                this.api.rc505_pitch_samples(this.voice), BLOCK_FRAMES * channels);
            this.port.postMessage({ type: 'ready', backend: 'cpp-wasm', heapBytes: this.heapBytes,
                latencySamples: this.api.rc505_pitch_latency(this.voice) });
        } catch (error) {
            this.release();
            this.port.postMessage({ type: 'initialization-failed', error: String(error) });
        }
        this.port.onmessage = ({ data }) => this.command(data);
    }

    release() {
        if (this.voice) this.api.rc505_pitch_destroy(this.voice);
        this.voice = 0;
        this.samples = null;
        this.api = null;
    }

    command(data) {
        if (data?.type === 'dispose') {
            this.release();
            this.port.postMessage({ type: 'reply', id: data.id, value: this.heapBytes });
            return;
        }
        if (data?.type !== 'schedule') return;
        const point = data.point;
        const accepted = this.voice && point && this.api.rc505_pitch_schedule(this.voice,
            Math.round(point.outputTime * sampleRate), point.semitones, point.tonalityHz,
            point.formantSemitones, point.formantBaseHz, point.formantCompensation);
        if (accepted > 0) {
            this.firstOutputTime ??= point.outputTime;
            this.port.postMessage({ type: 'reply', id: data.id, value: {
                semitones: point.semitones, output: point.outputTime, input: point.outputTime - this.firstOutputTime,
            } });
        } else {
            const error = accepted === -1
                ? 'C++ pitch schedule capacity exceeded (current 512; cap 512; queue unchanged)'
                : 'C++ pitch schedule point was rejected';
            this.port.postMessage({ type: 'reply', id: data.id, error });
        }
    }

    process(inputs, outputs) {
        if (!this.voice) return false;
        const leftOut = outputs[0]?.[0];
        if (!leftOut) return true;
        const rightOut = outputs[0][1];
        const left = inputs[0]?.[0];
        const right = inputs[0]?.[1] ?? left;
        const samples = this.samples;
        const channels = this.channels;
        for (let offset = 0; offset < leftOut.length; offset += BLOCK_FRAMES) {
            const frames = Math.min(leftOut.length - offset, BLOCK_FRAMES);
            for (let i = 0; i < frames; i++) {
                samples[i * channels] = left?.[offset + i] ?? 0;
                if (channels === 2) samples[i * channels + 1] = right?.[offset + i] ?? 0;
            }
            if (!this.api.rc505_pitch_render(this.voice, currentFrame + offset, frames)) {
                // Throwing tells the host that this processor stopped. A
                // subsequent dispose request may no longer be acknowledged.
                throw new Error('C++ pitch rendering failed');
            }
            for (let i = 0; i < frames; i++) {
                leftOut[offset + i] = samples[i * channels];
                if (rightOut) rightOut[offset + i] = samples[i * channels + 1];
            }
        }
        return true;
    }
}

registerProcessor('rc505-cpp-wasm-pitch', Rc505CppWasmPitch);
