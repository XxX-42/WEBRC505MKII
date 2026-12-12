import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { instantiateRc505Dsp } from '../public/worklets/rc505-wasm-instance.js';

const path = new URL('../public/worklets/rc505-browser-dsp.wasm', import.meta.url);
const module = await WebAssembly.compile(await readFile(path));
const api = instantiateRc505Dsp(module);
const rhythm = api.rc505_rhythm_stream_create(48000);
assert.ok(rhythm);
try {
  const pcm = new Float32Array(api.memory.buffer, api.rc505_rhythm_stream_output(rhythm), 128);
  const start = (frame, bpm = 120) => api.rc505_rhythm_stream_start(rhythm, frame, bpm, 106, 2, 0, 1, 65, 1);
  const render = frame => api.rc505_rhythm_stream_render(rhythm, frame, pcm.length);
  assert.equal(start(193), 1);
  const epoch = api.rc505_rhythm_stream_epoch(rhythm);
  assert.equal(api.rc505_rhythm_stream_origin(rhythm), 193);
  assert.equal(api.rc505_rhythm_stream_steps(rhythm), 16);
  assert.equal(api.rc505_rhythm_stream_next_measure(rhythm), 96193);
  assert.equal(render(0), 1);
  assert.ok(pcm.every(sample => sample === 0));
  assert.equal(render(128), 2);
  assert.ok(pcm.subarray(0, 65).every(sample => sample === 0));
  assert.ok(pcm.subarray(65).some(sample => Math.abs(sample) > 0.001));
  assert.equal(render(256), 1);
  assert.equal(render(400), -2);
  assert.ok(pcm.every(sample => sample === 0));
  assert.equal(start(800, 137.5), 1);
  assert.ok(api.rc505_rhythm_stream_epoch(rhythm) > epoch);
  assert.equal(api.rc505_rhythm_stream_next_measure(rhythm), 800 + Math.round(48000 * 240 / 137.5));
  assert.equal(render(801), -1);
  assert.ok(pcm.every(sample => sample === 0));
  assert.equal(start(1024), 1);
  assert.equal(render(1024), 2);
  api.rc505_rhythm_stream_stop(rhythm);
  assert.equal(render(1152), 1);
  assert.ok(pcm.every(sample => sample === 0));
  console.log('C++ WASM rhythm verified PCM at its exact start frame, fractional tempo, stop and interrupted timelines.');
} finally {
  api.rc505_rhythm_stream_destroy(rhythm);
}

const pitchedRack = api.rc505_create(48000, 2);
assert.ok(pitchedRack);
try {
  const sampleRate = 48000;
  const loopFrames = 24000;
  const leftTone = 220;
  const rightTone = 352;
  const source = (frame, channel) => Math.fround(0.25 * Math.sin(2 * Math.PI * (channel ? rightTone : leftTone) * frame / sampleRate));
  const monoSource = frame => source(frame, 0);
  const snapshot = new Float32Array(api.memory.buffer, api.rc505_snapshot(pitchedRack), 8192);
  for (let track = 0; track < 4; track++) {
    const length = track === 3 ? 768 : loopFrames;
    for (let start = 0; start < length; start += 4096) {
      const frames = Math.min(4096, length - start);
      for (let i = 0; i < frames; i++) {
        snapshot[2 * i] = source(start + i, 0);
        snapshot[2 * i + 1] = track === 0 ? monoSource(start + i) : source(start + i, 1);
      }
      assert.equal(api.rc505_import_slice(pitchedRack, track, start, frames), 1);
    }
  }
  assert.equal(api.rc505_import_commit(pitchedRack), 1);
  const config = (track, mode, semitones, limit = 8000) =>
    api.rc505_configure_track_pitch(pitchedRack, track, mode, semitones, 70, 1200, limit, 0);
  assert.equal(config(0, 1, 7), 1);
  assert.equal(config(1, 2, -12), 1);
  assert.equal(config(3, 1, 12), 1);
  const latency = track => api.rc505_track_pitch_latency(pitchedRack, track);
  assert.equal(latency(1), 6720);
  assert.ok(latency(0) > 1500);
  assert.equal(config(0, 1, 13), 0);
  assert.equal(config(1, 2, -12, 30000), 0);
  for (const track of [0, 1, 2, 3]) assert.equal(api.rc505_command(pitchedRack, track, 2), 1);

  const captures = Array.from({ length: 4 }, () => [new Float32Array(sampleRate), new Float32Array(sampleRate)]);
  const pitchStatus = track => api.rc505_track_pitch_status(pitchedRack, track);
  const block = 128;
  for (let frame = 0; frame < sampleRate; frame += block) {
    if (frame === 31872) assert.equal(api.rc505_command(pitchedRack, 2, 1), 1);
    assert.equal(api.rc505_render_tracks(pitchedRack, block), 1);
    for (let track = 0; track < captures.length; track++) {
      const playback = new Float32Array(api.memory.buffer, api.rc505_track_output(pitchedRack, track), block * 2);
      for (let i = 0; i < block; i++) {
        captures[track][0][frame + i] = playback[i * 2];
        captures[track][1][frame + i] = playback[i * 2 + 1];
      }
    }
    assert.equal(pitchStatus(0), 1);
    assert.equal(pitchStatus(1), 1);
    assert.equal(pitchStatus(3), 3);
  }
  const power = (track, channel, hz) => {
    let real = 0;
    let imag = 0;
    for (let frame = 9600; frame < 28800; frame++) {
      const angle = frame * 2 * Math.PI * hz / sampleRate;
      const sample = captures[track][channel][frame];
      real += Math.cos(angle) * sample;
      imag += Math.sin(angle) * sample;
    }
    return real * real + imag * imag;
  };
  assert.ok(power(0, 0, leftTone * 2 ** (7 / 12)) > 12 * power(0, 0, leftTone));
  assert.deepEqual(captures[0][0], captures[0][1]);
  assert.ok(power(1, 0, 110) > 40 * power(1, 0, 176));
  assert.ok(power(1, 1, 176) > 40 * power(1, 1, 110));
  assert.ok(power(2, 0, leftTone) > 40 * power(2, 0, 440));
  assert.ok(captures[0][0].subarray(31872, 31872 + latency(0)).some(sample => Math.abs(sample) > 0.05));
  const readPcm = new Float32Array(api.memory.buffer, api.rc505_snapshot(pitchedRack), 8192);
  const revision = api.rc505_revision(pitchedRack, 1);
  assert.equal(api.rc505_snapshot_slice(pitchedRack, 1, revision, 14000, 128), 1);
  for (let index = 0; index < 128; index++) {
    for (const channel of [0, 1]) assert.equal(readPcm[index * 2 + channel], source(14000 + index, channel));
  }
  assert.equal(api.rc505_command(pitchedRack, 0, 1), 1);
  assert.equal(api.rc505_track_configuration(pitchedRack, 0, false, true, 0, -1), 1);
  assert.equal(api.rc505_command(pitchedRack, 0, 2), 1);
  assert.equal(pitchStatus(0), 2);
  assert.equal(api.rc505_render_tracks(pitchedRack, block), 1);
  assert.equal(pitchStatus(1), 1);
  console.log('C++ WASM independent loop pitch verified LIVE_MONO, LIVE_POLY, PCM retention, reverse and short-loop fallbacks and uninterrupted sibling transport.');
} finally {
  api.rc505_destroy(pitchedRack);
}

