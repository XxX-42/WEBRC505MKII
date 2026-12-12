import { describe, expect, it } from 'vitest';
import { OFFICIAL_FX_EFFECTS } from '../../src/audio/fx/official/parameters';
import { previewFxPlaySlot } from '../../src/ui/rc505/Rc505FxPlayDisplay';
import { lcdGlyphs } from '../../src/ui/rc505/Rc505LcdGlyphs';
import { Rc505LcdRaster } from '../../src/ui/rc505/Rc505LcdRaster';
import { drawRc505Lcd, type Rc505LcdScene } from '../../src/ui/rc505/Rc505LcdScene';

function ink(frame: Rc505LcdRaster, left: number, top: number, right: number, bottom: number): number {
  let count = 0;
  for (let y = top; y < bottom; y += 1) for (let x = left; x < right; x += 1) count += frame.pixels[y * frame.width + x]!;
  return count;
}

describe('RC-505 Manual LCD scene', () => {
  it.each([
    ['track-start-mode', 'track-dub-mode', 'OVERDUB', 2],
    ['track-start-mode', 'track-dub-mode', 'RE-\nPLACE1', 2],
    ['rec-action', 'record-quantize', 'MEASURE', 1],
  ] as const)('keeps %s / %s %s above the control after wrapping', (first, key, value, index) => {
    const frame = new Rc505LcdRaster();
    const fields = Array.from({ length: index + 1 }, (_, i) => ({
      key: i === index ? key : i === 0 ? first : 'other', label: '', value: i === index ? value : 'OFF',
      kind: key === 'record-quantize' ? 'boolean' as const : 'enum' as const,
      dial: 0, checked: false, disabled: false, details: false,
    }));
    drawRc505Lcd(frame, { kind: 'editor', title: 'EDIT', selected: 0, fields });
    const x = index * 32;
    expect(ink(frame, x, 11, x + 32, 16)).toBeGreaterThan(0);
    expect(ink(frame, x, 17, x + 32, 22)).toBeGreaterThan(0);
    expect(ink(frame, x, 22, x + 32, 26)).toBe(0);
    expect(ink(frame, x, 26, x + 32, 40)).toBeGreaterThan(0);
    expect(ink(frame, 0, 11, 32, 16)).toBe(0);
    expect(ink(frame, 0, 17, 32, 22)).toBeGreaterThan(0);
  });

  it('draws the FX note value in one row and reserves the documented unavailable column', () => {
    const frame = new Rc505LcdRaster();
    drawRc505Lcd(frame, { kind: 'editor', title: 'INPUT FX', layout: 'fx', selected: 0, fields: [
      { label: 'FX TYPE', kind: 'enum', value: 'LPF', dial: 0.1, checked: false, disabled: false, details: false },
      { label: 'RATE', kind: 'enum', value: '1/4 note', dial: 0.2, checked: false, disabled: false, details: false },
      { label: 'TYPE', kind: 'action', value: '--', dial: null, checked: false, disabled: true, details: true },
    ] });
    expect(ink(frame, 45, 11, 50, 16)).toBe(9);
    expect(ink(frame, 1, 18, 31, 22)).toBe(0);
    expect(ink(frame, 8, 38, 10, 40)).toBe(4);
    expect(ink(frame, 22, 38, 24, 40)).toBe(4);
    expect(ink(frame, 0, 40, 32, 41)).toBe(0);
    expect(ink(frame, 64, 10, 96, 25)).toBe(0);
    expect(ink(frame, 64, 53, 96, 64)).toBeGreaterThan(0);
    expect(ink(frame, 64, 25, 96, 45)).toBe(0);
    expect(ink(frame, 96, 8, 128, 64)).toBe(0);
  });

  it('leaves missing disabled values blank but preserves captions and known read-only values', () => {
    const frame = new Rc505LcdRaster();
    const item = { disabled: true, checked: false, dial: null, details: false, value: '--' };
    drawRc505Lcd(frame, { kind: 'editor', title: 'RHYTHM', selected: 0, fields: [
      { ...item, label: 'BEAT', kind: 'enum', value: '4/4' },
      { ...item, label: 'START TRIG', kind: 'enum' },
      { ...item, label: 'STOP TRIG', kind: 'action' },
      { ...item, label: 'INTRO REC', kind: 'boolean' },
    ] });
    expect(ink(frame, 0, 10, 32, 22)).toBeGreaterThan(0);
    expect(ink(frame, 32, 10, 128, 52)).toBe(0);
    for (const x of [0, 32, 64, 96]) expect(ink(frame, x, 53, x + 32, 64)).toBeGreaterThan(0);
  });

  it('uses the five-dot eng04 M on the documented first MENU page', () => {
    const frame = new Rc505LcdRaster();
    drawRc505Lcd(frame, { kind: 'root', title: 'MENU', arrows: { previous: false, next: true },
      rows: [{ key: 'input', label: 'INPUT', value: '' }, { key: 'output', label: 'OUTPUT', value: '' },
        { key: 'mixer', label: 'MIXER', value: '' }], groupFx: false, track: 1 });
    expect(ink(frame, 1, 1, 6, 6)).toBe(13);
    expect(ink(frame, 1, 1, 2, 6)).toBe(5);
    expect(ink(frame, 5, 1, 6, 6)).toBe(5);
    expect(ink(frame, 6, 1, 7, 6)).toBe(0);
    expect(ink(frame, 69, 59, 74, 64)).toBe(13);
  });

  it('draws WRITE/CLEAR as two action cells and destination screens from the selected slot', () => {
    const frame = new Rc505LcdRaster();
    const selected: Omit<Extract<Rc505LcdScene, { kind: 'memory' }>, 'operation'> = {
      kind: 'memory', number: '23', name: 'Take One', busy: false,
    };
    drawRc505Lcd(frame, { ...selected, operation: 'choose' });
    expect(ink(frame, 18, 22, 45, 41)).toBeGreaterThan(12);
    expect(ink(frame, 81, 22, 112, 41)).toBeGreaterThan(12);
    expect(ink(frame, 0, 57, 64, 64)).toBeGreaterThan(25);
    expect(ink(frame, 64, 57, 128, 64)).toBeGreaterThan(25);
    drawRc505Lcd(frame, { ...selected, operation: 'write' });
    expect(ink(frame, 81, 22, 112, 41)).toBe(0);
    expect(ink(frame, 22, 42, 100, 54)).toBeGreaterThan(25);
    const write = frame.pixels.slice();
    drawRc505Lcd(frame, { ...selected, operation: 'clear' });
    expect(frame.pixels).not.toEqual(write);
    expect(ink(frame, 0, 54, 18, 55)).toBe(18);
  });

  it('renders distinguishable FX labels inside a 30-pixel column and centers LPF on a single line', () => {
    const frame = new Rc505LcdRaster();
    const rendered = new Set<string>();
    for (const { name } of OFFICIAL_FX_EFFECTS) {
      const label = previewFxPlaySlot('A', name, false).displayType;
      drawRc505Lcd(frame, { kind: 'play', screen: 'track-fx', bpm: '120', number: '01', name: 'Memory01',
        current: 1, trackState: 'PLAY', tracks: [], meters: [], slots: [{ label, active: false }] });
      expect(ink(frame, 1, 31, 31, 48)).toBeGreaterThan(0);
      expect(ink(frame, 31, 31, 128, 48)).toBe(0);
      if (name === 'LPF') {
        expect(ink(frame, 1, 31, 31, 36)).toBe(0);
        expect(ink(frame, 1, 43, 31, 48)).toBe(0);
      }
      rendered.add(frame.pixels.slice(31 * frame.width, 48 * frame.width).join(''));
    }
    expect(rendered.size).toBe(OFFICIAL_FX_EFFECTS.length);
  });

  it('draws LOOP LEVEL from separate stereo peaks or the available aggregate', () => {
    const frame = new Rc505LcdRaster();
    drawRc505Lcd(frame, { kind: 'play', screen: 'loop-level', bpm: '120', number: '01', name: 'Take One',
      current: 1, trackState: 'PLAY', tracks: [], slots: [],
      meters: [{ segments: 8, stereo: [1, 0.25] }, { segments: 4 }, { segments: null }] });
    expect(ink(frame, 4, 26, 13, 40)).toBeGreaterThan(0);
    expect(ink(frame, 14, 26, 23, 40)).toBe(0);
    expect(ink(frame, 14, 42, 23, 48)).toBe(54);
    expect(ink(frame, 29, 39, 48, 40)).toBe(19);
    expect(ink(frame, 54, 30, 73, 41)).toBe(0);
  });

  it('keeps the complete TRK prefix to the left of the current track number', () => {
    const frame = new Rc505LcdRaster();
    drawRc505Lcd(frame, { kind: 'play', screen: 'loop-status', bpm: '120', number: '01', name: 'Take One',
      current: 5, trackState: 'PLAY', tracks: [], slots: [], meters: [] });
    expect(ink(frame, 20, 36, 26, 47)).toBeGreaterThan(8);
    expect(ink(frame, 26, 36, 27, 47)).toBe(0);
    expect(ink(frame, 27, 28, 41, 47)).toBeGreaterThan(70);
  });

  it('draws stereo Mixer peaks beside a fader without filling unavailable channels', () => {
    const frame = new Rc505LcdRaster();
    drawRc505Lcd(frame, { kind: 'mixer', title: 'MIXER', suffix: '', rows: [
      { key: '1', label: 'TRK 1', value: '100', gain: 100, stereo: [1, 0.25] },
      { key: '2', label: 'TRK 2', value: '--' },
    ] });
    expect(ink(frame, 16, 23, 21, 26)).toBe(15);
    expect(ink(frame, 22, 23, 27, 26)).toBe(0);
    expect(ink(frame, 22, 47, 27, 50)).toBe(15);
    expect(ink(frame, 33, 13, 47, 19)).toBe(0);
    expect(ink(frame, 48, 22, 59, 50)).toBe(0);
  });
});

