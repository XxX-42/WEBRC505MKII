import { findOfficialEffect, OFFICIAL_FX_EFFECTS, resolveOfficialEffect } from '../../audio/fx/official/parameters';

interface Rc505FxTypeChoice {
  label: string;
  type: string;
  variant?: 1 | 2;
}

const variantFamilies = ['TAPE ECHO', 'ROLL'] as const;

export function classicFxTypeLabel(type: string, named?: Readonly<Record<string, number>>): string {
  if (!type || type === 'NONE') return 'NONE';
  // Browser's original REVERB is a separate processor from the official
  // parameter route, which Browser advertises as FDN8 REVERB.
  const effect = type === 'REVERB' ? undefined : resolveOfficialEffect(type, named);
  return effect?.name ?? `${type} (LEGACY)`;
}

export function rc505FxTypeChoices(
  availableTypes: readonly string[],
  path: 'input' | 'track',
  slotIndex: number,
  current: string,
  named?: Readonly<Record<string, number>>,
): { choices: Rc505FxTypeChoice[]; selected: number } {
  const routes = new Map<string, Rc505FxTypeChoice>();
  for (const type of availableTypes) {
    const family = variantFamilies.find(name => name === type);
    if (family) {
      for (const variant of [1, 2] as const) {
        const label = `${family}${variant}`;
        routes.set(label, { label, type, variant });
      }
      continue;
    }
    const effect = type === 'REVERB' ? undefined : findOfficialEffect(type);
    if (!effect) continue;
    const label = effect.name;
    if (!routes.has(label) || type === current) routes.set(label, { label, type });
  }
  const choices = OFFICIAL_FX_EFFECTS.flatMap(effect =>
    (effect.scope === 'shared' || (path === 'track' && slotIndex === 0))
      ? routes.get(effect.name) ?? [] : []);
  const currentLabel = classicFxTypeLabel(current, named);
  return { choices, selected: choices.findIndex(choice => choice.label === currentLabel) };
}
