export interface NativeAudioLoadBoundaryInput {
  readonly sampleRate: number | null;
  readonly bufferFrames: number | null;
  readonly activeTrackCount: number | null;
  /** Confirmed, active canonical effect IDs in Input and shared Track banks. */
  readonly sharedFxTypes: readonly string[] | null;
  /** Confirmed, active canonical effect IDs in the independent track banks. */
  readonly privateFxTypes: readonly string[] | null;
  readonly pitchMode: 'OFF' | 'LIVE_MONO' | 'LIVE_POLY' | null;
}

export type NativeAudioLoadBoundaryStatus =
  | 'HEAVY_FX_RISK'
  | 'MEASURED_PROFILE_MISSED'
  | 'OUTSIDE_MEASURED_PROFILE';

export interface NativeAudioLoadBoundary {
  status: NativeAudioLoadBoundaryStatus;
  callbackBudgetMs: number | null;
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
