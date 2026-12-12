import { Rc505LcdRaster, type LcdPixel, type LcdPoint } from './Rc505LcdRaster';
import { getLcdManualFont } from './lcdManualFont';
import type { Rc505LcdResolution } from './Rc505LcdResolution';
import { lcdGlyphs, paintLcdGlyph, type LcdGlyph } from './Rc505LcdGlyphs';
import { drawLcdMark, lcdSymbol } from './Rc505LcdMarks';
import { drawLcdCategorySymbol } from './Rc505LcdSymbols';
import { drawRc505LcdMixerLayout } from './Rc505LcdMixerLayout';
import { fullRc505FieldValue, rc505LcdFieldText, type Rc505LcdTextField } from './Rc505LcdFieldText';
import type { Rc505PlayScreenId } from './rc505DisplayTypes';

type Track = { id: number; state: 'active' | 'stopped' | 'empty' | 'unknown'; progress: number | null; progressUnavailable: boolean };
type Field = { key?: string; unknown?: boolean; label: string; value: string; dial: number | null; kind?: 'boolean' | 'enum' | 'number' | 'action'; checked: boolean; disabled: boolean; details: boolean };
type Row = { key: string; label: string; value: string; selected?: boolean; gain?: number; meter?: number; stereo?: readonly [number, number]; heldPeak?: number; muted?: boolean };
type StatusIndicators = { lock: boolean; phantom: readonly boolean[] };
type Header = { title: string; arrows?: { previous: boolean; next: boolean }; counter?: string; status?: string };
type Columns = Header & (
  | { kind: 'editor'; fields: readonly Field[]; selected: number; layout?: 'fx' }
  | { kind: 'root'; rows: readonly Row[]; groupFx: boolean; track: number }
  | { kind: 'mixer'; rows: readonly Row[]; suffix: string }
  | { kind: 'reset'; executable: boolean; scope: string }
  | { kind: 'reset-setup'; executable: boolean }
  | { kind: 'bounce'; enabled: boolean | null; tracks: readonly boolean[]; focus: string }
  | { kind: 'routing'; selected: number; inputs: readonly { label: string; enabled: boolean | null }[] }
  | { kind: 'play-track-groups'; groups: readonly { label: string; selected: number; values: readonly (boolean | null)[] }[] }
  | { kind: 'info'; heading: string; rows: readonly Row[] }
);
export type Rc505LcdScene = Columns
  | { kind: 'memory'; operation: 'choose' | 'write' | 'clear'; number: string; name: string; busy: boolean; status?: string }
  | { kind: 'detail'; label: string; text: string; page: number }
  | { kind: 'confirm'; prompt: string; button: number; exportProject: boolean }
  | { kind: 'tempo'; indicators?: StatusIndicators; bpm: string }
  | { kind: 'play'; indicators?: StatusIndicators; screen: Rc505PlayScreenId; bpm: string; number: string; name: string; status?: string;
      current: number; trackState: string; tracks: readonly Track[]; meters: readonly { segments: number | null; heldStereo?: readonly [number, number]; stereo?: readonly [number, number] }[];
      fxLabel?: string; slots: readonly { label: string; active: boolean }[] };

type Face = 'mixerInput' | 'fxValue' | 'compact' | 'legend' | 'name' | 'inverse' | 'action' | 'track' | 'fx' | 'gain' | 'title' | 'tempo';
type TextSize = { face: Face; horizontal: number; mixedCase?: boolean; spacing?: number };
const compact: TextSize = { horizontal: 1, face: 'compact' };
const legend: TextSize = { horizontal: 1, face: 'legend' };
const memoryName: TextSize = { horizontal: 1, face: 'name', mixedCase: true };
const headerDigits: TextSize = { horizontal: 1, face: 'inverse' };
const trackPrefix: TextSize = { horizontal: 1, face: 'track' };
const trackAction: TextSize = { horizontal: 1, face: 'action', spacing: 1 };
const fxNames: TextSize = { horizontal: 1, face: 'fx' };
const mixerInput: TextSize = { horizontal: 1, face: 'mixerInput' };
const mixerGain: TextSize = { horizontal: 1, face: 'gain' };
const tempoTitle: TextSize = { horizontal: 1, face: 'title' };
const fallback = new Map<string, LcdGlyph>();

