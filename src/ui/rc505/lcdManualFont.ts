import { MANUAL_FONT_DATA } from './lcdManualFontData';

/** Physical framebuffer width of the selected 2:1 LCD profile. */
export type LcdManualFontWidth = 128 | 256 | 512 | 1024 | 2048;
export interface LcdManualGlyph {
  readonly widthPhysical: number;
  readonly advance: number;
  readonly offsetX: number;
  /** Offset from the top of a capital letter, in physical pixels. */
  readonly offsetY: number;
  readonly rows: readonly string[];
}
export interface LcdManualFont {
  readonly name: string;
  readonly capHeight: number;
  glyph(char: string): LcdManualGlyph;
}

const TIERS: readonly LcdManualFontWidth[] = [128, 256, 512, 1024, 2048];
const WEIGHTS = ['BDF', '400', '375', '350', '325'] as const;
const cache = new Map<LcdManualFontWidth, LcdManualFont>();

/** Tiny5 bitmap and independently rasterized variable-font profiles. */
export function getLcdManualFont(tier: LcdManualFontWidth): LcdManualFont {
  const cached = cache.get(tier);
  if (cached) return cached;
  const index = TIERS.indexOf(tier);
  const data = MANUAL_FONT_DATA[index];
  if (index < 0 || !data) throw new RangeError('Unknown LCD manual font tier');
  const glyphCache = new Map<number, LcdManualGlyph>();
  const font: LcdManualFont = {
    name: `Tiny5 ${WEIGHTS[index]}`,
    capHeight: data[77 - 32]![3].reduce<number>((sum, value, i) => i % 2 ? sum + (value as number) : sum, 0),
    glyph(char) {
      const code = char.codePointAt(0) ?? 63;
      const ascii = code >= 32 && code <= 126 ? code : 63;
      const existing = glyphCache.get(ascii);
      if (existing) return existing;
      const entry = data[ascii - 32]!;
      const [widthPhysical, advance, offsetY, runs, offsetX] = entry;
      const rows: string[] = [];
      for (let i = 0; i < runs.length; i += 2) {
        const bits = BigInt(`0x${runs[i] as string}`).toString(2).padStart(widthPhysical, '0');
        const count = runs[i + 1] as number;
        for (let y = 0; y < count; y++) rows.push(bits);
      }
      const glyph = { widthPhysical, advance, offsetX, offsetY, rows };
      glyphCache.set(ascii, glyph);
      return glyph;
    },
  };
  cache.set(tier, font);
  return font;
}
