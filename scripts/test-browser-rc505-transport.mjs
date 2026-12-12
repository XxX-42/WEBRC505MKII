import fs from 'node:fs';
import assert from 'node:assert/strict';
// Execute the real worklet, generated loader and WASM in Node with a minimal
// host shim. All audio is synthetic. No devices, ports or user memory.
globalThis.sampleRate = 48000;
globalThis.currentFrame = 0;
globalThis.self = globalThis;
let Processor, response, nextId = 0;
const { promise: init, resolve: ready, reject } = Promise.withResolvers();
globalThis.AudioWorkletProcessor = class {
  port = {
    postMessage(m) {
      response = m;
      if (m.type === 'ready') ready();
      if (m.type === 'failed') reject(m.error);
    }
  }
};
globalThis.registerProcessor = (id, c) => Processor = c;
await import('../public/worklets/rc505-cpp-wasm-rack.js');
const wasmUrl = new URL('../public/worklets/rc505-browser-rack.wasm', import.meta.url);
const mod = new WebAssembly.Module(fs.readFileSync(wasmUrl));
const p = new Processor({
  processorOptions: {
    split: true,
    capacitySeconds: 7,
    module: mod,
    gridEpochBuffer: new SharedArrayBuffer(24)
  }
});
await init;
const issue = (data, ok = true) => {
  p.port.onmessage({ data: { ...data, id: ++nextId } });
  assert.equal(response.id, nextId);
  assert.equal(response.ok, ok, JSON.stringify([data, response.error]));
  return response;
};
const view = () => issue({ type: 'inspect' }).tracks;
const action = (track, action, extra = {}, ok = true) => issue({
  type: 'transport',
  track,
  action,
  ...extra
}, ok).tracks[track];
// Wire order is fixed by rc505_settings.hpp.
const fields = Array.from({ length: 5 }, () => [0, 0, 0, -1, 0, 0, 0, 0, 1, 63]);
const play = [-5, -5, 0, 0, 0, 0, 31, 31];
let bpm = 40;

function settings(extra = {}) {
  const values = [...fields.flat(), ...play];
  const r = issue({
    type: 'rc505Settings',
    values,
    bpm,
    ...extra
  });
  assert.deepEqual(r.rc505Settings, values);
  return r.tracks;
}
const stereo = (n, l = 0, r = 0) => [new Float32Array(n).fill(l), new Float32Array(n).fill(r)];
const render = (n = 128) => {
  const out = Array.from({ length: 5 }, () => stereo(n));
  assert.ok(p.process([stereo(n, .1, .2), stereo(n, .5, -.25), stereo(n, .125, -.375)], out));
  currentFrame += n;
  return out;
};
const advance = (n) => {
  while (n > 0) {
    const k = Math.min(n, 256);
    render(k);
    n -= k;
  }
};

// Begin on an intentionally off-grid frame. A 4/4 bar at 40 BPM takes six seconds.
settings();
render(37);
for (let i = 0; i < 2; i++) {
  action(i, 'record');
  render(128);
  action(i, 'stop');
}
fields[0][4] = fields[1][4] = 1;
fields[1][5] = 1;
fields[1][0] = fields[1][1] = 1;
settings({
  rhythmOrigin: currentFrame
});
const anchor = currentFrame;
action(0, 'play');
render(77);
const scheduled = action(1, 'play');
assert.equal(scheduled.pendingFrame, anchor + 288000);
assert.equal(scheduled.operationStatus, 'scheduled');
advance(anchor + 288000 - 37 - currentFrame);
const out = render();
assert.ok(out[0][0].every(v => v === .5));
assert.ok(out[1][0].slice(0, 37).every(v => v === 0));
assert.ok(out[1][0][95] > 0 && out[1][0][95] < .01);
const executed = view()[1];
assert.equal(executed.operationId, scheduled.operationId);
assert.equal(executed.appliedFrame, anchor + 288000);
advance(18000);
assert.equal(render()[1][0][0], .5);
assert.equal(action(1, 'stop').stopPending, 1);
action(1, 'overdub', {}, false);
const fading = render(200)[1][0];
assert.ok(fading[0] > fading[199] && fading[199] > 0);
assert.equal(action(1, 'stop').state, 2);
console.log('40 BPM frame, 6s ACK, non-aligned start, fade profile, re-STOP, other track continuity passed',
  executed.appliedFrame);

// A SINGLE change must stop the outgoing voice on the same sample.
fields[0][2] = fields[1][2] = 1;
fields[1][0] = fields[1][5] = 0;
fields[1][1] = 2;
play[3] = 1;
settings();
const prev = view()[0].playhead;
const next = action(1, 'play');
assert.equal(next.pendingFrame, currentFrame + 128 - prev);
advance(128 - prev + 11);
assert.equal(view()[0].state, 2);
assert.equal(view()[1].playhead, 11);
assert.equal(action(1, 'stop').stopPending, 2);
advance(117);
assert.equal(view()[1].state, 2);
play[6] = 1;
play[7] = 2;
settings();
issue({
  type: 'transportBatch',
  action: 'play',
  tracks: [0, 1]
});
assert.equal(view()[0].state, 3);
assert.equal(view()[1].state, 2);
issue({
  type: 'transportBatch',
  action: 'stop',
  tracks: [0]
});
assert.equal(view()[0].state, 3);
action(0, 'stop');
console.log('SINGLE swap exact, loop stop, ALL filtering passed');