describe('eng04 native glyph assembly', () => {
  const play = {
    kind: 'play', screen: 'memory-number', number: '01', name: 'Memory01', bpm: '120.0',
    current: 1, trackState: 'PLAY', tracks: [], slots: [], meters: [],
  } as const;
  const tracks = (['active', 'active', 'stopped', 'active', 'empty'] as const)
    .map((state, i) => ({ id: i + 1, state, progress: null, progressUnavailable: false }));
  const slots = (names: string[]) => names.map((label, i) => ({ label, active: i % 2 === 0 }));
  // FNV-1a over eng04 native ink, row major. Exclude the Play status band
  // (rows 0..6), whose P1/P2 indicators have no equivalent runtime signals.
  const samples: [number, Rc505LcdScene, number][] = [
    [216, play, 0xf1f4bfe9],
    [220, { ...play, screen: 'track-status', tracks }, 0x10d30fc8],
    [272, { ...play, screen: 'loop-tracks', tracks: tracks.map((t, i) =>
      ({ ...t, progress: [.125, .375, null, .75, null][i] ?? null })) }, 0x414ad389],
    [276, { ...play, screen: 'loop-status', current: 5 }, 0xa47fd3b3],
    [284, { ...play, screen: 'input-fx', fxLabel: 'INPUT FX-A', slots: slots(['LPF', 'G2B', 'PTN\nSL', 'DLY']) }, 0x427b0e9a],
    [224, { ...play, screen: 'track-fx', fxLabel: 'TRACK FX-A', slots: slots(['BT\nSCT', 'FLN\nGER', 'TR\nNS', 'GRN\nDLY']) }, 0xea42087a],
    [371, { kind: 'memory', number: '01', name: 'Memory01', busy: false, operation: 'write' }, 0x60cb6f25],
    [375, { kind: 'memory', number: '01', name: 'Memory01', busy: false, operation: 'clear' }, 0x17827e47],
  ];
  it.each(samples)('rebuilds object %i at all five resolutions', (_, scene, expected) => {
    for (const scale of [1, 2, 4, 8, 16] as const) {
      const frame = new Rc505LcdRaster(128 * scale, 64 * scale);
      drawRc505Lcd(frame, scene, scale);
      let hash = 2166136261;
      for (let y = scene.kind === 'play' ? 7 : 0; y < 64; y++) {
        for (let x = 0; x < 128; x++) {
          hash = Math.imul(hash ^ frame.pixels[(y * frame.width + x) * scale]!, 16777619);
        }
      }
      expect(hash >>> 0).toBe(expected);
    }
  });

  it('repaints live name, number and tempo independently without phantom badges', () => {
    const frame = new Rc505LcdRaster();
    drawRc505Lcd(frame, play);
    const original = frame.pixels.slice();
    drawRc505Lcd(frame, { ...play, number: '83', name: 'Jazz 08', bpm: '84.5' });
    for (const [from, to] of [[0, 7], [12, 31], [35, 47]] as const) {
      expect(frame.pixels.slice(from * 128, to * 128)).not.toEqual(original.slice(from * 128, to * 128));
    }
    expect(ink(frame, 59, 0, 94, 7)).toBe(0);
    expect(frame.pixels.slice(53 * 128)).toEqual(original.slice(53 * 128));
  });
});