// Missing samples (including arbitrary user names) keep the same cell metrics
// at every resolution. Tiny5 BDF supplies only absent source characters.
function glyphFor(char: string, face: Face): LcdGlyph {
  if (face === 'mixerInput') return char === 'N' ? lcdGlyphs['compact-variant']['N4']! : glyphFor(char, 'compact');
  if (face === 'gain') return lcdGlyphs.gain[char] ?? glyphFor(char, 'compact');
  if (face === 'inverse' && /[2-9]/.test(char)) return lcdGlyphs.name[char]!;
  if (face === 'fxValue') return char === '5' ? lcdGlyphs['compact-variant']['54']! : glyphFor(char, 'compact');
  const native = lcdGlyphs[face][char] ?? (face === 'name' ? lcdGlyphs.title[char] : undefined);
  if (native) return native;
  const key = face + char;
  const previous = fallback.get(key);
  if (previous) return previous;
  const font = getLcdManualFont(128);
  const raw = font.glyph(char);
  const [w, , advance, rows]: LcdGlyph = lcdGlyphs.compact[char] ??
    [raw.widthPhysical, 0, raw.advance, raw.rows.map(row => parseInt(row, 2))];
  const fixed = face === 'name' || face === 'title' || face === 'inverse';
  const width = fixed ? Math.min(w * 2, 7) : face === 'action' ? 13 : face === 'fx' ? Math.ceil(w * 1.6) : w;
  const height = fixed ? 11 : face === 'action' ? 19 : face === 'fx' ? 7 : 5;
  const offset = lcdGlyphs.compact[char] ? 0 : raw.offsetY;
  const scaled = Array.from({ length: height }, (_, y) => {
    const mask = rows[Math.floor((y + .5) * font.capHeight / height) - offset] ?? 0;
    let bits = 0;
    for (let i = 0; i < width; i++) bits = (bits << 1) | ((mask >> (w - 1 - Math.floor((i + .5) * w / width))) & 1);
    return bits;
  });
  const result: LcdGlyph = [width, fixed ? Math.floor((8 - width) / 2) : 0,
    fixed ? 8 : width === w ? advance : width + 1, scaled];
  if (fallback.size < 512) fallback.set(key, result);
  return result;
}

const fullWidth = 128;
const detailLinesPerPage = 6;
// Sweep clockwise from the bottom of the track, inside the open track mask.
const trackSweepRows = Array.from({ length: 22 }, (_, j) =>
  Array.from({ length: 22 }, (_, i) => {
    if (Math.min(i, 21 - i) + Math.min(j, 21 - j) < 4) return Infinity;
    const turn = Math.PI * 2;
    return ((Math.atan2(10.5 - i, j - 10.5) + turn) % turn) / turn;
  }));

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
    let cursor = 0;
    for (const char of text) {
      if (char !== ' ') {
        paintLcdGlyph(this, glyphFor(char, size.face), x + cursor * size.horizontal, y, ink, size.horizontal);
      }
      cursor += advanceFor(char, size);
    }
  }
}

function advanceFor(char: string, size: TextSize): number {
  if (char === ' ') return size.mixedCase ? 8 : 2;
  return glyphFor(char, size.face)[2] + (size.spacing ?? 0);
}

