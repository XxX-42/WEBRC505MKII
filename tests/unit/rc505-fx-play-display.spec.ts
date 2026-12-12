import { describe, expect, it } from 'vitest';
import { OFFICIAL_FX_EFFECTS } from '../../src/audio/fx/official/parameters';
import { NATIVE_CATALOG_FX_LABELS } from '../../src/audio/nativeFxCatalog';
import { BROWSER_WORKLET_FX_TYPES } from '../../src/audio/fx/BrowserWorkletFX';
import { browserFxPlaySlot, nativeFxPlaySlot, previewFxPlaySlot } from '../../src/ui/rc505/Rc505FxPlayDisplay';
import { resolveNativeFxReadback } from '../../src/ui/rc505/Rc505FxReadback';

describe('FX Play runtime display', () => {
  it.each([
    ['DSP LPF', 'LPF', 'LPF'], ['DSP BPF', 'BPF', 'BPF'], ['DSP HPF', 'HPF', 'HPF'],
    ['FDN8 REVERB', 'REVERB', 'REV'], ['REVERB (FDN16)', 'REVERB', 'REV'],
    ['WARP (EXPERIMENTAL)', 'WARP', 'WRP'], ['OSC BOT (CLEAN-ROOM)', 'OSC BOT', 'OSC\nBOT'],
    ['beat_scatter', 'BEAT SCATTER', 'BT\nSCT'], ['BEAT-SCATTER', 'BEAT SCATTER', 'BT\nSCT'],
    ['LO-FI', 'LO-FI', 'LO\nFI'],
  ])('uses the same LCD name for %s before and after audio starts', (raw, type, displayType) => {
    const slots = [
      previewFxPlaySlot('A', raw, true),
      browserFxPlaySlot('B', { type: raw, active: true, state: 'ready', error: null }),
      nativeFxPlaySlot('C', { type: raw, activeLabel: 'ON', state: 'ACK', disabled: false, reason: '' }),
    ];
    for (const slot of slots) expect(slot).toMatchObject({ type, displayType, active: 'ON' });
  });

  it('fits every distinct guide effect into two lines of three glyphs without collisions', () => {
    const names = OFFICIAL_FX_EFFECTS.map(effect => effect.name);
    const labels = names.map(type => previewFxPlaySlot('A', type, false).displayType);
    expect(names).toHaveLength(55);
    expect(new Set(labels).size).toBe(names.length);
    for (const label of labels) expect(label).toMatch(/^[A-Z0-9]{1,3}(\n[A-Z0-9]{1,3})?$/);
    for (const type of [...Object.keys(BROWSER_WORKLET_FX_TYPES), ...Object.values(NATIVE_CATALOG_FX_LABELS)]) {
      const slot = previewFxPlaySlot('A', type, false);
      expect([...names, 'ROLL', 'TAPE ECHO']).toContain(slot.type);
    }
  });

  it.each(['ROLL', 'TAPE ECHO'])('keeps confirmed %s variants distinct on each path', type => {
    for (const variant of [1, 2]) {
      const expected = previewFxPlaySlot('A', type + variant, false);
      const runtime = { type, active: false, state: 'ready', error: null, parameters: { official_variant: variant } };
      const native = nativeFxPlaySlot('A', { type, activeLabel: 'OFF', state: 'ACK', disabled: false, reason: '' }, variant);
      for (const slot of [previewFxPlaySlot('A', type, false, variant), browserFxPlaySlot('A', runtime), native]) {
        expect(slot.type).toBe(type + variant);
        expect(slot.displayType).toBe(expected.displayType);
        expect(slot.displayType.endsWith(String(variant))).toBe(true);
      }
    }
  });

  it('uses confirmed Browser state and documents which labels are engineering choices', () => {
    expect(browserFxPlaySlot('B', { type: 'DELAY', active: true, state: 'ready', error: null }))
      .toMatchObject({ confirmed: true, active: 'ON', displayType: 'DLY', labelSource: 'official-example' });
    expect(browserFxPlaySlot('A', { type: 'FILTER', active: false, state: 'ready', error: null }))
      .toMatchObject({ confirmed: true, active: 'OFF', displayType: 'FLT', labelSource: 'engineering' });
    expect(browserFxPlaySlot('D', { type: null, active: true, state: 'empty', error: null }))
      .toMatchObject({ confirmed: true, active: 'OFF', displayType: 'EMPTY' });
  });
  it.each([
    [undefined, 'UNAVAILABLE'],
    [{ type: 'DELAY', active: false, state: 'loading', error: null }, 'LOADING'],
    [{ type: 'DELAY', active: true, state: 'ready', error: 'Processor failed' }, 'ERROR'],
    [{ type: null, active: true, state: 'ready', error: null }, 'UNKNOWN'],
  ] as const)('never turns an unresolved Browser result into OFF (%s)', (runtime, state) => {
    expect(browserFxPlaySlot('A', runtime)).toMatchObject({ confirmed: false, active: 'UNKNOWN', displayType: '--', state });
  });
  it('keeps pending Native desired values out of the display', () => {
    expect(nativeFxPlaySlot('C', resolveNativeFxReadback({ acknowledged: true, acknowledgedEffectId: 'delay', appliedBypassed: false,
      pendingApply: true, pendingRestart: false, outcomeUnknown: false, processingFaulted: false, controlFaulted: false, error: '' })))
      .toMatchObject({ confirmed: false, active: 'UNKNOWN', displayType: '--', state: 'PENDING' });
  });
});