const mixer = api.rc505_mixer_create();
assert.ok(mixer);
try {
  const lane = index => new Float32Array(api.memory.buffer, api.rc505_mixer_lane(mixer, index), 4);
  const control = index => new Float32Array(api.memory.buffer, api.rc505_mixer_control(mixer, index), 2);
  const near = (actual, expected) => {
    assert.equal(actual.length, expected.length);
    for (const [index, value] of actual.entries()) assert.ok(Math.abs(value - expected[index]) < 1e-6);
  };
  lane(0).set([0.25, 0.5, 0.25, 0.5]);
  control(0).set([0.5, 1]);
  control(1).set([0, 1]);
  assert.equal(api.rc505_mixer_track(mixer, 2, true, true), 1);
  near(lane(0), [0.125, 0.25, 0, 0.75]);

  api.rc505_mixer_reset_buses(mixer, 2);
  lane(0).set([0.125, 0.5, 0, -0.25]);
  api.rc505_mixer_add_bus(mixer, 2, false);
  lane(0).set([0.25, -0.25, 0.125, 0.5]);
  api.rc505_mixer_add_bus(mixer, 2, false);
  api.rc505_mixer_add_bus(mixer, 2, true);
  near(lane(1), [0.375, 0.25, 0.125, 0.25]);
  near(lane(2), [0.25, -0.25, 0.125, 0.5]);

  lane(0).set([0.25, 0.5, 0.5, 1]);
  lane(1).set([0.125, 0, 0.25, 0]);
  lane(2).set([0.25, -0.5, 0.5, -1]);
  control(0).set([0.5, 0]);
  control(1).set([0, 1]);
  control(2).set([0.75, 0.5]);
  assert.equal(api.rc505_mixer_master(mixer, 2, 7), 1);
  near(lane(0), [0.140625, 0.1875, 0.25, -0.5]);
  const masterBlock = index => new Float32Array(api.memory.buffer, api.rc505_mixer_lane(mixer, index), 18);
  for (let sample = 0; sample < 18; sample++) {
    masterBlock(0)[sample] = sample / 32;
    masterBlock(1)[sample] = sample / -64;
    masterBlock(2)[sample] = sample / 128;
  }
  control(0)[0] = 0.5;
  control(1)[0] = 0.25;
  control(2)[0] = 0.75;
  assert.equal(api.rc505_mixer_master(mixer, 9, 0), 1);
  near(masterBlock(0), Array.from({ length: 18 }, (_, sample) => ((sample / 64) * 0.5 + (sample / 128) * 0.25) * 0.75));
  console.log('C++ WASM mixer verified sample gain/pan automation, separate Track FX buses and direct monitoring.');
} finally {
  api.rc505_mixer_destroy(mixer);
}
const rack = api.rc505_create(48000, 2);
assert.ok(rack);
try {
  const frames = 128;
  const input = new Float32Array(api.memory.buffer, api.rc505_input(rack), 2 * frames);
  const output = new Float32Array(api.memory.buffer, api.rc505_output(rack), 2 * frames);
  const left = 0.125;
  const right = -0.25;
  const signal = (l, r) => {
    for (let i = 0; i < input.length; i += 2) { input[i] = l; input[i + 1] = r; }
  };
  const render = () => assert.equal(api.rc505_render(rack, frames), 1);
  const transport = (track, op, state) => {
    assert.equal(api.rc505_command(rack, track, op), 1);
    assert.equal(api.rc505_state(rack, track), state);
  };
  const assertStereo = (l, r) => {
    for (let i = 0; i < output.length; i += 2) {
      assert.ok(Math.abs(output[i] - l) < 1e-6, `left sample ${i / 2}: ${output[i]} != ${l}`);
      assert.ok(Math.abs(output[i + 1] - r) < 1e-6, `right sample ${i / 2}: ${output[i + 1]} != ${r}`);
    }
  };
  api.rc505_monitor(rack, false);
  for (let track = 0; track < 5; track++) {
    signal(left, right);
    transport(track, 0, 1);
    render();
    assertStereo(0, 0);
    transport(track, 1, 2);
    assert.equal(api.rc505_length(rack, track), frames);
    transport(track, 2, 3);
    signal(0, 0);
    render();
    assertStereo(left, right);
    transport(track, 3, 4);
    signal(left, -right);
    render();
    assertStereo(left, right);
    transport(track, 3, 3);
    signal(0, 0);
    render();
    assertStereo(2 * left, 0);
    transport(track, 1, 2);
  }
  transport(4, 2, 3);
  assert.equal(api.rc505_mix(rack, 4, 0.5, 1, false), 1);
  render();
  assertStereo(0, left);
  transport(4, 1, 2);
  for (let track = 0; track < 5; track++) assert.equal(api.rc505_length(rack, track), frames);
  transport(0, 4, 0);
  transport(1, 4, 0);
  const origin = api.rc505_frame(rack);
  assert.equal(api.rc505_schedule(rack, 0, 0, origin + 13), 1);
  assert.equal(api.rc505_schedule(rack, 1, 0, origin + 13), 1);
  signal(left, right);
  render();
  transport(0, 1, 2);
  transport(1, 1, 2);
  assert.equal(api.rc505_length(rack, 0), frames - 13);
  assert.equal(api.rc505_length(rack, 1), frames - 13);
  console.log('C++ WASM five-track stereo record, playback, overdub, stop and mixer PCM verified.');

  transport(0, 4, 0);
  transport(1, 4, 0);
  assert.equal(api.rc505_track_configuration(rack, 0, false, false, 0, false), 1);
  assert.equal(api.rc505_track_configuration(rack, 1, false, false, 0, true), 1);
  const processed = new Float32Array(api.memory.buffer, api.rc505_processed_input(rack), 2 * frames);
  signal(left, right);
  for (let i = 0; i < processed.length; i += 2) { processed[i] = -right; processed[i + 1] = -left; }
  for (const track of [0, 1]) transport(track, 0, 1);
  assert.equal(api.rc505_render_tracks(rack, frames), 1);
  for (const track of [0, 1]) transport(track, 1, 2);

  const generation = api.rc505_revision(rack, 1);
  assert.equal(api.rc505_snapshot_slice(rack, 1, generation, 12, 7), 1);
  const samples = new Float32Array(api.memory.buffer, api.rc505_snapshot(rack), 14);
  assert.deepEqual([...samples], Array.from({ length: 14 }, (_, i) => i % 2 ? -left : -right));
  assert.equal(api.rc505_snapshot_slice(rack, 1, generation, frames - 3, 7), 0);

  for (const track of [0, 1]) transport(track, 2, 3);
  assert.equal(api.rc505_render_tracks(rack, frames), 1);
  const signalOn = (track) => [...new Float32Array(api.memory.buffer, api.rc505_track_output(rack, track), 2 * frames)];
  assert.deepEqual(signalOn(0), Array.from({ length: 2 * frames }, (_, i) => i % 2 ? right : left));
  assert.deepEqual(signalOn(1), [...processed]);
  assert.ok(signalOn(2).every(sample => sample === 0));
  assert.equal(api.rc505_snapshot_slice(rack, 1, generation, 0, 7), 0);
  assert.equal(api.rc505_snapshot_slice(rack, 1, api.rc505_revision(rack, 1), 0, 7), 1);
  transport(1, 3, 4);
  assert.equal(api.rc505_snapshot_slice(rack, 1, api.rc505_revision(rack, 1), 0, 7), 0);
  console.log('C++ WASM split raw/FX input, isolated stereo taps and generation-checked PCM slices verified.');
} finally {
  api.rc505_destroy(rack);
}

const gateRack = api.rc505_create(48000, 1);
try {
  const raw = new Float32Array(api.memory.buffer, api.rc505_input(gateRack), 64);
  const wet = new Float32Array(api.memory.buffer, api.rc505_processed_input(gateRack), 64);
  raw.fill(0.125);
  wet.fill(-0.25);
  assert.equal(api.rc505_command(gateRack, 0, 0), 1);
  assert.equal(api.rc505_schedule_input_fx(gateRack, 0, false, 13), 1);
  assert.equal(api.rc505_input_fx_pending(gateRack, 0), 1);
  assert.equal(api.rc505_track_configuration(gateRack, 0, false, false, 0, -1), 1);
  assert.equal(api.rc505_render_tracks(gateRack, 32), 1);
  assert.equal(api.rc505_input_fx_pending(gateRack, 0), 0);
  assert.equal(api.rc505_input_fx_applied_frame(gateRack, 0), 13);
  assert.equal(api.rc505_command(gateRack, 0, 1), 1);
  assert.equal(api.rc505_snapshot_slice(gateRack, 0, api.rc505_revision(gateRack, 0), 0, 32), 1);
  const recorded = new Float32Array(api.memory.buffer, api.rc505_snapshot(gateRack), 64);
  assert.deepEqual(Array.from(recorded), Array.from({ length: 64 }, (_, index) => index < 26 ? -0.25 : 0.125));
  assert.equal(api.rc505_schedule_input_fx(gateRack, 0, true, 42), 1);
  api.rc505_align_clock(gateRack, 50);
  assert.equal(api.rc505_input_fx_pending(gateRack, 0), 0);
  assert.equal(api.rc505_input_fx_applied_frame(gateRack, 0), -1);
  console.log('C++ WASM input FX switched at the exact capture frame and rejected a skipped AudioContext boundary.');
} finally {
  api.rc505_destroy(gateRack);
}

const imported = api.rc505_create(48000, 1);
assert.ok(imported);
try {
  const upload = new Float32Array(api.memory.buffer, api.rc505_snapshot(imported), 64);
  for (let i = 0; i < 64; i += 2) { upload[i] = 0.2; upload[i + 1] = -0.15; }
  assert.equal(api.rc505_import_slice(imported, 0, 1, 32), 0);
  assert.equal(api.rc505_import_slice(imported, 0, 0, 32), 1);
  assert.equal(api.rc505_import_slice(imported, 4, 0, 16), 1);
  assert.equal(api.rc505_length(imported, 0), 0);
  assert.equal(api.rc505_state(imported, 4), 0);
  assert.equal(api.rc505_import_commit(imported), 1);
  assert.equal(api.rc505_import_commit(imported), 0);
  assert.equal(api.rc505_import_slice(imported, 0, 32, 32), 0);
  assert.deepEqual([0, 1, 2, 3, 4].map(track => api.rc505_length(imported, track)), [32, 0, 0, 0, 16]);
  assert.equal(api.rc505_command(imported, 4, 2), 1);
  assert.equal(api.rc505_render_tracks(imported, 16), 1);
  const playback = new Float32Array(api.memory.buffer, api.rc505_track_output(imported, 4), 2);
  assert.ok(Math.abs(playback[0] - 0.2) < 1e-6 && Math.abs(playback[1] + 0.15) < 1e-6);
  console.log('C++ WASM PCM import validates slice order, publishes together, and plays stereo samples.');
} finally {
  api.rc505_destroy(imported);
}

