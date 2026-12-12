import { Rc505LcdRaster, type LcdPixel, type LcdPoint } from './Rc505LcdRaster';
import { getLcdManualFont, type LcdManualFontWidth } from './lcdManualFont';
import type { Rc505LcdResolution } from './Rc505LcdResolution';
import { drawLcdMark } from './Rc505LcdMarks';
import { drawLcdCategorySymbol } from './Rc505LcdSymbols';
import { drawRc505LcdMixerLayout } from './Rc505LcdMixerLayout';
import { fullRc505FieldValue, rc505LcdFieldText, type Rc505LcdTextField } from './Rc505LcdFieldText';
import type { Rc505PlayScreenId } from './rc505DisplayTypes';

type Track = { id: number; state: 'active' | 'stopped' | 'empty' | 'unknown'; progress: number | null; progressUnavailable: boolean };
type Field = { key?: string; label: string; value: string; dial: number | null; kind?: 'boolean' | 'enum' | 'number' | 'action'; checked: boolean; disabled: boolean; details: boolean };
type Row = { key: string; label: string; value: string; selected?: boolean; gain?: number; meter?: number; stereo?: readonly [number, number] };
type Header = { title: string; arrows?: { previous: boolean; next: boolean }; counter?: string; status?: string };
type Columns = Header & (
  | { kind: 'editor'; fields: readonly Field[]; selected: number; layout?: 'fx' }
  | { kind: 'root'; rows: readonly Row[]; groupFx: boolean; track: number }
  | { kind: 'mixer'; rows: readonly Row[]; suffix: string }
  | { kind: 'reset-disabled' }
  | { kind: 'bounce'; enabled: boolean | null; tracks: readonly boolean[]; focus: string }
  | { kind: 'routing'; labels: readonly string[] }
  | { kind: 'play-track-groups'; groups: readonly { label: string; selected: number; values: readonly (boolean | null)[] }[] }
  | { kind: 'info'; heading: string; rows: readonly Row[] }
);
export type Rc505LcdScene = Columns
  | { kind: 'memory'; operation: 'choose' | 'write' | 'clear'; number: string; name: string; busy: boolean; status?: string }
  | { kind: 'detail'; label: string; text: string; page: number }
  | { kind: 'confirm'; prompt: string; button: number; exportProject: boolean }
  | { kind: 'tempo'; bpm: string }
  | { kind: 'play'; screen: Rc505PlayScreenId; bpm: string; number: string; name: string; status?: string;
      current: number; trackState: string; tracks: readonly Track[]; meters: readonly { segments: number | null; stereo?: readonly [number, number] }[];
      fxLabel?: string; slots: readonly { label: string; active: boolean }[] };

type TextSize = { horizontal: number; height: number; mixedCase?: boolean; bold?: number; spacing?: number };
const compact: TextSize = { horizontal: 1, height: 5 };
const memoryName: TextSize = { horizontal: 1.8, height: 11, mixedCase: true, bold: .65 };
const headerDigits: TextSize = { horizontal: 1.66, height: 11 };
const trackNumber: TextSize = { horizontal: 3.7, height: 19, bold: 1 };
const trackPrefix: TextSize = { horizontal: 1.6, height: 11 };
const trackAction: TextSize = { horizontal: 2.75, height: 19, bold: .95 };
const fxNames: TextSize = { horizontal: 1.6, height: 7 };
const playTempo: TextSize = { horizontal: 1.2, height: 5 };
const mixerGain: TextSize = { horizontal: 1.12, height: 5 };
const tempoTitle: TextSize = { horizontal: 1.55, height: 11 };
const baseFont = getLcdManualFont(128);
const fullWidth = 128;
const detailLinesPerPage = 6;
const trackSweepRows = Array.from({ length: 19 }, (_, row) => {
  const y = row - 9;
  return Array.from({ length: 19 }, (_, column) => {
    const x = column - 9;
    return Math.abs(x) + Math.abs(y) > 16 ? 1 : (Math.atan2(x, -y) / (Math.PI * 2) + 1) % 1;
  });
});

// Scene geometry retains its 128×64 coordinate space. The selected tier determines
// actual geometry and glyph sampling in the framebuffer.
class LcdScenePainter {
  readonly frame: Rc505LcdRaster;
  readonly resolution: Rc505LcdResolution;

