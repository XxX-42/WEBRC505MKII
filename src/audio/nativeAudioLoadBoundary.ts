import type { NativeRhythmConfig } from './NativeBridgeClient';

export interface NativeAudioLoadBoundaryInput {
  readonly sampleRate: number | null;
  readonly bufferFrames: number | null;
  readonly activeTrackCount: number | null;
  /** Confirmed, active canonical effect IDs in Input and shared Track banks. */
  readonly sharedFxTypes: readonly string[] | null;
  /** Confirmed, active canonical effect IDs in the independent track banks. */
  readonly privateFxTypes: readonly string[] | null;
  readonly pitchMode: 'OFF' | 'LIVE_MONO' | 'LIVE_POLY' | null;
  readonly classicBenchmarkReadback?: {
    readonly playingTrackCount: number;
    readonly sharedFxUseDefaults: boolean;
    readonly sharedTrackFxOnAllTracks: boolean;
    readonly rhythm: NativeRhythmConfig | null;
  };
}

export type NativeAudioLoadBoundaryStatus =
  | 'HEAVY_FX_RISK'
  | 'MEASURED_PROFILE_MET'
  | 'MEASURED_PROFILE_MISSED'
  | 'OUTSIDE_MEASURED_PROFILE';

export interface NativeAudioLoadBoundary {
  status: NativeAudioLoadBoundaryStatus;
  callbackBudgetMs: number | null;
}

// Ordered Input A–D, then shared Track A–D. These are the canonical host IDs
// passed without parameter overrides in the recorded Classic matrix.
const CLASSIC_BENCHMARK_SHARED_FX = [
  'filter.lpf', 'manual_pan', 'dynamics', 'radio',
  'chorus', 'reverb', 'tape_echo', 'stereo_enhance',
] as const;

function isMeasuredClassicPlayback(input: NativeAudioLoadBoundaryInput): boolean {
  const comparison = input.classicBenchmarkReadback;
  const rhythm = comparison?.rhythm;
  const fx = input.sharedFxTypes;
  return input.sampleRate === 48_000 && input.pitchMode === 'OFF' && input.privateFxTypes?.length === 0
    && input.activeTrackCount === 5 && comparison?.playingTrackCount === 5
    && comparison.sharedFxUseDefaults && comparison.sharedTrackFxOnAllTracks
    && fx?.length === CLASSIC_BENCHMARK_SHARED_FX.length
    && CLASSIC_BENCHMARK_SHARED_FX.every((effect, index) => fx[index] === effect)
    && rhythm?.enabled === true && rhythm.bpm === 120 && rhythm.kitIndex === 1 && rhythm.patternIndex === 1
    && rhythm.variation === 'A' && rhythm.section === 'main' && rhythm.swingPercent === 50
    && rhythm.quantizeGrid === '1/16' && rhythm.volume === 50;
}

/** A comparison with device-free observations. It never admits live loads. */
export function nativeAudioLoadBoundary(input: NativeAudioLoadBoundaryInput): NativeAudioLoadBoundary {
  const { sampleRate, bufferFrames, activeTrackCount, sharedFxTypes, privateFxTypes, pitchMode } = input;
  const callbackBudgetMs = sampleRate !== null && Number.isFinite(sampleRate) && sampleRate > 0
    && bufferFrames !== null && Number.isInteger(bufferFrames) && bufferFrames > 0
    ? 1000 * bufferFrames / sampleRate : null;
  const status = classifyLoad();
  return { status, callbackBudgetMs };

  function classifyLoad(): NativeAudioLoadBoundaryStatus {
    if ((bufferFrames === 256 || bufferFrames === 512 || bufferFrames === 1024)
      && isMeasuredClassicPlayback(input)) {
      // The recorded 1024-frame profile had no misses in either run. The
      // otherwise identical 256- and 512-frame runs retained their misses.
      return bufferFrames === 1024 ? 'MEASURED_PROFILE_MET' : 'MEASURED_PROFILE_MISSED';
    }
    if (callbackBudgetMs === null || (sampleRate !== 44_100 && sampleRate !== 48_000)
      || (bufferFrames !== 64 && bufferFrames !== 128 && bufferFrames !== 256)
      || activeTrackCount !== 5 || sharedFxTypes === null || privateFxTypes === null || pitchMode === null) {
      return 'OUTSIDE_MEASURED_PROFILE';
    }
    const costlySlots = [...sharedFxTypes, ...privateFxTypes].filter(type => type === 'preamp' || type === 'robot').length;
    if (costlySlots >= 4) return 'HEAVY_FX_RISK';
    // The repeated five-track tests had overruns in both the eight shared-slot
    // and twenty private-slot configurations. Matching these counts describes
    // a comparable topology. The actual processing time also depends on the
    // slot types/settings, routing, pitch assignment, and the user's machine.
    const measuredClassic = privateFxTypes.length === 0 && (bufferFrames === 64 || sampleRate === 48_000);
    const measuredPrivate = sampleRate === 48_000 && bufferFrames <= 128 && privateFxTypes.length === 20;
    if (sharedFxTypes.length === 8 && (measuredClassic || measuredPrivate) && pitchMode !== 'OFF') {
      return 'MEASURED_PROFILE_MISSED';
    }
    return 'OUTSIDE_MEASURED_PROFILE';
  }
}
