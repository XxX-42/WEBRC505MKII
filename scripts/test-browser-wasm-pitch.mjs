import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { instantiateRc505Dsp } from '../public/worklets/rc505-wasm-instance.js';

const module = await WebAssembly.compile(await readFile(new URL('../public/worklets/rc505-browser-pitch.wasm', import.meta.url)));
const api = instantiateRc505Dsp(module);
for (const rate of [8000, 44100, 48000, 96000, 192000]) {
  for (const channels of [1, 2]) {
    const voice = api.rc505_pitch_create(rate, channels);
    assert.ok(voice, `${rate} Hz, ${channels} channel(s)`);
    assert.equal(api.rc505_pitch_latency(voice), Math.round(rate * 0.024));
    assert.equal(api.memory.buffer.byteLength, 20 * 65536);
    api.rc505_pitch_destroy(voice);
  }
}

const rate = 48000;
const voice = api.rc505_pitch_create(rate, 2);
assert.ok(voice);
try {
  const start = 2 ** 32 + 1;
  const schedule = (frame, semitones) => api.rc505_pitch_schedule(voice, frame, semitones, 8000, 0, 0, false);
  for (let index = 0; index < 511; index++) assert.equal(schedule(start + 96000 + index, 24), 1);
  assert.equal(schedule(start + 96511, 0), -1);
  assert.equal(schedule(start, 49), 0);
  // Replacing at an earlier frame removes all abandoned scheduled points.
  assert.equal(schedule(start, 12), 1);
  assert.equal(schedule(start + rate / 2, -12), 1);

  const block = new Float32Array(api.memory.buffer, api.rc505_pitch_samples(voice), 2 * 256);
  const captured = [new Float32Array(rate), new Float32Array(rate)];
  for (let frame = 0; frame < rate;) {
    const frames = Math.min(127, rate - frame);
    for (let i = 0; i < frames; i++) {
      block[i * 2] = 0.29 * Math.sin(2 * Math.PI * 220 * (frame + i) / rate);
      block[i * 2 + 1] = 0.16 * Math.sin(2 * Math.PI * 352 * (frame + i) / rate);
    }
    assert.equal(api.rc505_pitch_render(voice, start + frame, frames), 1);
    for (let i = 0; i < frames; i++) {
      for (const channel of [0, 1]) {
        const value = block[i * 2 + channel];
        assert.ok(Number.isFinite(value));
        captured[channel][frame + i] = value;
      }
    }
    frame += frames;
  }

  const power = (channel, hz, from, to) => {
    let sine = 0;
    let cosine = 0;
    for (let i = Math.round(from * rate); i < Math.round(to * rate); i++) {
      const angle = 2 * Math.PI * hz * i / rate;
      sine += captured[channel][i] * Math.sin(angle);
      cosine += captured[channel][i] * Math.cos(angle);
    }
    return sine * sine + cosine * cosine;
  };
  for (const [from, to, ratio] of [[0.15, 0.45, 2], [0.65, 0.95, 0.5]]) {
    for (const [channel, own, other] of [[0, 220, 352], [1, 352, 220]]) {
      const expected = power(channel, own * ratio, from, to);
      assert.ok(expected > 10_000);
      assert.ok(expected > 8 * power(channel, own, from, to));
      assert.ok(expected > 100 * power(channel, other * ratio, from, to));
    }
  }
  console.log('C++ WASM live pitch verified latency at five sample rates, bounded replacement and independent stereo PCM before and after a signed pitch change.');
} finally {
  api.rc505_pitch_destroy(voice);
}