  constructor(frame: Rc505LcdRaster, resolution: Rc505LcdResolution) {
    this.frame = frame;
    this.resolution = resolution;
  }

  clear(): void { this.frame.clear(); }

  inverseRect(x: number, y: number, w: number, h: number): void {
    const s = this.resolution;
    this.frame.inversions.push([x * s, y * s, (x + w) * s, (y + h) * s]);
    this.fillRect(x, y, w, h);
  }

  setPixel(x: number, y: number, ink: LcdPixel = 1): void {
    this.fillRect(x, y, 1, 1, ink);
  }

  fillRect(x: number, y: number, w: number, h: number, ink: LcdPixel = 1): void {
    const s = this.resolution;
    this.frame.fillRect(x * s, y * s, w * s, h * s, ink);
  }

  line(x1: number, y1: number, x2: number, y2: number, ink: LcdPixel = 1): void {
    const s = this.resolution;
    const horizontal = Math.abs(x2 - x1) >= Math.abs(y2 - y1);
    for (let offset = 0; offset < s; offset += 1) {
      const x = horizontal ? 0 : offset;
      const y = horizontal ? offset : 0;
      this.frame.line(x1 * s + x, y1 * s + y, x2 * s + x, y2 * s + y, ink);
    }
  }

  circle(x: number, y: number, radius: number, ink: LcdPixel = 1, filled = false): void {
    const s = this.resolution;
    this.frame.circle(x * s, y * s, radius * s, ink, filled);
    if (!filled && s > 1) {
      for (let inner = 1; inner < s; inner += 1) this.frame.circle(x * s, y * s, radius * s - inner, ink);
    }
  }

  polygon(points: readonly LcdPoint[], ink: LcdPixel = 1, filled = false): void {
    const s = this.resolution;
    if (filled || s === 1) {
      this.frame.polygon(points.map(([x, y]) => [x * s, y * s] as const), ink, filled);
      return;
    }
    points.forEach(([x, y], index) => {
      const [nextX, nextY] = points[(index + 1) % points.length]!;
      this.line(x, y, nextX, nextY, ink);
    });
  }

  writeText(text: string, x: number, y: number, ink: LcdPixel, size: TextSize): void {
    const factor = this.resolution;
    const font = getLcdManualFont(this.frame.width as LcdManualFontWidth);
    let cursor = 0;
    for (const char of text) {
      if (char !== ' ') {
        const glyph = font.glyph(char);
        const inkWidth = inkWidthFor(char, size) * size.horizontal * factor;
        // The compact E uses a three-column cell. Crop Tiny5's extra trailing
        // column without compressing its stem or changing the other letters.
        const columns = char === 'E' && size.height === 5 && size !== playTempo && size !== mixerGain ? Math.round(glyph.widthPhysical * .75) : glyph.widthPhysical;
        const xs = inkWidth / columns;
        const ys = size.height * factor / font.capHeight;
        const x0 = x * factor + Math.round(cursor * size.horizontal * factor);
        const originY = y * factor + Math.round(glyph.offsetY * ys);
        glyph.rows.forEach((row, index) => {
          const y0 = originY + Math.round(index * ys);
          const h = Math.round((index + 1) * ys) - Math.round(index * ys);
          let col = 0;
          while (col < columns) {
            if (row[col] !== '1') { col += 1; continue; }
            const start = col;
            while (col < columns && row[col] === '1') col += 1;
            const left = Math.round(start * xs);
            const right = Math.round(col * xs);
            const extra = Math.round((size.bold ?? 0) * factor);
            this.frame.fillRect(x0 + left, y0, Math.min(Math.round(inkWidth), right + extra) - left, h, ink);
          }
        });
      }
      cursor += advanceFor(char, size);
    }
  }
}

function inkWidthFor(char: string, size: TextSize): number {
  return char === 'E' && size.height === 5 && size !== playTempo && size !== mixerGain ? 3 : baseFont.glyph(char).widthPhysical;
}

function advanceFor(char: string, size = compact): number {
  return char === ' ' ? baseFont.glyph(char).advance : inkWidthFor(char, size) + (size.spacing ?? 1);
}

function stringWidth(text: string, size = compact): number {
  let width = 0;
  for (const char of text) width += advanceFor(char, size);
  return Math.ceil(Math.max(0, width - (text.endsWith(' ') ? 0 : size.spacing ?? 1)) * size.horizontal - 1e-9);
}