const quantized = api.rc505_create(48000, 2);
assert.ok(quantized);
try {
  const origin = 1000003;
  const numerator = 1440000;
  const bpm = 117;
  const measureFrames = Math.round(numerator / bpm);
  const input = new Float32Array(api.memory.buffer, api.rc505_input(quantized), 512);
  const processed = new Float32Array(api.memory.buffer, api.rc505_processed_input(quantized), 512);
  const sample = frame => (frame % 251) / 256;
  const renderTo = limit => {
    while (api.rc505_frame(quantized) < limit) {
      const frame = api.rc505_frame(quantized);
      const count = Math.min(173, limit - frame);
      for (let i = 0; i < count; i++) { input[i * 2] = processed[i * 2] = sample(frame + i); }
      assert.equal(api.rc505_render_tracks(quantized, count), 1);
    }
  };
  const epochs = (rhythm, master = 1) => api.rc505_set_grid_epochs(quantized, rhythm, master, 0, 0, 0, 0, 0);
  api.rc505_align_clock(quantized, origin - 416);
  epochs(9);
  assert.equal(api.rc505_schedule_rhythm(quantized, 0, 0, false, 9, origin, numerator, bpm), 1);
  assert.equal(api.rc505_pending_frame(quantized, 0), origin);
  renderTo(origin);
  assert.equal(api.rc505_state(quantized, 0), 0);
  renderTo(origin + 7);
  assert.equal(api.rc505_recording_start(quantized, 0), origin);
  assert.equal(api.rc505_schedule_rhythm(quantized, 0, 6, false, 9, origin, numerator, bpm), 1);
  const end = origin + measureFrames;
  renderTo(end + 2);
  assert.equal(api.rc505_recording_end(quantized, 0), end);
  assert.equal(api.rc505_recording_aligned(quantized, 0), 1);
  const generation = api.rc505_revision(quantized, 0);
  const pcm = new Float32Array(api.memory.buffer, api.rc505_snapshot(quantized), 2);
  assert.equal(api.rc505_snapshot_slice(quantized, 0, generation, 0, 1), 1);
  assert.equal(pcm[0], sample(origin));
  assert.equal(api.rc505_snapshot_slice(quantized, 0, generation, measureFrames - 1, 1), 1);
  assert.equal(pcm[0], sample(end - 1));

  epochs(0);
  assert.equal(api.rc505_schedule_master(quantized, 1, 0, false, 0, 1), 1);
  const masterStart = end + measureFrames;
  assert.equal(api.rc505_pending_frame(quantized, 1), masterStart);
  renderTo(masterStart + 2);
  assert.equal(api.rc505_recording_start(quantized, 1), masterStart);
  assert.equal(api.rc505_schedule_master(quantized, 1, 6, true, 0, 1), 1);
  renderTo(masterStart + measureFrames + 2);
  assert.equal(api.rc505_state(quantized, 1), 4);
  assert.equal(api.rc505_length(quantized, 1), measureFrames);
  assert.equal(api.rc505_recording_aligned(quantized, 1), 1);

  epochs(9);
  assert.equal(api.rc505_schedule_rhythm(quantized, 2, 0, false, 9, origin, numerator, bpm), 1);
  epochs(10);
  renderTo(api.rc505_frame(quantized) + 1);
  assert.equal(api.rc505_pending(quantized, 2), -1);
  assert.equal(api.rc505_state(quantized, 2), 0);
  assert.equal(api.rc505_grid_lost(quantized, 2), 1);
  assert.equal(api.rc505_command(quantized, 2, 0), 1);
  const start = api.rc505_frame(quantized);
  renderTo(start + 131);
  assert.equal(api.rc505_schedule_rhythm(quantized, 2, 6, true, 10, origin, numerator, bpm), 1);
  epochs(0);
  renderTo(start + 132);
  assert.equal(api.rc505_length(quantized, 2), 131);
  assert.equal(api.rc505_state(quantized, 2), 3);
  assert.equal(api.rc505_recording_aligned(quantized, 2), 0);
  assert.equal(api.rc505_grid_lost(quantized, 2), 1);
  console.log('C++ WASM aligned actual PCM to fractional Rhythm and master loop boundaries and safely invalidated a changed clock.');
} finally {
  api.rc505_destroy(quantized);
}

const autoRack = api.rc505_create(48000, 1);
try {
  const input = new Float32Array(api.memory.buffer, api.rc505_input(autoRack), 128);
  const processed = new Float32Array(api.memory.buffer, api.rc505_processed_input(autoRack), 128);
  const render = () => assert.equal(api.rc505_render_tracks(autoRack, 64), 1);
  assert.equal(api.rc505_arm_auto_record(autoRack, 0, 0.25, 0), 1);
  input.fill(0.125);
  processed.fill(0.5);
  render();
  assert.equal(api.rc505_auto_record_armed(autoRack, 0), 1);
  assert.equal(api.rc505_length(autoRack, 0), 0);
  input[23 * 2 + 1] = -0.375;
  processed[23 * 2] = 0.625;
  processed[23 * 2 + 1] = -0.75;
  render();
  assert.equal(api.rc505_auto_record_armed(autoRack, 0), 0);
  assert.equal(api.rc505_recording_start(autoRack, 0), 64 + 23);
  assert.equal(api.rc505_command(autoRack, 0, 1), 1);
  assert.equal(api.rc505_length(autoRack, 0), 64 - 23);
  assert.equal(api.rc505_snapshot_slice(autoRack, 0, api.rc505_revision(autoRack, 0), 0, 1), 1);
  const pcm = new Float32Array(api.memory.buffer, api.rc505_snapshot(autoRack), 2);
  assert.deepEqual(Array.from(pcm), [0.625, -0.75]);
  assert.equal(api.rc505_arm_auto_record(autoRack, 1, 0.25, 0), 1);
  assert.equal(api.rc505_command(autoRack, 1, 1), 1);
  render();
  assert.equal(api.rc505_state(autoRack, 1), 0);
  assert.equal(api.rc505_arm_auto_record(autoRack, 1, 0.25, 0), 1);
  api.rc505_set_grid_epochs(autoRack, 0, 0, 0, 1, 0, 0, 0);
  render();
  assert.equal(api.rc505_auto_record_armed(autoRack, 1), 0);
  assert.equal(api.rc505_state(autoRack, 1), 0);
  console.log('C++ WASM Auto Rec triggered at the exact raw right-channel sample, captured processed stereo, and cancelled safely.');
} finally {
  api.rc505_destroy(autoRack);
}

const bounceRack = api.rc505_create(48000, 1);
try {
  assert.ok(bounceRack);
  const snapshot = new Float32Array(api.memory.buffer, api.rc505_snapshot(bounceRack), 64);
  const raw = new Float32Array(api.memory.buffer, api.rc505_input(bounceRack), 64);
  const wet = new Float32Array(api.memory.buffer, api.rc505_processed_input(bounceRack), 64);
  const firstLoop = Array.from({ length: 64 }, (_, sample) => sample % 2 ? -0.25 : 0.125 + sample / 512);
  for (const [track, samples] of [[0, firstLoop], [1, firstLoop.map(sample => -sample * 2)]]) {
    snapshot.set(samples);
    assert.equal(api.rc505_import_slice(bounceRack, track, 0, 32), 1);
  }
  assert.equal(api.rc505_import_commit(bounceRack), 1);
  assert.equal(api.rc505_command(bounceRack, 0, 2), 1);
  assert.equal(api.rc505_command(bounceRack, 1, 2), 1);
  assert.equal(api.rc505_command(bounceRack, 2, 0, 1 << 2), 0, 'self Bounce must be rejected');
  assert.equal(api.rc505_command(bounceRack, 2, 0, 1 << 5), 0, 'out-of-range source must be rejected');
  assert.equal(api.rc505_command(bounceRack, 2, 0, 1 << 0), 1);
  raw.fill(0);
  wet.fill(0.0625);
  assert.equal(api.rc505_render_tracks(bounceRack, 32), 1);
  assert.equal(api.rc505_command(bounceRack, 2, 1), 1);
  const read = (track, frames) => {
    assert.equal(api.rc505_snapshot_slice(bounceRack, track, api.rc505_revision(bounceRack, track), 0, frames), 1);
    return Array.from(snapshot.subarray(0, frames * 2));
  };
  const recorded = firstLoop.map(sample => sample + 0.0625);
  assert.deepEqual(read(2, 32), recorded);
  assert.deepEqual(read(0, 32), firstLoop);

  // A quantized target reads the source from the exact scheduled frame.
  api.rc505_set_grid_epochs(bounceRack, 7, 0, 0, 0, 0, 0, 0);
  assert.equal(api.rc505_schedule_rhythm(bounceRack, 3, 0, false, 7, 37, 2_880_000, 120, 1 << 0), 1);
  assert.equal(api.rc505_render_tracks(bounceRack, 32), 1);
  assert.equal(api.rc505_recording_start(bounceRack, 3), 37);
  assert.equal(api.rc505_command(bounceRack, 3, 1), 1);
  assert.deepEqual(read(3, 27), recorded.slice(10));

  // After a completed recording, a new overdub snapshots a new source list.
  assert.equal(api.rc505_command(bounceRack, 2, 2), 1);
  assert.equal(api.rc505_command(bounceRack, 2, 3, 1 << 1), 1);
  wet.fill(0);
  assert.equal(api.rc505_render_tracks(bounceRack, 32), 1);
  assert.equal(api.rc505_command(bounceRack, 2, 1), 1);
  assert.deepEqual(read(2, 32), recorded.map((sample, index) => sample - firstLoop[index] * 2));

  // Source audio does not satisfy AUTO REC. The mask survives REC -> DUB.
  assert.equal(api.rc505_arm_auto_record(bounceRack, 4, 0.25, 0, 1 << 0), 1);
  assert.equal(api.rc505_render_tracks(bounceRack, 32), 1);
  assert.equal(api.rc505_auto_record_armed(bounceRack, 4), 1);
  raw[1] = -0.5;
  assert.equal(api.rc505_render_tracks(bounceRack, 32), 1);
  assert.equal(api.rc505_finish(bounceRack, 4, true), 1);
  assert.equal(api.rc505_render_tracks(bounceRack, 32), 1);
  assert.equal(api.rc505_command(bounceRack, 4, 1), 1);
  assert.deepEqual(read(4, 32), firstLoop.map(sample => sample * 2));
  console.log('C++ WASM Bounce captured only selected pre-FX stereo sources at exact start frames and preserved source PCM.');
} finally {
  api.rc505_destroy(bounceRack);
}

