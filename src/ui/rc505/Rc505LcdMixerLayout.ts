import type { LcdPixel } from './Rc505LcdRaster';

type MixerPainter = {
  fillRect(x: number, y: number, w: number, h: number, ink?: LcdPixel): void;
};
export type MixerRow = { label: string; gain?: number; meter?: number; stereo?: readonly [number, number]; heldPeak?: number; muted?: boolean };
// Inverted MUTE capsule, Owner's Manual eng04 object 240, (4,44)..(28,50).
const muteBadge = [
  '0111111111111111111111110',
  '1110111010110100010001111',
  '1110010010110110110111111',
  '1110101010110110110001111',
  '1110111010110110110111111',
  '1110111011001110110001111',
  '0111111111111111111111110',
];
type MixerScene = { rows: readonly MixerRow[]; suffix: string; status?: string };
type MixerText<T extends MixerPainter> = (raster: T, value: string, x: number, y: number, width: number,
  align?: 'left' | 'center' | 'right', ink?: LcdPixel) => void;

/** Mixer body in the manual's 128 x 64 coordinate system; the caller draws the header. */
export function drawRc505LcdMixerLayout<T extends MixerPainter>(raster: T, scene: MixerScene, text: MixerText<T>): void {
  scene.rows.slice(0, 4).forEach((row, index) => {
    const x = index * 32;
    // eng04 objects 240–252. Numbers align at the right edge of a 13-dot cell.
    const gain = row.gain;
    const known = gain !== undefined && Number.isFinite(gain);
    if (known) text(raster, String(Math.round(gain)), x + 1, 13, 14, 'right');
    else text(raster, '--', x + 2, 13, 13);

    raster.fillRect(x + 8, 21, 1, 29);
    if (known) {
      // The manual locates 100 at row 35 and 90 at 38. Interpolate the
      // other positions, retaining the existing travel limits, not a DSP curve.
      const level = Math.max(0, Math.min(200, gain));
      const y = Math.round(level <= 90 ? 45 - level * 7 / 90
        : level < 100 ? 38 - (level - 90) * .3 : 35 - (level - 100) * .12);
      raster.fillRect(x + 8, y - 3, 1, 7, 0);
      for (const side of [-1, 1]) {
        raster.fillRect(x + 4, y + side * 2, 9, 1);
        raster.fillRect(x + 3, y + side, 2, 1);
        raster.fillRect(x + 12, y + side, 2, 1);
      }
      raster.fillRect(x + 3, y, 1, 1);
      raster.fillRect(x + 6, y, 5, 1);
      raster.fillRect(x + 13, y, 1, 1);
    }

    // The reference uses a common scale at the right edge of each strip.
    raster.fillRect(x + 31, 11, 1, 40);
    raster.fillRect(x + 26, 11, 6, 1);
    // eng04 Fig. 252 uses a three-dot upper tick on the second track strip.
    const tickWidth = row.label === 'TRACK2' ? 3 : 4;
    raster.fillRect(x + 32 - tickWidth, 19, tickWidth, 1);
    for (const y of [27, 35, 43]) raster.fillRect(x + 30, y, 2, 1);
    // A partial top segment and the single-pixel peak line are independent.
    // The manual establishes geometry, not the device's dB response.
    const height = (n: number) => Math.round(39 * Math.min(1, Math.max(0, n)));
    const drawMeter = (value: number, left: number, width: number): void => {
      const dots = height(value);
      for (let base = 0; base < dots; base += 4) {
        const h = Math.min(3, dots - base);
        raster.fillRect(x + left, 50 - base - h, width, h);
      }
    };
    if (row.stereo && row.stereo.every(Number.isFinite)) {
      drawMeter(row.stereo[0], 16, 5);
      drawMeter(row.stereo[1], 22, 5);
    } else if (row.meter !== undefined && Number.isFinite(row.meter)) drawMeter(row.meter, 16, 11);
    else raster.fillRect(x + 18, 43, 6, 1);
    if (row.heldPeak !== undefined && Number.isFinite(row.heldPeak) && height(row.heldPeak) > 0)
      raster.fillRect(x + 16, 50 - height(row.heldPeak), 11, 1);
    if (scene.suffix === 'IN' && row.muted) {
      raster.fillRect(x, 42, 32, 9, 0);
      // Keep the visible section of the meter above the inverted badge.
      raster.fillRect(x + 31, 41, 1, 1, 0);
      muteBadge.forEach((line, dy) => {
        for (let dx = 0; dx < line.length; ++dx)
          if (line[dx] === '1') raster.fillRect(x + 4 + dx, 44 + dy, 1, 1);
      });
    }
    // Track labels share a fixed prefix and a right-aligned digit, including TRACK5.
    if (/^TRACK[1-5]$/.test(row.label)) {
      text(raster, 'TRACK', x + 3, 53, 23);
      text(raster, row.label.slice(-1), x + 27, 53, 4, 'right');
    } else if (scene.suffix === 'IN') {
      text(raster, row.label, x + (row.label.startsWith('MIC') ? 8 : 7), 53, 24);
      text(raster, scene.suffix, x + 14, 59, 6);
    } else {
      text(raster, row.label, x + 1, 53, 30, 'center');
      if (scene.suffix) text(raster, scene.suffix, x + 1, 59, 30, 'center');
    }
  });
}
