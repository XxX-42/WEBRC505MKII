import { chromium, expect } from '@playwright/test';
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true, args: ['--autoplay-policy=no-user-gesture-required'],
});
try {
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:5192/?audio=browser&ui=classic');
  const result = await page.evaluate(async () => {
    const ctx = new AudioContext({ sampleRate: 48000, sinkId: {type:'none'} });
    const response = await fetch('/worklets/rc505-browser-rack.wasm');
    const module = await WebAssembly.compile(await response.arrayBuffer());
    await ctx.audioWorklet.addModule('/worklets/rc505-cpp-wasm-rack.js');
    const rack = new AudioWorkletNode(ctx, 'rc505-cpp-wasm-rack', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
      processorOptions: {module, capacitySeconds: 3},
    });
    let latest;
    const calls = new Map();
    let id = 0;
    const ready = new Promise((resolve, reject) => {
      rack.onprocessorerror = () => reject(new Error('WASM audio processor failed.'));
      rack.port.onmessage = ({data}) => {
        if (data.tracks) latest = data;
        if (data.type === 'ready') resolve(data.backend);
        if (data.type === 'failed') reject(new Error(data.error));
        if (data.type === 'ack') calls.get(data.id)?.(data);
      };
    });
    const command = async data => {
      const receipt = await new Promise(resolve => {
        calls.set(++id, resolve);
        rack.port.postMessage({...data, id});
      });
      calls.delete(id);
      if (!receipt.ok) throw new Error(receipt.error ?? 'WASM command failed.');
      return receipt;
    };
    const transport = action => command({type:'transport', track: 4, action});
    const tone = ctx.createOscillator();
    tone.frequency.value = 370;
    const gain = ctx.createGain();
    gain.gain.value = 0.1;
    const analyser = ctx.createAnalyser();
    tone.connect(gain).connect(rack).connect(analyser).connect(ctx.destination);
    try {
      const backend = await ready;
      await ctx.resume();
      await command({type:'monitor', enabled:false});
      tone.start();
      const start = await transport('record');
      for (let attempts = 0; latest.frame < start.frame + 2048 && attempts < 100; attempts++) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      if (latest.frame < start.frame + 2048) throw new Error(`AudioWorklet did not render: ${ctx.state} ${ctx.currentTime}`);
      const playback = await transport('finish');
      tone.stop();
      await new Promise(resolve => setTimeout(resolve, 100));
      const samples = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(samples);
      const outputPeak = samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
      const playing = latest.tracks[4];
      const stopped = await transport('stop');
      return { backend, frames: playback.tracks[4].frames, playing, stopped: stopped.tracks[4].state,
        outputPeak, otherTracks: stopped.tracks.slice(0,4).map(track => track.state) };
    } finally {
      rack.port.postMessage({type:'dispose'});
      rack.disconnect();
      await ctx.close();
    }
  });
  expect(result.backend).toBe('cpp-wasm');
  expect(result.frames).toBeGreaterThan(0);
  expect(result.playing.state).toBe(3);
  expect(result.playing.rms).toBeGreaterThan(0.01);
  expect(result.outputPeak).toBeGreaterThan(0.01);
  expect(result.stopped).toBe(2);
  expect(result.otherTracks).toEqual([0,0,0,0]);
  console.log('5192 C++ WASM AudioWorklet Track 5 PCM playback and isolation:', JSON.stringify(result));

  const vocoder = await page.evaluate(async () => {
    const sampleRate = 48000;
    const frames = 24000;
    const ctx = new OfflineAudioContext(2, frames, sampleRate);
    const response = await fetch('/worklets/rc505-browser-dsp.wasm');
    const module = await WebAssembly.compile(await response.arrayBuffer());
    await ctx.audioWorklet.addModule('/worklets/rc505-cpp-wasm-fx.js');
    const node = new AudioWorkletNode(ctx, 'rc505-cpp-wasm-fx', {
      numberOfInputs: 2, numberOfOutputs: 1, channelCount: 2, channelCountMode: 'explicit', outputChannelCount: [2],
      processorOptions: { module, effectId: 'vocoder', bypassed: false,
        parameters: { official_carrier: 6, official_attack: 0, official_balance: 100 } },
    });
    const source = (sample) => {
      const buffer = ctx.createBuffer(2, frames, sampleRate);
      const left = buffer.getChannelData(0);
      for (let frame = 0; frame < frames; frame++) left[frame] = sample(frame);
      const player = ctx.createBufferSource();
      player.buffer = buffer;
      player.start();
      return player;
    };
    const modulator = source(frame => 0.3 * ((frame % 139) / 139 * 2 - 1));
    const carrier = source(frame => frame >= 4000 && frame < 16000 ? Math.sin(2 * Math.PI * 860 * frame / sampleRate) * 0.35 : 0);
    modulator.connect(node, 0, 0);
    carrier.connect(node, 0, 1);
    node.connect(ctx.destination);
    const output = await ctx.startRendering();
    const left = output.getChannelData(0);
    const energy = pcm => pcm.reduce((sum, sample) => sum + sample ** 2, 0);
    return {
      beforeCarrier: energy(left.subarray(1000, 4000)),
      withCarrier: energy(left.subarray(8200, 15000)),
      afterCarrier: energy(left.subarray(19000)),
      right: energy(output.getChannelData(1)),
    };
  });
  expect(vocoder.beforeCarrier).toBe(0);
  expect(vocoder.withCarrier).toBeGreaterThan(0.01);
  expect(vocoder.afterCarrier).toBeLessThan(1e-12);
  expect(vocoder.right).toBe(0);
  console.log('5192 VOCODER rendered only while its dedicated left carrier input was present.');

  const midi = await page.evaluate(async () => {
    const sampleRate = 48000;
    const frames = 24000;
    const ctx = new OfflineAudioContext(2, frames, sampleRate);
    const response = await fetch('/worklets/rc505-browser-dsp.wasm');
    const module = await WebAssembly.compile(await response.arrayBuffer());
    await ctx.audioWorklet.addModule('/worklets/rc505-cpp-wasm-fx.js');
    const input = ctx.createBufferSource();
    input.buffer = ctx.createBuffer(2, frames, sampleRate);
    const modulation = input.buffer.getChannelData(0);
    for (let frame = 0; frame < frames; frame++) modulation[frame] = 0.3 * ((frame % 139) / 139 * 2 - 1);
    input.start();
    const paused = ctx.suspend(0.05);
    const output = ctx.startRendering();
    await paused;
    const node = new AudioWorkletNode(ctx, 'rc505-cpp-wasm-fx', {
      numberOfInputs: 1, numberOfOutputs: 1, channelCount: 2, channelCountMode: 'explicit', outputChannelCount: [2],
      processorOptions: { module, effectId: 'osc_voc_m', bypassed: false,
        parameters: { 'midi-channel': 2, official_balance: 100, official_attack: 0, official_release: 0 } },
    });
    const receipts = [];
    const errors = [];
    const acknowledged = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('OSC VOC did not acknowledge both MIDI events.')), 2000);
      node.onprocessorerror = () => {
        clearTimeout(timeout);
        reject(new Error('OSC VOC AudioWorklet processor failed.'));
      };
      node.port.onmessage = ({data}) => {
        if (data.type === 'midi-event-queued') receipts.push(data.frame);
        if (data.type === 'error') errors.push(data.message);
        if (receipts.length === 2 || errors.length) {
          clearTimeout(timeout);
          resolve();
        }
      };
    });
    input.connect(node).connect(ctx.destination);
    node.port.postMessage({ type: 'midi-note-off', frame: 12000, channel: 2, note: 57 });
    node.port.postMessage({ type: 'midi-note-on', frame: 6400, channel: 2, note: 57, velocity: 117 });
    await acknowledged;
    await ctx.resume();
    const rendered = await output;
    const left = rendered.getChannelData(0);
    const right = rendered.getChannelData(1);
    const energy = pcm => pcm.reduce((sum, sample) => sum + sample ** 2, 0);
    return {
      receipts, errors,
      first: left.findIndex(sample => Math.abs(sample) > 1e-9),
      early: energy(left.subarray(0, 6400)),
      sounding: energy(left.subarray(8200, 11700)),
      released: energy(left.subarray(21000)),
      stereoDifference: left.reduce((sum, sample, frame) => sum + Math.abs(sample - right[frame]), 0),
    };
  });
  expect(midi.errors).toEqual([]);
  expect(midi.receipts).toEqual([12000, 6400]);
  expect(midi.early).toBe(0);
  expect(midi.first).toBeGreaterThanOrEqual(6400);
  expect(midi.first).toBeLessThan(6416);
  expect(midi.sounding).toBeGreaterThan(0.01);
  expect(midi.released).toBeLessThan(1e-8);
  expect(midi.stereoDifference).toBe(0);
  console.log('5192 OSC VOC received MIDI through the AudioWorklet and sounded at the requested AudioContext frames.');
} finally { await browser.close(); }
