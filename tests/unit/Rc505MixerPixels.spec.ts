import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { inputStrip, meterSignal, MixerPeakHold } from '../../src/audio/MixerSignal';
import { Rc505LcdRaster } from '../../src/ui/rc505/Rc505LcdRaster';
import { drawRc505Lcd } from '../../src/ui/rc505/Rc505LcdScene';

// SHA-256 of the original eng04 128x64 images, row-major one byte per dot.
// Test-only observations: left/right bar heights, held peak, and input mute.
// Fixture values describe the picture, not a claimed hardware dB calibration.
const figures = [
  [240, 'MIC1 MIC2 INST1 INST2', 'IN', false, true, [[27,null,30],[29,null,36,true],[13,17,22],[0,0,0,true]],
    '48b16d8e11cdb857db967208813a6925ad28e8762354cee029a5f3642cca0cca'],
  [244, 'MAIN SUB1 SUB2 LOOP', 'OUT', true, true, [[21,25,30],[21,25,30],[21,25,30],[18,17,30]],
    '40c91215d841e201518f909b0d734efc1d2ac22f528af5d7148950f9c6b79b80'],
  [248, 'RHYTHM PHONES MASTER', 'OUT', true, false, [[9,10,15],[21,25,30],[21,25,30]],
    'ec7fd3b0834a51370aaf6cc2559860b08ad525e6820a62a467caed3e92166d43'],
  [252, 'TRACK1 TRACK2 TRACK3 TRACK4', '', true, true, [[13,17,22],[13,13,18],[13,9,19],[6,5,11]],
    '8860219042f5b2a7fa038316c7ded1235f57e24f7e1d1358f924feb4fcdfe814'],
] as const;

for (const [figure, labels, suffix, previous, next, levels, hash] of figures) {
  for (const scale of [1, 2, 4, 8, 16] as const) {
    it('matches the complete mixer bitmap ' + figure + ' at ' + 128 * scale, () => {
      const frame = new Rc505LcdRaster(128 * scale, 64 * scale);
      const rows = labels.split(' ').map((label, i) => {
        const [left, right, held, muted] = levels[i]!;
        return { key: label, label, value: '', gain: figure === 240 && i >= 2 ? 90 : 100,
          heldPeak: held / 39, muted: !!muted, ...meterSignal([left / 39, (right ?? left) / 39], right === null) };
      });
      drawRc505Lcd(frame, { kind: 'mixer', title: 'MIXER', rows, suffix, arrows: { previous, next } }, scale);
      const dots = new Uint8Array(8192);
      for (let y = 0; y < frame.height; y++) for (let x = 0; x < frame.width; x++) {
        const i = Math.floor(y / scale) * 128 + Math.floor(x / scale);
        const bit = frame.pixels[y * frame.width + x]!;
        if (x % scale === 0 && y % scale === 0) dots[i] = bit;
        else if (bit !== dots[i]) throw Error('Inconsistent high-resolution dot at ' + i);
      }
      expect(createHash('sha256').update(dots).digest('hex')).toBe(hash);
    });
  }
}
it('drops stale peak lines on expiry, backend switch and signal loss', () => {
  const hold = new MixerPeakHold();
  expect(hold.read('native', 'MAIN', 1, 0)).toBe(1);
  expect(hold.read('native', 'MAIN', .2, 500)).toBe(1);
  expect(hold.read('native', 'MAIN', .2, 750)).toBe(.2);
  expect(hold.read('browser', 'MAIN', 0, 760)).toBe(0);
  expect(hold.read('browser', 'MAIN', undefined, 770)).toBeUndefined();
  expect(meterSignal([0, NaN])).toEqual({});
  expect(inputStrip('RC-505mk2')).toBe('USB');
  expect(inputStrip('MIC 2')).toBe('MIC2');
});