function glyphText(text: string, mixedCase = false): string {
  const normalized = text.normalize('NFKD').replace(/\p{M}/gu, '').replace(/…/g, '...')
    .replace(/[–—]/g, '-').replace(/·/g, '.').replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
  return mixedCase ? normalized : normalized.toUpperCase();
}

function lcdTextLines(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of glyphText(text).split(/\r?\n/)) {
    let line = '';
    for (const word of paragraph.trim().split(/\s+/)) {
      const combined = line ? line + ' ' + word : word;
      if (stringWidth(combined) <= width) {
        line = combined;
        continue;
      }
      if (line) lines.push(line);
      line = '';
      for (const char of word) {
        if (line && stringWidth(line + char) > width) {
          lines.push(line);
          line = '';
        }
        line += char;
      }
    }
    lines.push(line);
  }
  return lines;
}

export function hasRc505LcdFieldDetails(field: Rc505LcdTextField): boolean {
  const { shortLabel, shortValue, fullText } = rc505LcdFieldText(field);
  const value = fullRc505FieldValue(field);
  const expected = field.label + (value ? ': ' + value : '');
  return Boolean(field.reason) || shortLabel !== field.label || shortValue !== value || fullText !== expected
    || lcdTextLines(shortLabel, 28).length > 2 || lcdTextLines(shortValue, 28).length > 2;
}

export function lcdDetailPageCount(text: string): number {
  return Math.ceil(lcdTextLines(text, 122).length / detailLinesPerPage);
}

function textFits(value: string, width: number, size: TextSize): string {
  if (stringWidth(value, size) <= width) return value;
  let fitted = '';
  for (const char of value) {
    if (stringWidth(fitted + char + '.', size) > width) break;
    fitted += char;
  }
  return fitted + (stringWidth('.', size) <= width ? '.' : '');
}

function text(raster: LcdScenePainter, value: string, x: number, y: number, width: number, align: 'left' | 'center' | 'right' = 'left', ink: LcdPixel = 1, size = compact): void {
  const content = textFits(glyphText(value, size.mixedCase), width, size);
  const spare = width - stringWidth(content, size);
  const left = x + (align === 'center' ? Math.floor(spare / 2) : align === 'right' ? spare : 0);
  raster.writeText(content, left, y, ink, size);
}

// Preserve words across the two baselines. Keep the 5-dot M cell and use
// narrower advances only when a complete word will not fit its column.
const columnBreaks: Record<string, string> = {
  CHARACTER: 'CHARAC-\nTER', PREFERENCE: 'PREFER-\nENCE', 'INPUT/RHYTHM': 'INPUT/\nRHYTHM',
  'FACTORY RESET': 'FACTORY\nRESET', OVERDUB: 'OVER-\nDUB', MEASURE: 'MEAS-\nURE',
  VARIATION: 'VARI-\nATION', 'LOOP SYNC SW': 'LOOP\nSYNC SW', 'TEMPO SYNC SW': 'TEMPO\nSYNC SW',
  'GROUP / DELETE': 'GROUP\nDELETE', 'CURRENT TRACK': 'CURRENT\nTRACK',
  'LOOP INDICATOR': 'LOOP\nINDICATOR', 'RING MAPPING': 'RING\nMAPPING',
  'REVERSE DELAY': 'REV DLY', 'REVERSE REVERB': 'REV RVB', 'PANNING DELAY': 'PAN DLY',
  'GRANULAR DELAY': 'GRAN\nDELAY', 'STEREO ENHANCE': 'STEREO\nENHANCE',
  'HRM AUTO (M)': 'HRM\nAUTO(M)', 'OSC VOC (M)': 'OSC\nVOC(M)',
  'NATURALCOMP': 'NATURAL\nCOMP', 'SAMPLERATE': 'SAMPLE\nRATE', 'OCT.LEVEL': 'OCT.\nLEVEL',
  'INTENSITY': 'INTEN-\nSITY', 'TRANSPOSE': 'TRANS-\nPOSE', 'CHROMATIC': 'CHRO-\nMATIC',
  'STABILITY': 'STABI-\nLITY', 'WAVEFORM': 'WAVE-\nFORM', 'FEEDBACK': 'FEED-\nBACK',
};
export function lcdColumnLines(value: string, width = 30): string[] {
  const raw = glyphText(value).replace(/ SEMITONES?$/, ' ST').replace(/ DEGREES?$/, ' DEG');
  const content = columnBreaks[raw] ?? raw;
  if (content.includes('\n')) return content.split('\n');
  if (stringWidth(content) <= width || !content.includes(' ')) return [content];
  const words = content.split(/\s+/);
  let best = [content], cost = stringWidth(content);
  for (let i = 1; i < words.length; i++) {
    const pair = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
    const longest = Math.max(...pair.map(line => stringWidth(line)));
    if (longest < cost) { best = pair; cost = longest; }
  }
  return best;
}