describe('physical LCD alignment', () => {
  it('has complete compact, large-number, FX and memory editing alphabets', () => {
    for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') {
      expect(lcdGlyphs.compact[c]?.[3]).toHaveLength(5);
      expect(lcdGlyphs.fx[c]?.[3]).toHaveLength(7);
      expect((lcdGlyphs.name[c] ?? lcdGlyphs.title[c])?.[2]).toBe(8);
    }
    for (const c of '0123456789') expect(lcdGlyphs.display[c]?.[3]).toHaveLength(19);
    for (const face of Object.values(lcdGlyphs)) {
      for (const [width, , , rows] of Object.values(face)) {
        expect(rows.every(row => row >= 0 && row < 2 ** width)).toBe(true);
      }
    }
  });

  // Compare all twelve caption rows, including the blank cells, against eng04.
  const mixer = (labels: string, suffix: string): Rc505LcdScene => ({
    kind: 'mixer', title: 'MIXER', suffix,
    rows: labels.split(' ').map(label => ({ label, key: label, value: '100', gain: 100 })),
  });
  const setup = (fields: [string, string][]): Rc505LcdScene => ({
    kind: 'editor', title: 'SETUP', selected: 0, fields: fields.map(([key, label]) => ({
      key, label, value: '--', checked: false, dial: null, details: false, disabled: true,
    })),
  });
  const samples: [number, Rc505LcdScene, number][] = [
    [240, mixer('MIC1 MIC2 INST1 INST2', 'IN'), 0x10db5805],
    [244, mixer('MAIN SUB1 SUB2 LOOP', 'OUT'), 0xde33e422],
    [248, mixer('RHYTHM PHONES MASTER', 'OUT'), 0x208a2109],
    [252, mixer('TRACK1 TRACK2 TRACK3 TRACK4', ''), 0x7d446d0e],
    [450, setup([['contrast', 'CON-\nTRAST'], ['display-mode', 'DISPLAY\nMODE'],
      ['loop-indicator-mode', 'INDI-\nCATOR'], ['fx-knob-mode', 'FX KNOB\nMODE']]), 0x7e52b626],
    [454, setup([['auto-off', 'AUTO\nOFF'], ['memory-min', 'MIN'], ['memory-max', 'MAX']]), 0x34b12319],
  ];
  it.each(samples)('matches labels on object %i at each resolution', (_, scene, expected) => {
    for (const scale of [1, 2, 4, 8, 16] as const) {
      const frame = new Rc505LcdRaster(128 * scale, 64 * scale);
      drawRc505Lcd(frame, scene, scale);
      let hash = 2166136261;
      for (let y = 52; y < 64; y++) for (let x = 0; x < 128; x++) {
        hash = Math.imul(hash ^ frame.pixels[(y * frame.width + x) * scale]!, 16777619);
      }
      expect(hash >>> 0).toBe(expected);
    }
  });
  it('keeps the FX group name above its two labels and single labels on the eng04 bottom baseline', () => {
    const frame = new Rc505LcdRaster();
    drawRc505Lcd(frame, { kind: 'root', title: 'LOOP', groupFx: true, track: 1,
      rows: ['INPUT FX', 'TRACK FX', 'RHYTHM', 'NAME'].map(label => ({ key: label.toLowerCase().replace(' ', '-'), label, value: '' })) });
    expect(ink(frame, 0, 59, 64, 64)).toBeGreaterThan(0);
    expect(ink(frame, 64, 53, 128, 58)).toBe(0);
    expect(ink(frame, 64, 59, 128, 64)).toBeGreaterThan(0);
  });
});
