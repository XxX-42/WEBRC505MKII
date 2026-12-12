import { describe, expect, it } from 'vitest';
import { rc505EditorDisplay, rc505LcdFieldText } from '../../src/ui/rc505/Rc505LcdFieldText';

describe('LCD concise text and full details', () => {
  it('uses explicit abbreviations without changing the semantic label or formatter', () => {
    const field = { label: 'MODULATION FREQUENCY', value: 23, max: 100, format: (value: number) => `${value} Hz` };
    expect(rc505LcdFieldText(field)).toEqual({ shortLabel: 'MOD FREQ', shortValue: '23 Hz', fullText: 'MODULATION FREQUENCY: 23 Hz' });
    expect(field.label).toBe('MODULATION FREQUENCY');
  });
  it('keeps full enum names and unsupported reasons alongside the concise visible value', () => {
    expect(rc505LcdFieldText({ label: 'PATTERN', value: 198, kind: 'enum', shortValue: 'TRESILLO',
      options: [{ value: 198, label: '198 · DANCE / TRESILLO' }], reason: 'Awaiting runtime readback.' }))
      .toEqual({ shortLabel: 'PATTERN', shortValue: 'TRESILLO', fullText: 'PATTERN: 198 · DANCE / TRESILLO\nAwaiting runtime readback.' });
  });
  it('does not invent a value for an invalid parameter reading', () => {
    expect(rc505LcdFieldText({ label: 'RATE', value: Number.NaN })).toMatchObject({ shortValue: '--', fullText: 'RATE: --' });
  });
});

describe('Classic read-only LCD controls', () => {
  it('retains a known switch position even while edits are blocked', () => {
    const field = { key: 'record-quantize', label: 'QUANTIZE', kind: 'enum' as const, value: 1,
      options: [{ label: 'MEASURE', value: 1 }], disabled: true };
    expect(rc505EditorDisplay(field)).toMatchObject({ kind: 'boolean', checked: true, unknown: false });
    expect(rc505EditorDisplay({ ...field, shortValue: '--' }).unknown).toBe(true);
  });

  it('retains the read-only meter and both memory range endpoints', () => {
    const base = { label: 'range', kind: 'number' as const, min: 1, max: 99, disabled: true };
    expect(rc505EditorDisplay({ ...base, key: 'memory-min', value: 1, shortValue: '01' })).toMatchObject({ value: '01', dial: 0 });
    expect(rc505EditorDisplay({ ...base, key: 'memory-max', value: 99 })).toMatchObject({ value: '99', dial: 1 });
    expect(rc505EditorDisplay({ key: 'rhythm-beat', label: 'BEAT', kind: 'enum', shortValue: '4/4', value: 0, disabled: true }).dial).toBe(0.1);
  });

  it('distinguishes missing physical switches and dials from OFF or zero', () => {
    const field = { label: '', kind: 'action' as const, value: 0, shortValue: '--', disabled: true };
    for (const key of ['gain-inst1', 'phantom-2', 'usb-mode', 'auto-off']) {
      expect(rc505EditorDisplay({ ...field, key })).toMatchObject({ kind: 'boolean', unknown: true });
    }
    for (const key of ['contrast', 'usb-input', 'rhythm-start-trigger']) {
      expect(rc505EditorDisplay({ ...field, key })).toMatchObject({ kind: 'number', dial: null, unknown: true });
    }
  });
});
