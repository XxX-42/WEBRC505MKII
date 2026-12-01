import { describe, expect, it } from 'vitest';
import { OFFICIAL_FX_EFFECTS } from '../../src/audio/fx/official/parameters';
import common from '../../src/audio/fx/official/common-controls.json';
import { rc505FxLcdPages, rc505FxMixedEncoder } from '../../src/ui/rc505/rc505FxLcdPages';

describe('Official FX parameter LCD plan', () => {
  it('steps directly past FLAT without sending invalid intermediate frequency values', () => {
    const range = { min: 20, max: 12500, step: 0.1 };
    const modes = [{ value: -1000, label: 'FLAT' }];
    const low = rc505FxMixedEncoder(range, modes, true);
    const high = rc505FxMixedEncoder(range, modes, false);
    expect(low.position(-1000)).toBe(0);
    expect(low.valueAt(1)).toBe(20);
    expect(low.valueAt(2)).toBe(20.1);
    expect(high.position(-1000)).toBe(high.max);
    expect(high.valueAt(high.max - 1)).toBe(12500);
    expect(high.labelAt(high.max)).toBe('FLAT');
  });

  it('retains each documented slot row once for each applicable path', () => {
    expect(OFFICIAL_FX_EFFECTS).toHaveLength(55);
    expect(OFFICIAL_FX_EFFECTS.flatMap(effect => effect.parameters)).toHaveLength(267);
    for (const effect of OFFICIAL_FX_EFFECTS) {
      const paths = effect.scope === 'track' ? ['track'] as const : ['input', 'track'] as const;
      for (const path of paths) {
        const pages = rc505FxLcdPages(effect, path);
        expect(pages[0]?.fields[0], effect.name).toBe('fx-type');
        expect(pages.every(page => page.fields.length <= 4)).toBe(true);
        expect(pages.flatMap(page => page.fields.filter(key => key !== 'step-index')).sort(), effect.name)
          .toEqual(['fx-type', ...effect.parameters.map(parameter => parameter.key)].sort());
      }
    }
  });

  it('places the Step Slicer index beside the level controlled by that index', () => {
    const slicer = OFFICIAL_FX_EFFECTS.find(effect => effect.name === 'STEP SLICER')!;
    for (const path of ['input', 'track'] as const) {
      expect(rc505FxLcdPages(slicer, path)[1]?.fields).toEqual(['step-index', 'step_level', 'depth', 'comp_threshold']);
    }
  });

  it('preserves both original four-column examples and distinguishes catalogue-derived pages', () => {
    const lpf = OFFICIAL_FX_EFFECTS.find(effect => effect.name === 'LPF')!;
    const scatter = OFFICIAL_FX_EFFECTS.find(effect => effect.name === 'BEAT SCATTER')!;
    expect(rc505FxLcdPages(lpf, 'input')[0]).toEqual({
      evidence: 'pictured', fields: ['fx-type', 'rate', 'depth', 'resonance'],
    });
    expect(rc505FxLcdPages(lpf, 'track')[0]?.evidence).toBe('table-order');
    expect(rc505FxLcdPages(scatter, 'track')[0]).toEqual({
      evidence: 'pictured', fields: ['fx-type', 'type', 'length'],
    });
    expect(common.master_fx.controls.map(control => [control.key, control.default])).toEqual([
      ['comp', 'OFF'], ['reverb', 0], ['insert', 'MAIN-L'],
    ]);
  });
});