function columnText(raster: LcdScenePainter, value: string, left: number, y: number, width = 32, ink: LcdPixel = 1): void {
  const available = width - 2;
  lcdColumnLines(value, available).forEach((line, index) => {
    const natural = stringWidth(line);
    const size = natural <= available ? compact : { ...compact, horizontal: available / natural };
    text(raster, line, left + 1, y + index * 6, available, 'center', ink, size);
  });
}

function box(raster: LcdScenePainter, x: number, y: number, w: number, h: number): void {
  raster.fillRect(x, y, w, 1);
  raster.fillRect(x, y + h - 1, w, 1);
  raster.fillRect(x, y, 1, h);
  raster.fillRect(x + w - 1, y, 1, h);
}

function drawMemory(raster: LcdScenePainter, scene: Extract<Rc505LcdScene, { kind: 'memory' }>): void {
  drawHeader(raster, { title: 'WRITE' });
  if (scene.operation === 'choose') {
    drawLcdMark(raster, 'write', 0);
    drawLcdMark(raster, 'clear', 64);
    text(raster, 'WRITE', 0, 59, 64, 'center');
    text(raster, 'CLEAR', 64, 59, 64, 'center');
  } else {
    const label = scene.operation.toUpperCase();
    drawLcdMark(raster, scene.operation, 0, true);
    text(raster, label, 0, 26, 32, 'center');
    text(raster, scene.busy ? 'PLEASE WAIT' : label + ':ENTER', 58, 11, 69, 'right');
    raster.inverseRect(1, 39, 16, 13);
    text(raster, scene.number, 1, 40, 16, 'center', 0, headerDigits);
    raster.fillRect(1, 54, 16, 1);
    text(raster, scene.name, 21, 40, 105, 'left', 1, memoryName);
  }
}

function drawHeader(raster: LcdScenePainter, scene: Header): void {
  text(raster, scene.title, 1, 1, scene.arrows ? 112 : scene.counter ? 89 : 126);
  if (scene.arrows?.previous) raster.polygon([[116, 3], [120, 0], [120, 6]], 1, true);
  if (scene.arrows?.next) raster.polygon([[126, 3], [122, 0], [122, 6]], 1, true);
  if (!scene.arrows && scene.counter) text(raster, scene.counter, 91, 1, 36, 'right');
  raster.fillRect(0, 7, fullWidth, 1);
}

function drawSwitch(raster: LcdScenePainter, x: number, checked: boolean | null, ink: LcdPixel): void {
  raster.fillRect(x - 3, 26, 6, 13, ink);
  raster.fillRect(x - 2, 25, 4, 15, ink);
  if (checked === null) raster.fillRect(x - 2, 32, 4, 1, ink ? 0 : 1);
  else {
    const y = checked ? 28 : 36;
    raster.fillRect(x - 2, y - 1, 4, 2, ink ? 0 : 1);
    raster.fillRect(x - 1, y - 2, 2, 4, ink ? 0 : 1);
  }
}

function drawFxValue(raster: LcdScenePainter, value: string, left: number, ink: LcdPixel): void {
  const note = /^1\/(1|2|4|16|32) note$/i.exec(value);
  if (!note) {
    const size = value === 'LPF' ? { ...compact, horizontal: .86 }
      : /^\d{2}$/.test(value) ? { ...compact, horizontal: 1.22 } : null;
    if (size) text(raster, value, left + (value === 'LPF' ? 1 : 0), 11, 32, 'center', ink, size);
    else columnText(raster, value, left, 11, 32, ink);
    return;
  }
  const x = left + 15;
  const denominator = Number(note[1]);
  raster.fillRect(x - 1, 14, 3, 2, ink);
  if (denominator < 4) raster.setPixel(x, 14, ink ? 0 : 1);
  if (denominator > 1) raster.fillRect(x + 1, 11, 1, 3, ink);
  if (denominator >= 16) {
    raster.setPixel(x + 2, 12, ink);
    raster.setPixel(x + 2, 14, ink);
    if (denominator === 32) raster.setPixel(x + 2, 15, ink);
  }
}

