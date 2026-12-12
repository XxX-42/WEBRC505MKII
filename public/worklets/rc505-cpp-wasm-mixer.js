import { instantiateRc505Dsp } from './rc505-wasm-instance.js';

const blockFrames = 256;
const trackCount = 5;
const levelNames = ['level1', 'level2', 'level3', 'level4', 'level5'];
const panNames = ['pan1', 'pan2', 'pan3', 'pan4', 'pan5'];
const gainNames = ['main', 'monitor', 'output'];
const levelParameter = (name, defaultValue = 1) => ({ name, defaultValue, minValue: 0, maxValue: 2, automationRate: 'a-rate' });
let mixerApi;

class Rc505MixerWorklet extends AudioWorkletProcessor {
    constructor({ processorOptions }) {
        super();
        // These nodes are in the same AudioWorkletGlobalScope. Share the
        // module instance while giving each processor its own scratch lanes.
        this.api = mixerApi ??= instantiateRc505Dsp(processorOptions.module);
        this.mixer = this.api.rc505_mixer_create();
        if (!this.mixer) throw new Error('Could not initialize the C++ mixer');
        this.laneOffsets = [0, 1, 2].map(lane => this.api.rc505_mixer_lane(this.mixer, lane));
        this.controlOffsets = [0, 1, 2].map(control => this.api.rc505_mixer_control(this.mixer, control));
        this.refreshViews();
        this.port.onmessage = ({ data }) => {
            if (data?.type === 'dispose' && this.mixer) {
                this.api.rc505_mixer_destroy(this.mixer);
                this.mixer = 0;
            }
        };
        this.port.postMessage({ type: 'ready', backend: 'cpp-wasm' });
    }

    refreshViews() {
        const memory = this.api.memory.buffer;
        if (this.memory === memory) return;
        this.memory = memory;
        this.lanes = this.laneOffsets.map(offset => new Float32Array(memory, offset, blockFrames * 2));
        this.controls = this.controlOffsets.map(offset => new Float32Array(memory, offset, blockFrames));
    }

    loadLane(lane, input, offset, frames) {
        const dest = this.lanes[lane];
        const left = input?.[0];
        const right = input?.[1] ?? left;
        for (let i = 0; i < frames; i++) {
            dest[2 * i] = left?.[offset + i] ?? 0;
            dest[2 * i + 1] = right?.[offset + i] ?? 0;
        }
    }

    loadControl(control, parameter, offset, frames) {
        const dest = this.controls[control];
        const variable = parameter.length > 1;
        if (variable) {
            for (let i = 0; i < frames; i++) dest[i] = parameter[offset + i];
        } else {
            dest[0] = parameter[0];
        }
        return variable;
    }

    writeOutput(output, offset, frames, source = 0) {
        const left = output[0];
        const right = output[1];
        const lane = this.lanes[source];
        for (let i = 0; i < frames; i++) {
            left[offset + i] = lane[2 * i];
            if (right) right[offset + i] = lane[2 * i + 1];
        }
    }
}

class Rc505TrackMixer extends Rc505MixerWorklet {
    static get parameterDescriptors() {
        return [
            ...levelNames.map(name => levelParameter(name)),
            ...panNames.map(name => ({ name, defaultValue: 0, minValue: -1, maxValue: 1, automationRate: 'a-rate' })),
        ];
    }

    process(inputs, outputs, parameters) {
        if (!this.mixer) return false;
        this.refreshViews();
        for (let track = 0; track < trackCount; track++) {
            const output = outputs[track];
            const length = output?.[0]?.length ?? 0;
            if (!inputs[track]?.[0]) continue;
            for (let offset = 0; offset < length; offset += blockFrames) {
                const frames = Math.min(blockFrames, length - offset);
                this.loadLane(0, inputs[track], offset, frames);
                const varyingGain = this.loadControl(0, parameters[levelNames[track]], offset, frames);
                const varyingPan = this.loadControl(1, parameters[panNames[track]], offset, frames);
                this.api.rc505_mixer_track(this.mixer, frames, varyingGain, varyingPan);
                this.writeOutput(output, offset, frames);
            }
        }
        return true;
    }
}

class Rc505MasterMixer extends Rc505MixerWorklet {
    static get parameterDescriptors() {
        return [levelParameter('main'), levelParameter('monitor', 0), levelParameter('output')];
    }

    process(inputs, outputs, parameters) {
        if (!this.mixer) return false;
        this.refreshViews();
        const output = outputs[0];
        const length = output?.[0]?.length ?? 0;
        for (let offset = 0; offset < length; offset += blockFrames) {
            const frames = Math.min(blockFrames, length - offset);
            let automationMask = 0;
            for (let lane = 0; lane < 3; lane++) {
                this.loadLane(lane, inputs[lane], offset, frames);
                if (this.loadControl(lane, parameters[gainNames[lane]], offset, frames)) automationMask |= 1 << lane;
            }
            this.api.rc505_mixer_master(this.mixer, frames, automationMask);
            this.writeOutput(output, offset, frames);
        }
        return true;
    }
}

class Rc505TrackBusMixer extends Rc505MixerWorklet {
    process(inputs, outputs) {
        if (!this.mixer) return false;
        this.refreshViews();
        const length = outputs[0]?.[0]?.length ?? 0;
        for (let offset = 0; offset < length; offset += blockFrames) {
            const frames = Math.min(blockFrames, length - offset);
            this.api.rc505_mixer_reset_buses(this.mixer, frames);
            for (let port = 0; port < trackCount * 2; port++) {
                if (!inputs[port]?.[0]) continue;
                this.loadLane(0, inputs[port], offset, frames);
                this.api.rc505_mixer_add_bus(this.mixer, frames, (port & 1) !== 0);
            }
            this.writeOutput(outputs[0], offset, frames, 1);
            this.writeOutput(outputs[1], offset, frames, 2);
        }
        return true;
    }
}

registerProcessor('rc505-cpp-wasm-track-mixer', Rc505TrackMixer);
registerProcessor('rc505-cpp-wasm-track-buses', Rc505TrackBusMixer);
registerProcessor('rc505-cpp-wasm-master-mixer', Rc505MasterMixer);
