import { encodeOfficialValue, officialParameterDomain, resolveOfficialEffect } from '../../audio/fx/official/parameters';
import type { FxSlotState } from '../../composables/useFxPanelState';

// A Classic algorithm selection is an explicit request for the documented
// controls. Opening a pre-existing legacy preset isn't. Remember the original
// algorithm even on A -> B -> A without adding UI state to Memory snapshots.
const initialTypes = new WeakMap<FxSlotState, string>();
export function rememberClassicFxSelection(slot: FxSlotState): void {
  if (!initialTypes.has(slot)) initialTypes.set(slot, slot.type);
}

export function usesOfficialKnob(slot: FxSlotState): boolean {
  const named = slot.namedParametersByType?.[slot.type];
  if (named && Object.keys(named).length > 0) {
    return Object.keys(named).some(key => key.startsWith('official_') &&
      key !== 'official_bpm' && key !== 'official_quarter_notes_per_measure');
  }
  return initialTypes.has(slot) && initialTypes.get(slot) !== slot.type;
}

export interface Rc505FxKnob {
  key: string;
  name: string;
  min: number;
  max: number;
  step: number;
  defaultValue: number | null;
  position(value: number): number | null;
  valueAt(position: number): number;
  labelAt(position: number): string;
}

/** Continuous parameters keep their actual units. Enumerations use consecutive
 * dial positions, never interpolating the host's sparse note/sentinel codes. */
export function rc505FxKnob(type: string, named: Readonly<Record<string, number>> = {}): Rc505FxKnob | null {
  if (type === 'REVERB') return null; // Browser legacy processor
  const parameter = resolveOfficialEffect(type, named)?.parameters.find(item => item.knob);
  if (!parameter) return null;
  const { options, range, unit } = officialParameterDomain(parameter);
  const common = {
    key: `official_${parameter.key}`, name: parameter.name,
    defaultValue: parameter.default === null ? null : encodeOfficialValue(parameter, parameter.default),
  };
  if (range) {
    const { min, max, step } = range;
    const valueAt = (position: number) => Math.min(max, Math.max(min, min + Math.round((position - min) / step) * step));
    return {
      ...common, min, max, step, valueAt,
      position: value => Number.isFinite(value) && valueAt(value) === value ? value : null,
      labelAt: position => options.find(item => item.runtime === position)?.label ?? `${position} ${unit}`.trim(),
    };
  }
  if (!options.length) return null;
  const optionAt = (index: number) => options[Math.max(0, Math.min(options.length - 1, Math.round(index)))]!;
  return {
    ...common, min: 0, max: options.length - 1, step: 1,
    position(value) {
      const index = options.findIndex(item => item.runtime === value);
      return index < 0 ? null : index;
    },
    valueAt: index => optionAt(index).runtime,
    labelAt: index => optionAt(index).label,
  };
}
