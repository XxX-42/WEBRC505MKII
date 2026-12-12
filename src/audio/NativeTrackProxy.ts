import { Track, TrackState } from '../core/types';
import type { NativeLooperState, NativePitchStatus } from './NativeBridgeClient';
import type { HqWavExportRequestOptions, HqWavExportResult } from './export/hqWavExport';
import type { NativeAudioEngine } from './NativeAudioEngine';

const stateMap: Record<NativeLooperState, TrackState> = {
  Empty: TrackState.EMPTY,
  Recording: TrackState.RECORDING,
  Stopped: TrackState.STOPPED,
  Playing: TrackState.PLAYING,
  Overdubbing: TrackState.OVERDUBBING,
};

export class NativeTrackProxy {
  private readonly engine: NativeAudioEngine;
  public readonly trackId: number;
  public readonly track: Track;
  public state: TrackState = TrackState.EMPTY;
  /** Absolute host frame. Zero indicates that there is no scheduled transition. */
  public pendingFrame = 0;
  public pendingStopMode: 'FADE' | 'LOOP' | null = null;
  public get autoRecArmed(): boolean {
    const autoRec = this.engine.getNativeAutoRecStatus()?.tracks.find((item) => item.trackId === this.trackId);
    return autoRec?.armed === true && autoRec.armRequestedRevision > 0
      && autoRec.armAppliedRevision === autoRec.armRequestedRevision
      && autoRec.cancelAppliedRevision < autoRec.armRequestedRevision
      && autoRec.triggerAppliedRevision < autoRec.armRequestedRevision
      && this.engine.isNativeAutoRecTrackArmed(this.trackId);
  }
  public get isReverse(): boolean {
    return this.engine.getReverse(this.trackId) === true;
  }
  public readonly fxChain = {
    setFilterEnabled: (_enabled: boolean) => { return; },
    setFilterParam: (_paramName: string, _value: number) => { return; },
    setFilterValue: (_value: number) => { return; },
  };

  constructor(engine: NativeAudioEngine, trackId: number) {
    this.engine = engine;
    this.trackId = trackId;
    this.track = new Track(trackId);
  }

  public get isAvailable(): boolean {
    return this.engine.isNativeTrackAvailable(this.trackId);
  }

  public get disabledReason(): string {
    if (!this.isAvailable) {
      return 'NATIVE HOST DOES NOT EXPOSE THIS LOOP TRACK';
    }
    const reportedArm = this.engine.getNativeAutoRecStatus()?.tracks.find((item) => item.trackId === this.trackId);
    if ((reportedArm?.armed && !this.engine.isNativeAutoRecTrackArmed(this.trackId))
      || this.engine.isNativeAutoRecTrackResolving(this.trackId)
      || this.engine.hasUnresolvedNativeAutoRecOperation(this.trackId)) {
      return 'NATIVE AUTO REC IS ARMED, BUT THIS CLIENT CANNOT CONFIRM ITS ARM INTENT. REC cancels the exact host generation; wait for status before recording.';
    }
    if (!this.engine.isNativeReady()) return 'START native_bridge_host';
    if (this.state === TrackState.EMPTY && this.engine.getNativeAutoRecSettings()?.enabled) {
      return this.engine.nativeAutoRecArmDisabledReason(this.trackId);
    }
    return '';
  }

  public get transportEnabled(): boolean {
    return this.isAvailable && this.engine.isNativeReady()
      && !(this.state === TrackState.EMPTY && this.engine.getNativeAutoRecSettings()?.enabled
        && this.engine.nativeAutoRecArmDisabledReason(this.trackId));
  }

  public get canExportHqWav(): boolean {
    return this.isAvailable && this.engine.canExportHqWav(this.trackId);
  }

  public exportHqWav(
    options: HqWavExportRequestOptions,
    onProgress?: (fraction: number) => void,
  ): Promise<HqWavExportResult> {
    if (!this.canExportHqWav) {
      return Promise.reject(new Error('This Native track has no completed loop available to export'));
    }
    return this.engine.exportHqWav(options, onProgress, this.trackId);
  }

  public get liveMonoPitchEnabled(): boolean {
    return this.getPitchStatus('liveMonoKeepPitch')?.enabled ?? false;
  }

  public get liveMonoPitchActive(): boolean {
    return this.getPitchStatus('liveMonoKeepPitch')?.active ?? false;
  }