const historyRack = api.rc505_create(48000, 1);
try {
  const track = 0;
  const undo = 1, redo = 2, historyBusy = 4, hasMark = 8, canSetMark = 16;
  const command = action => assert.equal(api.rc505_command(historyRack, track, action), 1);
  const flags = () => api.rc505_history_flags(historyRack, track);
  const signal = (frames, left, right) => {
    const input = new Float32Array(api.memory.buffer, api.rc505_input(historyRack), frames * 2);
    for (let i = 0; i < frames; i++) { input[i * 2] = left; input[i * 2 + 1] = right; }
    assert.equal(api.rc505_render(historyRack, frames), 1);
  };
  const readPcm = () => {
    const count = api.rc505_length(historyRack, track);
    const revision = api.rc505_revision(historyRack, track);
    assert.equal(api.rc505_snapshot_slice(historyRack, track, revision, 0, count), 1);
    return Array.from(new Float32Array(api.memory.buffer, api.rc505_snapshot(historyRack), count * 2));
  };
  const begin = action => assert.equal(api.rc505_history_begin(historyRack, track, action), 1);
  const finish = () => {
    let quanta = 0;
    while (flags() & historyBusy) {
      assert.ok(++quanta <= 50, 'history job did not finish');
      signal(1, 0, 0);
    }
    assert.equal(api.rc505_history_succeeded(historyRack, track), 1);
  };
  command(0);
  signal(100, 0.125, -0.25);
  command(1);
  const base = readPcm();
  assert.equal(flags() & (undo | redo | canSetMark), undo);
  begin(1);
  assert.ok(flags() & historyBusy);
  assert.equal(api.rc505_command(historyRack, track, 2), 0);
  assert.equal(api.rc505_snapshot_slice(historyRack, track, api.rc505_revision(historyRack, track), 0, 1), 0);
  finish();
  assert.equal(api.rc505_length(historyRack, track), 0);
  assert.equal(flags() & (undo | redo), redo);
  begin(2);
  finish();
  assert.deepEqual(readPcm(), base);

  assert.equal(api.rc505_track_configuration(historyRack, track, false, false, 2, false), 1);
  command(2);
  signal(91, 0, 0);
  command(3);
  signal(124, -0.375, 0.5);
  command(1);
  const dubbed = readPcm();
  assert.notDeepEqual(dubbed, base);
  assert.equal(flags() & (undo | redo | canSetMark), undo | canSetMark);
  begin(3);
  assert.equal(flags() & hasMark, 0);
  finish();
  assert.equal(flags() & hasMark, hasMark);
  const generation = api.rc505_mark_generation(historyRack, track);
  assert.ok(generation > 0);
  assert.equal(api.rc505_mark_retained(historyRack, track), 800);
  assert.equal(api.rc505_history_total(historyRack), 1600);
  begin(1);
  finish();
  assert.deepEqual(readPcm(), base);
  assert.equal(api.rc505_mark_generation(historyRack, track), generation);
  begin(2);
  finish();
  assert.deepEqual(readPcm(), dubbed);
  begin(4);
  assert.equal(flags() & hasMark, 0);
  assert.equal(api.rc505_history_total(historyRack), 800);
  assert.deepEqual(readPcm(), dubbed);
  begin(0);
  finish();
  assert.equal(api.rc505_length(historyRack, track), 0);
  begin(1);
  finish();
  assert.deepEqual(readPcm(), dubbed);
  begin(2);
  assert.equal(api.rc505_length(historyRack, track), 0);
  assert.equal(flags() & (undo | redo), undo);
  console.log('C++ WASM history restored exact stereo samples after a wrapped REPLACE2 overdub and clear. Independent Mark SET/CLEAR did not modify PCM.');
} finally {
  api.rc505_destroy(historyRack);
}

const sourceRack = api.rc505_create(48000, 2);
assert.ok(sourceRack);
try {
  const loopFrames = 4800;
  const snapshot = new Float32Array(api.memory.buffer, api.rc505_snapshot(sourceRack), 8192);
  const pcm = Float32Array.from({ length: loopFrames * 2 }, (_, i) =>
    Math.sin((Math.floor(i / 2) * (i % 2 ? 31 : 50) / loopFrames) * 2 * Math.PI) * 0.2);
  for (const track of [0, 1]) {
    for (let first = 0; first < loopFrames; first += 4096) {
      const frames = Math.min(loopFrames - first, 4096);
      snapshot.set(pcm.subarray(first * 2, (first + frames) * 2));
      assert.equal(api.rc505_import_slice(sourceRack, track, first, frames), 1);
    }
  }
  assert.equal(api.rc505_import_commit(sourceRack), 1);
  const source = (mode, beats, speed, mix) =>
    api.rc505_source_configuration(sourceRack, 0, mode, 300, beats, 1, speed, mix, 0.05, 0);
  const first = new Float32Array(api.memory.buffer, api.rc505_track_output(sourceRack, 0), 512);
  const sibling = new Float32Array(api.memory.buffer, api.rc505_track_output(sourceRack, 1), 512);
  assert.equal(source(1, 0.125, 0, 100), 1);
  assert.equal(source(1, 5, 0, 100), 0);
  assert.equal(api.rc505_source_status(sourceRack, 0), 2);
  for (const track of [0, 1]) assert.equal(api.rc505_command(sourceRack, track, 2), 1);
  assert.equal(api.rc505_render_tracks(sourceRack, 256), 1);
  assert.equal(api.rc505_source_status(sourceRack, 0), 3);
  assert.equal(api.rc505_source_status(sourceRack, 1), 0);
  for (let frame = 64; frame < 256; frame++) {
    assert.equal(first[2 * frame], pcm[2 * (frame + 1200)]);
    assert.equal(first[2 * frame + 1], pcm[2 * (frame + 1200) + 1]);
    assert.equal(sibling[2 * frame], pcm[2 * frame]);
  }
  assert.equal(source(2, 0, 50, 0), 1);
  assert.equal(api.rc505_render_tracks(sourceRack, 256), 1);
  assert.deepEqual(first.subarray(128), sibling.subarray(128));
  assert.equal(source(2, 0, 50, 100), 1);
  for (let block = 0; block < 64; block++) assert.equal(api.rc505_render_tracks(sourceRack, 256), 1);
  assert.ok(first.some((sample, index) => Math.abs(sample - sibling[index]) > 0.1));
  const vinylOut = new Float32Array(4096);
  for (let block = 0; block < 16; block++) {
    assert.equal(api.rc505_render_tracks(sourceRack, 256), 1);
    for (let frame = 0; frame < 256; frame++) vinylOut[block * 256 + frame] = first[2 * frame];
  }
  const tonePower = hz => {
    let real = 0, imaginary = 0;
    for (let frame = 0; frame < vinylOut.length; frame++) {
      const angle = (2 * Math.PI * hz * frame) / 48000;
      real += vinylOut[frame] * Math.cos(angle);
      imaginary += vinylOut[frame] * Math.sin(angle);
    }
    return real ** 2 + imaginary ** 2;
  };
  assert.ok(tonePower(750) > tonePower(500) * 30, 'VINYL FLICK should sustain 1.5× playback at full mix.');
  assert.equal(api.rc505_configure_track_pitch(sourceRack, 0, 1, 7, 70, 1200, 8000, 0), 1);
  assert.equal(api.rc505_source_mode(sourceRack, 0), 2);
  assert.equal(api.rc505_source_status(sourceRack, 0), 0);
  assert.equal(api.rc505_configure_track_pitch(sourceRack, 0, 0, 0, 70, 1200, 8000, 1), 1);
  assert.equal(api.rc505_source_status(sourceRack, 0), 3);
  const revision = api.rc505_revision(sourceRack, 0);
  assert.equal(api.rc505_snapshot_slice(sourceRack, 0, revision, 0, 4096), 1);
  assert.deepEqual(snapshot.subarray(0, 8192), pcm.subarray(0, 8192));
  assert.equal(api.rc505_snapshot_slice(sourceRack, 0, revision, 4096, loopFrames - 4096), 1);
  assert.deepEqual(snapshot.subarray(0, (loopFrames - 4096) * 2), pcm.subarray(8192));
  console.log('C++ WASM BEAT SHIFT and VINYL FLICK moved only the selected source reader, respected pitch conflicts, and kept exact PCM.');
} finally {
  api.rc505_destroy(sourceRack);
}

const filter = api.rc505_stream_create(48000);
assert.ok(filter);
try {
  const control = new Uint8Array(api.memory.buffer, api.rc505_stream_control(filter), 128);
  const samples = new Float32Array(api.memory.buffer, api.rc505_stream_samples(filter), 256);
  const key = text => { control.fill(0); control.set(new TextEncoder().encode(text)); };
  key('filter.lpf');
  assert.equal(api.rc505_stream_effect(filter), 1);
  key('cutoff_hz');
  assert.equal(api.rc505_stream_parameter(filter, 200, 0), 1);
  const loop = bypassed => {
    assert.equal(api.rc505_stream_bypass(filter, bypassed, 0), 1);
    for (let block = 0; block < 30; block++) {
      for (let i = 0; i < samples.length; i++) samples[i] = 0.5 * Math.sin(i * Math.PI / 4);
      assert.equal(api.rc505_stream_render(filter, samples.length, 1), 1);
    }
    return Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
  };
  const dry = loop(true);
  const wet = loop(false);
  assert.ok(dry > 0.3 && wet < dry * 0.1, `LPF attenuation: dry=${dry} wet=${wet}`);
  console.log('C++ WASM LPF PCM attenuation and bypass verified.');
} finally {
  api.rc505_stream_destroy(filter);
}

