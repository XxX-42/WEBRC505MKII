import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const map = require('../docs/fx-official-20261022/lcd-parameter-map.json');
const schema = require('../docs/fx-official-20261022/native-runtime-schema.json');
const [executable, output] = process.argv.slice(2);
if (!executable || !output) {
  throw new Error('Usage: node bench/official-fx-native-virtual-pcm.mjs <native_catalog_route_tests> <report.json>');
}

const priorities = ['e_level', 'balance', 'cutoff', 'depth', 'gain', 'length', 'pan', 'time', 'pitch', 'd_level'];
const preferred = key => priorities.includes(key) ? priorities.indexOf(key) : priorities.length;
const fixtures = {
  'AUTO RIFF': { voiced: true, values: { official_hold: 1 }, key: 'official_balance', ends: [0, 100] },
  'BEAT SHIFT': { key: 'official_shift', ends: [-1000, -0.25], values: { official_type: 0 } },
  ELECTRIC: { voiced: true, key: 'official_shift', ends: [0, 12] },
  G2B: { voiced: true },
  'HRM AUTO (M)': { voiced: true, midiNote: 60, key: 'official_hrm_level', ends: [0, 100], values: { official_d_level: 0, official_hrm_mode: 1 } },
  'HRM MANUAL': { voiced: true, key: 'official_hrm_level', ends: [0, 100], values: { official_d_level: 0 } },
  OCTAVE: { voiced: true, key: 'official_oct_level', ends: [0, 100] },
  'OSC VOC (M)': { midiNote: 60, key: 'official_balance', ends: [0, 100] },
  'PITCH BEND': { voiced: true, key: 'official_bend', ends: [0, 100] },
  ROBOT: { voiced: true, key: 'official_note', ends: [0, 7] },
  'STEP SLICER': { key: 'official_step_level_2', ends: [0, 100] },
  SYNTH: { voiced: true },
  TRANSPOSE: { voiced: true, key: 'official_trans', ends: [-12, 12] },
  'VINYL FLICK': { key: 'official_flick', ends: [50, 100] },
};

function probe({ id, path, fixture, key, low, high, setup }) {
  const pairs = Object.entries(setup);
  const input = [id, path, key, low, high, fixture.midiNote ?? -1, Number(!!fixture.voiced), pairs.length, ...pairs.flat()].join('\t');
  const run = spawnSync(resolve(executable), ['--official-pcm-probe'], {
    input, encoding: 'utf8', windowsHide: true, timeout: 45_000,
  });
  if (run.error || run.status !== 0) {
    return { key, low, high, error: run.error?.message ?? (run.stderr.trim() || `exit ${run.status}`) };
  }
  const [deltaRms, repeatRms, signalRms] = run.stdout.trim().split('\t').map(Number);
  const response = [deltaRms, repeatRms, signalRms].every(Number.isFinite)
    && signalRms >= 1e-5 && deltaRms > Math.max(1e-5, 4 * repeatRms);
  return { key, low, high, deltaRms, repeatRms, signalRms, nativeAck: true, response };
}

const requested = process.env.FX_TEST_EFFECTS?.split(',');
const selected = map.effects.filter(({ name }) => !requested || requested.includes(name));
if (selected.length === 0) throw new Error('No matching FX variants');
const results = [];
for (const effect of selected) {
  const fixture = fixtures[effect.name] ?? {};
  const descriptor = schema.catalogEffectAvailability.find(row => row.effectId === effect.nativeAlgorithm);
  const variant = Number(/^(?:TAPE ECHO|ROLL)([12])$/.exec(effect.name)?.[1] ?? 0);
  const setup = { ...fixture.values, ...(variant ? { official_variant: variant } : {}) };
  const parameters = [...effect.parameters].sort((a, b) => preferred(a.key) - preferred(b.key));
  const admitted = new Map((descriptor?.officialParameters ?? [])
    .filter(parameter => !parameter.applicableVariants?.length || parameter.applicableVariants.includes(variant))
    .map(parameter => [parameter.id, parameter]));
  const candidates = parameters.flatMap(parameter => {
    const key = parameter.native?.[0];
    const descriptor = admitted.get(key);
    if (!descriptor || ['carrier', 'carrier_thru'].includes(parameter.key)) return [];
    const low = descriptor.discreteValues?.[0] ?? descriptor.minimum;
    const high = descriptor.discreteValues?.at(-1) ?? descriptor.maximum;
    return low === high ? [] : [{ key, low, high }];
  });
  if (fixture.key && admitted.has(fixture.key)) {
    candidates.unshift({ key: fixture.key, low: fixture.ends[0], high: fixture.ends[1] });
  }
  for (const { path } of effect.lcd) {
    const trials = [];
    for (const candidate of candidates) {
      if (trials.some(({ key, low, high }) => key === candidate.key && low === candidate.low && high === candidate.high)) continue;
      const trial = probe({ id: effect.nativeAlgorithm, path, fixture, setup, ...candidate });
      trials.push(trial);
      if (trial.response) break;
    }
    const witness = trials.find(trial => trial.response) ?? null;
    results.push({ effect: effect.name, algorithm: effect.nativeAlgorithm, path, setup, midiNote: fixture.midiNote ?? null, witness, trials });
    console.log(`${path} ${effect.name}: ${witness ? witness.key : trials[0]?.error ?? 'NO_PCM_RESPONSE'}`);
  }
}

const variantsResponding = selected.filter(effect => results.some(row => row.effect === effect.name && row.witness)).length;
const pathsResponding = results.filter(row => row.witness).length;
writeFileSync(output, JSON.stringify({
  backend: 'Native production audio callback with device-free 48 kHz stereo input and stored-loop fixtures',
  comparison: 'Same input and initial parameters; A/B/A live parameter writes at 250 ms, revision readback, then compare output PCM after 500 ms.',
  totalVariants: selected.length, variantsResponding, totalPaths: results.length, pathsResponding, results,
}, null, 2) + '\n');
console.log(`${variantsResponding}/${selected.length} variants, ${pathsResponding}/${results.length} routes with witnessed PCM change`);
if (pathsResponding !== results.length) process.exitCode = 1;