function drawFxDial(raster: LcdScenePainter, center: number, angle: number, ink: LcdPixel): void {
  // The FX editor uses a compact stepped disc and two square end marks.
  const rowWidths = [4, 8, 10, 12, 12, 14, 14, 14, 14, 12, 12, 10, 8, 4];
  rowWidths.forEach((width, y) => raster.fillRect(center + 1 - width / 2, 25 + y, width, 1, ink));
  raster.fillRect(center - 7, 38, 2, 2, ink);
  raster.fillRect(center + 7, 38, 2, 2, ink);
  const dx = Math.round(Math.sin(angle) * 5);
  const dy = Math.round(-Math.cos(angle) * 5);
  const background = ink ? 0 : 1;
  raster.line(center, 31, center + dx, 31 + dy, background);
  if (Math.abs(dx) > Math.abs(dy)) raster.line(center, 32, center + dx, 32 + dy, background);
  else raster.line(center + 1, 31, center + 1 + dx, 31 + dy, background);
}

function drawEditor(raster: LcdScenePainter, scene: Extract<Columns, { kind: 'editor' }>): void {
  const fx = scene.layout === 'fx';
  const first = scene.fields[0]?.key;
  const groups: Record<string, [number, string, string[]]> = {
    'track-play-mode': [2, 'LOOP SYNC', ['SW', 'MODE']],
    'track-tempo-sync': [0, 'TEMPO SYNC', ['SW', 'MODE', 'SPEED']],
    'play-track-change': [2, 'FADE TIME', ['IN', 'OUT']],
    'rec-action': [2, 'AUTO REC', ['SW', 'SENS']],
    'auto-off': [1, 'MEMORY EXT', ['MIN', 'MAX']],
    'phantom-1': [0, 'PHANTOM', ['MIC1', 'MIC2']],
    'usb-storage': [1, 'AUDIO', ['MODE', 'ROUTING']],
  };
  const group = first ? groups[first] : undefined;
  if (group) drawSpanningLabel(raster, group[1], group[0] * 32, group[2].length * 32);
  scene.fields.forEach((field, index) => {
    const left = index * 32;
    const sub = group?.[2][index - group[0]];
    const caption = () => columnText(raster, sub ?? field.label,
      fx && (field.label === 'RESO-\nNANCE' || field.label === 'FX\nTYPE') ? left - 1 : left, sub ? 59 : 53);
    if (field.kind === 'action') {
      if (field.disabled && field.value === '--') {
        text(raster, '--', left, 11, 32, 'center');
        caption();
      } else columnText(raster, field.label, left, 29);
      return;
    }
    if (fx) drawFxValue(raster, field.value, left, 1);
    else columnText(raster, field.value, left, 11);
    if (field.kind === 'boolean') drawSwitch(raster, left + 16, field.disabled ? null : field.checked, 1);
    else if (field.dial !== null) drawFxDial(raster, left + 15, (-135 + 270 * field.dial) * Math.PI / 180, 1);
    else if (field.value !== '--') text(raster, '--', left, 30, 32, 'center');
    caption();
  });
}

function drawSpanningLabel(raster: LcdScenePainter, label: string, x: number, width: number): void {
  const gap = Math.floor((width - stringWidth(label)) / 2) - 2;
  if (gap > 2) {
    raster.fillRect(x + 2, 55, gap - 2, 1);
    raster.fillRect(x + width - gap, 55, gap - 2, 1);
  }
  text(raster, label, x, 53, width, 'center');
}