function stringWidth(text: string, size = compact): number {
  let width = 0;
  for (const char of text) width += advanceFor(char, size);
  const fixed = ['name', 'title', 'inverse'].includes(size.face);
  const trailing = fixed || text.endsWith(' ') ? 0 : 1 + (size.spacing ?? 0);
  return Math.ceil(Math.max(0, width - trailing) * size.horizontal - 1e-9);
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

function columnText(raster: LcdScenePainter, value: string, left: number, y: number, width = 32, ink: LcdPixel = 1, menuCaption = false): void {
  lcdColumnLines(value, width - 2).forEach((line, index) => {
    const natural = stringWidth(line);
    // A seven-letter label can occupy the entire 32-dot cell. Keep ink
    // on the native grid and compress only strings wider than the cell.
    const size = natural <= width ? compact : { ...compact, horizontal: width / natural };
    const top = y + index * 6;
    const bearing = (line === 'FACTORY' || line === 'FX' || (line === 'DIATE' && left === 96)) ? 1
      : top === 59 && ['TRACK', 'RESET', 'MICS'].includes(line) ? 1
      : top === 59 && ['SENS', 'INST2'].includes(line) ? -1
      : top === 53 && line === 'GAIN' ? -1
      : top < 24 && ['100', 'IMME-', 'INST', 'PLAY'].includes(line) ? 1 : 0;
    if (line === 'OFF' && (y === 17 || (y === 11 && left === 0))) {
      text(raster, 'O', left + 9, top, 4, 'left', ink);
      for (const dx of [14, 19]) lcdSymbol(raster, 'header-F', left + dx, top, ink);
    } else if (line === 'FX' && top === 53 && left % 32 !== 0) {
      lcdSymbol(raster, 'header-F', left + 11, top, ink);
      text(raster, 'X', left + 16, top, 5, 'left', ink);
    } else if (line === 'REC->') {
      text(raster, 'R', left + 6, top, 4);
      paintLcdGlyph(raster, lcdGlyphs.legend.E!, left + 11, top, ink);
      text(raster, 'C', left + 16, top, 4);
      text(raster, '->', left + 22, top, 8);
    } else if (/^P[1-9]$/.test(line)) {
      text(raster, 'P', left + 11, top, 4);
      text(raster, line[1]!, left + 17, top, 4);
    } else if (line === 'PLACE1') {
      text(raster, 'PLACE', left + 3, top, 23);
      text(raster, '1', left + 27, top, 4);
    } else {
      const useWideN = (line === 'INPUT' && menuCaption) || line === 'DYNA-' || line === 'INST' || (line === 'ON' && top === 17);
      const variant = useWideN ? mixerInput : size;
      text(raster, line, left + bearing, top, width, 'center', ink, variant);
    }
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
    text(raster, 'W', 23, 59, 5);
    text(raster, 'RITE', 29, 59, 16);
    text(raster, 'CLEAR', 64, 59, 64, 'center');
  } else {
    const label = scene.operation.toUpperCase();
    drawLcdMark(raster, scene.operation, 0, true);
    text(raster, label, 0, 26, 32, 'center');
    if (scene.busy) text(raster, 'PLEASE WAIT', 58, 11, 67, 'right');
    else {
      text(raster, label + ':', 58, 11, 44, 'right');
      text(raster, 'ENTER', 104, 11, 23);
    }
    raster.inverseRect(1, 39, 16, 13);
    text(raster, scene.number, 2, 40, 16, 'left', 0, headerDigits);
    raster.fillRect(0, 54, 18, 1);
    text(raster, scene.name, 21, 40, 105, 'left', 1, memoryName);
  }
}

function drawHeader(raster: LcdScenePainter, scene: Header): void {
  const slot = /^(INPUT|TRACK) FX:FX ([A-D?]-[A-D])$/.exec(scene.title);
  if (slot) {
    const x = slot[1] === 'INPUT' ? 24 : 27;
    text(raster, slot[1]!, 1, 1, 24, 'left', 1, mixerInput);
    for (const left of [x, x + 15]) {
      lcdSymbol(raster, 'header-F', left, 1);
      text(raster, 'X', left + 5, 1, 5);
    }
    text(raster, ':', x + 11, 1, 3);
    text(raster, slot[2]!, x + 28, 1, 18);
  } else if (/^TRACK [1-5]$/.test(scene.title)) {
    text(raster, 'TRACK', 1, 1, 24);
    text(raster, scene.title.slice(-1), 26, 1, 4);
  } else if (scene.title === 'INPUT:SETUP') {
    text(raster, 'INPUT:', 1, 1, 24);
    text(raster, 'SETUP', 26, 1, 24);
  } else text(raster, scene.title, 1, 1, scene.arrows ? 112 : scene.counter ? 89 : 126);
  if (scene.arrows?.previous) lcdSymbol(raster, 'prev', 119, 1);
  if (scene.arrows?.next) lcdSymbol(raster, 'next', 124, 1);
  if (!scene.arrows && scene.counter) text(raster, scene.counter, 91, 1, 36, 'right');
  raster.fillRect(1, 7, fullWidth - 2, 1);
}

function drawSwitch(raster: LcdScenePainter, x: number, checked: boolean | null, ink: LcdPixel, y = 25): void {
  if (checked !== null) {
    lcdSymbol(raster, checked ? 'toggle-on' : 'toggle-off', x - 3, y, ink);
    return;
  }
  // Unknown switch: keep the physical capsule, with a neutral centre dash.
  raster.fillRect(x - 3, y + 1, 6, 12, ink);
  raster.fillRect(x - 2, y, 4, 14, ink);
  raster.fillRect(x - 2, y + 7, 4, 1, ink ? 0 : 1);
}

function drawFxValue(raster: LcdScenePainter, value: string, left: number, ink: LcdPixel): void {
  const note = /^1\/(1|2|4|16|32) note$/i.exec(value);
  if (!note) {
    if (/^\d+$/.test(value)) text(raster, value, left, 11, 32, 'center', ink, { ...compact, face: 'fxValue' });
    else columnText(raster, value, left, 11, 32, ink);
    return;
  }
  const x = left + 15;
  const denominator = Number(note[1]);
  if (denominator === 2) return lcdSymbol(raster, 'half', x - 1, 11, ink);
  raster.fillRect(x - 1, 14, 3, 2, ink);
  if (denominator < 4) raster.setPixel(x, 14, ink ? 0 : 1);
  if (denominator > 1) raster.fillRect(x + 1, 11, 1, 3, ink);
  if (denominator >= 16) {
    raster.setPixel(x + 2, 12, ink);
    raster.setPixel(x + 2, 14, ink);
    if (denominator === 32) raster.setPixel(x + 2, 15, ink);
  }
}

function drawFxDial(raster: LcdScenePainter, center: number, angle: number | null, ink: LcdPixel, y = 25): void {
  if (angle === null) {
    // No angular reading. Preserve the dial outline without inventing a value.
    lcdSymbol(raster, 'dial-mid', center - 7, y, ink);
    raster.fillRect(center, y + 2, 2, 5, ink);
    raster.fillRect(center - 2, y + 7, 6, 1, ink ? 0 : 1);
    return;
  }
  const position = Math.round((angle / Math.PI * 180 + 135) / 2.7);
  const mark = [10, 40, 57, 66, 90].includes(position) ? 'dial-' + position
    : angle === 0 ? 'dial-mid' : angle === -3 * Math.PI / 4 ? 'dial-low'
    : angle === Math.PI / 2 ? 'dial-right' : angle === 3 * Math.PI / 4 ? 'dial-high' : null;
  if (mark) return lcdSymbol(raster, mark, center - 7, y, ink);
  // The FX editor uses a compact stepped disc and two square end marks.
  const rowWidths = [4, 8, 10, 12, 12, 14, 14, 14, 14, 12, 12, 10, 8, 4];
  rowWidths.forEach((width, row) => raster.fillRect(center + 1 - width / 2, y + row, width, 1, ink));
  raster.fillRect(center - 7, y + 13, 2, 2, ink);
  raster.fillRect(center + 7, y + 13, 2, 2, ink);
  const dx = Math.round(Math.sin(angle) * 5);
  const dy = Math.round(-Math.cos(angle) * 5);
  const background = ink ? 0 : 1;
  raster.line(center, y + 6, center + dx, y + 6 + dy, background);
  if (Math.abs(dx) > Math.abs(dy)) raster.line(center, y + 7, center + dx, y + 7 + dy, background);
  else raster.line(center + 1, y + 6, center + 1 + dx, y + 6 + dy, background);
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
    const caption = () => {
      if (field.key === 'fx-knob-mode') {
        text(raster, 'FX KNOB', left, 53, 32);
        text(raster, 'MODE', left, 59, 32, 'center');
      } else if (field.key === 'loop-indicator-mode') {
        text(raster, 'INDI-', left + 8, 53, 17);
        text(raster, 'CATOR', left, 59, 32, 'center');
      } else if (field.key === 'auto-off') {
        text(raster, 'AUTO', left, 53, 32, 'center');
        text(raster, 'OFF', left + 9, 59, 12);
      } else {
        const shift = fx && (field.label === 'RESO-\nNANCE' || field.label === 'FX\nTYPE');
        columnText(raster, sub ?? field.label, shift ? left - 1 : left, sub ? 59 : 53);
      }
    };
    // Keep the encoder caption and column even when the host has no value.
    if (field.disabled && field.value === '--') {
      caption();
      return;
    }
    if (field.kind === 'action') {
      caption();
      return;
    }
    if (field.unknown && first === 'usb-storage') {
      // Object 472 has an empty value band above its four controls.
    } else if (fx) drawFxValue(raster, field.value, left, 1);
    else if (field.key === 'rhythm-beat' && field.value === '4/4') columnText(raster, field.value, left + 1, 11);
    else if (field.value === 'ON' && first === 'track-reverse') text(raster, 'ON', left, 11, 32, 'center', 1, mixerInput);
    else if ((field.key === 'memory-min' || field.key === 'memory-max') && /^\d{2}$/.test(field.value)) {
      // Each digit occupies a right-aligned fixed cell, including the narrow 1.
      text(raster, field.value[0]!, left + 11, 11, 4, 'right');
      text(raster, field.value[1]!, left + 16, 11, 4, 'right');
    } else {
      // OVERDUB and MEASURE wrap in the LCD font even without an explicit newline.
      const lower = (first === 'rec-action' || first === 'track-start-mode') && lcdColumnLines(field.value).length === 1;
      columnText(raster, field.value, left, lower ? 17 : first === 'phantom-1' ? 12 : 11);
    }
    if (field.kind === 'boolean') drawSwitch(raster, left + 16, field.unknown || field.value === '--' ? null : field.checked, 1, field.key === 'record-quantize' ? 26 : 25);
    else if (field.dial !== null) drawFxDial(raster, left + 15, (-135 + 270 * field.dial) * Math.PI / 180, 1, field.key === 'track-dub-mode' ? 26 : 25);
    else if (field.unknown) drawFxDial(raster, left + 15, null, 1);
    else if (!field.disabled && field.value !== '--') text(raster, '--', left, 30, 32, 'center');
    caption();
  });
}

