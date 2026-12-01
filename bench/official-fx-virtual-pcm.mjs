import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
const guide = require('../src/audio/fx/official/parameter-guide.json');
const map = require('../docs/fx-official-20261022/lcd-parameter-map.json');
const root = fileURLToPath(new URL('../', import.meta.url));
const output = process.argv[2];
if (!output) throw new Error('Pass the path to the JSON measurement report');
const origin = process.env.FX_TEST_ORIGIN ?? 'http://127.0.0.1:5173';
const { outputFiles } = await build({
  absWorkingDir: root,
  stdin: { resolveDir: root, contents: `
    export { officialParameterDomain, encodeOfficialValue } from './src/audio/fx/official/parameters';
    export { BROWSER_FX_ALGORITHM_INFO } from './src/audio/fx/dsp/BrowserFxDspCore';
  ` },
  bundle: true, format: 'cjs', platform: 'node', write: false,
});
const bundle = { exports: {} };
new Function('module', outputFiles[0].text)(bundle);
const { officialParameterDomain, encodeOfficialValue, BROWSER_FX_ALGORITHM_INFO } = bundle.exports;
const priorities = ['e_level', 'd_level', 'balance', 'cutoff', 'depth', 'gain', 'length', 'pan', 'time', 'pitch'];
const preferred = key => priorities.includes(key) ? priorities.indexOf(key) : priorities.length;
const browser = await chromium.launch({ args: ['--mute-audio', '--use-fake-device-for-media-stream'] });
const requested = process.env.FX_TEST_EFFECTS?.split(',');
const results = [];
try {
  const page = await browser.newPage();
  await page.goto(origin + '/?audio=browser&ui=classic');
  for (const spec of guide.effects) {
    if (requested && !requested.includes(spec.name)) continue;
    const effect = map.effects.find(row => row.name === spec.name);
    const algorithm = effect?.browserAlgorithm;
    if (!algorithm || !(algorithm in BROWSER_FX_ALGORITHM_INFO) || ['BEAT SHIFT', 'VINYL FLICK'].includes(spec.name)) {
      results.push({ effect: spec.name, witness: null, reason: 'Requires a separate track-source route or a non-worklet provider.' });
      continue;
    }
    const variant = /^(?:TAPE ECHO|ROLL)([12])$/.exec(spec.name)?.[1];
    const defaults = variant ? { official_variant: Number(variant) } : {};
    const cases = spec.parameters.flatMap(parameter => {
      const keys = effect.parameters.find(row => row.key === parameter.key)?.browser;
      if (!keys?.length) return [];
      const domain = officialParameterDomain(parameter);
      const encoded = parameter.default === null ? null : encodeOfficialValue(parameter, parameter.default);
      const key = keys[0];
      if (encoded !== null) defaults[key] = encoded;
      const values = domain.range ? [domain.range.min, domain.range.max] : domain.options.map(item => item.runtime);
      if (values.length < 2 || parameter.key === 'carrier' || parameter.key === 'carrier_thru') return [];
      return [{ key, parameter: parameter.key, low: values[0], high: values.at(-1) }];
    }).sort((a, b) => preferred(a.parameter) - preferred(b.parameter));
    // Probe until the variant has a measurable parameter witness.
    const trials = [];
    for (const test of cases) {
      try {
        const measurement = await page.evaluate(async ({ algorithm, defaults, test }) => {
          const rate = 48_000;
          const frames = rate * 2;
          const voiced = ['synth', 'g2b', 'electric'].includes(algorithm);
          const context = new OfflineAudioContext(6, frames, rate);
          await context.audioWorklet.addModule('/worklets/fx-processor.js');
          const input = context.createBuffer(2, frames, rate);
          for (let channel = 0; channel < 2; channel++) {
            const destination = input.getChannelData(channel);
            for (let frame = 0; frame < frames; frame++) {
              const t = frame / rate;
              const envelope = frame % 12000 < 7500 ? 0.74 : 0.12;
              destination[frame] = voiced
                ? 0.30 * Math.sin(2 * Math.PI * 220 * t) + 0.07 * Math.sin(2 * Math.PI * 440 * t)
                : envelope * (0.22 * Math.sin(2 * Math.PI * (channel ? 196 : 220) * t)
                  + 0.08 * Math.sin(2 * Math.PI * (channel ? 740 : 550) * t + 0.4)
                  + 0.035 * Math.sin(2 * Math.PI * (800 + 920 * t) * t));
            }
          }
          const source = context.createBufferSource();
          source.buffer = input;
          const merge = context.createChannelMerger(6);
          [test.low, test.high, test.low].forEach((value, index) => {
            const worklet = new AudioWorkletNode(context, 'rc505-fx-processor', {
              numberOfInputs: 1, numberOfOutputs: 1, channelCount: 2,
              channelCountMode: 'explicit', outputChannelCount: [2],
              processorOptions: { algorithm, sampleRate: rate, bypassed: false, parameters: { ...defaults, [test.key]: value } },
            });
            const split = context.createChannelSplitter(2);
            source.connect(worklet);
            worklet.connect(split);
            split.connect(merge, 0, index * 2);
            split.connect(merge, 1, index * 2 + 1);
          });
          merge.connect(context.destination);
          source.start(0);
          const pcm = await context.startRendering();
          let delta = 0, repeatDelta = 0, energy = 0, finite = true;
          for (let channel = 0; channel < 2; channel++) {
            const a = pcm.getChannelData(channel);
            const b = pcm.getChannelData(channel + 2);
            const repeat = pcm.getChannelData(channel + 4);
            for (let frame = 4096; frame < frames; frame++) {
              finite &&= Number.isFinite(a[frame]) && Number.isFinite(b[frame]) && Number.isFinite(repeat[frame]);
              delta += (a[frame] - b[frame]) ** 2;
              repeatDelta += (a[frame] - repeat[frame]) ** 2;
              energy += a[frame] ** 2 + b[frame] ** 2;
            }
          }
          const count = (frames - 4096) * 2;
          return { finite, deltaRms: Math.sqrt(delta / count), repeatRms: Math.sqrt(repeatDelta / count), signalRms: Math.sqrt(energy / (count * 2)) };
        }, { algorithm, defaults, test });
        const hit = measurement.finite && measurement.signalRms > 1e-5
          && measurement.deltaRms > Math.max(1e-5, 4 * measurement.repeatRms);
        trials.push({ ...test, ...measurement, response: hit });
        if (hit) break;
      } catch (error) {
        trials.push({ ...test, error: String(error) });
      }
    }
    results.push({ effect: spec.name, algorithm, witness: trials.find(row => row.response) ?? null, trials });
    console.log(`${spec.name} ${results.at(-1).witness ? 'PCM_CHANGED' : 'NO_WITNESS'}`);
  }
} finally {
  await browser.close();
  writeFileSync(output, JSON.stringify({
    backend: 'Browser AudioWorklet', signal: 'deterministic 48 kHz virtual input (mono pitched fixture for SYNTH, G2B and ELECTRIC)',
    meaning: 'One discovered audible witness per variant. A null witness does not establish absence of DSP.',
    results,
  }, null, 2) + '\n');
}