// Record only the rhythm lane and verify the overdub undo allocation.
bpm = 120;
fields[2][9] = 64;
fields[2][3] = -5;
fields[2][4] = 1;
settings({
  recToDub: true
});
const start = action(2, 'record');
assert.equal(start.autoFinishFrame, currentFrame + 6000);
advance(6000);
assert.equal(view()[2].state, 4);
assert.equal(view()[2].frames, 6000);
assert.equal(view()[2].historyBytes, 48000);
action(2, 'overdub');
const captured = render()[2];
assert.equal(captured[0][0], .125);
assert.equal(captured[1][0], -.375);
fields[2][6] = 1;
bpm = 240;
settings();
assert.equal(view()[2].tempoRatio, 2);
const before = view()[2].playhead;
render(77);
assert.equal(view()[2].playhead, before + 154);
console.log('fixed duration, REC→DUB history, rhythm-only stereo, 2x tempo passed');

// An unrelated track edit cannot force an already-pending speed change.
play[4] = 1;
fields[2][8] = 0;
settings();
fields[4][0] = 1;
assert.equal(settings()[2].tempoPending, true);
const toEnd = Math.ceil((6000 - view()[2].playhead) / 2);
advance(toEnd - 1);
assert.equal(view()[2].tempoRatio, 2);
render(1);
assert.equal(view()[2].tempoRatio, 1);
assert.equal(view()[2].tempoPending, false);
console.log('Speed changes at the exact loop boundary passed');

// A cancelled scheduled start cannot interfere with a new take.
action(2, 'stop');
fields[3][4] = 1;
settings({
  quantize: true,
  rhythmOrigin: currentFrame
});
render(13);
const rec = action(3, 'record');
assert.equal(rec.pending, 0);
issue({
  type: 'history',
  track: 3,
  action: 'clear'
});
assert.equal(view()[3].operationStatus, 'cancelled');
fields[3][4] = 0;
settings();
action(3, 'record');
advance(49000);
assert.equal(view()[3].state, 1);
action(3, 'stop');
console.log('Clear cancels old events before new recording passed');
issue({
  type: 'transportBatch',
  action: 'play',
  tracks: [0, 1, 2, 3, 4]
});
assert.equal(view()[0].state, 3);
play[7] = 31;
settings();
issue({
  type: 'transportBatch',
  action: 'stop',
  tracks: [0, 1, 2, 3, 4]
});
assert.equal(view()[0].state, 2);
console.log('ALL eligibility with stopped and empty tracks passed');

// At 240 BPM, a 1.5-beat offset is beyond BEAT and inside MEASURE.
fields[3][4] = fields[3][6] = 1;
play[4] = 0;
for (const [adjust, cursor] of [[1, 18000], [0, 9000]]) {
  play[5] = adjust;
  fields[3][8] = 1;
  const rhythmOrigin = currentFrame;
  settings({ rhythmOrigin });
  action(3, 'play');
  advance(18000);
  fields[3][8] = 0;
  const changed = settings({ rhythmOrigin })[3];
  assert.equal(changed.tempoRatio, .5);
  assert.equal(changed.playhead, cursor);
  assert.ok(render()[3][0].every(sample => sample === .5));
  action(3, 'stop');
}
console.log('SYNC ADJUST one-beat and one-measure windows passed');

// First take estimation uses the captured length, including an odd frame.
for (let i = 0; i < 5; i++) {
  action(i, 'clear');
  fields[i] = [0, 0, 0, -1, 0, 0, 0, 0, 1, 63];
}
bpm = 112;
settings();
action(0, 'record');
advance(120001);
const first = action(0, 'finish');
const expected = 240 / (120001 / sampleRate);
assert.equal(first.frames, 120001);
assert.equal(first.originalBpm, expected);
assert.equal(first.estimatedBpm, expected);
assert.equal(response.bpm, expected);
assert.ok(Math.abs(response.beat - 4) < 1e-9);
bpm = expected;
action(1, 'record');
advance(96000);
assert.equal(action(1, 'stop').estimatedBpm, 0);
assert.equal(response.bpm, expected);
action(0, 'stop');
const restored = settings({ originalBpms: [93, 0, 0, 0, 0] });
assert.equal(restored[0].estimatedBpm, 0);
assert.equal(restored[0].originalBpm, 93);
assert.equal(restored[1].originalBpm, 0);
for (const i of [0, 1]) action(i, 'clear');
console.log('First free take BPM, exact PCM, second take and unknown imported tempo passed');

bpm = 113;
for (const clock of [{ externalClock: true }, { rhythmOrigin: currentFrame }]) {
  settings(clock);
  action(0, 'record');
  advance(120000);
  const end = action(0, 'stop');
  assert.equal(end.estimatedBpm, 0);
  assert.equal(end.originalBpm, bpm);
  assert.equal(response.bpm, bpm);
  action(0, 'clear');
}
settings();
action(0, 'record');
advance(48000);
settings({ externalClock: true });
advance(48000);
settings();
assert.equal(action(0, 'stop').estimatedBpm, 0);
action(0, 'clear');
action(0, 'record');
advance(500);
assert.equal(action(0, 'stop').estimatedBpm, 0);
assert.equal(response.bpm, bpm);
action(0, 'clear');
fields[0][3] = fields[0][4] = 1;
settings();
const fixed = action(0, 'record');
advance(fixed.autoFinishFrame - currentFrame);
assert.equal(view()[0].estimatedBpm, 0);
assert.equal(response.bpm, bpm);
console.log('External clock, rhythm, interrupted reference, short and fixed loops keep the original BPM');
p.port.onmessage({ data: { type: 'dispose' } });
