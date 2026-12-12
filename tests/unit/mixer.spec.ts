import { describe, expect, it, vi } from 'vitest';
import { assertMixerLevel, mixerChannelIndex, mixerState } from '../../src/audio/Mixer';
import { BrowserAudioEngine } from '../../src/audio/BrowserAudioEngine';
import { TrackAudio } from '../../src/audio/TrackAudio';
import { Track } from '../../src/core/types';
import { NativeAudioEngine } from '../../src/audio/NativeAudioEngine';
import { NativeBridgeClient } from '../../src/audio/NativeBridgeClient';

describe('software mixer provider', () => {
  it('fails unavailable without a complete provider and returns immutable detached snapshots', () => {
    expect(mixerState().available).toBe(false);
    expect(mixerState([100]).main).toBeNull();
    const source = [100, 80, 10, 20, 30, 40, 50];
    const state = mixerState(source); source[2] = 0;
    expect(state.tracks[0]).toBe(10);
    expect(Object.isFrozen(state)).toBe(true);
    expect(Object.isFrozen(state.tracks)).toBe(true);
    expect(() => assertMixerLevel(NaN)).toThrow();
    expect(() => assertMixerLevel(201)).toThrow();
    expect(mixerChannelIndex('MAIN')).toBe(0);
    expect(mixerChannelIndex('MASTER')).toBe(1);
    expect(mixerChannelIndex(5)).toBe(6);
    expect(mixerChannelIndex('LOOP')).toBe(7);
    expect(mixerChannelIndex('INPUT')).toBe(8);
    expect(state.loop).toBeNull();
    expect(state.input).toBeNull();
    expect(mixerState(source, 200, 0)).toMatchObject({loop: 200, input: 0});
    expect(mixerState(source, 201, -1)).toMatchObject({loop: null, input: null});
  });
  it('changes independent Browser AudioParams and track levels', () => {
    const main = { value: 1, setValueAtTime: vi.fn() };
    const master = { value: 0.8, setValueAtTime: vi.fn() };
    const loop = { value: 0.75, setValueAtTime: vi.fn() };
    const input = { value: 0.6, setValueAtTime: vi.fn() };
    const tracks = Array.from({ length: 5 }, () => ({ track: { playLevel: 100 }, updateSettings: vi.fn() }));
    // Exercise the real gain getters without opening an AudioContext.
    const provider: BrowserAudioEngine = Object.assign(Object.create(BrowserAudioEngine.prototype), {
      sharedTrackFxJoinNode: { gain: loop }, currentInputStream: { gain: input },
      mainGainNode: { gain: main }, masterGainNode: { gain: master }, context: { currentTime: 3 }, tracks,
    });
    expect(provider.getMixerState()).toMatchObject({loop: 75, input: 60});
    provider.setMixerLevel('LOOP', 0);
    expect(loop.setValueAtTime).toHaveBeenCalledWith(0, 3);
    expect(input.setValueAtTime).not.toHaveBeenCalled();
    provider.setMixerLevel('INPUT', 35);
    expect(input.setValueAtTime).toHaveBeenCalledWith(0.35, 3);
    expect(main.setValueAtTime).not.toHaveBeenCalled();
    expect(master.setValueAtTime).not.toHaveBeenCalled();
    provider.setMixerLevel('MAIN', 50);
    expect(main.setValueAtTime).toHaveBeenCalledWith(0.5, 3);
    expect(master.setValueAtTime).not.toHaveBeenCalled();
    provider.setMixerLevel('MASTER', 75);
    expect(master.setValueAtTime).toHaveBeenCalledWith(0.75, 3);
    provider.setMixerLevel(3, 25);
    expect(tracks[2]!.track.playLevel).toBe(25);
    expect(tracks[2]!.updateSettings).toHaveBeenCalledOnce();
    expect(tracks[1]!.track.playLevel).toBe(100);
  });
  it.each([false, true])('combines physical position and PLAY LEVEL only at output (WASM %s)', wasm => {
    const track = new Track(5);
    const level = { value: 1 };
    const pan = { value: 0 };
    const audio = Object.assign(Object.create(TrackAudio.prototype), {
      track, transport: {}, lastLoopSyncSw: track.loopSyncSw, faderPercent: 100,
      gainNode: { gain: wasm ? { value: 1 } : level }, panNode: { pan },
      wasmFader: wasm ? { level, pan } : null,
    });
    expect(track.playLevel).toBe(100);
    audio.setPhysicalFader(50);
    expect(level.value).toBe(0.5);
    expect(track.playLevel).toBe(100);
    track.playLevel = 150;
    audio.updateSettings();
    expect(level.value).toBe(0.75);
    expect(audio.physicalFader).toBe(50);
    audio.setPhysicalFader(0);
    expect(level.value).toBe(0);
    expect(track.playLevel).toBe(150);
    if (wasm) expect(audio.gainNode.gain.value).toBe(1);
  });
  it('isolates Native fader commands and keeps legacy hosts read-only for faders', async () => {
    const latestStatus = { mixerLevels: [100,100,100,100,100,100,150], trackFaderLevels: [100,100,100,100,50] };
    const request = vi.fn().mockResolvedValue(latestStatus);
    const bridge = Object.assign(Object.create(NativeBridgeClient.prototype), { request });
    const engine = Object.assign(Object.create(NativeAudioEngine.prototype), { bridge, latestStatus, applyStatus: vi.fn() });
    await engine.setTrackFader(5, 50);
    expect(request).toHaveBeenCalledWith('/v1/mixer/fader', {method: 'POST', body: JSON.stringify({trackId: 5, percent: 50})});
    expect(engine.getMixerState().tracks[4]).toBe(150);
    expect(engine.getTrackFader(5)).toBe(50);
    await expect(bridge.setTrackFader(6, 50)).rejects.toThrow();
    await expect(bridge.setTrackFader(1, 101)).rejects.toThrow();
    engine.latestStatus = { mixerLevels: latestStatus.mixerLevels };
    expect(engine.supportsTrackFader()).toBe(false);
    await expect(engine.setTrackFader(5, 90)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
  });
});
