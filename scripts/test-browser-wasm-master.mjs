import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const server = await createServer({ server: { host: '127.0.0.1', port: 5193, strictPort: true, watch: null } });
await server.listen();
try {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  try {
    const page = await browser.newPage();
    await page.route(/\/wasm-(master|mixer)-check\?/, route => route.fulfill({
      contentType: 'text/html', body: '<!doctype html><title>Master DSP check</title>', headers: {
        'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
      },
    }));
    await page.goto('http://127.0.0.1:5193/wasm-master-check?dsp=wasm');
    const result = await page.evaluate(async () => {
      const { BrowserAudioEngine } = await import('/src/audio/BrowserAudioEngine.ts');
      const Worklet = window.AudioWorkletNode;
      const names = new WeakMap();
      window.AudioWorkletNode = class extends Worklet {
        constructor(context, name, options) { super(context, name, options); names.set(this, name); }
      };
      const context = new AudioContext({ sampleRate: 44100, sinkId: { type: 'none' } });
      await context.resume();
      try {
        const engine = new BrowserAudioEngine({ context, loadDevicePreferences: false });
        await engine.setOutputDspFx('eq', { eqLowFrequencyHz: 200, eqLowGainDb: -12 });
        const stage = engine.outputDspFxNode;
        const analyser = context.createAnalyser();
        const oscillator = context.createOscillator();
        const level = context.createGain();
        oscillator.frequency.value = 50;
        level.gain.value = 0.25;
        oscillator.connect(level).connect(engine.sharedTrackFxJoinNode);
        stage.connect(analyser).connect(context.destination);
        oscillator.start();
        const data = new Float32Array(analyser.fftSize);
        const read = async () => {
          await new Promise(resolve => setTimeout(resolve, 150));
          analyser.getFloatTimeDomainData(data);
          return Math.sqrt(data.reduce((sum, value) => sum + value ** 2, 0) / data.length);
        };
        const wet = await read();
        engine.setOutputDspFxEnabled(false);
        const dry = await read();
        engine.setOutputDspFxEnabled(true);
        engine.configureOutputDspFx({ eqLowGainDb: 0 });
        const updated = await read();
        return { processor: names.get(stage), wet, dry, updated };
      } finally {
        await context.close();
      }
    });
    expect(result.processor).toBe('rc505-cpp-wasm-fx');
    expect(result.wet).toBeGreaterThan(0.025);
    expect(result.wet).toBeLessThan(0.07);
    expect(result.dry).toBeGreaterThan(0.14);
    expect(result.updated).toBeGreaterThan(0.14);
    console.log('Browser output EQ confirmed mapped parameters, changed PCM, accepted a live parameter edit, and bypassed cleanly.');

    const chorus = await page.evaluate(async () => {
      const { BrowserWorkletFX } = await import('/src/audio/fx/BrowserWorkletFX.ts');
      const probe = async (delayMs, bypassed) => {
        const rate = 48000;
        const context = new OfflineAudioContext(2, 4096, rate);
        const errors = [];
        const fx = new BrowserWorkletFX(context, 'CHORUS',
          () => { throw new Error('CHORUS unexpectedly requested the legacy worklet.'); },
          error => errors.push(error.message),
          { chorusDelayMs: delayMs, chorusDepthMs: 0, chorusFeedback: 0, chorusVoices: 4, chorusToneHz: 4500, mix: 1 });
        fx.setBypass(bypassed);
        await fx.ready;
        const source = context.createBufferSource();
        source.buffer = context.createBuffer(2, 1, rate);
        source.buffer.getChannelData(0)[0] = 0.5;
        source.connect(fx.input);
        fx.output.connect(context.destination);
        source.start();
        const pcm = await context.startRendering();
        const left = pcm.getChannelData(0);
        const firstImpulse = left.findIndex(value => Math.abs(value) > 0.25);
        return { firstImpulse, rightPeak: Math.max(...pcm.getChannelData(1).map(Math.abs)), errors };
      };
      return {
        short: await probe(10, false),
        long: await probe(20, false),
        bypassed: await probe(20, true),
      };
    });
    expect(chorus).toEqual({
      short: { firstImpulse: 480, rightPeak: 0, errors: [] },
      long: { firstImpulse: 960, rightPeak: 0, errors: [] },
      bypassed: { firstImpulse: 0, rightPeak: 0, errors: [] },
    });
    console.log('Browser CHORUS restored authored delay values to exact stereo impulse frames and retained dry bypass.');

    await page.goto('http://127.0.0.1:5193/wasm-mixer-check?dsp=wasm&transport=wasm');
    const mixer = await page.evaluate(async () => {
      const { BrowserAudioEngine } = await import('/src/audio/BrowserAudioEngine.ts');
      const Worklet = window.AudioWorkletNode;
      const processors = [];
      window.AudioWorkletNode = class extends Worklet {
        constructor(context, name, options) { super(context, name, options); processors.push(name); }
      };
      const context = new AudioContext({ sampleRate: 44100, sinkId: { type: 'none' } });
      const engine = new BrowserAudioEngine({ context, loadDevicePreferences: false });
      const feed = (destination, left, right) => {
        const merger = context.createChannelMerger(2);
        for (const [channel, offset] of [left, right].entries()) {
          const source = new ConstantSourceNode(context, { offset });
          source.connect(merger, 0, channel);
          source.start();
        }
        merger.connect(destination);
      };
      try {
        await engine.init();
        const splitter = context.createChannelSplitter(2);
        const left = context.createAnalyser();
        const right = context.createAnalyser();
        left.fftSize = 256;
        right.fftSize = 256;
        engine.masterGainNode.connect(splitter);
        splitter.connect(left, 0);
        splitter.connect(right, 1);
        const mute = context.createGain();
        mute.gain.value = 0;
        left.connect(mute);
        right.connect(mute);
        mute.connect(context.destination);
        const read = async () => {
          // Sample the settled PCM after the existing input and FX gain
          // ramps, using audio time so a busy render thread cannot shorten it.
          const audioDeadline = context.currentTime + 0.65;
          const wallDeadline = performance.now() + 5000;
          while (context.currentTime < audioDeadline) {
            if (performance.now() >= wallDeadline) throw new Error('The mixer AudioContext did not advance.');
            await new Promise(resolve => setTimeout(resolve, 20));
          }
          const data = new Float32Array(left.fftSize);
          return [left, right].map(analyser => {
            analyser.getFloatTimeDomainData(data);
            return data.reduce((sum, value) => sum + value, 0) / data.length;
          });
        };
        engine.setMixerLevel(1, 100);
        engine.setMixerLevel(2, 50);
        engine.setMixerLevel('MAIN', 50);
        engine.setMixerLevel('MASTER', 75);
        engine.rhythmEngine.outputNode.gain.value = 1;
        feed(engine.tracks[0].playbackSourceOutput, 0.125, 0.25);
        feed(engine.tracks[1].playbackSourceOutput, 0.125, -0.25);
        feed(engine.rhythmEngine.outputNode, 0.0625, 0.03125);
        feed(engine.inputFxChain.input, 0.125, -0.125);
        const center = await read();
        engine.tracks[0].track.pan = 50;
        engine.setMixerLevel(1, 50);
        const panned = await read();
        engine.setMonitoring(true);
        const monitored = await read();
        engine.setMixerLevel('MAIN', 0);
        const monitorOnly = await read();
        engine.setMonitoring(false);
        const muted = await read();
        const { installVirtualInput } = await import('/tests/e2e/browserInputFixture.ts');
        const silence = context.createMediaStreamDestination();
        feed(silence, 0, 0);
        await installVirtualInput(engine, silence.stream);
        engine.setMixerLevel('MAIN', 50);
        engine.outputFxChain.output.gain.value = 0.5;
        const dryAcknowledged = await engine.setTrackFxApply(2, false);
        const dryRoute = await read();
        const wetAcknowledged = await engine.setTrackFxApply(2, true);
        const wetRoute = await read();
        return { processors, center, panned, monitored, monitorOnly, muted, dryRoute, wetRoute,
          gateAcknowledgements: [dryAcknowledged.applied, wetAcknowledged.applied] };
      } finally {
        await context.close();
      }
    });
    expect(mixer.processors).toContain('rc505-cpp-wasm-track-mixer');
    expect(mixer.processors).toContain('rc505-cpp-wasm-track-buses');
    expect(mixer.processors).toContain('rc505-cpp-wasm-master-mixer');
    expect(mixer.gateAcknowledgements).toEqual([false, true]);
    for (const [test, target] of Object.entries({
      center: [0.09375, 0.05859375],
      panned: [0.046875, 0.03515625],
      monitored: [0.140625, -0.05859375],
      monitorOnly: [0.09375, -0.09375],
      muted: [0, 0],
      dryRoute: [0.046875, 0],
      wetRoute: [0.03515625, 0.0234375],
    })) {
      // The exact C++ sample law is checked separately. This graph probe
      // traverses the Browser FX nodes and accepts 0.001 FS of residual.
      expect(Math.abs(mixer[test][0] - target[0]), `${test} left PCM`).toBeLessThan(0.001);
      expect(Math.abs(mixer[test][1] - target[1]), `${test} right PCM`).toBeLessThan(0.001);
    }
    console.log('Classic C++ mix validated independent stereo tracks, fader/pan, wet/dry FX ACKs, rhythm, MAIN/MASTER, and monitoring isolation.');
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
