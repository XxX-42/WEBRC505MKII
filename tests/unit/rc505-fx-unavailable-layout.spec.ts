import { describe, expect, it } from 'vitest';
import { OFFICIAL_FX_EFFECTS } from '../../src/audio/fx/official/parameters';
import { rc505FxLcdPages } from '../../src/ui/rc505/rc505FxLcdPages';
import { drawRc505Lcd } from '../../src/ui/rc505/Rc505LcdScene';
import { Rc505LcdRaster } from '../../src/ui/rc505/Rc505LcdRaster';

// Check geometry when a host declines a parameter. This does not require
// these keys to stay unavailable on future hosts. Columns are one-based.
const examples = [
  ['RING.MOD', 'mode', 1, 4],
  ['G2B', 'mode', 1, 3],
  ['AUTO RIFF', 'phrase', 1, 2],
  ['SLOW GEAR', 'mode', 2, 1],
  ['TRANSPOSE', 'mode', 1, 3],
  ['PITCH BEND', 'mode', 1, 4],
  ['ROBOT', 'mode', 1, 4],
  ['VOCODER', 'carrier_thru', 2, 3],
  ['OCTAVE', 'mode', 1, 3],
  ['PATTERN SLICER', 'pattern', 2, 1],
  ['BEAT SCATTER', 'type', 1, 2],
] as const;

describe('Classic FX unavailable parameter positions', () => {
  it.each(examples)('%s / %s stays on page %d, K%d without placeholder ink', (name, missing, page, knob) => {
    const effect = OFFICIAL_FX_EFFECTS.find(candidate => candidate.name === name)!;
    for (const path of ['input', 'track'] as const) {
      if (path === 'input' && effect.scope === 'track') continue;
      const plan = rc505FxLcdPages(effect, path)[page - 1]!;
      expect(plan.fields[knob - 1]).toBe(missing);
      const fields = plan.fields.map(key => ({
        key, label: effect.parameters.find(parameter => parameter.key === key)?.name ?? 'FX TYPE',
        kind: key === missing ? 'action' as const : 'number' as const,
        value: key === missing ? '--' : '50', dial: key === missing ? null : 0.5,
        disabled: key === missing, checked: false, details: false,
      }));
      for (const scale of [1, 2, 4, 8, 16] as const) {
        const frame = new Rc505LcdRaster(128 * scale, 64 * scale);
        drawRc505Lcd(frame, { kind: 'editor', title: path.toUpperCase() + ' FX', layout: 'fx', selected: 0, fields }, scale);
        function drawn(col: number, top: number, bottom: number): boolean {
          for (let y = top * scale; y < bottom * scale; y++) {
            const x = y * frame.width + col * 32 * scale;
            if (frame.pixels.subarray(x, x + 32 * scale).includes(1)) return true;
          }
          return false;
        }
        for (let i = 0; i < fields.length; i++) {
          expect(drawn(i, 10, 51)).toBe(i !== knob - 1);
          expect(drawn(i, 53, 64)).toBe(true);
        }
      }
    }
  });
});

describe('OUTPUT routing LCD', () => {
  it.each([1, 2, 4, 8, 16] as const)('keeps disabled and active actions in the caption band at scale %i', scale => {
    const frame = new Rc505LcdRaster(128 * scale, 64 * scale);
    const fields = ['TRACK', 'INPUT/RHYTHM', 'PHONES OUT'].map((label, i) => ({
      label, key: label, kind: 'action' as const, value: i === 1 ? '' : '--',
      disabled: i !== 1, dial: null, checked: false, details: false,
    }));
    drawRc505Lcd(frame, { kind: 'editor', title: 'OUTPUT:ROUTING', selected: 0, fields }, scale);
    expect(frame.pixels.subarray(frame.width * 10 * scale, frame.width * 53 * scale).includes(1)).toBe(false);
    for (let i = 0; i < 4; ++i) {
      let ink = false;
      for (let y = 53 * scale; y < frame.height; ++y) {
        const offset = y * frame.width + i * 32 * scale;
        if (frame.pixels.subarray(offset, offset + 32 * scale).includes(1)) ink = true;
      }
      expect(ink).toBe(i < 3);
    }
  });
});