function drawTrack(raster: LcdScenePainter, track: Track, current: boolean): void {
  const cx = track.id * 25 - 12;
  const cy = 36;
  if (track.state === 'empty') {
    raster.polygon([[cx - 7, 43], [cx + 9, 43], [cx + 11, 45], [cx + 9, 47],
      [cx - 7, 47], [cx - 9, 45]]);
    return;
  }
  const outline: LcdPoint[] = [[cx - 7, 26], [cx + 8, 26], [cx + 11, 29], [cx + 11, 44],
    [cx + 8, 47], [cx - 7, 47], [cx - 10, 44], [cx - 10, 29]];
  const progress = track.progress === null ? null : Math.max(0, Math.min(1, track.progress));
  const solid = track.state === 'active' && progress === null && !track.progressUnavailable;
  raster.polygon(outline, 1, solid);
  if (progress !== null && Number.isFinite(progress)) {
    for (let row = 0; row < trackSweepRows.length; row += 1) {
      const phases = trackSweepRows[row]!;
      let start = 0;
      while (start < phases.length) {
        if (phases[start]! >= progress) { start += 1; continue; }
        let end = start + 1;
        while (end < phases.length && phases[end]! < progress) end += 1;
        raster.fillRect(cx - 9 + start, cy - 9 + row, end - start, 1);
        start = end;
      }
    }
  }
  if (track.progressUnavailable || track.state === 'unknown') text(raster, '--', cx - 9, 34, 18, 'center');
  if (current && track.state !== 'unknown') {
    if (progress !== null) raster.circle(cx, cy, 3);
    if (solid) {
      raster.fillRect(cx - 2, cy - 2, 4, 6, 0);
      raster.fillRect(cx - 3, cy - 1, 6, 4, 0);
    } else raster.circle(cx, cy, 2, progress !== null ? 0 : 1, true);
  }
}

// Large fixed-width numerals. The manual's 120.0 uses a 16-dot cell,
// a right-aligned narrow 1, and a separate five-dot decimal cell.
function largeNumber(raster: LcdScenePainter, value: string, start: number, y: number): void {
  let x = start;
  for (const digit of value) {
    if (digit === '.') { raster.fillRect(x, y + 16, 3, 3); x += 5; continue; }
    if (digit === '1') {
      raster.fillRect(x + 4, y, 7, 2);
      raster.fillRect(x + 6, y + 2, 5, 17);
    } else if (digit === '-') {
      raster.fillRect(x, y + 8, 13, 3);
    } else {
      const band = (row: number, inset: number, w: number, h = 1) => raster.fillRect(x + inset, y + row, w, h);
      const top = '02356789'.includes(digit);
      const bottom = '035689'.includes(digit);
      if (top) { band(0, 2, 9); band(1, 1, 11); }
      if ('045689'.includes(digit)) band(top ? 2 : 0, 0, 5, top ? 7 : 9);
      if ('0234789'.includes(digit)) band(top ? 2 : 0, 8, 5, top ? 7 : 9);
      if (digit === '2') { band(2, 0, 5, 3); band(7, 7, 6); band(8, 2, 10); band(9, 1, 10); band(10, 0, 6); }
      else if (digit !== '0' && digit !== '7') band(8, digit === '3' ? 3 : 0, digit === '3' ? 9 : 13, 2);
      if ('0268'.includes(digit)) band(9, 0, 5, 8);
      if ('03456789'.includes(digit)) band(9, 8, 5, bottom ? 8 : 10);
      if (bottom) { band(17, 1, 11); band(18, 2, 9); }
      if (digit === '2') band(17, 0, 13, 2);
      if (digit === '0') { band(2, 1, 5); band(2, 7, 5); band(16, 1, 5); band(16, 7, 5); }
    }
    x += 16;
  }
}

function drawTempo(raster: LcdScenePainter, bpm: string): void {
  const tempo = '=' + bpm;
  const tempoX = 126 - stringWidth(tempo);
  raster.fillRect(tempoX - 3, 0, 1, 5);
  raster.fillRect(tempoX - 5, 4, 3, 2);
  text(raster, tempo, 0, 0, 126, 'right');
  box(raster, 8, 8, 112, 48);
  text(raster, 'TEMPO', 9, 13, 110, 'center', 1, tempoTitle);
  const count = bpm.split('.')[0]!.length;
  const left = 78 - count * 16;
  largeNumber(raster, bpm, left, 30);
  raster.fillRect(61, 51, 15, 2);
  text(raster, 'MEMORY', 1, 58, 32);
  text(raster, 'REVERB', 98, 59, 28, 'right');
}

function drawPlayFooter(raster: LcdScenePainter): void {
  text(raster, 'MEMORY', 1, 56, 32);
  text(raster, 'MFX', 102, 53, 21, 'center');
  text(raster, 'REVERB', 98, 59, 28, 'right');
}

function drawPlayTempo(raster: LcdScenePainter, bpm: string): void {
  const tempo = '=' + bpm;
  const tempoX = 127 - stringWidth(tempo, playTempo);
  raster.fillRect(tempoX - 3, 1, 1, 5);
  raster.fillRect(tempoX - 5, 4, 3, 2);
  text(raster, tempo, 0, 0, 127, 'right', 1, playTempo);
}

