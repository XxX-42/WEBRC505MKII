export interface Rc505LcdTextField {
  label: string;
  value: number;
  kind?: 'number' | 'enum' | 'boolean' | 'action';
  min?: number;
  max?: number;
  disabled?: boolean;
  options?: readonly { label: string; value: number }[];
  format?: (value: number) => string;
  reason?: string;
  shortLabel?: string;
  shortValue?: string;
  fullText?: string;
}

// Explicit engineering abbreviations, not an asserted hardware string table.
const words: Readonly<Record<string, string>> = {
  EFFECT: 'FX', FREQUENCY: 'FREQ', RESONANCE: 'RESO', SEPARATION: 'SEP',
  THRESHOLD: 'THRESH', COMPRESSION: 'COMP', SENSITIVITY: 'SENS',
  PARAMETERS: 'PARAM', PARAMETER: 'PARAM', PLAYBACK: 'PLAY',
  QUANTIZE: 'QUANT', QUANTIZATION: 'QUANT', VARIATION: 'VAR',
  RELEASE: 'REL', ATTACK: 'ATK', EXPRESSION: 'EXP',
  MODULATION: 'MOD',
};

export function shortRc505FieldLabel(label: string): string {
  if (label === 'GAIN PERCENT') return 'GAIN';
  if (label === 'MIDDLE DB') return 'MID';
  return label.split(/\s+/).map(word => words[word.toUpperCase()] ?? word).join(' ');
}

export function fullRc505FieldValue(field: Rc505LcdTextField): string {
  if (!Number.isFinite(field.value)) return '--';
  if (field.format) return field.format(field.value);
  if (field.kind === 'action') return '';
  if (field.kind === 'boolean') return field.value >= 50 ? 'ON' : 'OFF';
  if (field.kind === 'enum') return field.options?.find(option => option.value === field.value)?.label ?? String(field.value);
  return `${Math.round(field.value)}${field.max === 100 ? '%' : ''}`;
}

export function normalizedRc505LcdDial(field: Rc505LcdTextField): number | null {
  if (field.disabled || !Number.isFinite(field.value) || field.kind === 'action' || field.kind === 'boolean') return null;
  if (field.kind === 'enum') {
    const options = field.options ?? [];
    const index = options.findIndex(option => option.value === field.value);
    return index >= 0 && options.length > 1 ? index / (options.length - 1) : null;
  }
  const { min, max } = field;
  if (min === undefined || max === undefined || !Number.isFinite(min) || !Number.isFinite(max) || max <= min) return null;
  return Math.max(0, Math.min(1, (field.value - min) / (max - min)));
}

export function rc505LcdFieldText(field: Rc505LcdTextField): { shortLabel: string; shortValue: string; fullText: string } {
  const value = fullRc505FieldValue(field);
  return {
    shortLabel: field.shortLabel ?? shortRc505FieldLabel(field.label),
    shortValue: field.shortValue ?? value,
    fullText: field.fullText ?? `${field.label}${value ? `: ${value}` : ''}${field.reason ? `\n${field.reason}` : ''}`,
  };
}

// Readability and edit permission are independent. A disabled field may
// still have a real readback (for instance, quantize while LOOP SYNC is on).
const fixedSwitches = new Set([
  'phantom-1', 'phantom-2', 'gain-inst1', 'gain-inst2', 'fx-knob-mode', 'auto-off',
  'usb-storage', 'usb-mode', 'rhythm-intro-rec', 'track-start-mode', 'auto-rec-sw',
  'fx-switch-mode', 'rec-action', 'record-quantize',
]);
const fixedDials = new Set([
  'usb-routing', 'usb-input', 'contrast', 'display-mode', 'memory-min', 'memory-max',
  'rhythm-beat', 'rhythm-start-trigger', 'rhythm-stop-trigger', 'track-stop-mode', 'auto-rec-sens',
]);

export function rc505EditorDisplay(field: Rc505LcdTextField & { key: string }) {
  const { shortLabel, shortValue } = rc505LcdFieldText(field);
  const key = field.key;
  const isSwitch = fixedSwitches.has(key) || field.kind === 'boolean';
  const kind = isSwitch ? 'boolean' : fixedDials.has(key) ? 'number' : field.kind;
  const known = shortValue !== '--' && shortValue !== '' && Number.isFinite(field.value);
  const checked = key === 'rec-action' ? field.value === 0
    : key === 'fx-switch-mode' || key === 'record-quantize' ? field.value === 1
    : key === 'track-start-mode' ? shortValue === 'FADE' : field.value >= 50;
  let dial: number | null = null;
  if (!isSwitch && known && (!field.disabled || fixedDials.has(key) || key === 'track-level' || key === 'track-pan')) {
    dial = normalizedRc505LcdDial({ ...field, disabled: false });
  }
  // Measured pointer positions on eng04 objects 428 and 392. Only use the
  // observed beat position; the driver does not report an encoder angle.
  if (key === 'rhythm-beat' && shortValue === '4/4') dial = 0.1;
  if (key === 'auto-rec-sens' && shortValue === '50') dial = 0.5;
  return { key, label: shortLabel, value: shortValue, kind, checked, dial,
    unknown: !known && (fixedDials.has(key) || fixedSwitches.has(key)) };
}
