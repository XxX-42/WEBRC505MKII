import { describe, expect, it } from 'vitest';
import { nativeAudioLoadBoundary, type NativeAudioLoadBoundaryInput } from '../../src/audio/nativeAudioLoadBoundary';

function measuredClassicInput(): NativeAudioLoadBoundaryInput {
  return {
    sampleRate: 48_000, bufferFrames: 1024, activeTrackCount: 5, pitchMode: 'OFF',
    sharedFxTypes: ['filter.lpf', 'manual_pan', 'dynamics', 'radio', 'chorus', 'reverb', 'tape_echo', 'stereo_enhance'],
    privateFxTypes: [],
    classicBenchmarkReadback: {
      playingTrackCount: 5, sharedFxUseDefaults: true, sharedTrackFxOnAllTracks: true,
      rhythm: { enabled: true, bpm: 120, kitIndex: 1, patternIndex: 1, variation: 'A', section: 'main',
        swingPercent: 50, quantizeGrid: '1/16', volume: 50 },
    },
  };
}

describe('Native benchmark comparison', () => {
  it('accepts only the measured 1024-frame Classical playback profile', () => {
    const input = measuredClassicInput();
    const result = nativeAudioLoadBoundary(input);
    expect(result.status).toBe('MEASURED_PROFILE_MET');
    expect(result.callbackBudgetMs).toBeCloseTo(1024 / 48);
  });

  it.each([256, 512])('preserves measured misses at %i frames', bufferFrames => {
    expect(nativeAudioLoadBoundary({ ...measuredClassicInput(), bufferFrames }).status).toBe('MEASURED_PROFILE_MISSED');
  });

  it('declines a match if any load dimension is unknown or differs', () => {
    const input = measuredClassicInput();
    const readback = input.classicBenchmarkReadback!;
    for (const changes of [
      { classicBenchmarkReadback: undefined },
      { sampleRate: 44_100 },
      { activeTrackCount: 4 },
      { privateFxTypes: ['reverb'] },
      { sharedFxTypes: [...input.sharedFxTypes!].reverse() },
      { pitchMode: 'LIVE_MONO' as const },
      { classicBenchmarkReadback: { ...readback, playingTrackCount: 4 } },
      { classicBenchmarkReadback: { ...readback, sharedFxUseDefaults: false } },
      { classicBenchmarkReadback: { ...readback, sharedTrackFxOnAllTracks: false } },
      { classicBenchmarkReadback: { ...readback, rhythm: null } },
      { classicBenchmarkReadback: { ...readback, rhythm: { ...readback.rhythm!, patternIndex: 2 } } },
    ]) {
      expect(nativeAudioLoadBoundary({ ...input, ...changes }).status).toBe('OUTSIDE_MEASURED_PROFILE');
    }
  });

  it('keeps the existing risk label for stacked heavy FX', () => {
    const result = nativeAudioLoadBoundary({
      ...measuredClassicInput(), bufferFrames: 64, pitchMode: 'LIVE_MONO',
      sharedFxTypes: Array(8).fill('preamp'),
    });
    expect(result.status).toBe('HEAVY_FX_RISK');
    expect(result.callbackBudgetMs).toBeCloseTo(64 / 48);
  });
});
