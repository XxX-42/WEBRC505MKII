import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../../', import.meta.url));
const directory = new URL('../../docs/fx-official-20261022/', import.meta.url);
const read = (name) => JSON.parse(readFileSync(new URL(name, directory), 'utf8'));
const write = (name, value) => writeFileSync(new URL(name, directory), JSON.stringify(value, null, 2) + '\n');
const guide = require('../../src/audio/fx/official/parameter-guide.json');
const common = require('../../src/audio/fx/official/common-controls.json');
const crosswalk = read('current-crosswalk.json').effects;
// Admission from the checked-in Native host snapshot is distinct from a new DSP measurement.
const nativeById = new Map(read('native-runtime-schema.json').catalogEffectAvailability.map(row => [row.effectId, row]));
const { outputFiles } = await build({
  absWorkingDir: root,
  stdin: { resolveDir: root, contents: `
    export { rc505FxLcdPages, RC505_FX_LCD_EVIDENCE } from './src/ui/rc505/rc505FxLcdPages';
    export { BROWSER_OFFICIAL_PARAMETER_KEYS } from './src/audio/fx/official/browserBindings';
  ` },
  bundle: true, platform: 'node', format: 'cjs', write: false,
});
const bundle = { exports: {} };
new Function('module', outputFiles[0].text)(bundle);
const { rc505FxLcdPages, RC505_FX_LCD_EVIDENCE, BROWSER_OFFICIAL_PARAMETER_KEYS } = bundle.exports;

function matchingKeys(keys, parameter) {
  const key = 'official_' + parameter;
  return keys.filter(candidate => candidate === key || parameter === 'step_level' && /^official_step_level_\d+$/.test(candidate));
}

const missing = [];
const effects = guide.effects.map(effect => {
  const family = crosswalk.find(row => row.official.name === effect.name || row.official.variants?.includes(effect.name));
  if (!family) throw new Error(`Missing crosswalk for ${effect.name}`);
  const { id, native } = family.current;
  const browserId = { dist: 'distortion', 'hrm-auto-m': 'hrm-auto', 'osc-voc-m': 'osc-voc' }[id] ?? id;
  const nativeId = effect.name === 'BEAT SHIFT' && nativeById.has('beat_shift') ? 'beat_shift' : native?.id;
  const variant = /^(?:TAPE ECHO|ROLL)([12])$/.exec(effect.name)?.[1];
  const nativeParameters = (nativeById.get(nativeId)?.officialParameters ?? [])
    .filter(row => !row.applicableVariants?.length || row.applicableVariants.includes(Number(variant)));
  const parameters = effect.parameters.map(parameter => {
    const browser = matchingKeys(BROWSER_OFFICIAL_PARAMETER_KEYS[browserId] ?? [], parameter.key);
    const native = matchingKeys(nativeParameters.map(row => row.id), parameter.key);
    const result = { key: parameter.key, browser: browser.length ? browser : null, native: native.length ? native : null };
    if (!result.browser || !result.native) missing.push({ effect: effect.name, manualPage: effect.page, ...result });
    return result;
  });
  const paths = effect.scope === 'track' ? ['track'] : ['input', 'track'];
  const lcd = paths.map(path => {
    const pages = rc505FxLcdPages(effect, path).map((page, index) => ({
      id: `${path}:${effect.key}:page-${index + 1}`, ...page,
    }));
    return {
      path, pages,
      edges: [
        { from: 'play', to: pages[0].id, control: 'FX EDIT' },
        { from: 'play', to: pages[0].id, control: 'hold FX EDIT + A/B/C/D' },
        ...pages.flatMap((page, index) => [
          ...(pages[index + 1] ? [{ from: page.id, to: pages[index + 1].id, control: 'PAGE RIGHT' }] : []),
          ...(pages[index - 1] ? [{ from: page.id, to: pages[index - 1].id, control: 'PAGE LEFT' }] : []),
          { from: page.id, to: 'return-context', control: 'EXIT' },
        ]),
      ],
    };
  });
  return { name: effect.name, scope: effect.scope, manualPage: effect.page, browserAlgorithm: browserId, nativeAlgorithm: nativeId ?? null, parameters, lcd };
});

write('lcd-parameter-map.json', {
  source: { guide: guide.source.pdf_url, lcd: RC505_FX_LCD_EVIDENCE, runtime: 'Browser source registry and checked-in Native schema snapshot' },
  bankLayer: [
    { from: 'current-page', to: 'bank-layer', control: 'hold FX EDIT' },
    { from: 'bank-layer', to: 'bank-layer', control: 'A/B/C/D selects bank' },
    { from: 'bank-layer', to: 'current-page', control: 'FX EDIT leaves bank layer' },
  ],
  effects,
});
write('lcd-null-parameters.json', {
  evidence: 'Declared capability audit. Null means no matching admitted parameter key in the Browser registry or Native schema. PCM results are reported separately.',
  slotParameters: missing,
  masterParameters: common.master_fx.controls.map(({ key }) => ({
    effect: 'MASTER FX', manualPage: common.master_fx.source_page, key, browser: null, native: null,
    note: 'No dedicated MASTER FX parameter binding in the Classic LCD.',
  })),
});
console.log(`${effects.length} variants, ${effects.reduce((sum, fx) => sum + fx.parameters.length, 0)} parameter rows, ${missing.length} rows missing at least one slot backend.`);