function drawSpanningLabel(raster: LcdScenePainter, label: string, x: number, width: number): void {
  if (label === 'MEMORY EXT') {
    // SETUP page 2 (454): six lit dots before MEMORY, five after EXT.
    raster.fillRect(x + 3, 55, 6, 1);
    text(raster, label, x + 10, 53, 45);
    raster.fillRect(x + 56, 55, 5, 1);
    return;
  }
  const rules: Record<string, [number, number, number, number, number]> = {
    FX: [3, 24, 28, 38, 23], PHANTOM: [3, 11, 15, 50, 11],
    'AUTO REC': [3, 10, 14, 49, 12], AUDIO: [3, 17, 21, 43, 18],
  };
  const rule = rules[label];
  if (rule) {
    const [start, before, origin, after, end] = rule;
    raster.fillRect(x + start, 55, before, 1);
    raster.fillRect(x + after, 55, end, 1);
    text(raster, label, x + origin, 53, width - origin);
    return;
  }
  const gap = Math.floor((width - stringWidth(label)) / 2) - 2;
  if (gap > 2) {
    raster.fillRect(x + 2, 55, gap - 2, 1);
    raster.fillRect(x + width - gap, 55, gap - 2, 1);
  }
  text(raster, label, x, 53, width, 'center');
}