  public get liveMonoPitchLatencySamples(): number | null {
    return this.getPitchStatus('liveMonoKeepPitch')?.latencySamples ?? null;
  }

  public get liveMonoPitchLatencySeconds(): number | null {
    const latency = this.liveMonoPitchLatencySamples;
    return latency === null ? null : latency / this.engine.getNativeSampleRate();
  }

  public get liveMonoPitchFallbackReason(): string | null {
    return this.pitchFallbackReason('liveMonoKeepPitch');
  }

  public get livePolyPitchEnabled(): boolean {
    return this.getPitchStatus('livePolyPhaseVocoder')?.enabled ?? false;
  }

  public get livePolyPitchActive(): boolean {
    return this.getPitchStatus('livePolyPhaseVocoder')?.active ?? false;
  }

  public get livePolyPitchLatencySamples(): number | null {
    return this.getPitchStatus('livePolyPhaseVocoder')?.latencySamples ?? null;
  }

  public get livePolyPitchLatencySeconds(): number | null {
    const latency = this.livePolyPitchLatencySamples;
    return latency === null ? null : latency / this.engine.getNativeSampleRate();
  }

  public get livePolyPitchFallbackReason(): string | null {
    return this.pitchFallbackReason('livePolyPhaseVocoder');
  }

  /** Selects this Native loop for the shared, single-processor LIVE_MONO route. */
  public async setLiveMonoPitchEnabled(
    enabled: boolean,
    options: { semitones?: number; minimumFrequencyHz?: number; maximumFrequencyHz?: number } = {},
  ): Promise<void> {
    if (options.semitones !== undefined && (!Number.isFinite(options.semitones) || options.semitones < -12 || options.semitones > 12)) {
      throw new RangeError('LIVE_MONO semitones must be between -12 and +12');
    }
    if ((options.minimumFrequencyHz !== undefined && options.minimumFrequencyHz !== 70) ||
        (options.maximumFrequencyHz !== undefined && options.maximumFrequencyHz !== 1200)) {
      throw new RangeError('Native LIVE_MONO uses a fixed 70-1200 Hz detector range');
    }
    const current = this.engine.getNativePitchStatus();
    if (!enabled && (current?.trackId !== this.trackId || current.mode !== 'liveMonoKeepPitch')) return;
    const previous = current?.trackId === this.trackId && current.mode === 'liveMonoKeepPitch' ? current : null;
    await this.engine.setPitch({
      enabled,
      mode: 'liveMonoKeepPitch',
      trackId: this.trackId,
      semitones: options.semitones ?? previous?.semitones ?? 0,
      reversePlayback: this.isReverse,
    });
  }

  /** Selects this Native loop for the shared, single-processor LIVE_POLY route. */
  public async setLivePolyPitchEnabled(
    enabled: boolean,
    options: { semitones?: number; playbackRate?: number; tonalityLimitHz?: number } = {},
  ): Promise<void> {
    if (options.semitones !== undefined && (!Number.isFinite(options.semitones) || options.semitones < -12 || options.semitones > 12)) {
      throw new RangeError('Native LIVE_POLY semitones must be between -12 and +12');
    }
    if (options.playbackRate !== undefined && options.playbackRate !== 1) {
      throw new RangeError('Native LIVE_POLY does not expose playback-rate adjustment');
    }
    if (options.tonalityLimitHz !== undefined) {
      throw new RangeError('Native LIVE_POLY does not expose a tonality-limit setting');
    }
    const current = this.engine.getNativePitchStatus();
    if (!enabled && (current?.trackId !== this.trackId || current.mode !== 'livePolyPhaseVocoder')) return;
    const previous = current?.trackId === this.trackId && current.mode === 'livePolyPhaseVocoder' ? current : null;
    await this.engine.setPitch({
      enabled,
      mode: 'livePolyPhaseVocoder',
      trackId: this.trackId,
      semitones: options.semitones ?? previous?.semitones ?? 0,
      reversePlayback: this.isReverse,
    });
  }

