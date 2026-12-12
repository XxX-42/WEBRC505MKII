import type { LcdPixel, Rc505LcdRaster } from './Rc505LcdRaster';
import { lcdGlyphs, paintLcdGlyph } from './Rc505LcdGlyphs';

type Surface = Pick<Rc505LcdRaster, 'fillRect'>;

export function lcdSymbol(frame: Surface, key: string, x: number, y: number, ink: LcdPixel = 1): void {
  paintLcdGlyph(frame, lcdGlyphs.symbols[key]!, x, y, ink);
}

const positions: Record<string, readonly [number, number]> = {
  'track': [9, 25],
  'rec': [8, 24],
  'play': [8, 24],
  'input-fx': [6, 21],
  'track-fx': [6, 21],
  'rhythm': [3, 23],
  'name': [4, 24],
  'setup': [6, 25],
  'factory-reset': [3, 25],
  'input': [3, 20],
  'output': [2, 22],
  'mixer': [4, 22],
  'input-tools': [5, 24],
  'input-eq': [4, 22],
  'input-dynamics': [5, 20],
  'write': [24, 24],
  'clear': [24, 24],
};

export function drawLcdMark(frame: Surface, key: string, left: number, destination = false): boolean {
  if (!Object.prototype.hasOwnProperty.call(positions, key)) return false;
  const [x, y] = positions[key]!;
  lcdSymbol(frame, key, left + (destination ? 3 : x), destination ? 9 : y);
  return true;
}
