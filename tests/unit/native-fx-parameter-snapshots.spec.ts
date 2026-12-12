import { describe, expect, it } from 'vitest';
import { nativeFxDisplayValue, sameNativeControlSnapshot as same } from '../../src/audio/nativeFxParameterSnapshots';

describe('Native authored parameter snapshot equality', () => {
  it('keeps float32 readback tails out of REV RVB and preserves distinct fine-grained values', () => {
    for (const value of [2.9, 3.6, 0.5, 0.8, -0.3, 500]) expect(nativeFxDisplayValue(Math.fround(value))).toBe(value);
    const adjacent = Math.fround(2.9000003);
    expect(Math.fround(nativeFxDisplayValue(adjacent))).toBe(adjacent);
    expect(nativeFxDisplayValue(0.123456789)).toBe(0.123456789);
  });
  it('accepts the exact float32 round trip but rejects a different REV RVB detent', () => {
    const expected = { official_gate_time: 0.3, official_time: 2.1 };
    const received = { official_gate_time: Math.fround(0.3), official_time: Math.fround(2.1) };
    expect(same(received, expected, 'reverse_reverb', expected)).toBe(true);
    expect(same({ ...received, official_gate_time: Math.fround(0.4) }, expected, 'reverse_reverb', expected)).toBe(false);
  });
  it('excludes only derived official transport values, not extra or missing authored keys', () => {
    const expected = { official_depth: 50, wet_mix: 0.3, official_bpm: 120, official_quarter_notes_per_measure: 4 };
    expect(same({ ...expected, official_bpm: 187, official_quarter_notes_per_measure: 3 }, expected, 'phaser', { official_depth: 50 })).toBe(true);
    expect(same({ ...expected, stale_override: 1 }, expected, 'phaser', { official_depth: 50 })).toBe(false);
    expect(same({ official_depth: 50 }, expected, 'phaser', { official_depth: 50 })).toBe(false);
    expect(same({ ...expected, official_depth: 51 }, expected, 'phaser', { official_depth: 50 })).toBe(false);
    expect(same(null, expected, 'phaser', {})).toBe(false);
  });
  it('excludes STEP SLICER legacy bpm only if it is not an authored override', () => {
    const actual = { step_level_1: 37, bpm: 180 };
    const expected = { step_level_1: 37, bpm: 120 };
    expect(same(actual, expected, 'step_slicer', {})).toBe(true);
    expect(same(actual, expected, 'step_slicer', { bpm: 120 })).toBe(false);
    expect(same(actual, expected, 'delay', {})).toBe(false);
  });
});
