import { describe, expect, it } from 'vitest';
import { Rc505LcdRaster } from '../../src/ui/rc505/Rc505LcdRaster';
import { drawRc505Lcd, type Rc505LcdScene } from '../../src/ui/rc505/Rc505LcdScene';

function ink(frame: Rc505LcdRaster, left: number, top: number, right: number, bottom: number): number {
  let count = 0;
  for (let y = top; y < bottom; y += 1) for (let x = left; x < right; x += 1) count += frame.pixels[y * frame.width + x]!;
  return count;
}

describe('RC-505 Manual LCD scene', () => {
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
    expect(ink(frame, 64, 10, 96, 16)).toBeGreaterThan(0);
    expect(ink(frame, 64, 25, 96, 45)).toBe(0);
    expect(ink(frame, 96, 8, 128, 64)).toBe(0);
  });

  it('uses the five-dot Tiny5 M on the documented first MENU page', () => {
    const frame = new Rc505LcdRaster();
    drawRc505Lcd(frame, { kind: 'root', title: 'MENU', arrows: { previous: false, next: true },
      rows: [{ key: 'input', label: 'INPUT', value: '' }, { key: 'output', label: 'OUTPUT', value: '' },
        { key: 'mixer', label: 'MIXER', value: '' }], groupFx: false, track: 1 });
    expect(ink(frame, 1, 1, 6, 6)).toBe(13);
    expect(ink(frame, 1, 1, 2, 6)).toBe(5);
    expect(ink(frame, 5, 1, 6, 6)).toBe(5);
    expect(ink(frame, 6, 1, 7, 6)).toBe(0);
    expect(ink(frame, 69, 53, 74, 58)).toBe(13);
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
    expect(ink(frame, 1, 54, 19, 55)).toBe(16);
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
    expect(ink(frame, 48, 22, 59, 42)).toBe(0);
  });
});
