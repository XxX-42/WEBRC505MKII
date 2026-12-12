// RC-505 software panel. One instance per signal path. All delay storage is
// created once, and filter coefficients change only on control messages.
// Keep the control order and transfer curves in sync with rc505_panel_dsp.hpp.
class Biquad {
    constructor(b0, b1, b2, a0, a1, a2) {
        this.b0 = b0 / a0;
        this.b1 = b1 / a0;
        this.b2 = b2 / a0;
        this.a1 = a1 / a0;
        this.a2 = a2 / a0;
        this.z1 = this.z2 = 0;
    }

    tick(input) {
        const output = input * this.b0 + this.z1;
        this.z1 = input * this.b1 - output * this.a1 + this.z2;
        this.z2 = input * this.b2 - output * this.a2;
        return output;
    }
}

function inputEq(v) {
    const filters = [];
    function add(kind, hz, db = 0, q = Math.SQRT1_2) {
        const omega = 2 * Math.PI * Math.min(0.475, hz / sampleRate);
        const c = Math.cos(omega), s = Math.sin(omega), a = 10 ** (db / 40);
        const alpha = s / (2 * q);
        if (kind === 'peak') {
            filters.push(new Biquad(1 + alpha * a, -2 * c, 1 - alpha * a,
                1 + alpha / a, -2 * c, 1 - alpha / a));
        } else if (kind === 'lowCut' || kind === 'highCut') {
            const sign = kind === 'lowCut' ? -1 : 1;
            const b = (1 - sign * c) / 2;
            filters.push(new Biquad(b, sign * 2 * b, b, 1 + alpha, -2 * c, 1 - alpha));
        } else {
            const sign = kind === 'lowShelf' ? 1 : -1;
            const beta = Math.sqrt(2 * a) * s;
            const x = a + 1, y = sign * (a - 1);
            filters.push(new Biquad(a * (x - y * c + beta), 2 * a * (y - x * c), a * (x - y * c - beta),
                x + y * c + beta, -2 * (y + x * c), x + y * c - beta));
        }
    }
    if (v[10]) add('lowCut', v[10]);
    if (v[1]) add('lowShelf', 125, v[1]);
    if (v[5]) add('peak', v[3], v[5], v[4] / 10);
    if (v[8]) add('peak', v[6], v[8], v[7] / 10);
    if (v[2]) add('highShelf', 4000, v[2]);
    if (v[11]) add('highCut', v[11]);
    return filters;
}

function primeDelay(frames) {
    let n = Math.round(frames * sampleRate / 48000) | 1;
    for (let divisor = 3; divisor * divisor <= n; divisor += 2) {
        if (n % divisor === 0) { n += 2; divisor = 1; }
    }
    return new Float32Array(n);
}

// Fixed 2 s, 7 kHz, full-density preset of native_fdn16_reverb_processor.cpp.
class StereoRoom {
    constructor() {
        this.lines = [1493, 1747, 2011, 2267, 2521, 2777, 3037, 3299,
            3557, 3821, 4073, 4327, 4583, 4861, 5099, 5351].map(primeDelay);
        this.index = new Uint32Array(16);
        this.damped = new Float32Array(16);
        this.mix = new Float32Array(16);
        this.feedback = this.lines.map(line => 0.001 ** (line.length / (sampleRate * 2 * 1.14)));
        this.alpha = Math.exp(-2 * Math.PI * Math.min(7000 / sampleRate, 0.45));
        this.target = this.wet = this.ramp = 0;
        this.dryGain = 1;
        this.wetGain = 0;
    }

    setDepth(depth) {
        if (this.target === depth / 80) return;
        this.target = depth / 80;
        this.ramp = 64;
        if (!depth) {
            // Discard the old tail. Material heard in bypass must never be
            // injected into the tank or sneak back in on the next insert.
            this.wet = 0;
            this.damped.fill(0);
            for (const line of this.lines) line.fill(0);
        }
    }

