import { effectScope, ref } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendPedal, useDeskPedal } from '../../src/composables/deskPedal';
import { applyDeskPreferences, readPanel, readPedal, setOutput, setPanel, setPedal, setPreference } from '../../src/composables/useRc505Preferences';
import { memorySections } from '../../src/composables/rc505MemoryWiring';
import { buildDeskGraph } from '../../src/audio/DeskRouting';

afterEach(() => {
  memorySections.browser.prepare(undefined)();
  memorySections.native.prepare(undefined)();
  localStorage.clear();
});

describe('desktop system / Memory selections', () => {
  it('keeps output safety filters and selects RHYTHM independently of MAIN', () => {
    const graph = buildDeskGraph({
      'desk-main-l': { deviceId: 'interface', channel: 5, channelCount: 2, tracks: [1, 3], thru: false, rhythm: true },
    }, [{ type: 'ts', a: 'desk-main-l', b: 'main-l' }], 'physical');
    setPreference('MAIN', 'SYSTEM');
    setPreference('RHYTHM', 'MEMORY');
    setOutput('browser', 'MAIN', { tracks: [1, 2, 5], thru: true });
    setOutput('browser', 'MAIN', { rhythm: false });
    expect(applyDeskPreferences('browser', graph).audioRoutes[0]).toMatchObject({
      deviceId: 'interface', channel: 5, tracks: [1], thru: false, rhythm: false,
    });
    memorySections.browser.prepare(undefined)();
    expect(applyDeskPreferences('browser', graph).audioRoutes[0]).toMatchObject({ tracks: [1], thru: false, rhythm: true });
    expect(graph.audioRoutes[0]?.tracks).toEqual([1, 3]);
  });

  it('preserves panel layers and pedal bindings across changes of scope', () => {
    setPreference('MODE PLAY', 'SYSTEM');
    setPreference('MODE UNDO', 'MEMORY');
    setPreference('CTL2', 'MEMORY');
    setPanel('native', 'PLAY-FX-3', 'TRK EDIT');
    setPanel('native', 'UNDO-FX-3', 'MARK SET');
    setPedal('native', 'CTL2', 'all.stop');
    const snapshot = memorySections.native.capture();
    memorySections.native.prepare(undefined)();
    expect(readPanel('native', 'PLAY-FX-3')).toBe('TRK EDIT');
    expect(readPanel('native', 'UNDO-FX-3')).toBe('DEFAULT');
    expect(readPedal('native', 'CTL2')).toBe('OFF');
    memorySections.native.prepare(snapshot)();
    expect(readPanel('native', 'UNDO-FX-3')).toBe('MARK SET');
    expect(readPedal('native', 'CTL2')).toBe('all.stop');
    expect(() => setPedal('native', 'CTL2', 'master.level')).toThrow(/Invalid pedal/);
    expect(() => setPanel('native', 'PLAY-TRACK-7', 'OFF')).toThrow(/Invalid panel/);
  });

  it('executes a wired footswitch once per press, follows expression and releases on unplug', () => {
    const scope = effectScope();
    const connected = ref(false);
    const action = vi.fn(async () => {});
    setPreference('CTL1', 'MEMORY');
    setPreference('EXP1', 'MEMORY');
    setPedal('browser', 'CTL1', 'track.2.rec');
    setPedal('browser', 'EXP1', 'track.1.level');
    scope.run(() => useDeskPedal(() => 'browser', () => connected.value, action));
    sendPedal('CTL1', 127);
    expect(action).not.toHaveBeenCalled();
    connected.value = true;
    sendPedal('CTL1', 127);
    sendPedal('CTL1', 127);
    expect(action).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ target: 'track.2.rec' }), 127, true);
    sendPedal('EXP1', 77);
    expect(action).toHaveBeenLastCalledWith(expect.objectContaining({ target: 'track.1.level' }), 77, true);
    connected.value = false;
    connected.value = true;
    sendPedal('CTL1', 127);
    scope.stop();
    sendPedal('EXP1', 26);
    expect(action).toHaveBeenCalledTimes(3);
  });
});
