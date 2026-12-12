import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { Rc505LcdRaster } from '../../src/ui/rc505/Rc505LcdRaster';
import { drawRc505Lcd, type Rc505LcdScene } from '../../src/ui/rc505/Rc505LcdScene';
import screens from '../fixtures/rc505-eng04-screens.json';
import flow from '../../docs/ui-parity/lcd-manual-flow.eng04.json';

// Keys are PDF image object IDs, hashes cover the original 8,192 unpacked
// 0/1 samples. These are renderer inputs only, never device defaults.
it('covers every native LCD bitmap in the eng04 state graph', () => {
  expect(Object.keys(screens).sort()).toEqual(flow.states.map(state => state.id).sort());
});

for (const [id, fixture] of Object.entries(screens)) {
  for (const scale of [1, 2, 4, 8, 16] as const) {
    it('renders every pixel of eng04 object ' + id + ' at width ' + 128 * scale, () => {
      const frame = new Rc505LcdRaster(128 * scale, 64 * scale);
      drawRc505Lcd(frame, fixture.scene as Rc505LcdScene, scale);
      const native = new Uint8Array(128 * 64);
      let splits = 0;
      for (let y = 0; y < frame.height; y++) {
        for (let x = 0; x < frame.width; x++) {
          const dot = Math.floor(y / scale) * 128 + Math.floor(x / scale);
          const sample = frame.pixels[y * frame.width + x]!;
          if (x % scale === 0 && y % scale === 0) native[dot] = sample;
          else if (native[dot] !== sample) splits++;
        }
      }
      expect(splits).toBe(0);
      expect(createHash('sha256').update(native).digest('hex')).toBe(fixture.sha256);
    });
  }
}
