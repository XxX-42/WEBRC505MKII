import { afterEach, describe, expect, it, vi } from 'vitest';
import { effectScope, ref } from 'vue';
import { flushPromises } from '@vue/test-utils';
import type { AudioEngine } from '../../src/audio/AudioEngine';
import type { RhythmPlaybackSettings } from '../../src/audio/RhythmEngine';
import {
  changeRhythmPolicy, consumeBeforeLoop, defaultRhythmPolicy, loopState, readRhythmPolicy,
  requestRhythmVariation, rhythmEdge, useRhythmAutomation, type RhythmPolicy,
} from '../../src/composables/rc505RhythmPolicy';

let cleanup = () => {};
afterEach(() => cleanup());

function setup(patch: Partial<RhythmPolicy> = {}) {
  const id = 'policy:test';
  changeRhythmPolicy(id, false, { ...defaultRhythmPolicy, ...patch });
  const rhythm = { isRunning: false, selectedSection: 'main', measureOrdinal: 1 };
  const track = { state: 'EMPTY', position: 0.5 };
  const toggle = vi.fn(async () => { rhythm.isRunning = !rhythm.isRunning; return true; });
  const select = vi.fn(async (settings: Partial<RhythmPlaybackSettings>) => {
    if (settings.section) rhythm.selectedSection = settings.section;
    return true;
  });
  const armed = ref(false);
  const available = ref(true);
  const scope = effectScope();
  const panel = scope.run(() => useRhythmAutomation({
    engine: { tracks: [track], rhythmEngine: rhythm, getTrackPlaybackProgress: () => track.position } as unknown as AudioEngine,
    id: () => id, available: () => available.value, armed, toggle, select, pending: () => false,
  }))!;
  cleanup = () => scope.stop();
  return { panel, id, rhythm, track, toggle, select, armed, available };
}

describe('Classic rhythm performance policy', () => {
  it('separates rehearsal edits from stored Memory preferences', () => {
    const { id } = setup({ ending: true });
    changeRhythmPolicy(id, true, { ending: false });
    expect(readRhythmPolicy(id, true).ending).toBe(false);
    expect(readRhythmPolicy(id).ending).toBe(true);
    expect(readRhythmPolicy('unrelated:test').ending).toBe(false);
  });

  it('starts on record, plays one intro, then the main pattern and ending before stop', async () => {
    const { panel, track, rhythm, toggle, select } = setup({ introRec: true, ending: true });
    panel.press();
    expect(toggle).not.toHaveBeenCalled();
    track.state = 'RECORDING';
    panel.tick();
    await flushPromises();
    expect(select).toHaveBeenCalledWith({ section: 'intro' });
    expect(rhythm.isRunning).toBe(true);
    rhythm.measureOrdinal++;
    panel.tick();
    await flushPromises();
    expect(rhythm.selectedSection).toBe('main');
    track.state = 'STOPPED';
    panel.tick();
    await flushPromises();
    expect(rhythm.selectedSection).toBe('ending');
    expect(rhythm.isRunning).toBe(true);
    rhythm.measureOrdinal++;
    panel.tick();
    await flushPromises();
    expect(rhythm.isRunning).toBe(false);
    expect(rhythm.selectedSection).toBe('main');
  });

  it('starts REC END on playback, suppresses an unarmed start, and handles STOP TRIG independently', () => {
    const recording = loopState(['RECORDING']);
    const playing = loopState(['PLAYING']);
    const idle = loopState(['STOPPED']);
    const recEnd = { ...defaultRhythmPolicy, start: 1, stop: 2 };
    expect(rhythmEdge(idle, recording, recEnd, true, false)).toBeNull();
    expect(rhythmEdge(recording, playing, recEnd, false, false)).toBeNull();
    expect(rhythmEdge(recording, playing, recEnd, true, false)).toBe('play');
    expect(rhythmEdge(recording, playing, recEnd, false, true)).toBe('stop');
    expect(rhythmEdge(playing, idle, { ...recEnd, stop: 0 }, false, true)).toBeNull();
  });

  it('consumes just the first BEFORE LOOP press, restoring the original section if the start fails', async () => {
    const { panel, toggle, rhythm, select } = setup({ start: 2, introPlay: true });
    toggle.mockResolvedValueOnce(false);
    panel.press();
    expect(consumeBeforeLoop()).toBe(true);
    await flushPromises();
    expect(select.mock.calls.map(([v]) => v.section)).toEqual(['intro', 'main']);
    expect(rhythm.isRunning).toBe(false);
    expect(consumeBeforeLoop()).toBe(false);
  });

  it('fills until the next measure and changes variation with the section in one write', async () => {
    const { panel, rhythm, select } = setup({ fill: true });
    rhythm.isRunning = true;
    expect(requestRhythmVariation('B')).toBe(true);
    await flushPromises();
    expect(select).toHaveBeenCalledWith({ section: 'fill' });
    rhythm.measureOrdinal++;
    panel.tick();
    await flushPromises();
    expect(select).toHaveBeenLastCalledWith({ section: 'main', variation: 'B' });
  });

  it('waits for the playing loop to wrap and cancels stale requests at disconnect', async () => {
    const { panel, track, rhythm, select, available } = setup({ change: 1 });
    rhythm.isRunning = true;
    track.state = 'PLAYING';
    requestRhythmVariation('C');
    rhythm.measureOrdinal++;
    panel.tick();
    expect(select).not.toHaveBeenCalled();
    track.position = 0.01;
    panel.tick();
    await flushPromises();
    expect(select).toHaveBeenCalledWith({ variation: 'C' });
    requestRhythmVariation('D');
    available.value = false;
    available.value = true;
    track.position = 0;
    panel.tick();
    expect(select).toHaveBeenCalledTimes(1);
  });
});