    tick(left, right, out, i) {
        let wetL = 0, wetR = 0;
        const { mix, damped, index, lines, alpha, feedback } = this;
        for (let j = 0; j < 16; j++) {
            const sample = lines[j][index[j]];
            const y = (1 - alpha) * sample + alpha * damped[j];
            mix[j] = damped[j] = Math.abs(y) < 1e-20 ? 0 : y;
            const projection = j & 2 ? -sample : sample;
            wetL += projection;
            wetR += j & 1 ? -projection : projection;
        }
        // Hadamard feedback matrix, normalized by 1/sqrt(16) on write.
        for (let width = 1; width < 16; width *= 2) {
            for (let block = 0; block < 16; block += 2 * width) {
                for (let j = block; j < block + width; j++) {
                    const a = mix[j], b = mix[j + width];
                    mix[j] = a + b;
                    mix[j + width] = a - b;
                }
            }
        }
        const l = Math.min(16, Math.max(-16, left)), r = Math.min(16, Math.max(-16, right));
        for (let j = 0; j < 16; j++) {
            lines[j][index[j]] = 0.25 * (l + (j & 1 ? -r : r) + feedback[j] * mix[j]);
            if (++index[j] === lines[j].length) index[j] = 0;
        }
        if (this.ramp) {
            this.wet += (this.target - this.wet) / this.ramp--;
            this.dryGain = Math.cos(this.wet * Math.PI / 2);
            this.wetGain = 0.25 * Math.sin(this.wet * Math.PI / 2);
        }
        out[0][i] = left * this.dryGain + wetL * this.wetGain;
        out[1][i] = right * this.dryGain + wetR * this.wetGain;
    }
}

class BrowserPanel extends AudioWorkletProcessor {
    constructor({ processorOptions: { master, values } }) {
        super();
        this.room = master ? new StereoRoom() : null;
        this.attack = 1 - Math.exp(-1 / (0.003 * sampleRate));
        this.release = 1 - Math.exp(-1 / (0.090 * sampleRate));
        this.envelope = 0;
        this.gain = 1;
        this.left = this.right = [];
        this.scale = 1;
        this.configure(values);
        this.port.onmessage = ({ data }) => {
            if (data === null) this.disposed = true;
            else this.configure(data);
        };
    }

    configure(v) {
        const depth = this.room ? (v[16] ? v[14] / 40 : 0) : v[12] / 100;
        const ns = this.room ? 0 : v[13];
        this.threshold = 10 ** (-1.8 * depth);
        this.compress = 0.94 * depth;
        this.gate = ns ? 10 ** (-4.5 + 0.033 * ns) : 0;
        if (!depth && !ns) { this.envelope = 0; this.gain = 1; }
        if (this.room) {
            this.room.setDepth(v[16] ? v[15] : 0);
        } else if (!this.values || v.some((value, i) => i < 12 && value !== this.values[i])) {
            this.left = v[0] ? inputEq(v) : [];
            this.right = v[0] ? inputEq(v) : [];
            this.scale = v[0] ? 10 ** (v[9] / 20) : 1;
        }
        this.values = v;
        this.active = !!(depth || ns || this.room?.target || this.left.length || this.scale !== 1);
    }

    linkedGain(peak) {
        this.envelope += (peak - this.envelope) * (peak > this.envelope ? this.attack : this.release);
        const env = this.envelope;
        let target = env > this.threshold ? 1 - this.compress * (1 - this.threshold / env) : 1;
        if (env < this.gate) {
            const x = env / this.gate;
            target *= x * x * (3 - 2 * x);
        }
        const fast = target < this.gain || (this.gate && peak > this.gate);
        this.gain += (target - this.gain) * (fast ? this.attack : this.release);
        return this.gain;
    }

    process(inputs, outputs) {
        if (this.disposed) return false;
        const out = outputs[0], l = inputs[0][0], r = inputs[0][1] ?? l;
        if (!this.active) {
            if (l) out[0].set(l);
            if (r && out[1]) out[1].set(r);
            return true;
        }
        for (let i = 0; i < out[0].length; i++) {
            let left = Number.isFinite(l?.[i]) ? l[i] : 0;
            let right = Number.isFinite(r?.[i]) ? r[i] : 0;
            for (let j = 0; j < this.left.length; j++) {
                left = this.left[j].tick(left);
                right = this.right[j].tick(right);
            }
            left *= this.scale;
            right *= this.scale;
            if (this.compress || this.gate) {
                const gain = this.linkedGain(Math.max(Math.abs(left), Math.abs(right)));
                left *= gain;
                right *= gain;
            }
            if (this.room?.target) this.room.tick(left, right, out, i);
            else {
                out[0][i] = left;
                if (out[1]) out[1][i] = right;
            }
        }
        return true;
    }
}

registerProcessor('rc505-browser-panel-v1', BrowserPanel);