function drawTrack(raster: LcdScenePainter, track: Track, current: boolean): void {
  const left = 3 + (track.id - 1) * 25;
  if (track.state === 'empty') return lcdSymbol(raster, 'track-empty', left + 1, 43);
  const solid = track.state === 'active' && track.progress === null && !track.progressUnavailable;
  if (solid) return lcdSymbol(raster, current ? 'track-current' : 'track-filled', left, 26);
  if (track.progress !== null && Number.isFinite(track.progress)) {
    const progress = Math.min(1, Math.max(0, track.progress));
    trackSweepRows.forEach((phases, j) => {
      const edge = Math.max(0, 4 - Math.min(j, 21 - j));
      const last = 21 - edge;
      for (let i = edge; i <= last; i++) {
        if (i === edge || i === last || j === 0 || j === 21 || phases[i]! < progress
          || (i < 11 && i + j === 21 && phases[i] === progress)) raster.setPixel(left + i, 26 + j);
      }
    });
  } else lcdSymbol(raster, 'track-open', left, 26);
  if (track.progressUnavailable || track.state === 'unknown') {
    text(raster, '--', left, 34, 22, 'center');
  } else if (current) {
    raster.fillRect(left + 9, 34, 4, 6);
    raster.fillRect(left + 8, 35, 6, 4);
    if (track.progress !== null) raster.fillRect(left + 9, 35, 4, 4, 0);
  }
}