const processor = api.rc505_stream_create(48000);
try {
  let samples;
  const key = text => {
    const control = new Uint8Array(api.memory.buffer, api.rc505_stream_control(processor), 128);
    control.fill(0);
    control.set(new TextEncoder().encode(text));
  };
  const effect = id => {
    key(id);
    assert.equal(api.rc505_stream_effect(processor), 1);
    assert.equal(api.rc505_stream_bypass(processor, false, 0), 1);
    samples = new Float32Array(api.memory.buffer, api.rc505_stream_samples(processor), 256);
  };
  const parameter = (name, value, rampFrames = 0) => {
    key(name);
    assert.equal(api.rc505_stream_parameter(processor, value, rampFrames), 1, name);
  };
  const rms = (blocks, signal) => {
    let square = 0;
    for (let block = 0; block < blocks; block++) {
      for (let i = 0; i < samples.length; i++) samples[i] = signal(block * samples.length + i);
      assert.equal(api.rc505_stream_render(processor, samples.length, 1), 1);
      for (const sample of samples) { assert.ok(Number.isFinite(sample)); square += sample ** 2; }
    }
    return Math.sqrt(square / (blocks * samples.length));
  };
  effect('dynamics');
  parameter('threshold_db', -30);
  parameter('ratio', 10);
  parameter('attack_ms', 1);
  const compressed = rms(60, i => 0.6 * Math.sin(i * 2 * Math.PI / 64));
  assert.ok(compressed > 0.01 && compressed < 0.16, `compressor RMS ${compressed}`);

  effect('eq');
  parameter('low_frequency_hz', 200);
  parameter('low_gain_db', -12);
  const equalized = rms(55, i => 0.6 * Math.sin(i * 2 * Math.PI / 960));
  assert.ok(equalized > 0.05 && equalized < 0.17, `EQ RMS ${equalized}`);

  effect('reverb');
  parameter('decay_seconds', 1.5);
  parameter('wet_mix', 1);
  const tail = rms(120, i => i === 0 ? 1 : 0);
  assert.ok(tail > 0.00002 && tail < 0.02, `reverb tail RMS ${tail}`);
  console.log('C++ WASM dynamics, EQ and reverb parameter-dependent PCM verified.');

  const distortion = (mode, gainDb) => {
    effect('dist');
    parameter('drive_db', 18, 1);
    parameter('legacy_mode', mode, 1);
    parameter('output_gain_db', gainDb, 1);
    parameter('mix_percent', 100, 1);
    return rms(30, i => 0.21 * Math.sin(i * 2 * Math.PI / 64));
  };
  const clipped = distortion(1, 0);
  const fuzz = distortion(2, 0);
  const attenuated = distortion(1, -12);
  assert.ok(Math.abs(clipped - fuzz) > 0.01);
  assert.ok(Math.abs(attenuated / clipped - 10 ** (-12 / 20)) < 1e-5);

  const delayImpulse = (time, tone) => {
    effect('fractional_delay');
    parameter('delay_ms', time, 1);
    parameter('feedback', 0.7, 1);
    parameter('feedback_tone_hz', tone, 1);
    parameter('wet_mix', 1, 1);
    samples.fill(0);
    samples[0] = 0.8;
    assert.equal(api.rc505_stream_render(processor, samples.length / 2, 2), 1);
    const left = Array.from(samples).filter((_, i) => i % 2 === 0);
    const right = Array.from(samples).filter((_, i) => i % 2 !== 0);
    assert.ok(right.every(value => value === 0));
    return left;
  };
  const dark = delayImpulse(1, 150);
  const bright = delayImpulse(1, 8000);
  assert.ok(dark.slice(0, 48).every(value => Math.abs(value) < 1e-7));
  assert.ok(Math.abs(dark[48] - 0.8) < 1e-6);
  assert.ok(bright[96] > dark[96] * 5);
  assert.ok(Math.abs(delayImpulse(2, 8000)[96] - 0.8) < 1e-6);
  console.log('C++ WASM DIST switched waveshapers and output gain. DELAY honored sub-10 ms timing, feedback tone, and stereo isolation.');

  effect('fractional_delay');
  parameter('delay_ms', 1, 1);
  parameter('wet_mix', 1, 1);
  assert.equal(api.rc505_stream_bypass(processor, true, 0), 1);
  samples.fill(0);
  samples[2 * 63] = 0.75;
  assert.equal(api.rc505_stream_render(processor, 64, 2), 1);
  assert.ok(samples.every((sample, index) => sample === (index === 2 * 63 ? 0.75 : 0)));
  assert.equal(api.rc505_stream_bypass(processor, false, 4), 1);
  samples.fill(0);
  assert.equal(api.rc505_stream_render(processor, 64, 2), 1);
  assert.ok(samples.every((sample, index) => sample === (index === 2 * 47 ? 0.75 : 0)),
    'The bypassed impulse must advance the wet delay and return at the original sample after re-enable.');
  console.log('C++ WASM settled bypass preserved dry PCM and the audible delay tail across re-enable.');

  // Force a known zero wet return while the wrapper fades the dry signal in
  // and out. A partial quantum must not advance the ramp to its end.
  effect('fractional_delay');
  parameter('wet_mix', 1, 1);
  parameter('output_mix', 0);
  const checkBlend = (frames, expected) => {
    for (let frame = 0; frame < frames; frame++) {
      samples[2 * frame] = 0.5;
      samples[2 * frame + 1] = -0.25;
    }
    assert.equal(api.rc505_stream_render(processor, frames, 2), 1);
    for (let frame = 0; frame < frames; frame++) {
      assert.equal(samples[2 * frame], 0.5 * expected(frame));
      assert.ok(samples[2 * frame + 1] === -0.25 * expected(frame));
    }
  };
  checkBlend(4, () => 1);
  parameter('output_mix', 1, 8);
  checkBlend(3, frame => 1 - (frame + 1) / 8);
  checkBlend(5, frame => 1 - (frame + 4) / 8);
  checkBlend(2, () => 0);
  parameter('output_mix', 1);

  const echo = (id, controls, numberOfFrames = 48000, stimulus = frame => frame === 0 ? 0.5 : 0, carrier) => {
    effect(id);
    for (const [name, value] of Object.entries(controls)) parameter(name, value, 1);
    assert.equal(api.rc505_stream_bypass(processor, false, 0), 1);
    const result = [new Float32Array(numberOfFrames), new Float32Array(numberOfFrames)];
    const carrierSamples = carrier
      ? new Float32Array(api.memory.buffer, api.rc505_stream_carrier_samples(processor), 512) : undefined;
    for (let start = 0; start < numberOfFrames; start += 128) {
      const frames = Math.min(128, numberOfFrames - start);
      samples.fill(0);
      for (let frame = 0; frame < frames; frame++) samples[2 * frame] = stimulus(start + frame);
      if (carrierSamples) {
        carrierSamples.fill(0);
        for (let frame = 0; frame < frames; frame++) carrierSamples[2 * frame] = carrier(start + frame);
        assert.equal(api.rc505_stream_bind_carrier(processor, frames), 1);
      }
      assert.equal(api.rc505_stream_render(processor, frames, 2), 1);
      for (let frame = 0; frame < frames; frame++) {
        result[0][start + frame] = samples[2 * frame];
        result[1][start + frame] = samples[2 * frame + 1];
      }
    }
    assert.ok(result.every(channel => channel.every(Number.isFinite)));
    return result;
  };
  const energy = samples => samples.reduce((sum, sample) => sum + sample ** 2, 0);
  const peakFrame = samples => samples.reduce((max, sample, frame) => Math.abs(sample) > Math.abs(samples[max]) ? frame : max, 0);
  const wetEcho = { official_d_level: 0, official_e_level: 100 };
  const panning = echo('panning_delay', { official_time: 50, ...wetEcho });
  assert.ok(energy(panning[0]) > 0.02 && energy(panning[1]) > 0.02);
  assert.ok(Math.abs(peakFrame(panning[0]) - peakFrame(panning[1])) >= 2400);
  const modControls = { official_time: 100, ...wetEcho };
  const modDryDepth = echo('mod_delay', { ...modControls, official_mod_depth: 0 });
  const modWetDepth = echo('mod_delay', { ...modControls, official_mod_depth: 100 });
  assert.equal(peakFrame(modDryDepth[0]), 4800);
  assert.ok(Math.abs(peakFrame(modWetDepth[0]) - 4800) > 24);
  assert.equal(energy(modWetDepth[1]), 0);
  const tapeControls = { official_variant: 2, ...wetEcho };
  const tapeSpeedMode = echo('tape_echo', { official_variant: 1, official_repeat_rate: 50, ...wetEcho });
  const fastTape = echo('tape_echo', { ...tapeControls, official_repeat_rate: 60 });
  const slowTape = echo('tape_echo', { ...tapeControls, official_repeat_rate: 180 });
  const mutedTape = echo('tape_echo', { ...tapeControls, official_repeat_rate: 60, official_e_level: 0 });
  assert.ok(energy(tapeSpeedMode[0]) > 0.001 && energy(fastTape[0]) > 0.001 && energy(slowTape[0]) > 0.001);
  assert.ok(peakFrame(slowTape[0]) > peakFrame(fastTape[0]) + 4800);
  assert.equal(energy(mutedTape[0]) + energy(mutedTape[1]), 0);
  console.log('C++ WASM stereo mix ramp and PANNING DELAY, MOD DELAY and TAPE ECHO PCM verified.');

  const reverse = echo('reverse_delay', { official_time: 50, official_feedback: 1, ...wetEcho }, 9600,
    frame => frame === 600 ? 0.25 : frame === 1600 ? 0.5 : 0);
  // A complete 2,400-frame segment is played in the opposite sample order.
  assert.equal(reverse[0][2400 + 2399 - 1600], 0.5);
  assert.equal(reverse[0][2400 + 2399 - 600], 0.25);
  assert.equal(energy(reverse[1]), 0);
  const halfBeatControls = { segment_beats: 0.5, feedback_percent: 0, mix_percent: 100 };
  const reverseImpulse = frame => frame === 1800 ? 0.5 : 0;
  const legacyReverse = echo('reverse_delay', { ...halfBeatControls, bpm: 120 }, 36000, reverseImpulse);
  const fasterReverse = echo('reverse_delay', { ...halfBeatControls, bpm: 240 }, 36000, reverseImpulse);
  assert.ok(energy(legacyReverse[0]) > 0.01 && energy(fasterReverse[0]) > 0.01);
  assert.ok(peakFrame(legacyReverse[0]) > peakFrame(fasterReverse[0]) + 10000);

  const reverseRoomControls = { official_time: 0.3, official_pre_delay: 0, ...wetEcho };
  const shortGate = echo('reverse_reverb', { ...reverseRoomControls, official_gate_time: 0.1 });
  const longGate = echo('reverse_reverb', { ...reverseRoomControls, official_gate_time: 0.3 });
  assert.ok(energy(shortGate[1]) > 0.0001 && energy(longGate[1]) > 0.0001);
  assert.equal(energy(shortGate[0].subarray(0, 4800)), 0);
  assert.equal(energy(longGate[0].subarray(0, 14400)), 0);
  const gateControls = { damping_cutoff_hz: 250, official_time: 1, official_pre_delay: 0, ...wetEcho };
  const wetGate = echo('gate_reverb', { ...gateControls, official_threshold: 0 });
  const closedGate = echo('gate_reverb', { ...gateControls, official_threshold: 100 });
  assert.ok(energy(wetGate[0]) + energy(wetGate[1]) > 0.0001);
  assert.equal(energy(closedGate[0]) + energy(closedGate[1]), 0);
  console.log('C++ WASM reverse segment order, legacy tempo, rising reverb onset and gated reverb thresholds verified.');

  const renderModulation = (id, controls, signal, rightSignal = signal) => {
    effect(id);
    for (const [name, value] of Object.entries(controls)) parameter(name, value, 1);
    assert.equal(api.rc505_stream_bypass(processor, false, 0), 1);
    let leftEnergy = 0;
    let rightEnergy = 0;
    let stereoDifference = 0;
    for (let block = 0; block < 140; block++) {
      for (let i = 0; i < 128; i++) {
        samples[2 * i] = signal(128 * block + i);
        samples[2 * i + 1] = rightSignal(128 * block + i);
      }
      assert.equal(api.rc505_stream_render(processor, 128, 2), 1);
      for (let i = 0; i < 128; i++) {
        const left = samples[2 * i];
        const right = samples[2 * i + 1];
        assert.ok(Number.isFinite(left) && Number.isFinite(right));
        leftEnergy += left * left;
        rightEnergy += right * right;
        stereoDifference += (left - right) ** 2;
      }
    }
    return { leftEnergy, rightEnergy, stereoDifference };
  };
  const sine = i => 0.2 * Math.sin(2 * Math.PI * 370 * i / 48000);
  const flanger = renderModulation('flanger', { official_d_level: 0, official_e_level: 80 }, sine);
  const mutedFlanger = renderModulation('flanger', { official_d_level: 0, official_e_level: 0 }, sine);
  assert.ok(flanger.leftEnergy > 10 && mutedFlanger.leftEnergy < 1e-8);
  const phaserControls = { rate_hz: 20, depth: 0.8, stages: 8 };
  const phaser = renderModulation('phaser', { ...phaserControls, feedback: 0.95 }, sine, () => 0);
  const phaserNoFeedback = renderModulation('phaser', { ...phaserControls, feedback: 0 }, sine);
  assert.equal(phaser.rightEnergy, 0);
  assert.ok(Math.abs(phaser.leftEnergy - phaserNoFeedback.leftEnergy) > 10);
  const ring = renderModulation('ring_mod', { carrier_hz: 440, depth: 1, wet_mix: 1 }, sine);
  const stationaryRing = renderModulation('ring_mod', { carrier_hz: 0, depth: 1, wet_mix: 1, waveform: 0 }, sine);
  assert.ok(ring.leftEnergy > 50 && stationaryRing.leftEnergy === 0);
  const tremolo = renderModulation('tremolo', { rate_hz: 6, depth: 1, waveform: 2 }, sine);
  const dryTremolo = renderModulation('tremolo', { rate_hz: 6, depth: 0, waveform: 2 }, sine);
  assert.ok(tremolo.leftEnergy < dryTremolo.leftEnergy * 0.65 && tremolo.leftEnergy > dryTremolo.leftEnergy * 0.35);
  const pan = renderModulation('auto_pan', { rate_hz: 5, depth: 1, waveform: 1 }, sine);
  assert.ok(pan.stereoDifference > 100 && pan.leftEnergy > 20 && pan.rightEnergy > 20);
  const chorusControls = { rate_hz: 4, delay_ms: 15, depth_ms: 4, feedback: 0.5, wet_mix: 1 };
  const sharpChorus = renderModulation('chorus', { ...chorusControls, voices: 1, feedback_tone_hz: 12000 }, sine);
  const thickChorus = renderModulation('chorus', { ...chorusControls, voices: 4, feedback_tone_hz: 12000 }, sine);
  const darkChorus = renderModulation('chorus', { ...chorusControls, voices: 1, feedback_tone_hz: 100 }, sine);
  assert.ok(Math.abs(sharpChorus.leftEnergy - thickChorus.leftEnergy) > 10);
  assert.ok(Math.abs(sharpChorus.leftEnergy - darkChorus.leftEnergy) > 10);
  console.log('C++ WASM FLANGER, PHASER, RING.MOD, TREMOLO, AUTO PAN and CHORUS rendered modulation, stereo movement and named control changes.');

  const preampOpen = renderModulation('preamp', { official_gain: 65, official_e_level: 100 }, sine, () => 0);
  const preampMuted = renderModulation('preamp', { official_gain: 65, official_e_level: 0 }, sine, () => 0);
  assert.ok(preampOpen.leftEnergy > 0.5);
  assert.equal(preampOpen.rightEnergy, 0);
  assert.equal(preampMuted.leftEnergy, 0);
  const sustainFull = renderModulation('sustainer', { official_sustain: 70, official_level: 100 }, sine);
  const sustainQuiet = renderModulation('sustainer', { official_sustain: 70, official_level: 25 }, sine);
  assert.ok(sustainFull.leftEnergy > 0.5);
  assert.ok(Math.abs(sustainFull.leftEnergy / sustainQuiet.leftEnergy - 16) < 0.01);
  const swells = frame => frame >= 1000 && frame < 7000 ? sine(frame) : 0;
  const fastGear = renderModulation('slow_gear', { official_rise_time: 0, official_level: 100 }, swells);
  const slowGear = renderModulation('slow_gear', { official_rise_time: 100, official_level: 100 }, swells);
  assert.ok(fastGear.leftEnergy > 2 * slowGear.leftEnergy);

  const loFi = echo('lo_fi', { official_bitdepth: -1000, official_samplerate: 4, official_balance: 100 }, 128,
    frame => frame / 128);
  assert.deepEqual([...loFi[0].subarray(4, 12)], [4, 4, 4, 4, 8, 8, 8, 8].map(frame => frame / 128));
  const undetuned = renderModulation('vibrato', { official_depth: 0, ...wetEcho }, sine);
  const detuned = renderModulation('vibrato', { official_depth: 100, ...wetEcho }, sine);
  assert.equal(undetuned.stereoDifference, 0);
  assert.ok(detuned.stereoDifference > 10);
  const leftOnly = renderModulation('manual_pan', { official_position: -50 }, sine);
  const rightOnly = renderModulation('manual_pan', { official_position: 50 }, sine);
  assert.ok(leftOnly.leftEnergy > 100 && leftOnly.rightEnergy === 0);
  assert.ok(rightOnly.rightEnergy > 100 && rightOnly.leftEnergy < 1e-9);
  const stereoRight = frame => 0.6 * sine(frame);
  const wideStereo = renderModulation('stereo_enhance', { official_enhance: 100 }, sine, stereoRight);
  const narrowStereo = renderModulation('stereo_enhance', { official_enhance: 0 }, sine, stereoRight);
  assert.ok(wideStereo.stereoDifference > narrowStereo.stereoDifference * 1.5);
  const antiPhase = renderModulation('stereo_enhance', { official_enhance: 100 }, sine, frame => -sine(frame));
  assert.equal(antiPhase.leftEnergy + antiPhase.rightEnergy, 0);
  console.log('C++ WASM PREAMP level, SUSTAINER gain, SLOW GEAR rise, LO-FI hold, VIBRATO depth and stereo controls verified.');

  const beatBurst = frame => frame >= 200 && frame < 1600 ? sine(frame) : 0;
  for (const [id, length] of [['beat_repeat', -0.25], ['beat_scatter', -0.125]]) {
    const captured = echo(id, { bpm: 300, official_length: length }, 16000, beatBurst);
    const off = echo(id, { bpm: 300, official_length: -1000 }, 16000, beatBurst);
    assert.ok(energy(captured[0].subarray(2400)) > 0.01, `${id} should render captured material after input stopped.`);
    assert.equal(energy(off[0].subarray(1600)), 0);
    assert.equal(energy(captured[1]), 0);
  }
  const rollBurst = frame => frame >= 120 && frame < 560 ? sine(frame) : 0;
  const rollOne = echo('roll', { official_variant: 1, official_time: 20, official_feedback: 3, official_roll: 1, official_balance: 100 }, 8000, rollBurst);
  const rollTwo = echo('roll', { official_variant: 2, official_time: 20, official_repeat: 3, official_roll: 2, official_balance: 100 }, 8000, rollBurst);
  assert.ok(energy(rollOne[0].subarray(960)) > 0.01);
  assert.ok(energy(rollTwo[0].subarray(960)) > 0.01);
  assert.notDeepEqual(rollOne[0], rollTwo[0]);
  const frozen = echo('freeze', { capture_ms: 10, freeze: 1, mix_percent: 100 }, 8000,
    frame => frame < 900 ? sine(frame) : 0);
  assert.ok(energy(frozen[0].subarray(4000)) > 0.01);
  assert.equal(energy(frozen[1]), 0);

  const gatePattern = { bpm: 120, official_rate: -0.125, official_depth: 100, official_comp_gain: 0 };
  const shortDuty = renderModulation('pattern_slicer', { ...gatePattern, official_duty: 25 }, () => 0.2);
  const longDuty = renderModulation('pattern_slicer', { ...gatePattern, official_duty: 75 }, () => 0.2);
  assert.ok(longDuty.leftEnergy > shortDuty.leftEnergy * 1.25);
  const stepControls = { ...gatePattern, official_step_max: 4, official_step_length: 100 };
  const openSteps = echo('step_slicer', stepControls, 16000, () => 0.2);
  const cutSecondStep = echo('step_slicer', { ...stepControls, official_step_level_2: 0 }, 16000, () => 0.2);
  assert.ok(energy(cutSecondStep[0].subarray(3200, 5800)) < energy(openSteps[0].subarray(3200, 5800)) * 0.01);
  assert.deepEqual(cutSecondStep[0].subarray(100, 2800), openSteps[0].subarray(100, 2800));
  assert.equal(energy(cutSecondStep[1]), 0);
  console.log('C++ WASM rhythm effects verified captured tails, Roll variants, Freeze recall, Pattern duty and an isolated Step Slicer level.');

  const gate = { gate_bpm: 300, gate_division_beats: 0.5, gate_attack_ms: 2, gate_release_ms: 2 };
  const samplesWithoutGate = echo('isolator', { ...gate, gate_depth_percent: 0 }, 5400, sine);
  const halfDepth = echo('isolator', { ...gate, gate_depth_percent: 50 }, 5400, sine);
  const energyInOffBeat = (result) => energy(result[0].subarray(2700, 4600));
  assert.deepEqual(halfDepth[0].subarray(200, 2000), samplesWithoutGate[0].subarray(200, 2000));
  assert.ok(Math.abs(energyInOffBeat(halfDepth) / energyInOffBeat(samplesWithoutGate) - 0.25) < 1e-6);
  assert.equal(energy(halfDepth[1]), 0);
  const lowTone = frame => Math.sin(2 * Math.PI * 60 * frame / 48000) * 0.25;
  const officialBand = { official_band: 0, official_depth: 0 };
  const bandUp = echo('isolator', { ...officialBand, official_band_level: 100 }, 9600, lowTone);
  const bandDown = echo('isolator', { ...officialBand, official_band_level: 0 }, 9600, lowTone);
  assert.ok(energy(bandDown[0].subarray(4800)) < energy(bandUp[0].subarray(4800)) * 0.02);

  const twistParams = { official_rise: 35, official_release: 1, official_fall: 60 };
  const dryTwist = echo('twist', { ...twistParams, official_level: 0 }, 24000, beatBurst);
  const wetTwist = echo('twist', { ...twistParams, official_level: 100 }, 24000, beatBurst);
  assert.equal(energy(dryTwist[0].subarray(1600)), 0);
  assert.ok(energy(wetTwist[0].subarray(1600)) > 0.05);
  assert.equal(energy(wetTwist[1]), 0);

  const granularControls = { official_time: 0, official_feedback: 25 };
  const dryGranular = echo('granular_delay', { ...granularControls, official_e_level: 0 }, 16000, beatBurst);
  const wetGranular = echo('granular_delay', { ...granularControls, official_e_level: 100 }, 16000, beatBurst);
  const granularWithLegacyFeedback = echo('granular_delay', { ...granularControls, official_e_level: 100, feedback_percent: 95 }, 16000, beatBurst);
  assert.equal(energy(dryGranular[0].subarray(1600)), 0);
  assert.ok(energy(wetGranular[0].subarray(1600)) > 0.01);
  assert.equal(energy(wetGranular[1]), 0);
  assert.deepEqual(granularWithLegacyFeedback[0], wetGranular[0]);

  const warpWave = frame => frame < 2400 ? sine(frame) : 0;
  const warpControls = { bpm: 300, capture_beats: 0.25, smear_percent: 100, feedback_percent: 0 };
  const releasedWarp = echo('warp', { ...warpControls, official_level: 100 }, 48000, warpWave);
  const heldWarp = echo('warp', { ...warpControls, freeze: 1, official_level: 100 }, 48000, warpWave);
  const dryWarp = echo('warp', { ...warpControls, freeze: 1, official_level: 0 }, 48000, warpWave);
  assert.equal(energy(dryWarp[0].subarray(2400)), 0);
  assert.ok(energy(heldWarp[0].subarray(30000)) > 0.1);
  assert.ok(energy(releasedWarp[0].subarray(30000)) < energy(heldWarp[0].subarray(30000)) * 0.01);
  console.log('C++ WASM verified ISOLATOR band and gate depth, TWIST level, GRANULAR DELAY tails and WARP capture recall.');

  const note = (hz, frame) => 0.35 * Math.sin(2 * Math.PI * hz * frame / 48000);
  const magnitudeAt = (pcm, hz) => {
    let real = 0;
    let imaginary = 0;
    for (let frame = 0; frame < pcm.length; frame++) {
      const phase = 2 * Math.PI * hz * frame / 48000;
      real += pcm[frame] * Math.cos(phase);
      imaginary += pcm[frame] * Math.sin(phase);
    }
    return 2 * Math.hypot(real, imaginary) / pcm.length;
  };
  const tuningInput = frame => note(220, frame);
  const listen = (id, controls, source = tuningInput) => echo(id, controls, 36000, source)
    .map(channel => channel.subarray(12000));
  const drySynth = listen('synth', { official_balance: 0 });
  const wetSynth = listen('synth', { official_balance: 100, official_frequency: 65, octave: 12 });
  assert.ok(magnitudeAt(drySynth[0], 220) > 0.34);
  assert.equal(energy(drySynth[1]), 0);
  assert.ok(magnitudeAt(wetSynth[0], 440) > 0.05);
  assert.deepEqual(wetSynth[0], wetSynth[1]);
  const dryBass = listen('g2b', { official_balance: 0 });
  const wetBass = listen('g2b', { official_balance: 100 });
  assert.deepEqual(dryBass, drySynth);
  assert.ok(magnitudeAt(wetBass[0], 110) > 0.05);
  assert.ok(magnitudeAt(wetBass[0], 110) > magnitudeAt(wetBass[0], 220) * 3);
  const neutralElectric = listen('electric', { official_shift: 0 });
  const upElectric = listen('electric', { official_shift: 12 });
  assert.ok(magnitudeAt(neutralElectric[0], 220) > 0.025);
  assert.ok(magnitudeAt(upElectric[0], 440) > 0.025);
  assert.ok(magnitudeAt(upElectric[0], 440) > magnitudeAt(upElectric[0], 220) * 2);
  const oscillatorInput = frame => 0.3 * ((frame % 139) / 139 * 2 - 1);
  const oscBot220 = listen('osc_bot', { official_note: 57, official_balance: 100 }, oscillatorInput);
  const oscBot440 = listen('osc_bot', { official_note: 69, official_balance: 100 }, oscillatorInput);
  assert.ok(magnitudeAt(oscBot220[0], 220) > 0.005);
  assert.ok(magnitudeAt(oscBot440[0], 440) > 0.005);
  assert.ok(magnitudeAt(oscBot440[0], 440) > magnitudeAt(oscBot440[0], 220) * 5);
  console.log('C++ WASM verified SYNTH octave, G2B octave-down, ELECTRIC pitch shift and OSC BOT tuned output.');

  const carrierParams = { official_carrier: 6, official_balance: 100, official_attack: 0 };
  const missingCarrier = echo('vocoder', carrierParams, 24000, oscillatorInput);
  const liveCarrier = echo('vocoder', carrierParams, 24000, oscillatorInput, frame => note(860, frame));
  const secondCarrier = echo('vocoder', { ...carrierParams, official_carrier: 7 }, 24000, oscillatorInput, frame => note(1290, frame));
  assert.equal(energy(missingCarrier[0]) + energy(missingCarrier[1]), 0);
  assert.equal(energy(liveCarrier[1]) + energy(secondCarrier[1]), 0);
  assert.ok(magnitudeAt(liveCarrier[0].subarray(12000), 860) > 0.001);
  assert.ok(magnitudeAt(secondCarrier[0].subarray(12000), 1290) > 0.001);
  assert.ok(magnitudeAt(secondCarrier[0].subarray(12000), 1290) > magnitudeAt(liveCarrier[0].subarray(12000), 1290) * 10);
  console.log('C++ WASM verified VOCODER carrier selection, stereo isolation and silence without a carrier.');

  const firstMidiFrame = 2 ** 32 + 280;
  const prepareOscVoc = () => {
    effect('osc_voc_m');
    parameter('bands', 16, 1);
    parameter('midi-channel', 2, 1);
    parameter('official_attack', 0, 1);
    parameter('official_release', 0, 1);
    parameter('official_balance', 100, 1);
    assert.equal(api.rc505_stream_bypass(processor, false, 0), 1);
    assert.equal(api.rc505_stream_midi_clock(processor, firstMidiFrame), 1);
  };
  const midi = (frame, type, noteNumber = 0, channel = 2, velocity = 112) =>
    api.rc505_stream_midi_event(processor, firstMidiFrame + frame, type, channel, noteNumber, velocity);
  const renderMidi = (start, end, blockSize) => {
    const output = new Float32Array(end - start);
    for (let frame = start; frame < end; frame += blockSize) {
      const count = Math.min(blockSize, end - frame);
      assert.equal(api.rc505_stream_midi_clock(processor, firstMidiFrame + frame), 1);
      for (let i = 0; i < count; i++) {
        samples[2 * i] = oscillatorInput(frame + i);
        samples[2 * i + 1] = 0;
      }
      assert.equal(api.rc505_stream_render(processor, count, 2), 1);
      for (let i = 0; i < count; i++) {
        output[frame - start + i] = samples[2 * i];
        assert.equal(samples[2 * i], samples[2 * i + 1]);
      }
    }
    return output;
  };
  const midiPhrase = (blockSize) => {
    prepareOscVoc();
    assert.equal(midi(17000, 2, 57), 1);
    assert.equal(midi(1000, 1, 81, 1), 1); // wrong channel, produces no sound
    assert.equal(midi(8400, 1, 69), 1);
    assert.equal(midi(3200, 1, 57), 1);
    assert.equal(midi(12400, 2, 69), 1);
    return renderMidi(0, 30000, blockSize);
  };
  const phrase = midiPhrase(128);
  assert.deepEqual(phrase, midiPhrase(67));
  assert.equal(energy(phrase.subarray(0, 3200)), 0);
  assert.ok(energy(phrase.subarray(3200, 3216)) > 0);
  assert.ok(magnitudeAt(phrase.subarray(5800, 8200), 220) > 0.001);
  assert.ok(magnitudeAt(phrase.subarray(9800, 12200), 440) > 0.001);
  assert.ok(magnitudeAt(phrase.subarray(14400, 16800), 220) > 0.001);
  assert.ok(energy(phrase.subarray(26500)) < 1e-8);

  for (const releaseType of [2, 3]) {
    prepareOscVoc();
    assert.equal(midi(0, 1, 57), 1);
    const beforePanic = renderMidi(0, 6000, 128);
    assert.ok(energy(beforePanic.subarray(4500)) > 0.01);
    for (let i = 0; i < 256; i++) assert.equal(midi(10000 + i, 1, 69), 1);
    assert.equal(midi(10500, 1, 69), 0);
    assert.equal(midi(7000, releaseType, 57), 1);
    const afterPanic = renderMidi(6000, 21000, 128);
    assert.ok(energy(afterPanic.subarray(0, 1000)) > 0.01);
    assert.ok(energy(afterPanic.subarray(11000)) < 1e-8);
  }
  console.log('C++ WASM OSC VOC scheduled out-of-order MIDI at 64-bit sample frames, preserved last-note priority and cleared a full queue.');

  const riff = echo('auto_riff', { bpm: 120, rate_beats: 0.25, scale: 1, sensitivity_percent: 75, mix_percent: 100 },
    56000, tuningInput);
  assert.equal(api.rc505_stream_latency(processor), 1152);
  assert.ok(energy(riff[0]) > 0.01);
  assert.equal(energy(riff[1]), 0);
  const findRiffNote = (frequency) => {
    for (let start = 4300; start < 50000; start += 512) {
      const window = riff[0].subarray(start, start + 2048);
      if (magnitudeAt(window, frequency) > 0.08 && magnitudeAt(window, frequency) > 3 * magnitudeAt(window, 220)) return true;
    }
    return false;
  };
  assert.ok(findRiffNote(220 * 2 ** (4 / 12)), 'The Browser phrase should retain its ascending major third.');
  assert.ok(findRiffNote(220 * 2 ** (-3 / 12)), 'The Browser phrase should retain its lower pickup.');
  const slowDry = echo('auto_riff', { bpm: 30, quarterNotesPerMeasure: 3.5, mix_percent: 0 }, 5000, tuningInput);
  assert.equal(energy(slowDry[0].subarray(0, 1152)), 0);
  assert.equal(slowDry[0][1600], Math.fround(tuningInput(1600 - 1152)));
  console.log('C++ WASM AUTO RIFF retained the Browser phrase, 24 ms audio alignment and 30 BPM legacy controls.');

  effect('hrm_auto_m');
  parameter('mix_percent', 100, 1);
  parameter('midi-channel', 2, 1);
  assert.equal(api.rc505_stream_latency(processor), 1152);
  assert.equal(api.rc505_stream_midi_clock(processor, firstMidiFrame), 1);
  assert.equal(midi(28000, 2, 60), 1);
  assert.equal(midi(5000, 1, 67, 1), 1);
  assert.equal(midi(12000, 1, 60), 1);
  const renderHrm = (start, end) => {
    const result = new Float32Array(end - start);
    for (let frame = start; frame < end; frame += 73) {
      const frames = Math.min(73, end - frame);
      assert.equal(api.rc505_stream_midi_clock(processor, firstMidiFrame + frame), 1);
      for (let i = 0; i < frames; i++) {
        samples[2 * i] = tuningInput(frame + i);
        samples[2 * i + 1] = tuningInput(frame + i) * 0.5;
      }
      assert.equal(api.rc505_stream_render(processor, frames, 2), 1);
      for (let i = 0; i < frames; i++) result[frame - start + i] = samples[2 * i];
    }
    return result;
  };
  const beforeChord = renderHrm(0, 12000);
  assert.equal(api.rc505_stream_hrm_held(processor), 0);
  assert.equal(api.rc505_stream_hrm_voices(processor), 0);
  assert.ok(magnitudeAt(beforeChord.subarray(6000), 220) > 0.3);
  const chord = renderHrm(12000, 28000);
  assert.equal(api.rc505_stream_hrm_held(processor), 1);
  assert.equal(api.rc505_stream_hrm_voices(processor), 2);
  assert.ok(magnitudeAt(chord.subarray(8000), 164.81) > 0.04);
  assert.ok(magnitudeAt(chord.subarray(8000), 196) > 0.04);
  assert.ok(magnitudeAt(chord.subarray(8000), 220) < 0.04);
  const afterChord = renderHrm(28000, 36000);
  assert.equal(api.rc505_stream_hrm_voices(processor), 0);
  assert.ok(magnitudeAt(afterChord.subarray(4000), 220) > 0.3);
  assert.equal(midi(40000, 1, 60), 1);
  api.rc505_stream_reset(processor);
  const afterReset = renderHrm(36000, 46000);
  assert.equal(energy(afterReset.subarray(0, 1152)), 0);
  assert.equal(api.rc505_stream_hrm_held(processor), 0);
  assert.ok(magnitudeAt(afterReset.subarray(5000), 220) > 0.3);
  console.log('C++ WASM HRM AUTO rendered two MIDI harmony voices, retained 24 ms alignment and cleared queued notes on reset.');

  const robot = listen('robot', { pitch_semitones: 7, mix_percent: 100 },
    frame => note(220, frame) + note(440, frame) * 0.35);
  assert.equal(api.rc505_stream_latency(processor), 1416);
  assert.equal(api.rc505_stream_robot_spectral_latency(processor), 1152);
  assert.equal(api.rc505_stream_robot_psola_latency(processor), 1416);
  assert.ok(magnitudeAt(robot[0], 329.63) > magnitudeAt(robot[0], 220) * 10);
  assert.ok(magnitudeAt(robot[0], 329.63) > 0.005);
  assert.equal(energy(robot[1]), 0);
  const robotFormant = listen('robot', { pitch_semitones: 7, formant_semitones: 3, mix_percent: 100 },
    frame => note(220, frame) + note(440, frame) * 0.35);
  assert.ok(magnitudeAt(robotFormant[0], 329.63) > magnitudeAt(robotFormant[0], 220) * 5);
  assert.notDeepEqual(robotFormant[0], robot[0]);
  assert.equal(energy(robotFormant[1]), 0);
  const robotDry = echo('robot', { mix_percent: 0 }, 3000, frame => frame === 0 ? 0.5 : 0);
  assert.equal(robotDry[0].findIndex(sample => sample !== 0), 1416);
  assert.equal(robotDry[0][1416], 0.5);
  console.log('C++ WASM ROBOT verified 29.5 ms alignment, pitch, formant and stereo isolation.');
} finally {
  api.rc505_stream_destroy(processor);
}