  public triggerRecord() {
    if (!this.transportEnabled) return;

    if (this.pendingStopMode || this.state === TrackState.REC_FINISHING) return;
    if (this.state === TrackState.REC_STANDBY) return this.engine.stopTrack(this.trackId);
    if (this.state === TrackState.EMPTY) {
      if (this.autoRecArmed) return this.engine.stopTrack(this.trackId);
      return this.engine.recordTrack(this.trackId);
    } else if (this.state === TrackState.RECORDING) {
      if (this.engine.getRecordPlaySettings().recActionAvailable) return this.engine.finishRecordingTrack(this.trackId);
      else return this.engine.stopTrack(this.trackId);
    } else if (this.state === TrackState.STOPPED) {
      return this.engine.playTrack(this.trackId);
    } else if (this.state === TrackState.PLAYING || this.state === TrackState.OVERDUBBING) {
      // Use the callback-applied Native readback. The requested UI setting may
      // still be pending, rejected, or unsupported by an older host.
      if (this.state === TrackState.PLAYING && this.engine.getOneShot(this.trackId) === true) {
        return this.engine.playTrack(this.trackId);
      }
      // REVERSE forbids switching to overdub. Unlike the explicitly retriggerable
      // 1SHOT mode, a reverse-only REC/PLAY press has no defined retrigger action.
      if (this.state === TrackState.PLAYING && this.isReverse) return;
      return this.engine.toggleOverdub(this.trackId);
    }
  }

  public triggerStop() {
    if (!this.transportEnabled) return;
    return this.engine.stopTrack(this.trackId);
  }

  public clear() {
    if (!this.transportEnabled) return;
    return this.engine.clearTrack(this.trackId);
  }

  public play() {
    if (!this.transportEnabled) return;
    void this.engine.playTrack(this.trackId);
  }

  public toggleReverse() {
    if (!this.transportEnabled || (this.state !== TrackState.EMPTY && this.state !== TrackState.STOPPED)) return;
    return this.engine.setReverse(this.trackId, !this.isReverse);
  }

  public updateSettings() {
    if (!this.transportEnabled || !this.engine.getMixerState().available) return;
    return this.engine.setMixerLevel(this.trackId as 1 | 2 | 3 | 4 | 5, this.track.playLevel);
  }

  public syncNativeState(state: NativeLooperState, progress: number, frame = 0, stopMode = 0, finishing = false) {
    this.pendingFrame = Number.isSafeInteger(frame) && frame > 0 ? frame : 0;
    this.pendingStopMode = stopMode === 1 ? 'FADE' : stopMode === 2 ? 'LOOP' : null;
    const autoRec = this.engine.getNativeAutoRecStatus()?.tracks.find((item) => item.trackId === this.trackId);
    const armedRevision = autoRec?.armRequestedRevision ?? 0;
    const unresolved = this.engine.hasUnresolvedNativeAutoRecOperation(this.trackId);
    const hostArmApplied = autoRec?.armed === true && armedRevision > 0
      && autoRec.armAppliedRevision === armedRevision && autoRec.cancelAppliedRevision < armedRevision
      && autoRec.triggerAppliedRevision < armedRevision;
    const hostArmTransitionPending = autoRec && armedRevision > 0
      && !autoRec.armed && (autoRec.armAppliedRevision !== armedRevision
        || autoRec.cancelAppliedRevision < armedRevision && autoRec.triggerAppliedRevision < armedRevision);
    const armed = unresolved || state === 'Empty' && (hostArmApplied || hostArmTransitionPending);
    // A scheduled initial take is separate from an AUTO REC arm.
    if (armed || (state === 'Empty' && this.pendingFrame)) this.state = TrackState.REC_STANDBY;
    else if (state === 'Recording' && finishing && this.pendingFrame) this.state = TrackState.REC_FINISHING;
    else this.state = stateMap[state];
    this.engine.updateTrackTelemetry(this.trackId, this.state, progress);
  }

  public resetTelemetry() {
    this.pendingFrame = 0;
    this.pendingStopMode = null;
    this.state = TrackState.EMPTY;
    this.engine.updateTrackTelemetry(this.trackId, this.state, 0);
  }

  private getPitchStatus(mode: NativePitchStatus['mode']): NativePitchStatus | null {
    const status = this.engine.getNativePitchStatus();
    return status?.trackId === this.trackId && status.mode === mode ? status : null;
  }

  private pitchFallbackReason(mode: NativePitchStatus['mode']): string | null {
    const reason = this.getPitchStatus(mode)?.fallbackReason;
    return reason && reason !== 'none' && reason !== 'notRequested' ? reason : null;
  }
}