// Large fixed-width numerals. The manual's 120.0 uses a 16-dot cell,
// a right-aligned narrow 1, and a separate five-dot decimal cell.
function largeNumber(raster: LcdScenePainter, value: string, start: number, y: number): void {
  let x = start;
  for (const digit of value) {
    const glyph = (y === 30 ? lcdGlyphs['display-tempo'][digit] : undefined) ?? lcdGlyphs.display[digit];
    if (glyph) paintLcdGlyph(raster, glyph, x, y);
    x += glyph?.[2] ?? 16;
  }
}

function drawTempo(raster: LcdScenePainter, bpm: string): void {
  drawPlayTempo(raster, bpm);
  drawPlayFooter(raster);
  raster.fillRect(7, 8, 113, 49, 0);
  raster.fillRect(10, 8, 108, 1);
  raster.fillRect(10, 55, 108, 1);
  for (const x of [8, 119]) {
    raster.fillRect(x, 10, 1, 44);
    const corner = x === 8 ? 9 : 118;
    raster.setPixel(corner, 9, 1);
    raster.setPixel(corner, 54, 1);
  }
  paintLcdGlyph(raster, lcdGlyphs.title.T!, 44, 13);
  paintLcdGlyph(raster, lcdGlyphs.title.E!, 51, 13);
  text(raster, 'MPO', 60, 13, 24, 'left', 1, tempoTitle);
  const count = bpm.split('.')[0]!.length;
  const left = 78 - count * 16;
  largeNumber(raster, bpm, left, 30);
  raster.fillRect(61, 51, 15, 2);
}

function drawPlayFooter(raster: LcdScenePainter): void {
  text(raster, 'MEMORY', 1, 56, 32, 'left', 1, legend);
  text(raster, 'MFX', 105, 53, 21, 'left', 1, legend);
  text(raster, 'REVERB', 99, 59, 29);
}

function drawPlayTempo(raster: LcdScenePainter, bpm: string): void {
  const x = 127 - stringWidth(bpm);
  lcdSymbol(raster, 'quarter', x - 9, 1);
  paintLcdGlyph(raster, lcdGlyphs.tempo['=']!, x - 5, 1);
  text(raster, bpm, x, 1, 127 - x);
}

function drawPlayMemoryCaption(raster: LcdScenePainter, number: string, name: string): void {
  if (number !== '--') {
    raster.inverseRect(1, 9, 17, 13);
    text(raster, number, 2, 10, 16, 'left', 0, headerDigits);
  } else text(raster, number, 1, 10, 17, 'center');
  text(raster, name, 22, 10, 105, 'left', 1, memoryName);
}