function drawPlayMemoryCaption(raster: LcdScenePainter, number: string, name: string): void {
  if (number !== '--') {
    raster.inverseRect(1, 9, 17, 13);
    text(raster, number, 1, 10, 17, 'center', 0, headerDigits);
  } else text(raster, number, 1, 10, 17, 'center');
  text(raster, name, 22, 10, 105, 'left', 1, memoryName);
}

function drawPlayFx(raster: LcdScenePainter, scene: Extract<Rc505LcdScene, { kind: 'play' }>): void {
  text(raster, scene.fxLabel ?? '', 1, 25, 126);
  scene.slots.forEach((slot, index) => {
    const x = index * 32;
    if (slot.active) raster.inverseRect(x + 1, 31, 30, 17);
    const lines = slot.label.split('\n');
    lines.slice(0, 2).forEach((line, row) => {
      text(raster, line, x + 1, lines.length === 1 ? 36 : 32 + row * 8, 30, 'center', slot.active ? 0 : 1, fxNames);
    });
  });
}

function drawPlay(raster: LcdScenePainter, scene: Extract<Rc505LcdScene, { kind: 'play' }>): void {
  drawPlayTempo(raster, scene.bpm);
  if (scene.screen === 'memory-number') {
    largeNumber(raster, scene.number, 50, 12);
    text(raster, scene.name, 0, 35, 127, 'center', 1, memoryName);
  } else {
    drawPlayMemoryCaption(raster, scene.number, scene.name);
    if (scene.screen === 'track-status' || scene.screen === 'loop-tracks') {
      for (const track of scene.tracks) drawTrack(raster, track, track.id === scene.current);
    } else if (scene.screen === 'loop-status') {
      text(raster, 'TRK', 3, 36, 23, 'left', 1, trackPrefix);
      largeNumber(raster, String(scene.current), 27, 28);
      text(raster, ':', 42, 28, 13, 'left', 1, trackNumber);
      const width = stringWidth(scene.trackState, trackAction);
      text(raster, scene.trackState, 59, 28, 68, 'left', 1, width > 68
        ? { ...trackAction, horizontal: trackAction.horizontal * 68 / width } : trackAction);
    } else if (scene.screen === 'loop-level') {
      scene.meters.forEach(({ segments, stereo }, index) => {
        const x = index * 25 + 4;
        const drawBar = (left: number, width: number, height: number): void => {
          if (height > 0) raster.fillRect(left, 48 - height, width, height);
          raster.fillRect(left, 46 - height, width, 1);
        };
        if (stereo?.every(Number.isFinite)) {
          stereo.forEach((level, channel) => drawBar(x + channel * 10, 9, Math.round(24 * Math.max(0, Math.min(1, level)))));
        } else if (segments !== null) drawBar(x, 19, segments * 3);
        else text(raster, '--', x, 42, 19, 'center');
      });
    } else drawPlayFx(raster, scene);
  }
  drawPlayFooter(raster);
}

