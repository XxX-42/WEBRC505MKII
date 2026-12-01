import type { OfficialEffect } from '../../audio/fx/official/parameters';

export const RC505_FX_LCD_EVIDENCE = {
  ownerManualPage: 16,
  examples: {
    LPF: { path: 'input', figure: 544, fields: ['fx-type', 'rate', 'depth', 'resonance'] },
    'BEAT SCATTER': { path: 'track', figure: 546, fields: ['fx-type', 'type', 'length'] },
  },
} as const;

export interface Rc505FxLcdPage {
  fields: readonly string[];
  evidence: 'pictured' | 'table-order';
}

export function rc505FxMixedEncoder(
  range: { min: number; max: number; step: number },
  modes: readonly { value: number; label: string }[],
  modesFirst: boolean,
) {
  const positions = Math.round((range.max - range.min) / range.step) + 1;
  const start = modesFirst ? modes.length : 0;
  const modeStart = modesFirst ? 0 : positions;
  const modeAt = (index: number) => modes[index - modeStart];
  const valueAt = (index: number) => modeAt(index)?.value ?? Number((range.min + (index - start) * range.step).toFixed(7));
  return {
    max: positions + modes.length - 1,
    position(value: number): number {
      const index = modes.findIndex(mode => mode.value === value);
      return index >= 0 ? modeStart + index : start + Math.round((value - range.min) / range.step);
    },
    valueAt,
    labelAt: (index: number) => modeAt(index)?.label,
  };
}

/** The first encoder selects the effect on the illustrated page. Elsewhere,
 *  table order is a project layout convention pending a matching LCD specimen. */
export function rc505FxLcdPages(effect: OfficialEffect, path: 'input' | 'track'): Rc505FxLcdPage[] {
  const illustration = Object.entries(RC505_FX_LCD_EVIDENCE.examples)
    .find(([name, data]) => name === effect.name && data.path === path)?.[1];
  const fields = ['fx-type', ...effect.parameters.flatMap(parameter =>
    parameter.key === 'step_level' ? ['step-index', parameter.key] : [parameter.key],
  )];
  let pages: Rc505FxLcdPage[] = [];
  if (illustration) {
    pages = [{ fields: illustration.fields, evidence: 'pictured' }];
  }
  const first = new Set<string>(illustration?.fields);
  const remaining = fields.filter(key => !first.has(key));
  for (let i = 0; i < remaining.length; i += 4) {
    pages.push({ fields: remaining.slice(i, i + 4), evidence: 'table-order' });
  }
  return pages;
}