// Optical bearings within the 30-dot cells of Play 6/7.
const fxBearing: Record<string, number> = {
  LPF: 5, G2B: 4, PTN: 4, SL: 7, DLY: 4, BT: 8, SCT: 3, FLN: 4, GER: 3, TR: 6, NS: 7, GRN: 4,
};

function drawPlayFx(raster: LcdScenePainter, scene: Extract<Rc505LcdScene, { kind: 'play' }>): void {
  text(raster, scene.fxLabel ?? '', 1, 25, 126);
  scene.slots.forEach((slot, index) => {
    const x = index * 32;
    if (slot.active) raster.inverseRect(x + 1, 31, 30, 17);
    const lines = slot.label.split('\n');
    lines.slice(0, 2).forEach((line, row) => {
      const style = line === 'SL' ? { ...fxNames, spacing: 1 } : fxNames;
      const width = stringWidth(line, style);
      const bearing = fxBearing[line] ?? Math.max(0, Math.floor((30 - width) / 2));
      const room = 30 - bearing;
      text(raster, line, x + 1 + bearing, lines.length === 1 ? 36 : 32 + row * 8, room,
        'left', slot.active ? 0 : 1, width > room ? { ...style, horizontal: room / width } : style);
    });
  });
}

function drawPlay(raster: LcdScenePainter, scene: Extract<Rc505LcdScene, { kind: 'play' }>): void {
  drawPlayTempo(raster, scene.bpm);
  if (scene.screen === 'memory-number') {
    largeNumber(raster, scene.number, 50, 12);
    text(raster, scene.name, 2, 35, 126, 'center', 1, memoryName);
  } else {
    drawPlayMemoryCaption(raster, scene.number, scene.name);
    if (scene.screen === 'track-status' || scene.screen === 'loop-tracks') {
      for (const track of scene.tracks) drawTrack(raster, track, track.id === scene.current);
    } else if (scene.screen === 'loop-status') {
      text(raster, 'TRK', 3, 28, 23, 'left', 1, trackPrefix);
      largeNumber(raster, String(scene.current), 27, 28);
      lcdSymbol(raster, 'dots', 42, 28);
      const width = stringWidth(scene.trackState, trackAction);
      text(raster, scene.trackState, 59, 28, 68, 'left', 1, width > 68
        ? { ...trackAction, horizontal: trackAction.horizontal * 68 / width } : trackAction);
    } else if (scene.screen === 'loop-level') {
      scene.meters.forEach(({ segments, stereo, heldStereo }, index) => {
        const x = index * 25 + 4;
        const drawBar = (left: number, width: number, height: number, held?: number): void => {
          if (height > 0) raster.fillRect(left, 48 - height, width, height);
          const peak = held === undefined ? height + 2 : Math.max(height, Math.min(24, Math.round(held * 24)));
          if (peak > 0) raster.fillRect(left, 48 - peak, width, 1);
        };
        if (stereo?.every(Number.isFinite)) {
          stereo.forEach((level, channel) => drawBar(x + channel * 10, 9, Math.round(24 * Math.max(0, Math.min(1, level))), heldStereo?.[channel]));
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
  if (scene.kind === 'memory') { drawMemory(raster, scene); return; }
  if (scene.kind === 'tempo' || scene.kind === 'play') {
    const flags = scene.indicators;
    if (flags?.lock) lcdSymbol(raster, 'lock', 59, 0);
    if (flags?.phantom[0]) lcdSymbol(raster, 'phantom1', 67, 0);
    if (flags?.phantom[1]) lcdSymbol(raster, 'phantom2', 81, 0);
  }
  if (scene.kind === 'play') { drawPlay(raster, scene); return; }
  if (scene.kind === 'tempo') { drawTempo(raster, scene.bpm); return; }
  if (scene.kind === 'detail' || scene.kind === 'confirm') {
    const confirm = scene.kind === 'confirm';
    const title = confirm ? (scene.prompt.startsWith('RESET APP SETUP?') ? 'CONFIRM RESET' : 'CONFIRM AUDIO CHANGE') : scene.label;
    drawHeader(raster, { title });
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
        if (row.key === 'track') {
          text(raster, 'TRK', x + 7, 18, 14);
          text(raster, String(scene.track), x + 21, 18, 4, 'right');
        }
        if (row.key === 'play') raster.fillRect(x + 11, 23, 4, 1);
        if (!drawLcdMark(raster, row.key, x)) drawLcdCategorySymbol(raster, row.key, x + 16, 31);
        const label = scene.groupFx && index < 2 ? row.label.split(' ')[0] ?? '' : row.label;
        columnText(raster, label, x, lcdColumnLines(label).length === 1 ? 59 : 53, 32, 1, scene.title === 'MENU');
      });
      if (scene.groupFx) drawSpanningLabel(raster, 'FX', 0, 64);
      break;
    case 'mixer':
      drawRc505LcdMixerLayout(raster, scene, (frame, value, x, y, width, align, ink) =>
        text(frame, value, x, y, width, align, ink, /^\d+$/.test(value) ? mixerGain : scene.suffix === 'IN' ? mixerInput : compact));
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
    case 'reset':
      if (scene.executable) {
        text(raster, 'EXECUTE', 69, 10, 32);
        text(raster, ':', 102, 10, 2);
        text(raster, 'ENTER', 106, 10, 21);
      } else text(raster, 'DISABLED', 1, 10, 124, 'right');
      raster.fillRect(12, 28, 104, 13);
      [...scene.scope.slice(0, 13)].forEach((char, index) => {
        const glyph = lcdGlyphs.symbols['large-' + char];
        if (glyph) paintLcdGlyph(raster, glyph, 12 + index * 8 - (index === scene.scope.length - 1 ? 1 : 0), 29, 0);
        else text(raster, char, 12 + index * 8, 29, 8, 'center', 0, tempoTitle);
      });
      break;
    case 'reset-setup':
      if (scene.executable) text(raster, 'ENTER', 1, 10, 124, 'right');
      box(raster, 10, 26, 108, 17);
      text(raster, 'APP SETUP', 13, 29, 102, 'center', 1, tempoTitle);
      text(raster, 'KEEP LOOPS AND MEMORIES', 2, 53, 124, 'center');
      break;
    case 'bounce':
      text(raster, scene.enabled === null ? '--' : scene.enabled ? 'ON' : 'OFF', 0, 11, 32, 'center');
      drawSwitch(raster, 16, scene.enabled, 1);
      text(raster, 'ON', 67, 24, 16);
      text(raster, 'OFF', 66, 35, 16);
      for (let i = 0; i < Math.min(6, scene.tracks.length); i++) {
        const x = 83 + i * 8;
        drawSwitch(raster, x, scene.tracks[i] ?? null, 1);
        text(raster, String(i + 1), x - (i === 0 ? 3 : 4), 41, 8, 'center');
        if (scene.focus === 'bounce-track-' + (i + 1)) raster.fillRect(x - 3, 47, 6, 2);
      }
      columnText(raster, 'BOUNCE\nSW', 0, 53);
      columnText(raster, 'BOUNCE\nTRACK', 64, 53, 64);
      break;
    case 'routing':
      text(raster, 'ON', 2, 24, 17);
      text(raster, 'OFF', 2, 35, 17);
      scene.inputs.forEach(({ label, enabled }, i) => {
        const width = Math.floor(108 / scene.inputs.length);
        const left = 19 + i * width;
        const x = left + Math.floor(width / 2);
        drawSwitch(raster, x, enabled, 1);
        if (i === scene.selected) {
          raster.fillRect(x - 4, 41, 8, 2, 1);
          text(raster, label + ' ' + (enabled === null ? '--' : enabled ? 'ON' : 'OFF'), 0, 13, 128, 'center');
        }
        const caption = label.replace('MIC ', 'M').replace('INST', 'I').replace('RHYTHM', width < 32 ? 'RHY' : 'RHYTHM');
        columnText(raster, caption, left, 46, width);
      });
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
