import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  activeAssignments, adoptPanelMemory, assignmentSources, editAssignment, editMapping, panelMapping,
  panelMemory, panelScope, panelSource, pressAssignments, readPanelMemory, resetPanelPreview, setPanelScope,
} from '../../src/composables/useRc505PanelBindings';

describe('RC-505 PANEL PLAY / UNDO and ASSIGN', () => {
  beforeEach(() => {
    resetPanelPreview();
    adoptPanelMemory('native', readPanelMemory());
    adoptPanelMemory('browser', readPanelMemory());
    setPanelScope('native', 'play', 'SYSTEM');
  });
  it('separates PLAY and UNDO sources and dispatches only the configured physical button', () => {
    expect(panelMapping('browser', 'play', panelSource('track', 4))).toEqual({ action: 'TRACK EDIT', track: 4 });
    expect(panelMapping('native', 'undo', panelSource('fx', 2))).toEqual({ action: 'MARK CLEAR', track: 2 });
    expect(assignmentSources[11]).toBe('TRK2 TR (UND)');
    editAssignment('native', 15, { enabled: true, source: 11 });
    expect(activeAssignments('native', 'undo', 1)).toHaveLength(1);
    expect(activeAssignments('native', 'play', 1)).toEqual([]);
    expect(activeAssignments('native', 'undo', 6)).toEqual([]);
    expect(activeAssignments('browser', 'undo', 1)).toEqual([]);
  });
  it('retains separate per-memory mappings when SYSTEM is selected and isolates preview edits', () => {
    setPanelScope('native', 'play', 'MEMORY');
    editMapping('native', 'play', 0, { action: 'TRACK FX', track: 5 });
    expect(panelMapping('browser', 'play', 0).track).toBe(1);
    setPanelScope('native', 'play', 'SYSTEM');
    expect(panelMapping('native', 'play', 0).track).toBe(1);
    setPanelScope('preview', 'play', 'MEMORY');
    expect(panelScope('native', 'play')).toBe('SYSTEM');
    editMapping('preview', 'play', 0, { action: 'OFF' });
    resetPanelPreview();
    expect(panelMapping('preview', 'play', 0).action).toBe('TRACK EDIT');
    setPanelScope('native', 'play', 'MEMORY');
    expect(panelMapping('native', 'play', 0)).toEqual({ action: 'TRACK FX', track: 5 });
  });
  it('MOMENT releases once and a stale release cannot change another Memory', () => {
    const send = vi.fn();
    editAssignment('native', 0, { enabled: true, min: 2, max: 4 });
    const press = () => pressAssignments('native', activeAssignments('native', 'play', 0), send);
    const end = press();
    end(); end();
    const stale = press();
    adoptPanelMemory('native', readPanelMemory());
    stale();
    expect(send.mock.calls).toEqual([['CUR.TRK NUM', 4], ['CUR.TRK NUM', 2], ['CUR.TRK NUM', 4]]);
  });
  it('TOGGLE alternates bounds only on presses and permits independent assignments', () => {
    const send = vi.fn();
    editAssignment('native', 0, { enabled: true, mode: 'TOGGLE', target: 'PANEL MODE', min: 0, max: 1 });
    editAssignment('native', 1, { enabled: true, mode: 'TOGGLE', min: 5, max: 1 });
    for (let i = 0; i < 2; i++) pressAssignments('native', activeAssignments('native', 'play', 0), send)();
    expect(send.mock.calls).toEqual([['PANEL MODE', 1], ['CUR.TRK NUM', 1], ['PANEL MODE', 0], ['CUR.TRK NUM', 5]]);
  });
  it('accepts per-track levels through 200, rejecting out-of-range assignments', () => {
    editAssignment('browser', 0, { enabled: true, target: 'TRK5 LEVEL', min: 0, max: 200 });
    editAssignment('browser', 0, { max: 201 });
    const send = vi.fn();
    pressAssignments('browser', activeAssignments('browser', 'play', 0), send)();
    expect(send.mock.calls).toEqual([['TRK5 LEVEL', 200], ['TRK5 LEVEL', 0]]);
  });
  it('validates both mapping and assignment bounds, including older Memories without sidecars', () => {
    const restored = readPanelMemory(panelMemory('browser'));
    restored.play[0]!.track = 6;
    expect(() => readPanelMemory(restored)).toThrow(/Invalid/);
    expect(panelMemory('browser').play[0]!.track).toBe(1);
    const old = readPanelMemory(undefined);
    expect(old.assignments.every(item => !item.enabled)).toBe(true);
    old.assignments[15]!.max = 6;
    expect(() => readPanelMemory(old)).toThrow(/Invalid/);
  });
});
