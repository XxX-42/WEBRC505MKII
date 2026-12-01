import type { LcdPixel, LcdPoint } from './Rc505LcdRaster';

type MixerPainter = {
  fillRect(x: number, y: number, w: number, h: number, ink?: LcdPixel): void;
  polygon(points: readonly LcdPoint[], ink?: LcdPixel, filled?: boolean): void;
};
type MixerRow = { label: string; gain?: number; meter?: number; stereo?: readonly [number, number] };
type MixerScene = { rows: readonly MixerRow[]; suffix: string; status?: string };
type MixerText<T extends MixerPainter> = (raster: T, value: string, x: number, y: number, width: number,
  align?: 'left' | 'center' | 'right', ink?: LcdPixel) => void;

/** Mixer body in the manual's 128 x 64 coordinate system; the caller draws the header. */
export function drawRc505LcdMixerLayout<T extends MixerPainter>(raster: T, scene: MixerScene, text: MixerText<T>): void {
  scene.rows.slice(0, 4).forEach((row, index) => {
    const x = index * 32;
    text(raster, row.gain === undefined ? '--' : String(Math.round(row.gain)), x + 2, 12, 22);

    // Fader rail and outlined handle. The actual gain, when available, determines its position.
    raster.fillRect(x + 8, 21, 1, 29);
    if (row.gain !== undefined && Number.isFinite(row.gain)) {
      const y = 44 - Math.round(Math.max(0, Math.min(200, row.gain)) * .11);
      raster.fillRect(x + 3, y - 1, 11, 6, 0);
      raster.polygon([[x + 4, y - 1], [x + 12, y - 1], [x + 13, y], [x + 13, y + 3],
        [x + 12, y + 4], [x + 4, y + 4], [x + 3, y + 3], [x + 3, y]]);
      raster.fillRect(x + 5, y + 1, 7, 1);
    }

    // The reference uses a common scale at the right edge of each strip.
    raster.fillRect(x + 31, 11, 1, 40);
    raster.fillRect(x + 26, 11, 6, 1);
    raster.fillRect(x + 28, 19, 4, 1);
    for (const y of [27, 35, 43]) raster.fillRect(x + 30, y, 2, 1);
    const drawMeter = (value: number, left: number, width: number): void => {
      for (let step = 0; step < Math.ceil(Math.max(0, Math.min(1, value)) * 7); step += 1) {
        raster.fillRect(x + left, 47 - step * 4, width, 3);
      }
    };
    if (row.stereo && row.stereo.every(Number.isFinite)) {
      drawMeter(row.stereo[0], 16, 5);
      drawMeter(row.stereo[1], 22, 5);
    } else if (row.meter !== undefined && Number.isFinite(row.meter)) drawMeter(row.meter, 16, 11);
    else raster.fillRect(x + 18, 43, 6, 1);
    text(raster, row.label, x + 1, scene.status ? 50 : 52, 30, 'center');
    if (scene.suffix && !scene.status) text(raster, scene.suffix, x + 1, 59, 30, 'center');
  });
}
