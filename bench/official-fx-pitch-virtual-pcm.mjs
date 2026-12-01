import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

// Use a local Vite development server so the test can import the production FX adapters.
const origin = process.env.FX_TEST_ORIGIN ?? 'http://127.0.0.1:4187';
const output = process.argv[2];
if (!output) throw new Error('Pass an output JSON filename');

const cases = [
  { effect: 'TRANSPOSE', file: 'BrowserTransposeFX', key: 'official_trans', ends: [-12, 12] },
  { effect: 'PITCH BEND', file: 'BrowserPitchBendFX', key: 'official_bend', ends: [0, 100] },
  { effect: 'ROBOT', file: 'BrowserRobotFX', key: 'official_note', ends: [0, 7], ensureModule: true },
  { effect: 'HRM MANUAL', file: 'BrowserManualHarmonistFX', key: 'official_hrm_level', ends: [0, 100], fixture: { official_d_level: 0 } },
  { effect: 'HRM AUTO (M)', file: 'BrowserHrmAutoFX', key: 'official_d_level', ends: [0, 100], fixture: { official_hrm_level: 0, official_hrm_mode: 1 }, ensureModule: true, warmClock: true, serial: true },
  { effect: 'HRM AUTO (M)', file: 'BrowserHrmAutoFX', key: 'official_hrm_level', ends: [0, 100], fixture: { official_d_level: 0, official_hrm_mode: 1, official_voice: 1 }, ensureModule: true, warmClock: true, midiNote: 64, serial: true },
  { effect: 'OCTAVE', file: 'BrowserOctaveFX', key: 'official_oct_level', ends: [0, 100] },
  { effect: 'AUTO RIFF', file: 'BrowserAutoRiffFX', key: 'official_balance', ends: [0, 100], ensureModule: true },
];
const browser = await chromium.launch({ args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
const results = [];
try {
  const page = await browser.newPage();
  await page.goto(origin);
  for (const test of cases) {
    if (process.env.FX_TEST_EFFECTS && !process.env.FX_TEST_EFFECTS.split(',').includes(test.effect)) continue;
    try {
      const probe = candidate => page.evaluate(async test => {
        const exported = await import('/src/audio/fx/' + test.file + '.ts');
        const Factory = exported[test.file];
        const context = new AudioContext({ sampleRate: 48000 });
        await context.resume();
        const clock = context.createConstantSource();
        clock.offset.value = 0;
        if (test.warmClock) {
          clock.connect(context.destination);
          clock.start();
        }
        let module;
        const ensure = () => (module ??= context.audioWorklet.addModule('/worklets/fx-processor.js'));
        const effects = [];
        const timing = [];
        try {
          if (test.warmClock) {
            const startFrame = context.currentTime;
            const timeout = performance.now() + 3000;
            while (context.currentTime - startFrame < .15) {
              if (performance.now() > timeout) throw new Error('Virtual audio clock did not advance');
              await new Promise(resolve => setTimeout(resolve, 20));
            }
            clock.stop();
            clock.disconnect();
          }
          const values = test.single === undefined ? [test.ends[0], test.ends[1], test.ends[0]] : [test.single];
          for (const value of values) {
            const fx = test.ensureModule ? new Factory(context, ensure) : new Factory(context);
            effects.push(fx);
            await fx.ready;
            if (!fx.processorReady) throw new Error(fx.error || test.file + ' not ready');
            if (test.file === 'BrowserHrmAutoFX') fx.analyzerNode?.port.addEventListener('message', ({ data }) => {
              if (data.type !== 'hrm-auto-target' || timing.length >= 32) return;
              timing.push({
                frame: data.frame, voiceCount: data.voiceCount, reason: data.reason,
                receivedAtFrame: Math.round(context.currentTime * context.sampleRate),
                latencySamples: fx.latencySamples,
              });
            });
            for (const [key, fixed] of Object.entries(test.fixture ?? {})) fx.setParam(key, fixed);
            fx.setParam(test.key, value);
            if (fx.error) throw new Error(fx.error);
            fx.setBypass(false);
          }
          // Single voiced source shared by all three actual effect graphs.
          const source = context.createBufferSource();
          const clip = context.createBuffer(2, context.sampleRate, context.sampleRate);
          for (let channel = 0; channel < 2; channel++) {
            const pcm = clip.getChannelData(channel);
            for (let frame = 0; frame < pcm.length; frame++) {
              const phase = 2 * Math.PI * 220 * frame / context.sampleRate;
              pcm[frame] = .22 * Math.sin(phase) + .035 * Math.sin(phase * 2) + .02 * Math.sin(phase * 3);
            }
          }
          source.buffer = clip;
          source.loop = true;
          const mixer = context.createChannelMerger(3);
          for (let i = 0; i < 3; i++) {
            const effect = effects[i] ?? effects[0];
            const split = context.createChannelSplitter(2);
            source.connect(effect.input);
            effect.output.connect(split);
            split.connect(mixer, 0, i);
          }
          const tap = context.createScriptProcessor(2048, 3, 1);
          const silence = context.createGain();
          silence.gain.value = 0;
          mixer.connect(tap);
          tap.connect(silence);
          silence.connect(context.destination);
          const start = context.currentTime + .1;
          if (test.midiNote !== undefined) {
            for (const fx of effects) {
              const frame = Math.ceil(start * context.sampleRate);
              if (!fx.sendMidiNote({ note: test.midiNote, channel: 1, noteOn: true, velocity: .85, timeStampMs: 0, frame })) {
                throw new Error('The virtual MIDI note was rejected');
              }
            }
          }
          const collect = new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('No PCM received from the virtual output')), 9000);
            let count = 0, delta = 0, repeat = 0, sum = 0;
            tap.onaudioprocess = event => {
              if (event.playbackTime < start + .65) return;
              const a = event.inputBuffer.getChannelData(0), b = event.inputBuffer.getChannelData(1), c = event.inputBuffer.getChannelData(2);
              for (let i = 0; i < a.length; i++) {
                delta += (a[i] - b[i]) ** 2;
                repeat += (a[i] - c[i]) ** 2;
                sum += a[i] ** 2 + b[i] ** 2;
              }
              count += a.length;
              if (count >= context.sampleRate) {
                clearTimeout(timeout);
                tap.onaudioprocess = null;
                resolve({ deltaRms: Math.sqrt(delta / count), repeatRms: Math.sqrt(repeat / count), signalRms: Math.sqrt(sum / (2 * count)) });
              }
            };
          });
          source.start(start);
          const measured = await collect;
          return { ...measured, processingErrors: effects.map(fx => fx.error).filter(Boolean), ...(timing.length ? { timing } : {}) };
        } finally {
          effects.forEach(fx => fx.dispose());
          await context.close();
        }
      }, candidate);
      let witness;
      if (test.serial) {
        const low = await probe({ ...test, single: test.ends[0] });
        const high = await probe({ ...test, single: test.ends[1] });
        const repeat = await probe({ ...test, single: test.ends[0] });
        witness = {
          deltaRms: Math.abs(low.signalRms - high.signalRms),
          repeatRms: Math.abs(low.signalRms - repeat.signalRms),
          signalRms: high.signalRms,
          processingErrors: [...low.processingErrors, ...high.processingErrors, ...repeat.processingErrors],
          ...(low.timing ? { timing: [low.timing, high.timing, repeat.timing] } : {}),
          comparison: 'One instance at a time, output level comparison',
        };
      } else witness = await probe(test);
      const pass = !witness.processingErrors.length && witness.signalRms > 1e-5 && witness.deltaRms > Math.max(1e-5, 4 * witness.repeatRms);
      results.push({ ...test, witness, pass });
      console.log(test.effect, test.key, pass ? 'PCM_CHANGED' : 'NO_WITNESS', witness);
    } catch (error) {
      results.push({ ...test, witness: null, pass: false, error: String(error) });
      console.log(test.effect, String(error));
    }
  }
} finally {
  await browser.close();
  writeFileSync(output, JSON.stringify({ backend: 'Browser production pitch adapters', results }, null, 2) + '\n');
}