export function drawRc505Lcd(frame: Rc505LcdRaster, scene: Rc505LcdScene, resolution: Rc505LcdResolution = 1): void {
  const raster = new LcdScenePainter(frame, resolution);
  raster.clear();
  if (scene.kind === 'play') { drawPlay(raster, scene); return; }
  if (scene.kind === 'memory') { drawMemory(raster, scene); return; }
  if (scene.kind === 'tempo') { drawTempo(raster, scene.bpm); return; }
  if (scene.kind === 'detail' || scene.kind === 'confirm') {
    const confirm = scene.kind === 'confirm';
    drawHeader(raster, { title: confirm ? 'CONFIRM AUDIO CHANGE' : scene.label });
    const lines = lcdTextLines(confirm ? scene.prompt : scene.text, 122);
    const max = confirm ? 5 : detailLinesPerPage;
    const first = confirm ? 0 : scene.page * max;
    lines.slice(first, first + max).forEach((line, index) => text(raster, line, 3, 11 + index * 7, 122));
    if (confirm) {
      const labels = scene.exportProject ? ['CANCEL', 'EXPORT', 'CONTINUE'] : ['CANCEL', 'CONTINUE'];
      const width = Math.floor(126 / labels.length);
      labels.forEach((label, index) => {
        const x = 1 + index * width;
        if (scene.button === index) raster.inverseRect(x, 54, width, 9);
        else box(raster, x, 54, width, 9);
        text(raster, label, x + 1, 56, width - 2, 'center', scene.button === index ? 0 : 1);
      });
    } else {
      text(raster, 'EXIT / BACK', 2, 57, 62);
      const pages = lcdDetailPageCount(scene.text);
      if (pages > 1) text(raster, String(scene.page + 1) + '/' + pages, 66, 57, 60, 'right');
    }
    return;
  }

  drawHeader(raster, scene);
  switch (scene.kind) {
    case 'editor':
      drawEditor(raster, scene);
      break;
    case 'root':
      scene.rows.forEach((row, index) => {
        const x = index * 32;
        if (row.key === 'track') text(raster, 'TRK' + scene.track, x, 18, 32, 'center');
        if (!drawLcdMark(raster, row.key, x)) drawLcdCategorySymbol(raster, row.key, x + 16, 31);
        const label = scene.groupFx && index < 2 ? row.label.split(' ')[0] ?? '' : row.label;
        columnText(raster, label, x, scene.groupFx && index < 2 ? 59 : 53);
      });
      if (scene.groupFx) drawSpanningLabel(raster, 'FX', 0, 64);
      break;
    case 'mixer':
      drawRc505LcdMixerLayout(raster, scene, (frame, value, x, y, width, align, ink) =>
        text(frame, value, x, y, width, align, ink, /^\d+$/.test(value) ? mixerGain : compact));
      break;
    case 'play-track-groups':
      scene.groups.forEach((group, index) => {
        const left = 64 * index;
        text(raster, 'ON', left, 24, 17);
        text(raster, 'OFF', left, 36, 17);
        group.values.forEach((value, track) => {
          const center = left + 20 + track * 9;
          drawSwitch(raster, center, value, 1);
          text(raster, String(track + 1), center - 4, 42, 9, 'center');
          if (track === group.selected) raster.fillRect(center - 3, 49, 7, 2, 1);
        });
        text(raster, group.label, left, 53, 64, 'center');
        text(raster, 'TRACK', left, 59, 64, 'center');
      });
      break;
    case 'reset-disabled':
      text(raster, 'DISABLED', 1, 10, 124, 'right');
      box(raster, 10, 26, 108, 17);
      text(raster, 'MEMORY+SYSTEM', 13, 29, 102, 'center', 1, { horizontal: 1.5, height: 11 });
      break;
    case 'bounce':
      text(raster, scene.enabled === null ? '--' : scene.enabled ? 'ON' : 'OFF', 0, 11, 32, 'center');
      drawSwitch(raster, 16, scene.enabled, 1);
      text(raster, 'ON', 66, 24, 16);
      text(raster, 'OFF', 66, 35, 16);
      for (let i = 0; i < 5; i++) {
        const x = 83 + i * 8;
        drawSwitch(raster, x, scene.tracks[i] ?? null, 1);
        text(raster, String(i + 1), x - 4, 41, 8, 'center');
        if (scene.focus === 'bounce-track-' + (i + 1)) raster.fillRect(x - 3, 47, 6, 2);
      }
      columnText(raster, 'BOUNCE\nSW', 0, 53);
      columnText(raster, 'BOUNCE\nTRACK', 64, 53, 64);
      break;
    case 'routing':
      text(raster, 'ON', 2, 24, 17);
      text(raster, 'OFF', 2, 35, 17);
      [23, 36, 50, 63, 84, 111].forEach((x, i) => {
        drawSwitch(raster, x, null, 1);
        if (i < 4) text(raster, '12LR'[i]!, x - 4, 43, 8, 'center');
      });
      text(raster, 'MIC', 16, 51, 26, 'center');
      text(raster, 'INST1', 43, 51, 27, 'center');
      text(raster, 'INST2', 71, 51, 26, 'center');
      columnText(raster, 'RHYTHM', 96, 51);
      text(raster, 'INPUT', 0, 59, 128, 'center');
      break;
    case 'info':
      text(raster, scene.heading, 0, 12, 128, 'center');
      scene.rows.forEach((row, index) => {
        text(raster, row.label, 2, 27 + index * 9, 56);
        text(raster, row.value, 59, 27 + index * 9, 67, 'right');
      });
      break;
  }
}
