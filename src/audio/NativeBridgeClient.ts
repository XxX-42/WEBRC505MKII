import { unpackRc505Settings } from './rc505Settings';
import { nativeBridgeEndpoint } from './nativeBridgeEndpoint';
import { assertTrackFader } from './Mixer';
import { NATIVE_CATALOG_FX_LABELS } from './nativeFxCatalog';
import { PROJECT_ARCHIVE_LIMITS } from './projectArchive';

export type NativeBackend = 'WASAPI' | 'ASIO';
export type NativeLooperState = 'Empty' | 'Recording' | 'Stopped' | 'Playing' | 'Overdubbing';
export interface NativeAutoRecTrackStatus {
  trackId: number;
  intentId: string;
  armRequestedRevision: number;
  armAppliedRevision: number;
  triggerAppliedRevision: number;
  triggerContentRevision: number;
  cancelAppliedRevision: number;
  armed: boolean;
  stopReceipt?: { intentId: string; armRevision: number; expectedContentRevision: number; requestedRevision: number;
    appliedRevision: number; rejectedRevision: number; appliedContentRevision: number };
}
export interface NativeAutoRecStatus {
  available: boolean;
  detectorModel: 'raw-peak-dbfs-v1';
  settings: { enabled: boolean; sensitivity: number; requestedRevision: number; appliedRevision: number };
  tracks: NativeAutoRecTrackStatus[];
}
interface NativeAutoRecArmReceipt {
  operation: 'arm' | 'cancel' | 'stop';
  trackId: number;
  hostIncarnationId: string;
  intentId: string;
  expectedArmRevision: number;
  armRevision: number;
  stopIntentId?: string;
  expectedContentRevision?: number;
}
export type NativeHqEngine = 'R2' | 'R3';
export type NativeLoopTransportMode = 'off' | 'beatShift' | 'vinylFlick';
export interface NativeTrackPanEditContext { hostIncarnationId: string; expectedRevision: number }
export interface NativeTrackPanStatus { applied: number; requested: number; requestedRevision: number; appliedRevision: number; law: 'webaudio-stereo-v1'; acceptedRevision?: number }
export type NativeDubMode = 'OVERDUB' | 'REPLACE1' | 'REPLACE2';
export interface NativeDubModeStatus {
  applied: NativeDubMode;
  requested: NativeDubMode;
  requestedRevision: number;
  appliedRevision: number;
  acceptedRevision?: number;
}
export type NativeLoopTransportStatus =
  | 'disabled'
  | 'waitingForLoop'
  | 'waitingForPlayback'
  | 'active'
  | 'unsupportedRecording'
  | 'unsupportedOverdubbing'
  | 'unsupportedPitchProcessing';

export interface NativeMemoryLoopTransport {
  mode: number;
  oneShot?: boolean;
  reverse?: boolean;
  beatOffsetBeats: number;
  bpm: number;
  crossfadeMs: number;
  vinylSpeedPercent: number;
  motorReturnSeconds: number;
  brakePercent: number;
  vinylMixPercent: number;
}

/** Real playback-only carrier source availability, when advertised by the host. */
export type NativeVocoderCarrierStatus =
  | 'notRequested' | 'ready' | 'empty' | 'stopped'
  | 'unsupportedRecording' | 'unsupportedOverdubbing' | 'unsupportedPitchProcessing'
  | 'historyPinned' | 'bufferUnavailable';

export interface NativeLoopTransportConfig {
  mode: NativeLoopTransportMode;
  /** Native finite playback. Missing on older callers means OFF. */
  oneShot?: boolean;
  /** Reverse the read cursor without rewriting finalized PCM. */
  reverse?: boolean;
  beatOffsetBeats: number;
  bpm: number;
  crossfadeMs: number;
  vinylSpeedPercent: number;
  motorReturnSeconds: number;
  brakePercent: number;
  vinylMixPercent: number;
}

export interface NativeHqRendererCapability {
  available: boolean;
  engines: NativeHqEngine[];
}

export interface NativeTrackHistoryStatus {
  canUndo: boolean;
  canRedo: boolean;
  retainedPcmBytes: number;
  unavailableReason: 'none' | 'budgetExceeded' | 'snapshotUnavailable' | 'noUndo' | 'noRedo' | 'trackMustBeStopped' | 'unknown';
}

export interface NativeTrackMarkStatus {
  exists: boolean;
  canSet: boolean;
  canClear: boolean;
  busy: boolean;
  retainedPcmBytes: number;
  unavailableReason: string;
  requestedGeneration: number;
  appliedGeneration: number;
}

export type NativeProjectImportState = 'prepared' | 'pending' | 'claimed' | 'committed' | 'cancelled' | 'unavailable';

export function isNativeHostIncarnationId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{32}$/i.test(value);
}

function createNativeRhythmIntentId(): string {
  if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
    throw new Error('Cryptographic randomness is unavailable; Native scheduled REC/STOP was not submitted.');
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function nativeProjectArchiveSha256(value: ArrayBuffer | Uint8Array): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) throw new Error('Secure archive fingerprinting is unavailable; Native import was not submitted.');
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  const copy = bytes.slice();
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer as ArrayBuffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export interface NativeProjectImportAcceptance {
  readonly generation: number;
  readonly hostIncarnationId: string;
  readonly operationId: string;
}

export class NativeProjectImportOutcomeUnknownError extends Error {
  public constructor(cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`The Native bridge did not acknowledge an import generation, so the request outcome is unknown. Do not retry until the host state is checked. ${detail}`);
    this.name = 'NativeProjectImportOutcomeUnknownError';
  }
}

export class NativeAutoRecTriggerWonCancelError extends Error {
  public readonly trackId: number;
  public readonly armRevision: number;
  public readonly intentId: string;
  public readonly status: NativeStatus;
  public constructor(status: NativeStatus, receipt: NativeAutoRecArmReceipt) {
    super(`Native AUTO REC trigger won the cancel race for Track ${receipt.trackId} generation ${receipt.armRevision}; check the confirmed Recording state before any further action.`);
    this.name = 'NativeAutoRecTriggerWonCancelError';
    this.trackId = receipt.trackId;
    this.armRevision = receipt.armRevision;
    this.intentId = receipt.intentId;
    this.status = status;
  }
}

export interface NativeProjectImportStatus {
  ok: true;
  generation: number;
  state: NativeProjectImportState;
  error?: string;
  projectContentRevision?: number;
  committedProjectContentRevision?: number;
  projectTransportMutationRevision?: number;
  /** The host confirmed commit, but this client no longer has enough operation state to publish undo recovery safely. */
  recoveryUnavailable?: boolean;
  hostIncarnationId?: string;
  hostIncarnationMismatch?: boolean;
  operationId?: string;
  archiveSha256?: string;
  expectedProjectContentRevision?: number;
}

export class NativeProjectImportIndeterminateError extends Error {
  public readonly generation: number;

  public constructor(generation: number, detail?: unknown) {
    const reason = detail === undefined ? '' : ` The last bridge request failed: ${detail instanceof Error ? detail.message : String(detail)}`;
    super(`Native project import generation ${generation} has an indeterminate outcome; check its status before retrying.${reason}`);
    this.name = 'NativeProjectImportIndeterminateError';
    this.generation = generation;
  }
}

export interface NativeDeviceInfo {
  id: string;
  name: string;
  sampleRates: number[];
  isDefault: boolean;
}

export interface NativeDeviceCatalog {
  ok: boolean;
  backends: NativeBackend[];
  inputsByBackend: Record<string, NativeDeviceInfo[]>;
  outputsByBackend: Record<string, NativeDeviceInfo[]>;
  defaultInputIdByBackend: Record<string, string>;
  defaultOutputIdByBackend: Record<string, string>;
  bufferOptions: number[];
}

/** Authoritative per-effect range/choice metadata published by a Native host. */
export interface NativeFxParameterDescriptor {
  id: string;
  label: string;
  minimum: number;
  maximum: number;
  defaultValue: number;
  smoothingMs: number;
  discrete: boolean;
  discreteValues?: number[];
  /** Present only for accepted pre-schema compatibility names such as LPF/HPF `q`. */
  legacyAlias?: boolean;
  provenance?: 'official-interface' | 'extension' | 'routing';
  unit?: string;
  step?: number;
  semanticSupport?: 'partial_live_stream' | 'partial_source_modes';
  limitation?: string;
  options?: Array<{ value: number; label: string }>;
  sourcePage?: number;
  officialEffectName?: string;
  documentedDefault?: number | null;
}

export interface NativeFxParameterSchema {
  version: 1;
  parameters: NativeFxParameterDescriptor[];
  legacyAliases: NativeFxParameterDescriptor[];
}

export interface NativeRhythmConfig {
  enabled: boolean;
  bpm: number;
  kitIndex: number;
  patternIndex: number;
  variation: 'A' | 'B' | 'C' | 'D';
  section: 'main' | 'intro' | 'ending' | 'fill';
  swingPercent: number;
  quantizeGrid: '1/16' | '1/8' | '1/4';
  volume: number;
}

/** Validate at the boundary so unsupported selections never silently become defaults. */
export function isNativeRhythmConfig(config: NativeRhythmConfig): boolean {
  return typeof config.enabled === 'boolean'
    && Number.isFinite(config.bpm) && config.bpm >= 40 && config.bpm <= 300
    && Number.isInteger(config.kitIndex) && config.kitIndex >= 1 && config.kitIndex <= 16
    && Number.isInteger(config.patternIndex) && config.patternIndex >= 1 && config.patternIndex <= 240
    && ['A', 'B', 'C', 'D'].includes(config.variation)
    && ['main', 'intro', 'ending', 'fill'].includes(config.section)
    && Number.isInteger(config.swingPercent) && config.swingPercent >= 50 && config.swingPercent <= 75
    && ['1/16', '1/8', '1/4'].includes(config.quantizeGrid)
    && Number.isInteger(config.volume) && config.volume >= 0 && config.volume <= 100;
}

export interface NativeCallbackTelemetry {
  schemaVersion: 1;
  sourceKind: 'NO_CALLBACKS' | 'NO_HARDWARE_SIMULATION' | 'RTAUDIO_STREAM' | 'MIXED_CALLBACK_SOURCES';
  observed: boolean;
  counterScope: string;
  callbackCount: number | null;
  hardwareCallbackCount: number | null;
  byKind: Array<{kind: 'duplex' | 'input' | 'output'; callbacks: number | null; latestSampleRateHz: number | null; latestBufferFrames: number | null; latestBudgetNs: number | null}>;
  statusFlags: {sourceKind: string; inputOverflow: number | null; outputUnderflow: number | null; unknownStatus: number | null};
  driver: {sourceKind: string; inputOverflow: number | null; outputUnderflow: number | null; resetCount: null; globalStatistics: null};
  software: {sourceKind: string; audioQueueOverflow: number | null; audioQueueUnderflow: number | null; controlQueueReject: number | null; oversizeCallback: number | null; nonFiniteInput: number | null; nonFiniteOutput: number | null; deadlineMiss: number | null; deadlineEvaluatedCallbacks: number | null; runtimeResetCount: number | null};
  duration: {sourceKind: string; scope: string; samples: number | null; sampleResolutionFraction: number | null; recommendedMinimumSamplesForP999: number; binWidthNs: number; binCount: number; overflowSamples: number | null; histogram: number[] | null; p99UpperBoundNs: number | null; p999UpperBoundNs: number | null; quantileUnavailableReason: string | null; maximumNs: number | null};
}

export interface NativeStatus extends NativeAudioRouteFields {
  /** Present on hosts using the shared RC-505 clock. Values reflect the audio callback. */
  rc505Settings?: number[];
  rc505SettingsRequestedRevision?: number;
  rc505SettingsAppliedRevision?: number;
  rc505SettingsAcceptedRevision?: number;
  rc505PendingStopMode?: number[];
  rc505PendingFrame?: number[];
  /** Next aligned start per track in absolute host frames. Zero permits immediate start. */
  rc505NextStartFrame?: number[];
  /** Client-only result when the fresh ALL selection is empty. */
  nativeTransportBatchNoTargets?: boolean;
  standaloneAudio?: { waitingForConfiguration?: boolean };
  systemUiLanguage?: string;
  requestedBufferFrames?: number;
  inputBufferFrames?: number;
  outputBufferFrames?: number;
  /** Cryptographically random process incarnation; missing means the host cannot be safely correlated across restarts. */
  hostIncarnationId?: string;
  nativeStopTrackAcknowledgement?: { trackId: number; requestedRevision: number; appliedRevision: number; committedRevision: number };
  nativeTransportBatchAcknowledgement?: { batchId: number; action: 'play' | 'stop'; trackMask: number;
    intentId: string; appliedAbsoluteFrame: number; revisions: number[];
    stopRevisions: number[];
    recordingTempoTokens: Array<NativeRecordTempoToken | null> };
  /** Host callback support for per-take BPM provenance tokens. */
  nativeTempoRecordProvenanceVersion?: number;
  nativeMemory?: { version: number; loopTransports: NativeMemoryLoopTransport[]; dubModes?: NativeDubMode[]; trackPans?: number[]; loopSync?: boolean[]; recQuantize?: 'OFF' | 'MEASURE';
    autoRec?: { enabled: boolean; sensitivity: number };
    bounce?: { bounceSw: boolean; bounceIn: boolean[]; bounceTrack: boolean[] } };
  nativeAutoRec?: NativeAutoRecStatus;
  nativeBounce?: { version: 1; bounceSw: boolean; bounceIn: boolean[]; bounceTrack: boolean[]; requestedRevision: number; appliedRevision: number; acceptedRevision?: number; sourceTap: 'pre-track-insert'; hardwareFxPlacementVerified: false };
  callbackTelemetry?: NativeCallbackTelemetry;
  panelDsp?: { version: number; values: number[]; revision: number; requested: number };
  mixerLevels?: number[];
  mixerLoopLevel?: number;
  mixerInputLevel?: number;
  trackFaderLevels?: number[];
  mixerMeters?: {
    version: number;
    peaks: [number, number][];
    inputMuted: boolean;
    inputMuteRequested: boolean;
  };
  nativeRecordPlay?: { version: 1; recActionAvailable: boolean; quantizeAvailable: boolean; quantize?: 'OFF' | 'MEASURE';
    recAction: 'REC->PLAY' | 'REC->DUB'; requestedRevision: number; appliedRevision: number;
    finishRequested: number[]; finishApplied: number[]; finishCancelled?: number[];
    stopRequested?: number[]; stopApplied?: number[]; stopCommittedRevision?: number[]; stopCancelled?: number[];
    acceptedStopRequestRevision?: number; acceptedFinishRequestRevision?: number };
  nativeLoopFrameScheduling?: { version: 1; available: boolean; acceptedTrackId?: number;
    batchTransportAvailable?: boolean; batchTransportReason?: string;
    acceptedRevision?: number; acceptedBatchId?: number; acceptedBatchMask?: number;
    acceptedBatchIntentId?: string; acceptedBatchRevisions?: number[];
    requests?: Array<{ trackIndex: number; requestedRevision: number;
      requestedAbsoluteFrame: number; requestedPhaseEpoch: number; requestedSettingsRevision: number;
      requestedAction: 'record' | 'stop' | 'play'; requestedIntentId: string; appliedRevision: number; appliedAbsoluteFrame: number;
      batchId?: number; batchMask?: number; stopRevision?: number;
      provenanceValid?: boolean; provenanceBpm?: number | null; provenanceRevision?: number;
      cancelledRevision: number; faultRevision: number; fault: number }> };
  nativeRecordingTempoTokens?: Array<{ trackId: number; valid: boolean; bpm: number | null; revision: number }>;
  nativeRecordTempoProvenance?: { version: 1; requestedRevision: number[]; appliedRevision: number[];
    acceptedRevision: number[]; acceptedRequestRevision?: number };
  ok: boolean;
  bridgeHealthy: boolean;
  engineRunning: boolean;
  backend: NativeBackend;
  inputDeviceId: string;
  outputDeviceId: string;
  inputDeviceName: string;
  outputDeviceName: string;
  sampleRate: number;
  bufferFrames: number;
  /** Absolute frame cursor used for Native sample-clocked MIDI events. */
  nativeSampleFrame?: number;
  midiTempoBpm?: number;
  monitoringEnabled: boolean;
  state: NativeLooperState;
  inputLatencyMs: number;
  outputLatencyMs: number;
  roundTripEstimateMs: number;
  inputPeak: number;
  outputPeak: number;
  xrunsOrDropouts: number;
  lastError: string;
  loopProgress: number;
  nativeLooperTrackCount?: number;
  nativeLooperMultiTrackImplemented?: boolean;
  nativeLooperTracksStereo?: boolean;
  nativeLooperMaxRecordSeconds?: number;
  /** Explicit host codec/import capability; absent means v1 only. */
  projectArchiveV2Supported?: boolean;
  nativeLooperPreallocatedBytes?: number;
  nativeLooperStorageBudgetBytes?: number;
  /** Host-wide epoch for loop PCM/history edits and track-state transitions a project load replaces. */
  projectContentRevision?: number;
  /** Host marks the revision/status pair unstable if it raced a callback edit. */
  projectContentRevisionSnapshotStable?: boolean;
  nativeTracks?: Array<{
    trackId: number;
    state: NativeLooperState;
    stateCode?: number;
    loopProgress: number;
    loopLengthSamples?: number;
    /** Monotonic loop-content revision; older hosts omit it. */
    contentRevision?: number;
    phaseProvenance?: { verified: boolean; firstMeasureFrames: number; startFrame: number; stopFrame: number;
      rhythmEpoch: number; sampleRate: number; contentRevision: number; pcmFrames: number;
      startMeasureOrdinal: number; stopMeasureOrdinal: number; measureCount: number };
    loopTransportStatus?: NativeLoopTransportStatus;
    loopTransportRequestedRevision?: number;
    loopTransportAppliedRevision?: number;
    loopTransportFaultRevision?: number;
    loopTransportAcceptedRevision?: number;
    loopTransportAppliedOneShot?: boolean;
    loopTransportAppliedReverse?: boolean;
    dubMode?: NativeDubModeStatus;
    pan?: NativeTrackPanStatus;
    vocoderCarrierStatus?: NativeVocoderCarrierStatus;
    history?: NativeTrackHistoryStatus;
    mark?: NativeTrackMarkStatus;
  }>;
  nativeHistory?: { budgetBytes: number; retainedBytes: number };
  /** Missing or unknown versions mean Native MARK SET/CLEAR is unavailable. */
  nativeMarkVersion?: number;
  nativeMarks?: { budgetBytes: number; retainedBytes: number };
  nativePitch?: NativePitchStatus;
  /** Missing status is treated as unavailable; old bridge builds cannot render Native HQ. */
  nativeHqRenderer?: NativeHqRendererCapability;
  nativeRhythm?: NativeRhythmConfig & {
    available: boolean;
    patternCatalogAvailable: boolean;
    patternId: string;
    genre: string;
    pattern: string;
    beat: string;
    meterNumerator: number;
    meterDenominator: number;
    eventsCleanRoomProcedural: boolean;
    tempoRequestReceiptVersion?: number;
    tempoRequestIntentId?: string;
    configRequestIntentId?: string;
    configRequestedRevision?: number;
    acceptedTempoRevision?: number;
    tempoRequestedRevision?: number;
    tempoAppliedRevision?: number;
    tempoAppliedValid?: boolean;
    phase?: {
      version: 1;
      available: boolean;
      snapshotStable: boolean;
      snapshotRevision: number;
      epoch: number;
      sampleFrame: number;
      originFrame: number;
      measureOrdinal: number;
      measureStartFrame: number;
      nextMeasureFrame: number;
      meterNumerator: number;
      meterDenominator: number;
      frameSchedulingAvailable: boolean;
      frameSchedulingReason: string;
    };
    patternSource: 'metadata-only-240-pattern-catalog';
    statusNote: string;
  };
  nativeFx?: {
    /** Missing/unknown means this host predates descriptor-backed parameter controls. */
    parameterSchemaVersion?: number;
    /** Host accepts complete authored snapshots; live removals may require stopped audio. */
    catalogParameterReplacement?: boolean;
    liveSharedCatalogReplacement?: boolean;
    liveSharedFilterReplacement?: boolean;
    implementedCatalogEffects?: string[];
    catalogEffectAvailability?: Array<{
      effectId: string;
      sourceIndex?: number;
      input: boolean;
      track: boolean;
      perTrackInsert?: boolean;
      parameters?: NativeFxParameterDescriptor[];
      legacyParameterAliases?: NativeFxParameterDescriptor[];
      officialParameters?: NativeFxParameterDescriptor[];
    }>;
    catalogGraphAvailable?: boolean;
    /** Missing means this host predates callback-acknowledged per-track FX apply. */
    trackFxApplyAvailable?: boolean;
    trackFxApply?: NativeTrackFxApplyRuntime[];
    /** Independent pre-sum loop chains, separate from the legacy postmix bank. */
    perTrackCatalogAvailable?: boolean;
    catalogControlFaultCount?: number;
    perTrackCatalogBanks?: NativePerTrackCatalogBank[];
    sourceAwareLoopTransport?: {
      experimental: boolean;
      stage: 'preInsert';
      orderedInsertPlacementSupported: boolean;
      effects: string[];
      statusNote: string;
    };
    catalogSlots?: NativeCatalogSlotStatus[];
    inputCatalogSlots?: NativeCatalogSlotStatus[];
    trackOutputBank?: {
      layout: NativeFxSlot[];
      activeSlots: NativeFxSlot[];
      multiTrackImplemented: boolean;
    };
    fractionalDelay?: {
      available: boolean;
      enabled: boolean;
      slot: NativeFxSlot;
      algorithm: 'lagrange4';
      delayMs: number;
      wetMix: number;
      feedback: number;
      maxDelayMs: number;
    };
    compressor?: {
      available: boolean;
      enabled: boolean;
      slot: NativeFxSlot;
      algorithm: 'peakCompressor';
      thresholdDb: number;
      ratio: number;
      attackMs: number;
      releaseMs: number;
      wetMix: number;
      makeupDb: number;
    };
    chorus?: {
      available: boolean;
      enabled: boolean;
      slot: NativeFxSlot;
      algorithm: 'stereoLfoLagrange4';
      rateHz: number;
      depthMs: number;
      feedback: number;
      wetMix: number;
    };
    autoPan?: {
      available: boolean;
      enabled: boolean;
      slot: NativeFxSlot;
      algorithm: 'equalPowerMidSideLfo';
      rateHz: number;
      depth: number;
      waveform: NativeAutoPanWaveform;
      wetMix: number;
    };
    oscVocMidi?: {
      eventQueueCapacity: number;
      currentSampleFrame: number;
      inputSlots: NativeOscVocSlotStatus[];
      trackSlots: NativeOscVocSlotStatus[];
      statusNote: string;
    };
    catalogMidi?: {
      inputSlots: NativeCatalogMidiSlotStatus[];
      trackSlots: NativeCatalogMidiSlotStatus[];
      statusNote: string;
    };
  };
}

export interface NativeTrackFxApplyRuntime {
  trackId: number;
  requested: boolean;
  applied: boolean;
  requestedRevision: number;
  appliedRevision: number;
  semanticRevision?: number;
  controlFaulted: boolean;
  peak: number;
  rms: number;
}

export interface NativeCatalogSlotStatus {
  slot: NativeFxSlot;
  effectId: string;
  /** Exact authored parameter snapshot associated with requestedRevision. */
  parameters?: Record<string, number>;
  /** Requested control-thread bypass, which may be waiting for a callback. */
  bypassed: boolean;
  appliedBypassed: boolean;
  prepared: boolean;
  processingFaulted: boolean;
  controlFaulted: boolean;
  requestedRevision: number;
  appliedRevision: number;
}

export interface NativePerTrackCatalogBank {
  trackId: number;
  slots: NativeCatalogSlotStatus[];
  midiSlots: NativeCatalogMidiSlotStatus[];
}

export interface NativeOscVocSlotStatus {
  slot: NativeFxSlot;
  selected: boolean;
  currentFrame: number;
  queuedEvents: number;
  overflowEventCount: number;
  lateEventCount: number;
  rejectedEventCount: number;
}

export interface NativeCatalogMidiSlotStatus extends NativeOscVocSlotStatus {
  effectId: string;
  queueCapacity: number;
}

export interface NativePitchStatus {
    pitchCorrectionAvailable: boolean;
    pitchCorrectionImplemented: boolean;
    enabled: boolean;
    active: boolean;
    /** 0 is the legacy summed bus; 1..5 identifies the selected loop. */
    trackId: number;
    reversePlayback: boolean;
    mode: 'liveMonoKeepPitch' | 'livePolyPhaseVocoder';
    algorithm: 'cleanRoomYinPsola' | 'signalsmithStretch132Cheaper';
    semitones: number;
    frequencyHz: number;
    confidence: number;
    voiced: boolean;
    latencySamples: number;
    fallbackReason: 'none' | 'notRequested' | 'processorNotPrepared' | 'playbackBufferUnavailable' |
      'reversePlayback' | 'unsupportedChannelCount' | 'loopShorterThanLatency' | 'unknown';
    statusNote: string;
}

export interface NativeHealth {
  ok: boolean;
  version: string;
  engineRunning: boolean;
  backends: NativeBackend[];
  lastError: string;
}

export interface NativeLoopSnapshot {
  readonly sampleRate: number;
  readonly frameCount: number;
  /** 1 for legacy hosts; 2 for the current Native stereo-track snapshot. */
  readonly channels: 1 | 2;
  /** Monotonic content revision captured by the same callback pin as PCM. */
  readonly contentRevision?: number;
  readonly samples: Float32Array;
}

export interface NativeLoopSnapshotMetadata {
  readonly sampleRate: number;
  readonly frameCount: number;
  readonly channels: 1 | 2;
  readonly contentRevision?: number;
}

export interface NativeTrackMetadata {
  readonly trackId: number;
  readonly sampleRate: number;
  readonly frameCount: number;
  readonly channels: 2;
  readonly contentRevision?: number;
  readonly originalTempoBpm?: number | null;
}

export interface NativeRecordTempoToken {
  readonly bpm: number;
  readonly revision: number;
}

/** Returns a provenance token only for hosts that explicitly support it. */
export function nativeRecordTempoToken(
  status: NativeStatus | null | undefined, bpm: number, revision: number,
): NativeRecordTempoToken | undefined {
  if (status?.nativeTempoRecordProvenanceVersion !== 1 || !Number.isFinite(bpm) || bpm < 40 || bpm > 300 ||
      !Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER) return undefined;
  return { bpm, revision };
}

export function nativeRecordTempoTokenMatches(
  expected: NativeRecordTempoToken | undefined, actual: NativeRecordTempoToken | undefined,
): boolean {
  return expected !== undefined && actual !== undefined && expected.bpm === actual.bpm && expected.revision === actual.revision;
}

export interface NativeHqRenderOptions {
  readonly semitones: number;
  readonly playbackRate: number;
  readonly engine: NativeHqEngine;
  readonly memoryBudgetBytes: number;
  readonly format: 'pcm16' | 'pcm24' | 'float32';
}

export interface NativeHqRenderResult extends NativeTrackMetadata {
  readonly samples: Float32Array;
  readonly engine: NativeHqEngine;
  readonly latencySamples: 0;
}

export interface NativeAudioRouteFields {
  audioRoutes?: import('./DeskRouting').AudioRoute[] | null;
  audioRouteStatus?: import('./DeskRouting').RoutingStatus[];
  outputBackend?: NativeBackend;
  inputChannel?: number;
  inputChannelCount?: number;
  outputChannel?: number;
  outputChannelCount?: number;
}

export interface NativeAudioInterface {
  id: string;
  deviceId?: string;
  name: string;
  backend: NativeBackend;
  channels: number;
  sampleRates?: number[];
  channelNames?: string[];
  available?: boolean;
}

export interface NativeAudioRouteCatalog {
  ok: boolean;
  inputs: NativeAudioInterface[];
  outputs: NativeAudioInterface[];
  asioError?: string;
}

export interface NativeConfig extends NativeAudioRouteFields {
  inputDeviceName?: string;
  outputDeviceName?: string;
  backend: NativeBackend;
  inputDeviceId: string;
  outputDeviceId: string;
  sampleRate: number;
  bufferFrames: number;
  monitoringEnabled: boolean;
  nativeLooperStorageBudgetBytes: number;
}

export type NativeFxSlot = 'A' | 'B' | 'C' | 'D';

export interface NativeFractionalDelayConfig {
  slot: NativeFxSlot;
  enabled: boolean;
  algorithm: 'lagrange4';
  delayMs: number;
  wetMix: number;
  feedback: number;
}

export interface NativeCompressorConfig {
  slot: NativeFxSlot;
  enabled: boolean;
  algorithm: 'peakCompressor';
  thresholdDb: number;
  ratio: number;
  attackMs: number;
  releaseMs: number;
  wetMix: number;
  makeupDb: number;
}

export interface NativeChorusConfig {
  slot: NativeFxSlot;
  enabled: boolean;
  algorithm: 'stereoLfoLagrange4';
  rateHz: number;
  depthMs: number;
  feedback: number;
  wetMix: number;
}

export type NativeAutoPanWaveform = 'sine' | 'triangle' | 'square';

export interface NativeAutoPanConfig {
  slot: NativeFxSlot;
  enabled: boolean;
  algorithm: 'equalPowerMidSideLfo';
  rateHz: number;
  depth: number;
  waveform: NativeAutoPanWaveform;
  wetMix: number;
}

export interface NativeCatalogSlotConfig {
  path?: 'input' | 'track';
  /** 0/omitted is the legacy bank; Track 1..5 selects an independent loop chain. */
  trackId?: number;
  slot: NativeFxSlot;
  effectId: string;
  parameters?: Record<string, number>;
  /** Omitted/false preserves legacy patch-client semantics. */
  replaceParameters?: boolean;
  bypassed: boolean;
}

export interface NativeOscVocMidiEvent {
  path: 'input' | 'track';
  trackId?: number;
  slot: NativeFxSlot;
  type: 'noteOn' | 'noteOff';
  /** 1-based MIDI channel, in the range 1–16. */
  channel: number;
  note: number;
  velocity: number;
  /** Absolute Native sample frame, as an integer exactly representable in JS. */
  frame: number;
}

export interface NativeCatalogMidiEvent extends NativeOscVocMidiEvent {
  effectId: 'osc_voc_m' | 'hrm_auto_m';
}

export interface NativePitchConfig {
  enabled: boolean;
  /** Optional per-track route; omission preserves the legacy global bus (0). */
  trackId?: number;
  mode?: 'liveMonoKeepPitch' | 'livePolyPhaseVocoder';
  semitones: number;
  reversePlayback?: boolean;
}

interface BridgeResponse {
  ok: boolean;
  error?: string;
}

export const NATIVE_BRIDGE_REQUEST_TIMEOUT_MS = 5_000;

// An accepted musical action may be more than one HTTP timeout in the future.
// Budget once per observed target. A frozen frame cursor must still time out.
function callbackPollDelay() {
  let deadline = Date.now() + NATIVE_BRIDGE_REQUEST_TIMEOUT_MS;
  let targetFrame = 0;
  return (status: NativeStatus, target = 0): number => {
    const frame = status.nativeSampleFrame;
    let remainingMs = 0;
    if (Number.isSafeInteger(target) && Number.isSafeInteger(frame) && frame! >= 0 &&
        Number.isFinite(status.sampleRate) && status.sampleRate > 0 && target > frame!) {
      remainingMs = Math.ceil((target - frame!) * 1000 / status.sampleRate);
      if (target > targetFrame) {
        targetFrame = target;
        deadline = Date.now() + remainingMs + NATIVE_BRIDGE_REQUEST_TIMEOUT_MS;
      }
    }
    // Poll at normal UI cadence until the last few milliseconds before the boundary.
    return Date.now() >= deadline ? 0 : Math.min(100, Math.max(10, remainingMs - 20));
  };
}

export class NativeBridgeRequestTimeoutError extends Error {
  public readonly path: string;
  public readonly method: string;
  public readonly timeoutMs: number;
  public readonly reconciledStatus: NativeStatus | null;
  public readonly statusReadError: unknown | null;

  public constructor(
    path: string,
    method: string,
    timeoutMs: number,
    reconciledStatus: NativeStatus | null = null,
    statusReadError: unknown | null = null,
  ) {
    super(`Native bridge request ${path} timed out after ${timeoutMs} ms.`);
    this.name = 'TimeoutError';
    this.path = path;
    this.method = method;
    this.timeoutMs = timeoutMs;
    this.reconciledStatus = reconciledStatus;
    this.statusReadError = statusReadError;
  }
}

export class NativeBridgeHttpError extends Error {
  public readonly status: number;

  public constructor(message: string, status: number) {
    super(message);
    this.name = 'NativeBridgeHttpError';
    this.status = status;
  }
}

export class NativeTrackFxApplyAcknowledgementError extends Error {
  public readonly reconciledStatus: NativeStatus | null;

  public constructor(message: string, reconciledStatus: NativeStatus | null = null) {
    super(message);
    this.name = 'NativeTrackFxApplyAcknowledgementError';
    this.reconciledStatus = reconciledStatus;
  }
}

export interface NativeRhythmScheduleReceipt {
  readonly trackId: number;
  readonly action: 'record' | 'stop' | 'play';
  readonly revision: number | null;
  readonly baselineRevision: number;
  readonly absoluteFrame: number;
  readonly phaseEpoch: number;
  readonly settingsRevision: number;
  readonly hostIncarnationId: string;
  readonly intentId: string;
}

export class NativeRhythmScheduleOutcomeUnknownError extends Error {
  public readonly receipt: NativeRhythmScheduleReceipt;
  public readonly lastStatus: NativeStatus | null;

  public constructor(receipt: NativeRhythmScheduleReceipt, lastStatus: NativeStatus | null, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`Native scheduled ${receipt.action.toUpperCase()} ${receipt.revision === null ? 'intent' : `revision ${receipt.revision}`} on Track ${receipt.trackId} has an unknown outcome. Reconcile or cancel this exact request after reconnecting; do not submit another transport command. ${detail}`);
    this.name = 'NativeRhythmScheduleOutcomeUnknownError';
    this.receipt = receipt;
    this.lastStatus = lastStatus;
  }
}

export class NativeRhythmScheduleTerminalError extends Error {
  public readonly receipt: NativeRhythmScheduleReceipt;
  public readonly lastStatus: NativeStatus;
  public readonly outcome: 'cancelled' | 'fault' | 'appliedFrameMismatch';

  public constructor(receipt: NativeRhythmScheduleReceipt, lastStatus: NativeStatus,
      outcome: NativeRhythmScheduleTerminalError['outcome'], cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`Native scheduled ${receipt.action.toUpperCase()} revision ${receipt.revision} on Track ${receipt.trackId} is terminal (${outcome}); its host status is known. ${detail}`);
    this.name = 'NativeRhythmScheduleTerminalError';
    this.receipt = receipt;
    this.lastStatus = lastStatus;
    this.outcome = outcome;
  }
}

export class NativeRhythmScheduleRecoveryBlockedError extends Error {
  public readonly lastStatus: NativeStatus;

  public constructor(lastStatus: NativeStatus, message: string) {
    super(message);
    this.name = 'NativeRhythmScheduleRecoveryBlockedError';
    this.lastStatus = lastStatus;
  }
}

export interface NativeTransportBatchReceipt {
  readonly batchId: number | null;
  readonly trackMask: number;
  readonly action: 'play' | 'stop';
  readonly intentId: string;
  readonly hostIncarnationId: string;
  readonly absoluteFrame: number;
  readonly revisions: readonly number[];
  readonly recordingTempoTokens: readonly (NativeRecordTempoToken | null)[];
  readonly tempoHandoff?: readonly ({ contentRevision: number; stopRevision: number; confirmed: boolean; superseded: boolean; rejected: boolean; releaseStarted: boolean; released: boolean } | null)[];
  readonly acknowledgedStopRevisions?: readonly number[];
}

export class NativeTransportBatchOutcomeUnknownError extends Error {
  public readonly receipt: NativeTransportBatchReceipt;
  public readonly lastStatus: NativeStatus | null;
  public constructor(receipt: NativeTransportBatchReceipt, lastStatus: NativeStatus | null, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`Native ALL ${receipt.action.toUpperCase()} batch has an unknown outcome. Reconcile this exact host-bound batch; do not replay it. ${detail}`);
    this.name = 'NativeTransportBatchOutcomeUnknownError';
    this.receipt = receipt;
    this.lastStatus = lastStatus;
  }
}

export class NativeBridgeClient {
  private static readonly pendingBatchStorageKey = 'webrc.nativeTransportBatchReceipt.v1';
  private static readonly pendingAutoRecArmStorageKey = 'webrc.nativeAutoRecArmReceipts.v1';
  private static readonly pendingAutoRecSettingsKey = 'webrc.nativeAutoRecSettingsReceipt.v1';
  private readonly baseUrl: string;
  private latestStatus: NativeStatus | null = null;
  private pendingRhythmSchedule: NativeRhythmScheduleReceipt | null = null;
  private pendingNativeTransportBatch: NativeTransportBatchReceipt | null = null;
  private invalidBatchReceipt = false;

  constructor(baseUrl = nativeBridgeEndpoint()) {
    this.baseUrl = baseUrl;
    let batchStoragePresent = false;
    try {
      const raw = globalThis.sessionStorage?.getItem(NativeBridgeClient.pendingBatchStorageKey);
      if (raw) {
        batchStoragePresent = true;
        const parsed: unknown = JSON.parse(raw);
        const mask = isObject(parsed) && Number.isInteger(parsed.trackMask) ? parsed.trackMask as number : 0;
        const batchId = isObject(parsed) ? parsed.batchId : undefined;
        const revisions = isObject(parsed) && Array.isArray(parsed.revisions) ? parsed.revisions : [];
        const tokens = isObject(parsed) && Array.isArray(parsed.recordingTempoTokens) ? parsed.recordingTempoTokens : [];
        const validTokens = tokens.length === 5 && tokens.every((token, index) => {
          if (token === null) return true;
          return isObject(parsed) && parsed.action === 'stop' && (mask & (1 << index)) !== 0 &&
            isObject(token) && Number.isFinite(token.bpm) && (token.bpm as number) >= 40 &&
            (token.bpm as number) <= 300 && Number.isSafeInteger(token.revision) && (token.revision as number) >= 0;
        });
        const handoff = isObject(parsed) ? parsed.tempoHandoff : undefined;
        const stopRevisions = isObject(parsed) ? parsed.acknowledgedStopRevisions : undefined;
        const validHandoff = handoff === undefined || Array.isArray(handoff) && handoff.length === 5 &&
          handoff.every((item, index) => tokens[index] === null ? item === null : isObject(item) &&
            Number.isSafeInteger(item.contentRevision) && (item.contentRevision as number) > 0 &&
            Number.isSafeInteger(item.stopRevision) && (item.stopRevision as number) > 0 &&
            typeof item.confirmed === 'boolean' && typeof item.superseded === 'boolean' && typeof item.rejected === 'boolean' &&
            Number(item.confirmed) + Number(item.superseded) + Number(item.rejected) <= 1 &&
            typeof item.releaseStarted === 'boolean' && typeof item.released === 'boolean' &&
            (!item.releaseStarted || item.confirmed || item.superseded || item.rejected) && (!item.released || item.releaseStarted)) &&
          Array.isArray(stopRevisions) && stopRevisions.length === 5 && stopRevisions.every((value, index) =>
            Number.isSafeInteger(value) && ((mask & (1 << index)) !== 0 ? value > 0 : value === 0)) &&
          handoff.every((item, index) => item === null || item.stopRevision === stopRevisions[index]);
        const validMask = mask > 0 && mask <= 0x1f;
        const validRevisions = revisions.length === 5 && revisions.every((value, index) =>
          Number.isSafeInteger(value) && (value as number) >= 0 &&
          ((mask & (1 << index)) !== 0 ? (batchId === null ? (value as number) === 0 : (value as number) > 0) : (value as number) === 0));
        if (isObject(parsed) && (batchId === null || Number.isSafeInteger(batchId) && (batchId as number) > 0) &&
            validMask && (parsed.action === 'play' || parsed.action === 'stop') &&
            typeof parsed.intentId === 'string' && /^[0-9a-f]{32}$/.test(parsed.intentId) &&
            isNativeHostIncarnationId(parsed.hostIncarnationId) &&
            Number.isSafeInteger(parsed.absoluteFrame) && (parsed.absoluteFrame as number) > 0 &&
            validRevisions && validTokens && validHandoff) {
          this.pendingNativeTransportBatch = parsed as unknown as NativeTransportBatchReceipt;
        } else this.invalidBatchReceipt = true;
      }
    } catch { if (batchStoragePresent) this.invalidBatchReceipt = true; }
  }

  public async health(): Promise<NativeHealth> {
    return this.request<NativeHealth>('/health');
  }

  public async getDevices(): Promise<NativeDeviceCatalog> {
    return this.request<NativeDeviceCatalog>('/v1/devices');
  }

  public deskMidi<T>(body?: unknown): Promise<T> {
    return this.request<T & BridgeResponse>('/v1/midi', body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) });
  }

  public applyDeskRoutes(graph: import('./DeskRouting').RoutingGraph | null): Promise<NativeStatus> {
    return this.request<NativeStatus>('/v1/audio/routes', {
      method: 'POST', body: JSON.stringify(graph ?? { audioRoutes: null }),
    });
  }

  public async getAudioRoutes(): Promise<NativeAudioRouteCatalog> {
    return this.request<NativeAudioRouteCatalog>('/v1/audio/routes');
  }

  public async getStatus(): Promise<NativeStatus> {
    const status = await this.request<NativeStatus>('/v1/status');
    this.latestStatus = status;
    return status;
  }

  public getPendingRhythmSchedule(): NativeRhythmScheduleReceipt | null {
    return this.pendingRhythmSchedule ? { ...this.pendingRhythmSchedule } : null;
  }

  public getPendingNativeTransportBatch(): NativeTransportBatchReceipt | null {
    if (this.invalidBatchReceipt) return { batchId: null, trackMask: 0, action: 'stop', intentId: 'invalid retained receipt',
      hostIncarnationId: '', absoluteFrame: 0, revisions: [0, 0, 0, 0, 0], recordingTempoTokens: [null, null, null, null, null] };
    return this.pendingNativeTransportBatch ? { ...this.pendingNativeTransportBatch,
      revisions: [...this.pendingNativeTransportBatch.revisions],
      recordingTempoTokens: this.pendingNativeTransportBatch.recordingTempoTokens.map(token => token ? { ...token } : null),
      tempoHandoff: this.pendingNativeTransportBatch.tempoHandoff?.map(item => item ? { ...item } : null),
      acknowledgedStopRevisions: this.pendingNativeTransportBatch.acknowledgedStopRevisions
        ? [...this.pendingNativeTransportBatch.acknowledgedStopRevisions] : undefined } : null;
  }

  private retainBatchTempoHandoff(receipt: NativeTransportBatchReceipt): void {
    const encoded = JSON.stringify(receipt);
    try {
      globalThis.sessionStorage.setItem(NativeBridgeClient.pendingBatchStorageKey, encoded);
      if (globalThis.sessionStorage.getItem(NativeBridgeClient.pendingBatchStorageKey) !== encoded) throw new Error('storage verification failed');
    } catch { throw new Error('Native ALL tempo handoff could not be retained; no confirmation was submitted.'); }
    this.pendingNativeTransportBatch = receipt;
  }

  public updateNativeBatchTempoHandoff(trackId: number, update: 'confirmed' | 'superseded' | 'rejected' | 'releaseStarted' | 'released'): void {
    const receipt = this.getPendingNativeTransportBatch();
    const index = trackId - 1;
    const item = receipt?.tempoHandoff?.[index];
    if (!receipt || !item || (update === 'confirmed' && (item.superseded || item.rejected)) ||
        (update === 'superseded' && (item.confirmed || item.rejected)) || (update === 'rejected' && (item.confirmed || item.superseded)) ||
        (update === 'releaseStarted' && !item.confirmed && !item.superseded && !item.rejected) ||
        (update === 'released' && !item.releaseStarted)) throw new Error('Native ALL tempo handoff identity is unavailable.');
    const handoff = receipt.tempoHandoff!.map((value, i) => i === index && value
      ? { ...value, confirmed: value.confirmed || update === 'confirmed',
        superseded: value.superseded || update === 'superseded',
        rejected: value.rejected || update === 'rejected',
        releaseStarted: value.releaseStarted || update === 'releaseStarted', released: value.released || update === 'released' } : value);
    this.retainBatchTempoHandoff({ ...receipt, tempoHandoff: handoff });
  }

  public finishNativeBatchTempoHandoff(): void {
    const receipt = this.pendingNativeTransportBatch;
    if (!receipt?.tempoHandoff || receipt.tempoHandoff.some(item => item !== null && !item.released))
      throw new Error('Native ALL tempo handoff is not complete.');
    try {
      globalThis.sessionStorage.removeItem(NativeBridgeClient.pendingBatchStorageKey);
      if (globalThis.sessionStorage.getItem(NativeBridgeClient.pendingBatchStorageKey) !== null) throw new Error('storage verification failed');
    } catch { throw new Error('Native ALL tempo handoff could not be cleared; it remains recoverable.'); }
    this.pendingNativeTransportBatch = null;
  }

  public async scheduleNativeTransportBatch(action: 'play' | 'stop'): Promise<NativeStatus> {
    if (this.invalidBatchReceipt) throw new Error('The retained Native ALL receipt is invalid; no batch was submitted.');
    if (this.pendingNativeTransportBatch) throw new NativeTransportBatchOutcomeUnknownError(
      this.pendingNativeTransportBatch, this.latestStatus,
      new Error('An earlier ALL batch is unresolved; reconcile it before another transport action.'),
    );
    const clockStarted = performance.now();
    const before = await this.getStatus();
    const statusRoundTripMs = performance.now() - clockStarted;
    const scheduling = before.nativeLoopFrameScheduling;
    const hostIncarnationId = before.hostIncarnationId;
    const sampleFrame = before.nativeSampleFrame;
    if (scheduling?.batchTransportAvailable !== true || !isNativeHostIncarnationId(hostIncarnationId) ||
        !Number.isSafeInteger(sampleFrame) || !Array.isArray(scheduling.requests) || scheduling.requests.length !== 5 ||
        !Array.isArray(before.nativeTracks) || before.nativeTracks.length !== 5 ||
        !Array.isArray(before.nativeMemory?.loopSync) || before.nativeMemory.loopSync.length !== 5) {
      throw new Error(scheduling?.batchTransportReason || 'Native host does not advertise safe ALL batch transport; no request was submitted.');
    }
    const expectedStates: number[] = [];
    const expectedScheduleRevisions: number[] = [];
    const expectedStopRevisions = before.nativeRecordPlay?.stopRequested;
    if (!Array.isArray(expectedStopRevisions) || expectedStopRevisions.length !== 5) {
      throw new Error('Native status lacks five per-track STOP revision baselines; ALL was not submitted.');
    }
    const rc505 = unpackRc505Settings(before.rc505Settings);
    if (before.rc505Settings !== undefined && (!rc505 ||
        before.rc505SettingsRequestedRevision !== before.rc505SettingsAppliedRevision)) {
      throw new Error('Native ALL participation settings are invalid or pending.');
    }
    const switches = rc505 ? action === 'play' ? rc505.allStart : rc505.allStop : 31;
    let selectedSingle = false;
    let trackMask = 0;
    let provenanceMask = 0;
    const provenanceBpm = [0, 0, 0, 0, 0];
    const provenanceRevisions = [0, 0, 0, 0, 0];
    const recordingTempoTokens: Array<NativeRecordTempoToken | null> = [null, null, null, null, null];
    for (let index = 0; index < 5; index += 1) {
      const track = before.nativeTracks[index]!;
      const request = scheduling.requests[index]!;
      if (!track || !request || track.trackId !== index + 1 ||
          !Number.isInteger(track.stateCode) || track.stateCode! < 0 || track.stateCode! > 4 ||
          ['Empty', 'Recording', 'Stopped', 'Playing', 'Overdubbing'][track.stateCode!] !== track.state ||
          typeof before.nativeMemory.loopSync[index] !== 'boolean' ||
          (action === 'play' && track.state === 'Stopped' &&
            (!Number.isSafeInteger(track.loopLengthSamples) || track.loopLengthSamples! < 0)) ||
          request.trackIndex !== index || !Number.isSafeInteger(request.requestedRevision) || request.requestedRevision < 0 ||
          !Number.isSafeInteger(expectedStopRevisions[index]) || expectedStopRevisions[index]! < 0) {
        throw new Error(`Native status has an incomplete ALL transport baseline at Track ${index + 1}; no request was submitted.`);
      }
      expectedStates.push(track.stateCode!);
      expectedScheduleRevisions.push(request.requestedRevision);
      const eligible = action === 'play'
        ? track.state === 'Stopped' && Number.isSafeInteger(track.loopLengthSamples) && track.loopLengthSamples! > 0
        : ['Recording', 'Playing', 'Overdubbing'].includes(track.state);
      if (eligible && (switches & (1 << index)) !== 0) {
        if (action === 'play' && rc505?.tracks[index]?.playMode === 1) {
          // Match Rc505Transport::allMask. The callback handles switching an active SINGLE.
          if (selectedSingle) continue;
          selectedSingle = true;
        }
        if (!rc505 && before.nativeMemory.loopSync[index]) {
          throw new Error(`ALL ${action.toUpperCase()} is not available while Track ${index + 1} has LOOP SYNC enabled.`);
        }
        trackMask |= 1 << index;
        if (action === 'stop' && track.state === 'Recording') {
          const token = before.nativeRecordingTempoTokens?.[index];
          if (token?.trackId !== index + 1 || token.valid !== true || !Number.isFinite(token.bpm) ||
              token.bpm! < 40 || token.bpm! > 300 || !Number.isSafeInteger(token.revision) || token.revision < 0) {
            throw new Error(`ALL STOP cannot preserve Track ${index + 1} take tempo; its Native recording token is unavailable.`);
          }
          provenanceMask |= 1 << index;
          provenanceBpm[index] = token.bpm!;
          provenanceRevisions[index] = token.revision;
          recordingTempoTokens[index] = { bpm: token.bpm!, revision: token.revision };
        }
      }
    }
    if (rc505 && trackMask === 0) return { ...before, nativeTransportBatchNoTargets: true };
    if (!rc505 && (trackMask & (trackMask - 1)) === 0) throw new Error(`ALL ${action.toUpperCase()} requires at least two eligible Native tracks.`);
    if (!Number.isSafeInteger(before.sampleRate) || before.sampleRate <= 0 ||
        !Number.isSafeInteger(before.bufferFrames) || before.bufferFrames <= 0) {
      throw new Error('Native status lacks an audio frame clock; ALL was not submitted.');
    }
    // The status sample may have been captured as early as GET start. Budget
    // its full age plus another observed RTT for the POST, then four render
    // blocks for callback/HTTP jitter. No clamp: stale measurements fail closed.
    const statusAgeMs = performance.now() - clockStarted;
    const leadMs = statusAgeMs + statusRoundTripMs + 4 * before.bufferFrames * 1000 / before.sampleRate;
    if (!Number.isFinite(leadMs) || statusRoundTripMs < 0 || statusAgeMs < statusRoundTripMs || leadMs > 250) {
      throw new Error('Native ALL clock observation is too old for low-latency scheduling; no batch was submitted. Retry after the bridge responds promptly.');
    }
    const leadFrames = Math.ceil(leadMs * before.sampleRate / 1000 / before.bufferFrames) * before.bufferFrames;
    if (!Number.isFinite(leadFrames) || leadFrames * 1000 / before.sampleRate > 250) {
      throw new Error('Native ALL clock observation is too old for low-latency scheduling; no batch was submitted. Retry after the bridge responds promptly.');
    }
    const earliestFrame = sampleFrame! + leadFrames;
    if (!Number.isSafeInteger(earliestFrame) || earliestFrame <= sampleFrame!) throw new Error('Native ALL target frame is outside the safe integer range.');
    let absoluteFrame = earliestFrame;
    if (action === 'play' && before.rc505NextStartFrame !== undefined) {
      const starts = before.rc505NextStartFrame;
      if (!Array.isArray(starts) || starts.length !== 5 || !starts.every(frame => Number.isSafeInteger(frame) && frame >= 0)) {
        throw new Error('Native ALL start requires five valid alignment frames.');
      }
      // Keep one exact batch receipt. The 250 ms limit applies to the age of
      // the clock observation, not to the wait for a musical boundary.
      const aligned = Math.max(...starts.map((frame, index) => (trackMask & (1 << index)) ? frame : 0));
      if (aligned && aligned < earliestFrame) {
        throw new Error('Native ALL start boundary is too close for safe scheduling. Retry on the next boundary.');
      }
      if (aligned) absoluteFrame = aligned;
    }
    const intentId = createNativeRhythmIntentId();
    const unknownReceipt: NativeTransportBatchReceipt = { batchId: null, trackMask, action, intentId,
      hostIncarnationId, absoluteFrame, revisions: [0, 0, 0, 0, 0], recordingTempoTokens };
    // A lost response must remain recoverable across reload before any POST.
    const serializedReceipt = JSON.stringify(unknownReceipt);
    try {
      const storage = globalThis.sessionStorage;
      if (!storage) throw new Error('sessionStorage is unavailable');
      storage.setItem(NativeBridgeClient.pendingBatchStorageKey, serializedReceipt);
      if (storage.getItem(NativeBridgeClient.pendingBatchStorageKey) !== serializedReceipt) {
        throw new Error('sessionStorage did not retain the exact identity');
      }
    } catch (error) {
      throw new Error(`Native ALL identity could not be persisted; no batch was sent. ${error instanceof Error ? error.message : String(error)}`);
    }
    this.pendingNativeTransportBatch = unknownReceipt;
    let accepted: NativeStatus;
    try {
      accepted = await this.request<NativeStatus>('/v1/transport/batch-schedule', { method: 'POST',
        body: JSON.stringify({ hostIncarnationId, intentId, action, expectedSampleFrame: sampleFrame,
          absoluteFrame, trackMask, expectedStates, expectedScheduleRevisions, expectedStopRevisions,
          provenanceBpm, provenanceRevisions, provenanceMask }) });
    } catch (error) {
      if (error instanceof NativeBridgeHttpError && error.status >= 400 && error.status < 500) {
        this.setPendingNativeTransportBatch(null);
        throw error;
      }
      const status = error instanceof NativeBridgeRequestTimeoutError ? error.reconciledStatus : await this.tryGetStatus();
      const discovered = status ? this.discoverBatchReceipt(status, unknownReceipt, expectedScheduleRevisions) : null;
      if (!discovered) {
        this.setPendingNativeTransportBatch(unknownReceipt);
        throw new NativeTransportBatchOutcomeUnknownError(unknownReceipt, status, error);
      }
      this.setPendingNativeTransportBatch(discovered);
      return this.waitForNativeTransportBatch(discovered, status ?? this.latestStatus ?? before);
    }
    const discovered = this.discoverBatchReceipt(accepted, unknownReceipt, expectedScheduleRevisions);
    if (!discovered || accepted.nativeLoopFrameScheduling?.acceptedBatchId !== discovered.batchId ||
        accepted.nativeLoopFrameScheduling.acceptedBatchMask !== trackMask ||
        accepted.nativeLoopFrameScheduling.acceptedBatchIntentId !== intentId) {
      this.setPendingNativeTransportBatch(unknownReceipt);
      throw new NativeTransportBatchOutcomeUnknownError(unknownReceipt, accepted,
        new Error('Native host response did not bind the exact ALL batch identity and per-track revisions.'));
    }
    this.setPendingNativeTransportBatch(discovered);
    return this.waitForNativeTransportBatch(discovered, accepted);
  }

  public async reconcilePendingNativeTransportBatch(): Promise<NativeStatus> {
    if (this.invalidBatchReceipt) throw new Error('The retained Native ALL receipt is invalid; no recovery action was submitted.');
    let receipt = this.pendingNativeTransportBatch;
    const status = await this.getStatus();
    if (!receipt) {
      if (!isNativeHostIncarnationId(status.hostIncarnationId)) throw new NativeTransportBatchOutcomeUnknownError(
        { batchId: null, trackMask: 0, action: 'stop', intentId: '', hostIncarnationId: '', absoluteFrame: 0,
          revisions: [], recordingTempoTokens: [] }, status,
        new Error('Native status cannot bind a batch to a host incarnation.'),
      );
      const candidates = (status.nativeLoopFrameScheduling?.requests ?? []).filter(item =>
        Number.isSafeInteger(item?.batchId) && item.batchId! > 0 && item.batchMask !== undefined && item.batchMask !== 0 &&
        item.requestedRevision > 0 && item.appliedRevision !== item.requestedRevision &&
        item.cancelledRevision !== item.requestedRevision && item.faultRevision !== item.requestedRevision);
      const unique = [...new Set(candidates.map(item => item.batchId))];
      if (unique.length !== 1) return status;
      const first = candidates[0]!;
      const action = first.requestedAction;
      if (action !== 'play' && action !== 'stop') throw new Error('Native batch receipt has an unsupported action.');
      const template: NativeTransportBatchReceipt = { batchId: first.batchId!, trackMask: first.batchMask!, action,
        intentId: first.requestedIntentId, hostIncarnationId: status.hostIncarnationId, absoluteFrame: first.requestedAbsoluteFrame,
        revisions: [0, 0, 0, 0, 0], recordingTempoTokens: [null, null, null, null, null] };
      receipt = this.discoverBatchReceipt(status, template, [0, 0, 0, 0, 0]);
      if (!receipt) throw new NativeTransportBatchOutcomeUnknownError(template, status,
        new Error('Current Native status does not contain a complete, unique batch receipt; no action was retried.'));
      this.setPendingNativeTransportBatch(receipt);
    }
    if (status.hostIncarnationId !== receipt.hostIncarnationId &&
        !(receipt.tempoHandoff && receipt.tempoHandoff.every(item => item === null || item.released))) {
      throw new NativeTransportBatchOutcomeUnknownError(receipt, status,
        new Error('Native host incarnation changed; the old batch cannot be replayed against this host.'));
    }
    if (receipt.tempoHandoff && receipt.batchId !== null) {
      return { ...status, nativeTransportBatchAcknowledgement: {
        batchId: receipt.batchId, action: receipt.action, trackMask: receipt.trackMask, intentId: receipt.intentId,
        appliedAbsoluteFrame: receipt.absoluteFrame, revisions: [...receipt.revisions],
        stopRevisions: [...receipt.acknowledgedStopRevisions!],
        recordingTempoTokens: receipt.recordingTempoTokens.map(token => token ? { ...token } : null),
      } };
    }
    if (receipt.batchId === null) {
      const discovered = this.discoverBatchReceipt(status, receipt, [0, 0, 0, 0, 0]);
      if (!discovered) throw new NativeTransportBatchOutcomeUnknownError(receipt, status,
        new Error('No exact accepted intent is present in Native status; outcome remains unknown and no batch was replayed.'));
      receipt = discovered;
      this.setPendingNativeTransportBatch(receipt);
    }
    return this.waitForNativeTransportBatch(receipt, status);
  }

  public async cancelNativeTransportBatch(receipt = this.pendingNativeTransportBatch): Promise<NativeStatus> {
    if (!receipt || receipt.batchId === null || !isNativeHostIncarnationId(receipt.hostIncarnationId)) {
      throw new Error('Native ALL cancellation requires a complete host-bound batch receipt.');
    }
    const status = await this.request<NativeStatus>('/v1/transport/batch-cancel', { method: 'POST',
      body: JSON.stringify({ hostIncarnationId: receipt.hostIncarnationId, batchId: receipt.batchId,
        trackMask: receipt.trackMask, intentId: receipt.intentId, revisions: receipt.revisions }) });
    return this.waitForNativeTransportBatch(receipt, status, true);
  }

  private async tryGetStatus(): Promise<NativeStatus | null> {
    try { return await this.getStatus(); } catch { return null; }
  }

  private setPendingNativeTransportBatch(receipt: NativeTransportBatchReceipt | null): void {
    this.pendingNativeTransportBatch = receipt;
    try {
      if (receipt) globalThis.sessionStorage?.setItem(NativeBridgeClient.pendingBatchStorageKey, JSON.stringify(receipt));
      else globalThis.sessionStorage?.removeItem(NativeBridgeClient.pendingBatchStorageKey);
    } catch { /* Storage failure never authorizes replay; keep the live receipt. */ }
  }

  private discoverBatchReceipt(status: NativeStatus, template: NativeTransportBatchReceipt,
      baselineRevisions: readonly number[]): NativeTransportBatchReceipt | null {
    if (status.hostIncarnationId !== template.hostIncarnationId) return null;
    const requests = status.nativeLoopFrameScheduling?.requests;
    if (!Array.isArray(requests) || requests.length !== 5) return null;
    const revisions = [0, 0, 0, 0, 0];
    let seenMask = 0;
    let batchId = template.batchId;
    const recordingTempoTokens = [...template.recordingTempoTokens];
    for (let index = 0; index < 5; index += 1) {
      if ((template.trackMask & (1 << index)) === 0) continue;
      const item = requests[index];
      if (!item || item.requestedIntentId !== template.intentId || item.requestedAction !== template.action ||
          item.requestedAbsoluteFrame !== template.absoluteFrame || item.batchMask !== template.trackMask ||
          !Number.isSafeInteger(item.batchId) || item.batchId! <= 0 ||
          !Number.isSafeInteger(item.requestedRevision) || item.requestedRevision <= (baselineRevisions[index] ?? 0) ||
          (batchId !== null && item.batchId !== batchId)) return null;
      batchId = item.batchId!;
      revisions[index] = item.requestedRevision;
      if (!recordingTempoTokens[index] && item.provenanceValid === true && Number.isFinite(item.provenanceBpm) &&
          Number.isSafeInteger(item.provenanceRevision)) {
        recordingTempoTokens[index] = { bpm: item.provenanceBpm!, revision: item.provenanceRevision! };
      }
      seenMask |= 1 << index;
    }
    return seenMask === template.trackMask && batchId !== null
      ? { ...template, batchId, revisions, recordingTempoTokens } : null;
  }

  private async waitForNativeTransportBatch(receipt: NativeTransportBatchReceipt, initialStatus: NativeStatus,
      expectCancelled = false): Promise<NativeStatus> {
    if (receipt.batchId === null || initialStatus.hostIncarnationId !== receipt.hostIncarnationId) {
      throw new NativeTransportBatchOutcomeUnknownError(receipt, initialStatus,
        new Error('Native batch receipt is not bound to the current host incarnation.'));
    }
    const body = JSON.stringify({ hostIncarnationId: receipt.hostIncarnationId, batchId: receipt.batchId,
      trackMask: receipt.trackMask, intentId: receipt.intentId, revisions: receipt.revisions });
    const pollDelay = callbackPollDelay();
    let currentStatus = initialStatus;
    for (;;) {
      let receiptStatus: { ok: boolean; state?: number; batchId?: number; trackMask?: number; intentId?: string;
        hostIncarnationId?: string; members?: Array<{ trackId: number; revision: number; action: string;
          requestedAbsoluteFrame: number; stopRevision: number; appliedRevision: number; appliedAbsoluteFrame: number;
          appliedContentRevision: number; cancelledRevision: number; faultRevision: number; fault: number }> };
      try { receiptStatus = await this.request('/v1/transport/batch-status', { method: 'POST', body }); }
      catch (error) {
        const reconciled = await this.tryGetStatus();
        throw new NativeTransportBatchOutcomeUnknownError(receipt, reconciled ?? currentStatus, error);
      }
      if (receiptStatus.batchId !== receipt.batchId || receiptStatus.trackMask !== receipt.trackMask ||
          receiptStatus.intentId !== receipt.intentId || receiptStatus.hostIncarnationId !== receipt.hostIncarnationId ||
          !Array.isArray(receiptStatus.members) || receiptStatus.members.length !== (receipt.trackMask.toString(2).replace(/0/g, '').length)) {
        throw new NativeTransportBatchOutcomeUnknownError(receipt, currentStatus,
          new Error('Native batch status does not match every member of the accepted identity.'));
      }
      const memberIds = new Set(receiptStatus.members.map(member => member.trackId));
      const allApplied = memberIds.size === receiptStatus.members.length && receiptStatus.members.every(member =>
        Number.isInteger(member.trackId) && member.trackId >= 1 && member.trackId <= 5 &&
        (receipt.trackMask & (1 << (member.trackId - 1))) !== 0 && member.action === receipt.action &&
        member.requestedAbsoluteFrame === receipt.absoluteFrame && member.revision === receipt.revisions[member.trackId - 1] &&
        member.appliedRevision === member.revision && member.appliedAbsoluteFrame === receipt.absoluteFrame &&
        (!receipt.recordingTempoTokens[member.trackId - 1] || member.stopRevision > 0 &&
          Number.isSafeInteger(member.appliedContentRevision) && member.appliedContentRevision > 0));
      if (expectCancelled && receiptStatus.state === 4) {
        this.setPendingNativeTransportBatch(null);
        return currentStatus;
      }
      if (receiptStatus.state === 5 && allApplied) {
        let acknowledged: NativeStatus;
        try { acknowledged = await this.getStatus(); }
        catch (error) { throw new NativeTransportBatchOutcomeUnknownError(receipt, currentStatus, error); }
        if (acknowledged.hostIncarnationId !== receipt.hostIncarnationId) {
          throw new NativeTransportBatchOutcomeUnknownError(receipt, acknowledged,
            new Error('Native host restarted after the batch ACK.'));
        }
        if (receipt.recordingTempoTokens.some(Boolean)) {
          if (!receipt.tempoHandoff) {
            const handoff = receipt.recordingTempoTokens.map((token, index) => {
              if (!token) return null;
              const member = receiptStatus.members!.find(value => value.trackId === index + 1);
              if (!member || !Number.isSafeInteger(member.appliedContentRevision) || member.appliedContentRevision <= 0)
                throw new NativeTransportBatchOutcomeUnknownError(receipt, acknowledged,
                  new Error(`Track ${index + 1} has no exact committed take revision in its batch receipt.`));
              return { contentRevision: member.appliedContentRevision, stopRevision: member.stopRevision,
                confirmed: false, superseded: false, rejected: false, releaseStarted: false, released: false };
            });
            const acknowledgedStopRevisions = [0, 0, 0, 0, 0].map((_, index) =>
              receiptStatus.members!.find(member => member.trackId === index + 1)?.stopRevision ?? 0);
            if (acknowledgedStopRevisions.some((revision, index) => (receipt.trackMask & (1 << index)) !== 0 &&
                (!Number.isSafeInteger(revision) || revision <= 0)))
              throw new NativeTransportBatchOutcomeUnknownError(receipt, acknowledged, new Error('Batch STOP revisions are incomplete.'));
            this.retainBatchTempoHandoff({ ...receipt, tempoHandoff: handoff, acknowledgedStopRevisions });
          }
        } else this.setPendingNativeTransportBatch(null);
        return { ...acknowledged, nativeTransportBatchAcknowledgement: {
          batchId: receipt.batchId, action: receipt.action, trackMask: receipt.trackMask, intentId: receipt.intentId,
          appliedAbsoluteFrame: receipt.absoluteFrame, revisions: [...receipt.revisions],
          stopRevisions: [0, 0, 0, 0, 0].map((_, index) =>
            receiptStatus.members!.find(member => member.trackId === index + 1)?.stopRevision ?? 0),
          recordingTempoTokens: receipt.recordingTempoTokens.map(token => token ? { ...token } : null),
        } };
      }
      if (receiptStatus.state === 6 || receiptStatus.state === 4) {
        this.setPendingNativeTransportBatch(null);
        throw new Error(`Native ALL ${receipt.action.toUpperCase()} batch reached terminal state ${receiptStatus.state}; inspect every track before another command.`);
      }
      const delay = pollDelay(currentStatus, receipt.absoluteFrame);
      if (!delay) throw new NativeTransportBatchOutcomeUnknownError(receipt, currentStatus,
        new Error('Timed out waiting for every member callback acknowledgement; do not replay the batch.'));
      await new Promise(resolve => setTimeout(resolve, delay));
      currentStatus = await this.getStatus();
    }
  }

  public getOneShot(trackId: number): boolean | null {
    assertNativeTrackId(trackId);
    const value = this.latestStatus?.nativeTracks?.find((track) => track.trackId === trackId)?.loopTransportAppliedOneShot;
    return typeof value === 'boolean' ? value : null;
  }

  /** Writes once and returns only after the Native audio callback has applied the requested revision. */
  public async setTrackFxApply(trackId: number, enabled: boolean): Promise<NativeStatus> {
    assertNativeTrackId(trackId);
    if (typeof enabled !== 'boolean') throw new TypeError('Native Track FX apply must be a boolean.');
    try {
      const status = await this.request<NativeStatus>('/v1/native-track-fx/apply', {
        method: 'POST',
        body: JSON.stringify({ trackId, enabled }),
      });
      const apply = status.nativeFx?.trackFxApply?.find((item) => item.trackId === trackId);
      if (status.nativeFx?.trackFxApplyAvailable !== true || !apply ||
          apply.requested !== enabled || apply.applied !== enabled ||
          !Number.isSafeInteger(apply.requestedRevision) || apply.requestedRevision <= 0 ||
          !Number.isSafeInteger(apply.appliedRevision) || apply.appliedRevision !== apply.requestedRevision ||
          apply.controlFaulted !== false) {
        throw new NativeTrackFxApplyAcknowledgementError(
          `Native status did not confirm callback application of Track ${trackId} FX apply.`, status,
        );
      }
      return status;
    } catch (error) {
      if (error instanceof NativeBridgeRequestTimeoutError) {
        // request() already performed its one status readback after timing out.
        throw new NativeTrackFxApplyAcknowledgementError(error.message, error.reconciledStatus);
      }
      if (error instanceof NativeTrackFxApplyAcknowledgementError && error.reconciledStatus) throw error;

      // HTTP 504 and transport errors can leave the command outcome uncertain.
      // Reconcile once, and never replay the write.
      let status: NativeStatus | null = null;
      try { status = await this.getStatus(); } catch { /* Preserve the original write failure. */ }
      throw new NativeTrackFxApplyAcknowledgementError(
        error instanceof Error ? error.message : String(error), status,
      );
    }
  }

  /** Upload a validated v1 archive with its operation-start host revision. */
  public async beginProjectArchiveImport(archive: ArrayBuffer | Uint8Array, expectedProjectContentRevision: number,
      expectedHostIncarnationId: string, operationId: string): Promise<NativeProjectImportAcceptance> {
    const bytes = archive instanceof Uint8Array ? archive : new Uint8Array(archive);
    if (bytes.byteLength < 12 || bytes.byteLength > PROJECT_ARCHIVE_LIMITS.maxArchiveBytes) {
      throw new RangeError('Native project archive is empty or exceeds the supported archive-size limit.');
    }
    if (!(bytes.buffer instanceof ArrayBuffer)) {
      throw new TypeError('Native project archive input must be backed by a regular ArrayBuffer.');
    }
    if (!Number.isSafeInteger(expectedProjectContentRevision) || expectedProjectContentRevision < 0) {
      throw new RangeError('Native project import requires a valid operation-start content revision.');
    }
    if (!isNativeHostIncarnationId(expectedHostIncarnationId)) {
      throw new RangeError('Native project import requires a valid operation-start host incarnation ID.');
    }
    if (!/^[0-9a-f]{32}$/i.test(operationId)) throw new RangeError('Native project import requires its persisted 128-bit operation ID.');
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/v1/project/import?expectedContentRevision=${expectedProjectContentRevision}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Native-Host-Incarnation': expectedHostIncarnationId,
          'X-Native-Operation-Id': operationId },
        // Fetch supports ArrayBufferView request bodies. TS 5.9's DOM type is
        // narrower for Uint8Array<ArrayBufferLike>; validated project inputs
        // are ordinary ArrayBuffers, so preserve the view without another
        // full-size copy of a potentially large PCM archive.
        body: bytes as unknown as Uint8Array<ArrayBuffer>,
      });
    } catch (error) {
      throw new NativeProjectImportOutcomeUnknownError(
        new Error(`Native bridge is unreachable at ${this.baseUrl}: ${error instanceof Error ? error.message : String(error)}`),
      );
    }
    if (!response.ok) throw await this.readHttpError(response, 'Native project archive import was rejected');
    let payload: unknown;
    try { payload = await response.json(); }
    catch { throw new NativeProjectImportOutcomeUnknownError('Native bridge returned invalid project-import JSON.'); }
    if (!isObject(payload) || payload.ok !== true || !Number.isSafeInteger(payload.generation) ||
        (payload.generation as number) <= 0) {
      throw new NativeProjectImportOutcomeUnknownError('Native bridge returned an invalid project-import generation.');
    }
    if (!isNativeHostIncarnationId(payload.hostIncarnationId)) {
      throw new NativeProjectImportIndeterminateError(payload.generation as number,
        'The import was accepted by a host that did not identify its incarnation; keep the recovery snapshot and do not retry.');
    }
    if (payload.operationId !== operationId) throw new NativeProjectImportIndeterminateError(payload.generation as number,
      'The Native host acknowledged a different operation ID; keep the recovery snapshot and do not retry.');
    return { generation: payload.generation as number, hostIncarnationId: payload.hostIncarnationId, operationId };
  }

  public async getProjectArchiveImportStatusByOperationId(operationId: string, hostIncarnationId: string): Promise<NativeProjectImportStatus> {
    if (!/^[0-9a-f]{32}$/i.test(operationId) || !isNativeHostIncarnationId(hostIncarnationId)) {
      throw new RangeError('Operation status requires a valid operation ID and host incarnation.');
    }
    const payload = await this.request<BridgeResponse>(`/v1/project/import/status-by-operation?operationId=${operationId}`, {
      headers: { 'X-Native-Host-Incarnation': hostIncarnationId },
    });
    const generation = isObject(payload) ? payload.generation : undefined;
    const status = await this.validateProjectImportStatusPayload(payload, generation);
    if (!isObject(payload) || payload.operationId !== operationId || payload.hostIncarnationId !== hostIncarnationId ||
        typeof payload.archiveSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(payload.archiveSha256) ||
        !Number.isSafeInteger(payload.expectedProjectContentRevision) || (payload.expectedProjectContentRevision as number) < 0) {
      throw new Error('Native bridge returned an invalid operation status binding.');
    }
    return { ...status, operationId, archiveSha256: payload.archiveSha256,
      expectedProjectContentRevision: payload.expectedProjectContentRevision as number };
  }

  public async commitPreparedMemory(generation: number, hostIncarnationId: string): Promise<void> {
    if (!Number.isSafeInteger(generation) || generation <= 0) throw new RangeError('Memory generation must be a positive safe integer.');
    if (!isNativeHostIncarnationId(hostIncarnationId)) throw new RangeError('Memory commit requires a valid host incarnation ID.');
    await this.request(`/v1/project/import/commit`, {
      method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-Native-Host-Incarnation': hostIncarnationId }, body: String(generation),
    });
  }

  public async getProjectArchiveImportStatus(generation: number): Promise<NativeProjectImportStatus> {
    if (!Number.isSafeInteger(generation) || generation <= 0) throw new RangeError('Project import generation must be a positive safe integer.');
    const payload = await this.request<BridgeResponse>(`/v1/project/import/status?generation=${generation}`);
    return this.validateProjectImportStatusPayload(payload, generation);
  }

  private validateProjectImportStatusPayload(payload: BridgeResponse, expectedGeneration: unknown): NativeProjectImportStatus {
    const hostImportStates = ['prepared', 'pending', 'claimed', 'committed', 'cancelled'] as const;
    if (!isObject(payload) || payload.ok !== true || !Number.isSafeInteger(expectedGeneration) || payload.generation !== expectedGeneration ||
        !hostImportStates.includes(payload.state as typeof hostImportStates[number]) ||
        (payload.hostIncarnationId !== undefined && !isNativeHostIncarnationId(payload.hostIncarnationId)) ||
        (payload.error !== undefined && typeof payload.error !== 'string') ||
        (payload.projectContentRevision !== undefined && (!Number.isSafeInteger(payload.projectContentRevision) ||
          (payload.projectContentRevision as number) < 0)) ||
        (payload.state === 'committed' && !Number.isSafeInteger(payload.projectContentRevision))) {
      throw new Error('Native bridge returned an invalid project-import status.');
    }
    return {
      ok: true,
      generation: expectedGeneration as number,
      state: payload.state as NativeProjectImportState,
      ...(isNativeHostIncarnationId(payload.hostIncarnationId) ? { hostIncarnationId: payload.hostIncarnationId } : {}),
      ...(typeof payload.error === 'string' && payload.error.length > 0 ? { error: payload.error } : {}),
      ...(Number.isSafeInteger(payload.projectContentRevision)
        ? { projectContentRevision: payload.projectContentRevision as number } : {}),
    };
  }

  public async cancelProjectArchiveImport(generation: number, hostIncarnationId: string): Promise<void> {
    if (!Number.isSafeInteger(generation) || generation <= 0) throw new RangeError('Project import generation must be a positive safe integer.');
    if (!isNativeHostIncarnationId(hostIncarnationId)) throw new RangeError('Project import cancellation requires a valid host incarnation ID.');
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/v1/project/import/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8', 'X-Native-Host-Incarnation': hostIncarnationId },
        body: JSON.stringify({ generation }),
      });
    } catch (error) {
      throw new Error(`Native bridge is unreachable at ${this.baseUrl}: ${error}`);
    }
    // A 409 can mean the callback has claimed the transaction. Callers must
    // poll status and must never treat that response as a completed cancel.
    if (!response.ok && response.status !== 409) throw await this.readHttpError(response, 'Native project import cancellation failed');
  }

  /** Wait for callback commit; cancellation only succeeds while the generation is pending. */
  public async waitForProjectArchiveImport(
    generation: number,
    expectedHostIncarnationId: string,
    timeoutMs = 10_000,
    operationStillCurrent: () => boolean = () => true,
  ): Promise<NativeProjectImportStatus> {
    if (!isNativeHostIncarnationId(expectedHostIncarnationId)) {
      throw new RangeError('Project import polling requires its accepted host incarnation ID.');
    }
    const readStatus = async (): Promise<NativeProjectImportStatus> => {
      try {
        const status = await this.getProjectArchiveImportStatus(generation);
        if (!isNativeHostIncarnationId(status.hostIncarnationId) || status.hostIncarnationId !== expectedHostIncarnationId) {
          return { ...status, state: 'unavailable', hostIncarnationMismatch: true };
        }
        return status;
      } catch (error) {
        // Once the upload has returned a generation, a lost bridge response
        // cannot prove rollback: the audio callback may still commit it.
        throw new NativeProjectImportIndeterminateError(generation, error);
      }
    };
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const status = await readStatus();
      if (status.state === 'committed' || status.state === 'cancelled' || status.state === 'unavailable') return status;
      // A project operation can become stale after the archive has been
      // accepted but before the audio callback claims it. Cancel only while
      // the host still reports Pending; a claimed generation is never treated
      // as cancelled or rolled back by the client.
      if (status.state === 'pending' && !operationStillCurrent()) {
        try {
          await this.cancelProjectArchiveImport(generation, expectedHostIncarnationId);
        } catch (error) {
          throw new NativeProjectImportIndeterminateError(generation, error);
        }
        const afterCancel = await readStatus();
        if (afterCancel.state === 'committed' || afterCancel.state === 'cancelled') return afterCancel;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    }
    const latest = await readStatus();
    if (latest.state === 'committed' || latest.state === 'cancelled' || latest.state === 'unavailable') return latest;
    if (latest.state === 'pending') {
      try {
        await this.cancelProjectArchiveImport(generation, expectedHostIncarnationId);
      } catch (error) {
        throw new NativeProjectImportIndeterminateError(generation, error);
      }
      const afterCancel = await readStatus();
      if (afterCancel.state === 'committed' || afterCancel.state === 'cancelled') return afterCancel;
    }
    // Once claimed, cancellation cannot safely release callback-owned memory.
    // Keep the generation visible so the caller can poll instead of retrying.
    throw new NativeProjectImportIndeterminateError(generation);
  }

  /** Gets the small loop description before requesting any rendered PCM bytes. */
  public async getTrackMetadata(trackId = 1): Promise<NativeTrackMetadata> {
    assertNativeTrackId(trackId);
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/v1/export/track-metadata?trackId=${trackId}`, { method: 'GET' });
    } catch (error) {
      throw new Error(`Native bridge is unreachable at ${this.baseUrl}: ${error}`);
    }
    if (!response.ok) throw await this.readHttpError(response, 'Native track metadata request failed');

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new Error('Native bridge returned invalid track metadata JSON.');
    }
    if (!isObject(payload) || payload.ok !== true || payload.trackId !== trackId ||
        !Number.isInteger(payload.sampleRate) || (payload.sampleRate as number) < 8_000 || (payload.sampleRate as number) > 192_000 ||
        !Number.isSafeInteger(payload.frameCount) || (payload.frameCount as number) <= 0 || payload.channels !== 2 ||
        (payload.originalTempoBpm !== undefined && payload.originalTempoBpm !== null &&
          (typeof payload.originalTempoBpm !== 'number' || !Number.isFinite(payload.originalTempoBpm) || payload.originalTempoBpm < 40 || payload.originalTempoBpm > 300))) {
      throw new Error('Native bridge returned invalid HQ render track metadata.');
    }
    return {
      trackId,
      sampleRate: payload.sampleRate as number,
      frameCount: payload.frameCount as number,
      channels: 2,
      // Older Native hosts omit this field. Treat that protocol generation as
      // unknown provenance instead of inferring a tempo from current state.
      originalTempoBpm: payload.originalTempoBpm === undefined ? null : payload.originalTempoBpm as number | null,
      ...(Number.isSafeInteger(payload.contentRevision) && (payload.contentRevision as number) >= 0
        ? { contentRevision: payload.contentRevision as number } : {}),
    };
  }

  /** Requests rendered interleaved Float32LE PCM from the Native Rubber Band renderer. */
  public async renderHqTrack(
    trackId: number,
    options: NativeHqRenderOptions,
    expectedMetadata?: NativeTrackMetadata,
  ): Promise<NativeHqRenderResult> {
    assertNativeTrackId(trackId);
    if (!Number.isFinite(options.semitones) || options.semitones < -24 || options.semitones > 24) {
      throw new RangeError('semitones must be between -24 and +24');
    }
    if (!Number.isFinite(options.playbackRate) || options.playbackRate < 0.5 || options.playbackRate > 2) {
      throw new RangeError('playbackRate must be between 0.5 and 2');
    }
    if (options.engine !== 'R2' && options.engine !== 'R3') {
      throw new TypeError('Native HQ engine must be R2 or R3.');
    }
    if (!Number.isSafeInteger(options.memoryBudgetBytes) || options.memoryBudgetBytes <= 0) {
      throw new RangeError('HQ WAV export memory budget must be a positive safe integer number of bytes');
    }
    if (options.format !== 'pcm16' && options.format !== 'pcm24' && options.format !== 'float32') {
      throw new TypeError(`Unsupported WAV sample format: ${String(options.format)}`);
    }

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/v1/export/hq-render?trackId=${trackId}`, {
        method: 'POST',
        // text/plain is a CORS-safelisted content type. The bridge parses the
        // JSON body itself; avoiding a JSON preflight keeps this local-host
        // endpoint usable from the app's separate origin without OPTIONS.
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify(options),
      });
    } catch (error) {
      throw new Error(`Native bridge is unreachable at ${this.baseUrl}: ${error}`);
    }
    if (!response.ok) throw await this.readHttpError(response, 'Native HQ render request failed');

    const sampleRateHeader = response.headers.get('X-Native-Loop-Sample-Rate');
    const frameCountHeader = response.headers.get('X-Native-Loop-Frame-Count');
    const channelsHeader = response.headers.get('X-Native-Loop-Channels');
    const latencyHeader = response.headers.get('X-Native-HQ-Latency-Samples');
    const sampleRate = Number(sampleRateHeader);
    const frameCount = Number(frameCountHeader);
    const channels = Number(channelsHeader);
    const sampleFormat = response.headers.get('X-Native-Loop-Sample-Format');
    const returnedEngine = response.headers.get('X-Native-HQ-Engine');
    const latencySamples = Number(latencyHeader);
    if (sampleRateHeader == null || frameCountHeader == null || channelsHeader == null || latencyHeader == null ||
        !Number.isInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 192_000 ||
        !Number.isSafeInteger(frameCount) || frameCount <= 0 || channels !== 2 ||
        sampleFormat !== 'float32le' || returnedEngine !== options.engine || latencySamples !== 0) {
      await cancelResponseBody(response);
      throw new Error('Native HQ renderer returned invalid output metadata or engine headers.');
    }
    if (expectedMetadata && (sampleRate !== expectedMetadata.sampleRate ||
        frameCount !== Math.ceil(expectedMetadata.frameCount / options.playbackRate) || channels !== expectedMetadata.channels)) {
      await cancelResponseBody(response);
      throw new Error('Native HQ renderer output does not match the admitted loop metadata and playback rate.');
    }

    const bytes = await response.arrayBuffer();
    const sampleCount = frameCount * channels;
    if (!Number.isSafeInteger(sampleCount) || bytes.byteLength !== sampleCount * Float32Array.BYTES_PER_ELEMENT) {
      throw new Error('Native HQ renderer returned a truncated or oversized PCM response.');
    }
    const isLittleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
    let samples: Float32Array;
    if (isLittleEndian) {
      samples = new Float32Array(bytes);
    } else {
      const view = new DataView(bytes);
      samples = new Float32Array(sampleCount);
      for (let sample = 0; sample < sampleCount; sample += 1) {
        samples[sample] = view.getFloat32(sample * Float32Array.BYTES_PER_ELEMENT, true);
      }
    }
    return { trackId, sampleRate, frameCount, channels: 2, samples, engine: options.engine, latencySamples: 0 };
  }

  public async getLoopSnapshot(
    trackId = 1,
    beforeRead?: (metadata: NativeLoopSnapshotMetadata) => void,
  ): Promise<NativeLoopSnapshot> {
    if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5) {
      throw new RangeError('Native track ID must be an integer between 1 and 5.');
    }
    let response: Response;
    try {
      // Keep this a simple GET so the loopback bridge does not require a CORS
      // preflight. The bridge exposes only the four metadata headers below to
      // trusted loopback app origins.
      const trackQuery = trackId === 1 ? '' : `?trackId=${trackId}`;
      response = await fetch(`${this.baseUrl}/v1/export/loop-snapshot${trackQuery}`, { method: 'GET' });
    } catch (error) {
      throw new Error(`Native bridge is unreachable at ${this.baseUrl}: ${error}`);
    }

    if (!response.ok) {
      let message = `Native loop snapshot request failed with HTTP ${response.status}.`;
      try {
        const payload = await response.json() as BridgeResponse;
        if (payload.error) message = payload.error;
      } catch {
        // Retain the status-based message for a non-JSON bridge error.
      }
      throw new Error(message);
    }

    const sampleRate = Number(response.headers.get('X-Native-Loop-Sample-Rate'));
    const frameCount = Number(response.headers.get('X-Native-Loop-Frame-Count'));
    const channelHeader = response.headers.get('X-Native-Loop-Channels');
    const channelsValue = channelHeader == null ? 1 : Number(channelHeader);
    const channels = channelsValue === 2 ? 2 : channelsValue === 1 ? 1 : 0;
    const sampleFormat = response.headers.get('X-Native-Loop-Sample-Format');
    if (!Number.isInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 192_000 ||
        !Number.isSafeInteger(frameCount) || frameCount <= 0 || (channels !== 1 && channels !== 2) ||
        sampleFormat !== 'float32le') {
      throw new Error('Native bridge returned invalid loop snapshot metadata.');
    }

    // Native responses expose validated size metadata before their raw PCM
    // body is materialized as an ArrayBuffer. Callers can reject an over-budget
    // render here, leaving both the Native loop and the large response body
    // untouched.
    try {
      beforeRead?.({ sampleRate, frameCount, channels });
    } catch (error) {
      try {
        await response.body?.cancel();
      } catch {
        // Preserve the admission error; cancelling is only a best-effort release.
      }
      throw error;
    }

    const bytes = await response.arrayBuffer();
    const sampleCount = frameCount * channels;
    if (!Number.isSafeInteger(sampleCount) || bytes.byteLength !== sampleCount * Float32Array.BYTES_PER_ELEMENT) {
      throw new Error('Native bridge returned a truncated or oversized loop snapshot.');
    }

    const isLittleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
    let samples: Float32Array;
    if (isLittleEndian) {
      samples = new Float32Array(bytes);
    } else {
      const view = new DataView(bytes);
      samples = new Float32Array(sampleCount);
      for (let sample = 0; sample < sampleCount; sample += 1) {
        samples[sample] = view.getFloat32(sample * Float32Array.BYTES_PER_ELEMENT, true);
      }
    }

    const revisionHeader = response.headers.get('X-Native-Loop-Revision');
    const contentRevision = revisionHeader == null ? undefined : Number(revisionHeader);
    return {
      sampleRate, frameCount, channels, samples,
      ...(contentRevision !== undefined && Number.isSafeInteger(contentRevision) && contentRevision >= 0 ? { contentRevision } : {}),
    };
  }

  public async applyConfig(config: NativeConfig): Promise<NativeStatus> {
    return this.request<NativeStatus>('/v1/config/apply', {
      method: 'POST',
      body: JSON.stringify(config),
    });
  }

  public async startEngine(): Promise<NativeStatus> {
    return this.request<NativeStatus>('/v1/engine/start', { method: 'POST' });
  }

  public async stopEngine(): Promise<NativeStatus> {
    return this.request<NativeStatus>('/v1/engine/stop', { method: 'POST' });
  }

  public async setRc505Settings(values: number[], hostIncarnationId: string): Promise<NativeStatus> {
    if (!isNativeHostIncarnationId(hostIncarnationId) || !unpackRc505Settings(values)) {
      throw new RangeError('Invalid Native RC-505 settings or host identity.');
    }
    let status = await this.request<NativeStatus>('/v1/rc505-settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Native-Host-Incarnation': hostIncarnationId },
      body: JSON.stringify({ values }),
    });
    const revision = status.rc505SettingsAcceptedRevision;
    if (!Number.isSafeInteger(revision) || revision! < 0) throw new Error('Native RC-505 settings receipt is unavailable.');
    const deadline = Date.now() + NATIVE_BRIDGE_REQUEST_TIMEOUT_MS;
    for (;;) {
      if (status.hostIncarnationId !== hostIncarnationId) throw new Error('Native host changed during RC-505 settings update.');
      if (status.rc505SettingsRequestedRevision !== revision) throw new Error('Native RC-505 settings were superseded.');
      if (status.rc505SettingsAppliedRevision === revision) {
        const actual = status.rc505Settings;
        if (actual?.length !== values.length || !values.every((value, index) => actual[index] === value)) {
          throw new Error('Native RC-505 settings callback values do not match the submitted revision.');
        }
        return status;
      }
      if (Date.now() >= deadline) throw new Error('Native RC-505 settings callback acknowledgement timed out.');
      await new Promise(resolve => setTimeout(resolve, 10));
      status = await this.getStatus();
    }
  }

  public async setRecordAction(recAction: 'REC->PLAY' | 'REC->DUB'): Promise<NativeStatus> {
    if (recAction !== 'REC->PLAY' && recAction !== 'REC->DUB') throw new RangeError('Invalid REC ACTION');
    let status = await this.request<NativeStatus>('/v1/record/settings', { method: 'POST', body: JSON.stringify({ recAction }) });
    const revision = status.nativeRecordPlay?.requestedRevision;
    if (!Number.isSafeInteger(revision)) throw new Error('Native REC ACTION acknowledgement is unavailable.');
    const deadline = Date.now() + NATIVE_BRIDGE_REQUEST_TIMEOUT_MS;
    for (;;) {
      const settings = status.nativeRecordPlay;
      if (settings?.requestedRevision === revision && settings?.appliedRevision === revision && settings?.recAction === recAction) return status;
      if (Date.now() >= deadline) throw new Error('Native REC ACTION callback acknowledgement timed out; do not resend automatically.');
      await new Promise(resolve => setTimeout(resolve, 10)); status = await this.getStatus();
    }
  }

  public async setRecordSettings(settings: Partial<{recAction: 'REC->PLAY' | 'REC->DUB'; quantize: 'OFF' | 'MEASURE'}>): Promise<NativeStatus> {
    if (Object.keys(settings).length !== 1 || Object.keys(settings).some((key) => key !== 'recAction' && key !== 'quantize'))
      throw new RangeError('Invalid Native record settings.');
    if (settings.recAction !== undefined) return this.setRecordAction(settings.recAction);
    return this.request<NativeStatus>('/v1/record/settings', { method: 'POST', body: JSON.stringify(settings) });
  }

  /** Reconcile a durable settings CAS without issuing another write. */
  public reconcileNativeAutoRecSettings(status: NativeStatus | null): 'clear' | 'confirmed' | 'superseded' | 'unknown' {
    try {
      const storage = globalThis.sessionStorage;
      if (!storage) return 'unknown';
      const raw = storage.getItem(NativeBridgeClient.pendingAutoRecSettingsKey);
      if (raw === null) return 'clear';
      const receipt: unknown = JSON.parse(raw);
      if (!isObject(receipt) || !isNativeHostIncarnationId(receipt.hostIncarnationId)
        || typeof receipt.baseline !== 'number' || !Number.isSafeInteger(receipt.baseline) || receipt.baseline < 0
        || typeof receipt.enabled !== 'boolean' || typeof receipt.sensitivity !== 'number'
        || !Number.isInteger(receipt.sensitivity) || receipt.sensitivity < 1 || receipt.sensitivity > 100) return 'unknown';
      const settings = status?.nativeAutoRec?.settings;
      if (status?.hostIncarnationId !== receipt.hostIncarnationId || !settings
        || !Number.isSafeInteger(settings.appliedRevision) || settings.appliedRevision <= receipt.baseline
        || settings.requestedRevision !== settings.appliedRevision) return 'unknown';
      const result = settings.enabled === receipt.enabled && settings.sensitivity === receipt.sensitivity ? 'confirmed' : 'superseded';
      storage.removeItem(NativeBridgeClient.pendingAutoRecSettingsKey);
      if (storage.getItem(NativeBridgeClient.pendingAutoRecSettingsKey) !== null) return 'unknown';
      return result;
    } catch { return 'unknown'; }
  }

  /** Submit one CAS settings update. A lost response is indeterminate; callers must read status, never resend blindly. */
  public async setNativeAutoRecSettings(settings: { enabled: boolean; sensitivity: number }, expectedRevision: number,
    hostIncarnationId: string): Promise<NativeStatus> {
    if (typeof settings.enabled !== 'boolean' || !Number.isInteger(settings.sensitivity) || settings.sensitivity < 1 || settings.sensitivity > 100
      || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || !isNativeHostIncarnationId(hostIncarnationId)) {
      throw new RangeError('Invalid Native AUTO REC settings CAS.');
    }
    const prior = this.reconcileNativeAutoRecSettings(await this.getStatus());
    if (prior === 'unknown') throw new Error('Native AUTO REC settings outcome is unknown; GET-only reconciliation is required.');
    if (prior === 'superseded') throw new Error('Prior Native AUTO REC settings were superseded; inspect current settings.');
    if (prior === 'confirmed') throw new Error('Prior Native AUTO REC settings are confirmed; inspect current settings before another update.');
    const encoded = JSON.stringify({ hostIncarnationId, baseline: expectedRevision, ...settings });
    try {
      const storage = globalThis.sessionStorage;
      storage.setItem(NativeBridgeClient.pendingAutoRecSettingsKey, encoded);
      if (storage.getItem(NativeBridgeClient.pendingAutoRecSettingsKey) !== encoded) throw new Error('readback disagrees');
    } catch { throw new Error('Native AUTO REC settings identity could not be retained; request was not submitted.'); }
    try {
      return await this.request<NativeStatus>('/v1/record/auto-rec', {
        method: 'POST',
        headers: { 'X-Native-Host-Incarnation': hostIncarnationId },
        body: JSON.stringify({ ...settings, expectedRevision }),
      });
    } catch (error) {
      if (error instanceof NativeBridgeHttpError && error.status === 409) {
        const storage = globalThis.sessionStorage;
        if (!storage) throw new Error('Native AUTO REC settings receipt storage is unavailable.');
        if (storage.getItem(NativeBridgeClient.pendingAutoRecSettingsKey) === encoded) {
          storage.removeItem(NativeBridgeClient.pendingAutoRecSettingsKey);
          if (storage.getItem(NativeBridgeClient.pendingAutoRecSettingsKey) !== null) throw new Error('Native AUTO REC settings receipt removal failed.');
        }
      }
      throw error;
    }
  }

  private readAutoRecReceipts(): NativeAutoRecArmReceipt[] {
    let raw: string | null;
    try {
      const storage = globalThis.sessionStorage;
      if (!storage) throw new Error('session storage is absent');
      raw = storage.getItem(NativeBridgeClient.pendingAutoRecArmStorageKey);
    }
    catch { throw new Error('Native AUTO REC operation receipt storage is unavailable; no operation was submitted.'); }
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed) || parsed.some((item) => !isObject(item)
        || !['arm', 'cancel', 'stop'].includes(String(item.operation)) || typeof item.trackId !== 'number' || !Number.isInteger(item.trackId) || item.trackId < 1 || item.trackId > 5
        || !isNativeHostIncarnationId(item.hostIncarnationId) || !isNativeHostIncarnationId(item.intentId)
        || typeof item.expectedArmRevision !== 'number' || !Number.isSafeInteger(item.expectedArmRevision) || item.expectedArmRevision < 0
        || typeof item.armRevision !== 'number' || !Number.isSafeInteger(item.armRevision) || item.armRevision !== item.expectedArmRevision + 1)) {
        throw new Error('Invalid stored operation receipt.');
      }
      if (parsed.some((item) => isObject(item) && item.operation === 'stop'
        && (!isNativeHostIncarnationId(item.stopIntentId) || typeof item.expectedContentRevision !== 'number'
          || !Number.isSafeInteger(item.expectedContentRevision) || item.expectedContentRevision < 0))) throw new Error('Invalid stored stop receipt.');
      return parsed as NativeAutoRecArmReceipt[];
    } catch { throw new Error('Stored Native AUTO REC identity is invalid; preserve it and reconcile host status before another operation.'); }
  }

  private writeAutoRecReceipts(receipts: NativeAutoRecArmReceipt[]): void {
    try {
      const storage = globalThis.sessionStorage;
      if (!storage) throw new Error('session storage is absent');
      if (receipts.length) storage.setItem(NativeBridgeClient.pendingAutoRecArmStorageKey, JSON.stringify(receipts));
      else storage.removeItem(NativeBridgeClient.pendingAutoRecArmStorageKey);
      const expected = receipts.length ? JSON.stringify(receipts) : null;
      if (storage.getItem(NativeBridgeClient.pendingAutoRecArmStorageKey) !== expected) throw new Error('receipt readback disagrees');
    } catch (error) { throw new Error(`Native AUTO REC operation identity could not be retained; request was not submitted. ${error instanceof Error ? error.message : String(error)}`); }
  }

  /** Re-read storage after asynchronous requests; never remove or replace a newer owner. */
  private updateExactAutoRecReceipt(receipt: NativeAutoRecArmReceipt, replacement?: NativeAutoRecArmReceipt): void {
    const current = this.readAutoRecReceipts();
    const matches = (item: NativeAutoRecArmReceipt) => item.operation === receipt.operation
      && item.trackId === receipt.trackId && item.hostIncarnationId === receipt.hostIncarnationId
      && item.intentId === receipt.intentId && item.expectedArmRevision === receipt.expectedArmRevision
      && item.armRevision === receipt.armRevision && item.stopIntentId === receipt.stopIntentId
      && item.expectedContentRevision === receipt.expectedContentRevision;
    if (!current.some(matches)) return;
    this.writeAutoRecReceipts(current.flatMap((item) => matches(item) ? (replacement ? [replacement] : []) : [item]));
  }

  private autoRecReceiptOutcome(status: NativeStatus, receipt: NativeAutoRecArmReceipt): 'armed' | 'triggered' | 'cancelled' | 'pending' | 'different' {
    const auto = status.nativeAutoRec;
    const track = auto?.tracks?.find((item) => item.trackId === receipt.trackId);
    if (!track || status.hostIncarnationId !== receipt.hostIncarnationId || track.intentId !== receipt.intentId
      || track.armRequestedRevision !== receipt.armRevision) return 'different';
    if (track.triggerAppliedRevision === receipt.armRevision && track.armed === false) return 'triggered';
    if (track.cancelAppliedRevision === receipt.armRevision && track.armed === false) return 'cancelled';
    if (track.armAppliedRevision === receipt.armRevision && track.armed === true) return 'armed';
    return 'pending';
  }

  private autoRecStopReceiptOutcome(status: NativeStatus, receipt: NativeAutoRecArmReceipt): 'applied' | 'rejected' | 'pending' | 'different' {
    const track = status.nativeAutoRec?.tracks.find((item) => item.trackId === receipt.trackId);
    const stop = track?.stopReceipt;
    if (!track || status.hostIncarnationId !== receipt.hostIncarnationId || track.intentId !== receipt.intentId
      || track.armRequestedRevision !== receipt.armRevision || !receipt.stopIntentId
      || !Number.isSafeInteger(receipt.expectedContentRevision) || !stop || stop.intentId !== receipt.stopIntentId
      || stop.armRevision !== receipt.armRevision || stop.expectedContentRevision !== receipt.expectedContentRevision
      || !Number.isSafeInteger(stop.requestedRevision) || stop.requestedRevision <= 0) return 'different';
    const audioTrack = status.nativeTracks?.find((item) => item.trackId === receipt.trackId);
    if (stop.appliedRevision === stop.requestedRevision && stop.appliedContentRevision >= receipt.expectedContentRevision
      && audioTrack?.state === 'Stopped' && audioTrack.contentRevision === stop.appliedContentRevision) return 'applied';
    if (stop.rejectedRevision === stop.requestedRevision) return 'rejected';
    return 'pending';
  }

  public isNativeAutoRecArmConfirmed(trackId: number, status: NativeStatus): boolean {
    try {
      const receipt = this.readAutoRecReceipts().find((item) => item.trackId === trackId && item.operation === 'arm');
      return !!receipt && this.autoRecReceiptOutcome(status, receipt) === 'armed';
    } catch { return false; }
  }

  /** True while an exact arm/cancel/stop intent is unresolved, invalid, or bound to another host. */
  public hasUnresolvedNativeAutoRecOperation(trackId: number, status: NativeStatus | null): boolean {
    try {
      const receipt = this.readAutoRecReceipts().find((item) => item.trackId === trackId);
      if (!receipt) return false;
      if (receipt.operation === 'stop') {
        if (!status) return true;
        const outcome = this.autoRecStopReceiptOutcome(status, receipt);
        return outcome !== 'applied' && outcome !== 'rejected';
      }
      const outcome = status ? this.autoRecReceiptOutcome(status, receipt) : 'different';
      if (receipt.operation === 'arm' && (outcome === 'armed' || outcome === 'triggered' || outcome === 'cancelled')) return false;
      if (receipt.operation === 'cancel' && (outcome === 'triggered' || outcome === 'cancelled')) return false;
      return true;
    } catch { return true; }
  }

  public async armNativeAutoRecTrack(trackId: number): Promise<NativeStatus> {
    assertNativeTrackId(trackId);
    const before = await this.getStatus();
    const auto = before.nativeAutoRec;
    if (this.reconcileNativeAutoRecSettings(before) === 'unknown') throw new Error('Native AUTO REC settings outcome is unknown; no arm was submitted.');
    if (!isNativeHostIncarnationId(before.hostIncarnationId) || !auto?.available || auto.detectorModel !== 'raw-peak-dbfs-v1'
      || auto.settings.enabled !== true || auto.settings.requestedRevision !== auto.settings.appliedRevision) {
      throw new Error('Native AUTO REC is unavailable, disabled, or has unacknowledged settings; no arm was submitted.');
    }
    const track = auto.tracks.find((item) => item.trackId === trackId);
    if (!track || !Number.isSafeInteger(track.armRequestedRevision) || track.armRequestedRevision < 0
      || track.armAppliedRevision !== track.armRequestedRevision) throw new Error('Native AUTO REC arm generation is unavailable or pending.');
    let receipts = this.readAutoRecReceipts();
    const existing = receipts.find((item) => item.trackId === trackId);
    if (existing) {
      if (existing.operation === 'stop') {
        const outcome = this.autoRecStopReceiptOutcome(before, existing);
        if (outcome === 'applied') { this.updateExactAutoRecReceipt(existing); receipts = this.readAutoRecReceipts(); }
        else if (outcome === 'rejected') { this.updateExactAutoRecReceipt(existing); receipts = this.readAutoRecReceipts(); throw new Error('A prior exact-take STOP was rejected; inspect the current recording before another REC command.'); }
        else throw new Error('A prior exact-take STOP is unresolved; reconcile its exact stop intent before another REC command.');
      } else {
      const outcome = this.autoRecReceiptOutcome(before, existing);
      if (outcome === 'armed') {
        if (existing.operation === 'cancel') throw new Error('Native AUTO REC cancellation outcome is unresolved; do not re-arm.');
        return before;
      }
      if (outcome === 'pending' || outcome === 'different') throw new Error('Native AUTO REC arm outcome is unknown; reconcile this retained intent before another arm.');
      this.updateExactAutoRecReceipt(existing); receipts = this.readAutoRecReceipts();
      }
    }
    if (track.armed) throw new Error('Native AUTO REC track is already armed; use its exact-generation cancel command.');
    if (track.armRequestedRevision >= Number.MAX_SAFE_INTEGER - 1) throw new Error('Native AUTO REC arm generation is exhausted.');
    const intentId = createNativeRhythmIntentId();
    const receipt: NativeAutoRecArmReceipt = { operation: 'arm', trackId, hostIncarnationId: before.hostIncarnationId!, intentId,
      expectedArmRevision: track.armRequestedRevision, armRevision: track.armRequestedRevision + 1 };
    receipts.push(receipt); this.writeAutoRecReceipts(receipts);
    const path = `/v1/transport/record/auto-rec?trackId=${trackId}`;
    const confirm = (status: NativeStatus): 'accepted' | 'pending' | 'different' => {
      const outcome = this.autoRecReceiptOutcome(status, receipt);
      return outcome === 'armed' || outcome === 'triggered' || outcome === 'cancelled' ? 'accepted' : outcome === 'pending' ? 'pending' : 'different';
    };
    try {
      const accepted = await this.request<NativeStatus>(path, { method: 'POST',
        headers: { 'X-Native-Host-Incarnation': receipt.hostIncarnationId },
        body: JSON.stringify({ intentId, expectedArmRevision: receipt.expectedArmRevision }), });
      if (confirm(accepted) === 'accepted') return accepted;
      if (confirm(accepted) === 'different') throw new Error('Native AUTO REC response did not identify the submitted arm generation.');
    } catch (error) {
      if (error instanceof NativeBridgeHttpError && error.status === 409) {
        this.updateExactAutoRecReceipt(receipt);
        throw error;
      }
      // Reconcile this exact identity once. Never replay the arm request after a lost response.
      let observed: NativeStatus | null = null;
      try { observed = await this.getStatus(); } catch { /* Retain the durable identity when host status is unavailable. */ }
      if (observed && confirm(observed) === 'accepted') {
        return observed;
      }
      throw new Error(`Native AUTO REC arm outcome is unknown; identity ${intentId} was retained and must not be replayed. ${error instanceof Error ? error.message : String(error)}`);
    }
    const deadline = Date.now() + 3000;
    for (;;) {
      const readback = await this.getStatus();
      const result = confirm(readback);
      if (result === 'accepted') return readback;
      if (result === 'different') throw new Error(`Native AUTO REC arm identity ${intentId} remains unresolved; do not submit another arm.`);
      if (Date.now() >= deadline) throw new Error(`Native AUTO REC arm ${intentId} is pending; its identity was retained and must not be replayed.`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  public async cancelNativeAutoRecTrack(trackId: number): Promise<NativeStatus> {
    assertNativeTrackId(trackId);
    const before = await this.getStatus();
    let receipts = this.readAutoRecReceipts();
    const pending = receipts.find((item) => item.trackId === trackId);
    if (pending) {
      if (pending.operation === 'stop') {
        const result = this.autoRecStopReceiptOutcome(before, pending);
        if (result === 'applied') { this.updateExactAutoRecReceipt(pending); return before; }
        if (result === 'rejected') { this.updateExactAutoRecReceipt(pending); throw new Error('A prior exact-take STOP was rejected; no cancellation was submitted.'); }
        throw new Error('A prior exact-take STOP is unresolved; reconcile its stop intent before cancellation.');
      }
      const prior = this.autoRecReceiptOutcome(before, pending);
      if (prior === 'triggered') {
        this.updateExactAutoRecReceipt(pending, { ...pending, operation: 'arm' });
        throw new NativeAutoRecTriggerWonCancelError(before, pending);
      }
      if (prior === 'cancelled') {
        this.updateExactAutoRecReceipt(pending); return before;
      }
      if (prior === 'different' || prior === 'pending' && pending.operation !== 'arm') {
        throw new Error('Native AUTO REC operation identity is unresolved; reconcile this exact host generation before cancellation.');
      }
      // A same-host arm receipt with an exact pending generation can be cancelled by this explicit user action.
      this.updateExactAutoRecReceipt(pending);
      receipts = this.readAutoRecReceipts();
    }
    const auto = before.nativeAutoRec;
    const track = auto?.tracks?.find((item) => item.trackId === trackId);
    if (!auto?.available || !isNativeHostIncarnationId(before.hostIncarnationId) || !track
      || track.armRequestedRevision <= 0
      || (track.triggerAppliedRevision === track.armRequestedRevision || track.cancelAppliedRevision === track.armRequestedRevision)
      || !isNativeHostIncarnationId(track.intentId)) throw new Error('Native AUTO REC does not expose an acknowledged armed generation to cancel.');
    const receipt: NativeAutoRecArmReceipt = { operation: 'cancel', trackId, hostIncarnationId: before.hostIncarnationId!,
      intentId: track.intentId, expectedArmRevision: track.armRequestedRevision - 1, armRevision: track.armRequestedRevision };
    receipts = receipts.filter((item) => item.trackId !== trackId);
    receipts.push(receipt); this.writeAutoRecReceipts(receipts);
    const preserveArmReceipt = () => this.updateExactAutoRecReceipt(receipt, { ...receipt, operation: 'arm' });
    const path = `/v1/transport/record/auto-rec/cancel?trackId=${trackId}`;
    const outcome = (status: NativeStatus): 'cancelled' | 'triggered' | 'pending' | 'different' => {
      const result = this.autoRecReceiptOutcome(status, receipt);
      return result === 'armed' ? 'pending' : result;
    };
    try {
      const accepted = await this.request<NativeStatus>(path, { method: 'POST',
        headers: { 'X-Native-Host-Incarnation': receipt.hostIncarnationId },
        body: JSON.stringify({ intentId: receipt.intentId, armRevision: receipt.armRevision }), });
      const result = outcome(accepted);
      if (result === 'triggered') {
        preserveArmReceipt();
        throw new NativeAutoRecTriggerWonCancelError(accepted, receipt);
      }
      if (result === 'cancelled') {
        this.updateExactAutoRecReceipt(receipt); return accepted;
      }
      if (result === 'different') throw new Error('Native AUTO REC cancellation readback did not identify the target generation.');
    } catch (error) {
      if (error instanceof NativeAutoRecTriggerWonCancelError) throw error;
      let observed: NativeStatus | null = null;
      try { observed = await this.getStatus(); } catch { /* Preserve the exact retained generation for later status reconciliation. */ }
      if (observed) {
        const result = outcome(observed);
        if (result === 'triggered') {
          preserveArmReceipt();
          throw new NativeAutoRecTriggerWonCancelError(observed, receipt);
        }
        if (result === 'cancelled') {
          this.updateExactAutoRecReceipt(receipt); return observed;
        }
      }
      throw new Error(`Native AUTO REC cancellation outcome is unknown for generation ${receipt.armRevision}; do not issue a new generation. ${error instanceof Error ? error.message : String(error)}`);
    }
    throw new Error(`Native AUTO REC cancellation for generation ${receipt.armRevision} is pending; reconcile status before another command.`);
  }

  /** Stop one exact AUTO REC take after a trigger/cancel race; never retry the write. */
  public async stopNativeAutoRecTriggeredTrack(trackId: number, expectedContentRevision: number): Promise<NativeStatus> {
    assertNativeTrackId(trackId);
    if (!Number.isSafeInteger(expectedContentRevision) || expectedContentRevision < 0) throw new RangeError('Invalid AUTO REC take content revision.');
    const before = await this.getStatus();
    const auto = before.nativeAutoRec;
    const nativeTrack = before.nativeTracks?.find((item) => item.trackId === trackId);
    const track = auto?.tracks.find((item) => item.trackId === trackId);
    let receipts = this.readAutoRecReceipts();
    const existing = receipts.find((item) => item.trackId === trackId);
    if (existing?.operation === 'stop') {
      const outcome = this.autoRecStopReceiptOutcome(before, existing);
      if (outcome === 'applied') { this.updateExactAutoRecReceipt(existing); return before; }
      if (outcome === 'rejected') { this.updateExactAutoRecReceipt(existing); throw new Error('Native AUTO REC exact-take STOP was rejected; PCM and the newer host state were preserved.'); }
      throw new Error('Native AUTO REC exact-take STOP identity is unresolved; GET-only reconciliation is required before another operation.');
    }
    if (!auto?.available || !isNativeHostIncarnationId(before.hostIncarnationId) || !track
      || track.armRequestedRevision <= 0 || track.armAppliedRevision !== track.armRequestedRevision
      || track.triggerAppliedRevision !== track.armRequestedRevision || track.armed
      || !Number.isSafeInteger(track.triggerContentRevision) || track.triggerContentRevision !== expectedContentRevision
      || !isNativeHostIncarnationId(track.intentId) || nativeTrack?.state !== 'Recording'
      || nativeTrack.contentRevision !== expectedContentRevision) {
      throw new Error('Native AUTO REC exact-take STOP refused; the same triggered generation and PCM revision are not confirmed.');
    }
    if (existing && (existing.hostIncarnationId !== before.hostIncarnationId || existing.intentId !== track.intentId
      || existing.armRevision !== track.armRequestedRevision || this.autoRecReceiptOutcome(before, existing) !== 'triggered')) {
      throw new Error('Native AUTO REC arm identity does not authorize a STOP against the current take.');
    }
    const stopIntentId = createNativeRhythmIntentId();
    const receipt: NativeAutoRecArmReceipt = { operation: 'stop', trackId, hostIncarnationId: before.hostIncarnationId!,
      intentId: track.intentId, expectedArmRevision: track.armRequestedRevision - 1, armRevision: track.armRequestedRevision,
      stopIntentId, expectedContentRevision };
    receipts = receipts.filter((item) => item.trackId !== trackId);
    receipts.push(receipt); this.writeAutoRecReceipts(receipts);
    const path = `/v1/transport/record/auto-rec/stop?trackId=${trackId}`;
    const reconcile = (status: NativeStatus): 'applied' | 'rejected' | 'pending' | 'different' => this.autoRecStopReceiptOutcome(status, receipt);
    const finish = (status: NativeStatus): NativeStatus => {
      const outcome = reconcile(status);
      if (outcome === 'applied') { this.updateExactAutoRecReceipt(receipt); return status; }
      if (outcome === 'rejected') {
        this.updateExactAutoRecReceipt(receipt);
        throw new Error('Native AUTO REC exact-take STOP was rejected by callback CAS; no later take or PCM was changed.');
      }
      if (outcome === 'different') throw new Error('Native AUTO REC STOP response did not confirm this exact stop intent.');
      return status;
    };
    try {
      const accepted = await this.request<NativeStatus>(path, { method: 'POST',
        headers: { 'X-Native-Host-Incarnation': receipt.hostIncarnationId },
        body: JSON.stringify({ intentId: receipt.intentId, armRevision: receipt.armRevision,
          expectedContentRevision, stopIntentId }), });
      const result = reconcile(accepted);
      if (result === 'applied' || result === 'rejected') return finish(accepted);
      if (result === 'different') throw new Error('Native AUTO REC STOP response did not identify the submitted stop intent.');
    } catch (error) {
      let observed: NativeStatus | null = null;
      try { observed = await this.getStatus(); } catch { /* Keep exact durable stop identity; the request is never replayed. */ }
      if (observed) {
        const result = reconcile(observed);
        if (result === 'applied' || result === 'rejected') return finish(observed);
      }
      throw new Error(`Native AUTO REC exact-take STOP outcome is unknown; identity ${stopIntentId} was retained for GET-only reconciliation. ${error instanceof Error ? error.message : String(error)}`);
    }
    const deadline = Date.now() + 3000;
    for (;;) {
      const readback = await this.getStatus();
      const result = reconcile(readback);
      if (result === 'applied' || result === 'rejected') return finish(readback);
      if (result === 'different') throw new Error(`Native AUTO REC STOP intent ${stopIntentId} is unresolved; do not submit another command.`);
      if (Date.now() >= deadline) throw new Error(`Native AUTO REC STOP intent ${stopIntentId} is pending; use GET-only reconciliation.`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  public async setTrackLoopSync(trackId: number, enabled: boolean): Promise<NativeStatus> {
    if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5 || typeof enabled !== 'boolean') throw new RangeError('Invalid Native LOOP SYNC setting.');
    return this.request<NativeStatus>('/v1/record/loop-sync', { method: 'POST', body: JSON.stringify({ trackId, enabled }) });
  }

  public async finishRecordingTrack(trackId: number, tempo?: NativeRecordTempoToken): Promise<NativeStatus> {
    if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5) throw new RangeError('Invalid Native REC completion track');
    const body = { trackId, ...(tempo ? { tempoBpm: tempo.bpm, tempoRevision: tempo.revision } : {}) };
    let status = await this.request<NativeStatus>('/v1/transport/finish-record', { method: 'POST', body: JSON.stringify(body) });
    const host = status.hostIncarnationId;
    const revision = status.nativeRecordPlay?.acceptedFinishRequestRevision ?? status.nativeRecordPlay?.finishRequested[trackId - 1];
    if (!Number.isSafeInteger(revision) || revision! <= 0) throw new Error('Native REC completion acknowledgement is unavailable.');
    const pollDelay = callbackPollDelay();
    for (;;) {
      if (status.hostIncarnationId !== host) throw new Error('Native host changed during REC completion.');
      if (status.nativeRecordPlay?.finishRequested[trackId - 1] !== revision) throw new Error('Native REC completion was superseded.');
      if (status.nativeRecordPlay?.finishCancelled?.[trackId - 1] === revision) throw new Error('Native REC completion was cancelled by a runtime reset; recording state must be checked before retry.');
      const track = status.nativeTracks?.find(track => track.trackId === trackId);
      const canDub = !track?.loopTransportAppliedOneShot && !track?.loopTransportAppliedReverse;
      const expected = status.nativeRecordPlay?.recAction === 'REC->DUB' && canDub ? 'Overdubbing' : 'Playing';
      if (status.nativeRecordPlay?.finishApplied[trackId - 1] === revision && track && (track.state === expected || track.state === 'Empty')) return status;
      const delay = pollDelay(status, status.rc505PendingFrame?.[trackId - 1]);
      if (!delay) throw new Error('Native REC completion callback acknowledgement timed out; do not resend automatically.');
      await new Promise(resolve => setTimeout(resolve, delay)); status = await this.getStatus();
    }
  }

  public async confirmTrackTempoProvenance(trackId: number, expectedContentRevision: number,
      tempo: NativeRecordTempoToken, expectedStopRevision?: number): Promise<NativeStatus> {
    if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5) throw new RangeError('Invalid Native REC tempo confirmation track.');
    if (!Number.isSafeInteger(expectedContentRevision) || expectedContentRevision < 0 ||
        !Number.isFinite(tempo.bpm) || tempo.bpm < 40 || tempo.bpm > 300 || !Number.isSafeInteger(tempo.revision) || tempo.revision < 0 ||
        (expectedStopRevision !== undefined && (!Number.isSafeInteger(expectedStopRevision) || expectedStopRevision <= 0))) {
      throw new RangeError('Invalid Native REC tempo confirmation identity.');
    }
    const key = `rc505.native.tempo-confirmation.${trackId}`;
    const expected = { trackId, expectedContentRevision, tempoBpm: tempo.bpm, tempoRevision: tempo.revision,
      ...(expectedStopRevision === undefined ? {} : { stopRevision: expectedStopRevision }) };
    let identity: Record<string, unknown>;
    const saved = globalThis.sessionStorage?.getItem(key);
    if (saved) {
      identity = JSON.parse(saved) as Record<string, unknown>;
      if (Object.entries(expected).some(([field, value]) => identity[field] !== value) ||
          (expectedStopRevision === undefined && identity.stopRevision !== undefined) ||
          !Number.isSafeInteger(identity.expectedConfirmationRevision) || (identity.expectedConfirmationRevision as number) < 0 ||
          !isNativeHostIncarnationId(identity.hostIncarnationId) || typeof identity.operationId !== 'string' ||
          !/^[0-9a-f]{32}$/.test(identity.operationId)) {
        throw new Error('A different Native tempo confirmation is unresolved; its exact receipt must be reconciled first.');
      }
    } else {
      const before = await this.getStatus();
      if (!isNativeHostIncarnationId(before.hostIncarnationId)) throw new Error('Native tempo confirmation requires a host incarnation; no request was submitted.');
      // Another caller may have installed an identity while status was in flight.
      if (globalThis.sessionStorage.getItem(key)) return this.confirmTrackTempoProvenance(trackId, expectedContentRevision, tempo, expectedStopRevision);
      const generation = before.nativeRecordTempoProvenance?.requestedRevision?.[trackId - 1];
      if (!Number.isSafeInteger(generation) || generation! < 0) throw new Error('Native tempo confirmation generation is unavailable; no request was submitted.');
      identity = { ...expected, expectedConfirmationRevision: generation, hostIncarnationId: before.hostIncarnationId, operationId: createNativeRhythmIntentId() };
      const encoded = JSON.stringify(identity);
      try {
        globalThis.sessionStorage.setItem(key, encoded);
        if (globalThis.sessionStorage.getItem(key) !== encoded) throw new Error('storage verification failed');
      } catch { throw new Error('Native tempo confirmation identity could not be retained; no request was submitted.'); }
      try {
        await this.request('/v1/transport/record-tempo/confirm', { method: 'POST', body: encoded });
      } catch (error) {
        // 410/422/429 are the protocol's explicit pre-enqueue rejections.
        if (error instanceof NativeBridgeHttpError && (error.status === 410 || error.status === 422 || error.status === 429)) {
          if (globalThis.sessionStorage.getItem(key) === encoded) globalThis.sessionStorage.removeItem(key);
          throw error;
        }
        // The POST may already have committed. Query only; never repeat it.
      }
    }
    if (globalThis.sessionStorage.getItem(`${key}.releasePending`) === identity.operationId) {
      throw new Error('Native tempo confirmation release is pending; complete release instead of reconfirming.');
    }
    const deadline = Date.now() + NATIVE_BRIDGE_REQUEST_TIMEOUT_MS;
    for (;;) {
      let receipt: { identity?: Record<string, unknown>; revision?: number; state?: number } | undefined;
      try {
        const inventory = await this.request<{ ok: boolean; hostIncarnationId?: string;
          receipts?: Array<{ identity?: Record<string, unknown>; revision?: number; state?: number }> }>(
          '/v1/transport/record-tempo/receipts', { headers: { 'X-Native-Host-Incarnation': identity.hostIncarnationId as string } });
        if (inventory.hostIncarnationId !== identity.hostIncarnationId || !Array.isArray(inventory.receipts)) throw new Error('host mismatch');
        const matches = inventory.receipts.filter(item => isObject(item) && isObject(item.identity) && item.identity.operationId === identity.operationId);
        if (matches.length !== 1) throw new Error('exact receipt is unavailable');
        receipt = matches[0];
      } catch { throw new Error('Native tempo confirmation outcome is unknown; retain its exact receipt and query it again, never resend.'); }
      if (!receipt || !isObject(receipt.identity) || Object.keys(receipt.identity).length !== Object.keys(identity).length ||
          Object.entries(identity).some(([field, value]) => receipt.identity![field] !== value) ||
          !Number.isSafeInteger(receipt.revision) || receipt.revision! <= 0 || ![0, 1, 2].includes(receipt.state!)) {
        throw new Error('Native tempo confirmation receipt does not match its exact identity; outcome remains unknown.');
      }
      if (receipt.state === 2) {
        globalThis.sessionStorage.setItem(`${key}.rejected`, identity.operationId as string);
        throw new Error('Native REC tempo confirmation was rejected; provenance remains unknown.');
      }
      if (receipt.state === 1) {
        const status = await this.getStatus();
        if (status.hostIncarnationId !== identity.hostIncarnationId) throw new Error('Native host changed after tempo confirmation; outcome remains unknown.');
        globalThis.sessionStorage.setItem(`${key}.confirmed`, identity.operationId as string);
        return status;
      }
      if (Date.now() >= deadline) throw new Error('Native tempo confirmation remains pending; query its exact receipt again, never resend.');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }

  public getRetainedTrackTempoConfirmations(): Array<{ trackId: number; releasePending: boolean; rejected: boolean }> {
    const retained: Array<{ trackId: number; releasePending: boolean; rejected: boolean }> = [];
    for (let trackId = 1; trackId <= 5; trackId += 1) {
      const key = `rc505.native.tempo-confirmation.${trackId}`;
      const saved = globalThis.sessionStorage?.getItem(key);
      if (!saved) continue;
      let operationId: unknown;
      try { operationId = (JSON.parse(saved) as Record<string, unknown>).operationId; } catch { /* fail closed below */ }
      retained.push({ trackId,
        releasePending: typeof operationId === 'string' && globalThis.sessionStorage.getItem(`${key}.releasePending`) === operationId,
        rejected: typeof operationId === 'string' && globalThis.sessionStorage.getItem(`${key}.rejected`) === operationId });
    }
    return retained;
  }

  /** Read host-owned receipts, including those orphaned by a lost browser tab. */
  public async listUnreleasedTempoConfirmations(): Promise<Array<{ identity: Record<string, unknown>; revision: number; state: number }>> {
    const status = await this.getStatus();
    if (!isNativeHostIncarnationId(status.hostIncarnationId)) throw new Error('Native host incarnation is unavailable.');
    const result = await this.request<{ ok: boolean; hostIncarnationId?: string; receipts?: Array<{ identity: Record<string, unknown>; revision: number; state: number }> }>(
      '/v1/transport/record-tempo/receipts', { headers: { 'X-Native-Host-Incarnation': status.hostIncarnationId } });
    if (result.hostIncarnationId !== status.hostIncarnationId || !Array.isArray(result.receipts) ||
        result.receipts.some(item => !isObject(item) || !isObject(item.identity) || item.identity.hostIncarnationId !== status.hostIncarnationId ||
          !Number.isSafeInteger(item.revision) || item.revision <= 0 || ![0, 1, 2].includes(item.state))) {
      throw new Error('Native tempo receipt list is invalid or belongs to another host.');
    }
    return result.receipts;
  }

  public async reconcileTrackTempoConfirmation(trackId: number): Promise<NativeStatus> {
    if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5) throw new RangeError('Invalid Native tempo confirmation track.');
    const saved = globalThis.sessionStorage.getItem(`rc505.native.tempo-confirmation.${trackId}`);
    if (!saved) throw new Error('No retained Native tempo confirmation can be reconciled.');
    const identity = JSON.parse(saved) as Record<string, unknown>;
    if (identity.trackId !== trackId || typeof identity.expectedContentRevision !== 'number' ||
        typeof identity.tempoBpm !== 'number' || typeof identity.tempoRevision !== 'number' ||
        (identity.stopRevision !== undefined && typeof identity.stopRevision !== 'number')) {
      throw new Error('Retained Native tempo confirmation identity is invalid.');
    }
    return this.confirmTrackTempoProvenance(trackId, identity.expectedContentRevision,
      { bpm: identity.tempoBpm, revision: identity.tempoRevision }, identity.stopRevision as number | undefined);
  }

  /** Release only after the caller has durably completed its own handoff. */
  public async releaseTrackTempoConfirmation(trackId: number): Promise<void> {
    if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5) throw new RangeError('Invalid Native tempo confirmation track.');
    const key = `rc505.native.tempo-confirmation.${trackId}`;
    const saved = globalThis.sessionStorage.getItem(key);
    if (!saved) throw new Error('No retained Native tempo confirmation is available for release.');
    const identity = JSON.parse(saved) as Record<string, unknown>;
    const operationId = identity.operationId;
    if (typeof operationId !== 'string' ||
        (globalThis.sessionStorage.getItem(`${key}.confirmed`) !== operationId &&
         globalThis.sessionStorage.getItem(`${key}.rejected`) !== operationId)) {
      throw new Error('Cannot release an unresolved Native tempo confirmation.');
    }
    const releaseWasPending = globalThis.sessionStorage.getItem(`${key}.releasePending`) === operationId;
    globalThis.sessionStorage.setItem(`${key}.releasePending`, operationId);
    try {
      const result = await this.request<{ ok: boolean; identity?: Record<string, unknown> }>('/v1/transport/record-tempo/release',
        { method: 'POST', body: saved });
      if (!isObject(result.identity) || Object.keys(result.identity).length !== Object.keys(identity).length ||
          Object.entries(identity).some(([field, value]) => result.identity![field] !== value)) {
        throw new Error('Native tempo confirmation release did not match the retained identity.');
      }
    } catch (error) {
      // Only a previously sent release can explain a missing receipt. Never treat
      // a host restart or the first 410 as proof of release.
      if (!(releaseWasPending && error instanceof NativeBridgeHttpError && error.status === 410)) throw error;
      const status = await this.getStatus();
      if (status.hostIncarnationId !== identity.hostIncarnationId) throw new Error('Native host changed while releasing the tempo receipt.');
    }
    if (globalThis.sessionStorage.getItem(key) !== saved) throw new Error('Native tempo confirmation changed during release.');
    globalThis.sessionStorage.removeItem(key);
    globalThis.sessionStorage.removeItem(`${key}.confirmed`);
    globalThis.sessionStorage.removeItem(`${key}.rejected`);
    globalThis.sessionStorage.removeItem(`${key}.releasePending`);
  }

  public async setPanelValue(index: number, value: number, revision: number, hostIncarnationId: string): Promise<NativeStatus> {
    return this.request<NativeStatus>('/v1/panel-dsp', {
      method: 'POST', body: JSON.stringify({ index, value, revision, hostIncarnationId }),
    });
  }

  public async setMixerInputMute(muted: boolean, hostIncarnationId: string): Promise<NativeStatus> {
    return this.request<NativeStatus>('/v1/mixer/input-mute', {
      method: 'POST', body: JSON.stringify({ muted, hostIncarnationId }),
    });
  }

  public async setTrackFader(trackId: number, percent: number): Promise<NativeStatus> {
    assertTrackFader(trackId, percent);
    return this.request<NativeStatus>('/v1/mixer/fader', { method: 'POST', body: JSON.stringify({ trackId, percent }) });
  }

  public async setMixerLevel(channel: number, percent: number): Promise<NativeStatus> {
    if (!Number.isInteger(channel) || channel < 0 || channel > 8 || !Number.isInteger(percent) || percent < 0 || percent > 200) throw new RangeError("Invalid mixer channel or level");
    return this.request<NativeStatus>('/v1/mixer/level', { method: 'POST', body: JSON.stringify({ channel, percent }) });
  }

  public async record(): Promise<NativeStatus> {
    return this.request<NativeStatus>('/v1/transport/record', { method: 'POST' });
  }

  public async recordTrack(trackId: number, tempo?: NativeRecordTempoToken): Promise<NativeStatus> {
    return this.requestTrackTransport('/v1/transport/record', trackId, tempo);
  }

  public async scheduleRhythmRecordOrStop(trackId: number, action: 'record' | 'stop' | 'play', phase: {
      absoluteFrame: number; epoch: number; settingsRevision: number }, expectedHostIncarnationId?: string): Promise<NativeStatus> {
    if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5 || !['record', 'stop', 'play'].includes(action)
      || !Number.isSafeInteger(phase.absoluteFrame) || phase.absoluteFrame < 0
      || !Number.isSafeInteger(phase.epoch) || phase.epoch < 0
      || !Number.isSafeInteger(phase.settingsRevision) || phase.settingsRevision < 0) {
      throw new RangeError('Invalid Rhythm-scheduled Native REC/STOP request.');
    }
    if (this.pendingRhythmSchedule) throw new NativeRhythmScheduleOutcomeUnknownError(this.pendingRhythmSchedule, null,
      new Error('An earlier scheduled request is unresolved; reconcile it before submitting another transport command.'));
    const intentId = createNativeRhythmIntentId();
    const before = await this.getStatus();
    const beforeItem = before.nativeLoopFrameScheduling?.requests?.[trackId - 1];
    if (!isNativeHostIncarnationId(before.hostIncarnationId) ||
        (expectedHostIncarnationId !== undefined && before.hostIncarnationId !== expectedHostIncarnationId) || !beforeItem ||
        !Number.isSafeInteger(beforeItem.requestedRevision) || beforeItem.requestedRevision < 0) {
      throw new Error('Native status lacks the host incarnation or Rhythm schedule revision baseline; request was not submitted.');
    }
    const baselineRevision = beforeItem.requestedRevision;
    const baselineHostIncarnationId = before.hostIncarnationId!;
    const intent = (revision: number | null, hostIncarnationId = baselineHostIncarnationId): NativeRhythmScheduleReceipt => ({
      trackId, action, revision, baselineRevision, absoluteFrame: phase.absoluteFrame,
      phaseEpoch: phase.epoch, settingsRevision: phase.settingsRevision, hostIncarnationId, intentId,
    });
    let status: NativeStatus;
    try {
      status = await this.request<NativeStatus>('/v1/transport/rhythm-schedule', { method: 'POST',
        body: JSON.stringify({ trackId, action, absoluteFrame: phase.absoluteFrame, phaseEpoch: phase.epoch,
          settingsRevision: phase.settingsRevision, intentId, hostIncarnationId: baselineHostIncarnationId,
          expectedRevision: baselineRevision }) });
    } catch (error) {
      if (error instanceof NativeBridgeHttpError && error.status >= 400 && error.status < 500) throw error;
      const reconciled = error instanceof NativeBridgeRequestTimeoutError ? error.reconciledStatus : null;
      const acceptedTrackId = reconciled?.nativeLoopFrameScheduling?.acceptedTrackId;
      const acceptedRevision = reconciled?.nativeLoopFrameScheduling?.acceptedRevision;
      const acceptedItem = reconciled?.nativeLoopFrameScheduling?.requests?.[trackId - 1];
      if (acceptedTrackId === trackId && Number.isSafeInteger(acceptedRevision) && acceptedRevision! > 0 &&
          acceptedItem?.requestedRevision === acceptedRevision && this.rhythmScheduleMatchesIntent(acceptedItem, intent(acceptedRevision!))) {
        const receipt = intent(acceptedRevision!, reconciled?.hostIncarnationId ?? '');
        this.pendingRhythmSchedule = receipt;
        if (!isNativeHostIncarnationId(receipt.hostIncarnationId)) {
          throw new NativeRhythmScheduleOutcomeUnknownError(receipt, reconciled,
            new Error('The host omitted its incarnation ID; the accepted revision cannot be safely cancelled or correlated.'));
        }
        return this.reconcileRhythmScheduledLoop(receipt, error);
      }
      const unresolved = intent(null);
      this.pendingRhythmSchedule = unresolved;
      throw new NativeRhythmScheduleOutcomeUnknownError(unresolved, reconciled, error);
    }
    const revision = status.nativeLoopFrameScheduling?.acceptedRevision;
    const acceptedItem = status.nativeLoopFrameScheduling?.requests?.[trackId - 1];
    if (status.hostIncarnationId !== baselineHostIncarnationId || status.nativeLoopFrameScheduling?.acceptedTrackId !== trackId || !Number.isSafeInteger(revision) || revision! <= 0 ||
        acceptedItem?.requestedRevision !== revision || !this.rhythmScheduleMatchesIntent(acceptedItem, intent(revision!))) {
      const unresolved = intent(null, status.hostIncarnationId ?? before.hostIncarnationId);
      this.pendingRhythmSchedule = unresolved;
      throw new NativeRhythmScheduleOutcomeUnknownError(unresolved, status,
        new Error('Native did not return a status receipt matching the submitted schedule intent.'));
    }
    const receipt = intent(revision!, status.hostIncarnationId ?? '');
    this.pendingRhythmSchedule = receipt;
    if (!isNativeHostIncarnationId(receipt.hostIncarnationId)) {
      throw new NativeRhythmScheduleOutcomeUnknownError(receipt, status,
        new Error('The host omitted its incarnation ID; this accepted revision cannot be safely correlated.'));
    }
    return this.waitForRhythmSchedule({ ...receipt, revision: revision! });
  }

  public async reconcilePendingRhythmSchedule(): Promise<NativeStatus> {
    const receipt = this.pendingRhythmSchedule;
    if (!receipt) {
      // A page reload can discard the in-memory receipt while the Native host
      // still owns the accepted callback request. Rebuild only from a complete
      // status record tied to the currently reported host incarnation.
      const status = await this.getStatus();
      const scheduling = status.nativeLoopFrameScheduling;
      const hostIncarnationId = status.hostIncarnationId;
      if (!isNativeHostIncarnationId(hostIncarnationId) || !Array.isArray(scheduling?.requests)) {
        throw new NativeRhythmScheduleRecoveryBlockedError(status,
          'Native status cannot identify a pending Rhythm schedule receipt; no transport action was retried.');
      }
      const pending = scheduling.requests.flatMap((item, index) => item && item.requestedRevision > 0 &&
        item.appliedRevision !== item.requestedRevision && item.cancelledRevision !== item.requestedRevision &&
        item.faultRevision !== item.requestedRevision ? [{ item, trackId: index + 1 }] : []);
      if (pending.length === 0 && scheduling.requests.some((item) => item?.requestedRevision > 0)) return status;
      if (pending.length !== 1) {
        throw new NativeRhythmScheduleRecoveryBlockedError(status,
          'Native status contains no uniquely pending Rhythm schedule; no transport action was retried.');
      }
      const { item, trackId } = pending[0]!;
      if (!['record', 'stop'].includes(item.requestedAction) ||
          !Number.isSafeInteger(item.requestedAbsoluteFrame) || !Number.isSafeInteger(item.requestedPhaseEpoch) ||
          !Number.isSafeInteger(item.requestedSettingsRevision) || typeof item.requestedIntentId !== 'string') {
        throw new NativeRhythmScheduleRecoveryBlockedError(status,
          'Native status has an incomplete pending Rhythm schedule receipt; no transport action was retried.');
      }
      const revision = item.requestedRevision;
      const orphanReceipt: NativeRhythmScheduleReceipt = { trackId, action: item.requestedAction, revision, baselineRevision: revision - 1,
        absoluteFrame: item.requestedAbsoluteFrame, phaseEpoch: item.requestedPhaseEpoch,
        settingsRevision: item.requestedSettingsRevision, hostIncarnationId, intentId: item.requestedIntentId };
      // Status proves what the host is doing, but not that this tab owns the
      // command. Never cancel another tab's future REC/STOP from a reconstructed
      // receipt. Block until the exact request reaches a terminal state.
      throw new NativeRhythmScheduleOutcomeUnknownError(orphanReceipt, status,
        new Error('A pending Native Rhythm schedule has no local owner receipt; this tab will not cancel or replace it.'));
    }
    return this.reconcileRhythmScheduledLoop(receipt, new Error('Reconciled after reconnect.'));
  }

  public async cancelRhythmScheduledLoop(receipt: NativeRhythmScheduleReceipt & { revision: number }): Promise<NativeStatus> {
    const { trackId, revision } = receipt;
    if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5 || revision === null || !Number.isSafeInteger(revision) || revision <= 0 ||
        !isNativeHostIncarnationId(receipt.hostIncarnationId)) {
      throw new RangeError('Invalid Native Rhythm-scheduled cancellation token.');
    }
    const existing = await this.getStatus();
    if (existing.hostIncarnationId !== receipt.hostIncarnationId) {
      throw new NativeRhythmScheduleOutcomeUnknownError(receipt, existing,
        new Error('Native host incarnation changed; this revision cannot be cancelled against the restarted host.'));
    }
    const itemBeforeCancel = existing.nativeLoopFrameScheduling?.requests?.[trackId - 1];
    if (itemBeforeCancel?.requestedRevision !== revision || itemBeforeCancel.requestedIntentId !== receipt.intentId) {
      throw new NativeRhythmScheduleOutcomeUnknownError(receipt, existing,
        new Error('Native status does not identify this exact schedule intent; refusing cancellation.'));
    }
    if (itemBeforeCancel?.appliedRevision === revision) {
      if (this.pendingRhythmSchedule?.revision === revision) this.pendingRhythmSchedule = null;
      return existing;
    }
    if (itemBeforeCancel?.cancelledRevision === revision) {
      if (this.pendingRhythmSchedule?.revision === revision) this.pendingRhythmSchedule = null;
      return existing;
    }
    if (itemBeforeCancel?.faultRevision === revision) {
      if (this.pendingRhythmSchedule?.revision === revision) this.pendingRhythmSchedule = null;
      throw new NativeRhythmScheduleTerminalError(receipt, existing, 'fault',
        new Error(`Native Rhythm-scheduled request failed before cancellation (fault ${itemBeforeCancel.fault}).`));
    }
    if (itemBeforeCancel?.requestedRevision !== revision) {
      throw new Error('Native Rhythm-scheduled revision is absent or superseded; inspect track state before any retry.');
    }
    if (itemBeforeCancel.requestedIntentId !== receipt.intentId) {
      throw new NativeRhythmScheduleOutcomeUnknownError(receipt, existing,
        new Error('Native status intent ID does not match this receipt; refusing to cancel another request.'));
    }
    let status: NativeStatus;
    try {
      status = await this.request<NativeStatus>('/v1/transport/rhythm-schedule/cancel', { method: 'POST',
        body: JSON.stringify({ trackId, revision, hostIncarnationId: receipt.hostIncarnationId, intentId: receipt.intentId }) });
    } catch (error) {
      let reconciled = error instanceof NativeBridgeRequestTimeoutError ? error.reconciledStatus : null;
      if (!reconciled) {
        try { reconciled = await this.getStatus(); } catch { /* Preserve the host-bound receipt for recovery after reconnect. */ }
      }
      if (reconciled) return this.finishRhythmCancellationReconcile(trackId, revision, receipt, reconciled, error, false);
      throw new NativeRhythmScheduleOutcomeUnknownError(receipt, null, error);
    }
    const deadline = Date.now() + NATIVE_BRIDGE_REQUEST_TIMEOUT_MS;
    for (;;) {
      if (status.hostIncarnationId !== receipt.hostIncarnationId) {
        throw new NativeRhythmScheduleOutcomeUnknownError(receipt, status,
          new Error('Native host restarted during cancellation acknowledgement polling.'));
      }
      const item = status.nativeLoopFrameScheduling?.requests?.[trackId - 1];
      if (item?.requestedRevision !== revision || item.requestedIntentId !== receipt.intentId) {
        throw new NativeRhythmScheduleOutcomeUnknownError(receipt, status,
          new Error('Native status revision or intent changed during cancellation acknowledgement polling.'));
      }
      if (item?.cancelledRevision === revision) {
        if (this.pendingRhythmSchedule?.revision === revision) this.pendingRhythmSchedule = null;
        return status;
      }
      if (item?.faultRevision === revision) {
        if (this.pendingRhythmSchedule?.revision === revision) this.pendingRhythmSchedule = null;
        throw new NativeRhythmScheduleTerminalError(receipt, status, 'fault',
          new Error(`Native Rhythm-scheduled request failed during cancellation (fault ${item.fault}).`));
      }
      if (item?.appliedRevision === revision) {
        if (this.pendingRhythmSchedule?.revision === revision) this.pendingRhythmSchedule = null;
        return status;
      }
      if (Date.now() >= deadline) throw new NativeRhythmScheduleOutcomeUnknownError(receipt, status,
        new Error('Native Rhythm-scheduled cancellation acknowledgement timed out.'));
      await new Promise(resolve => setTimeout(resolve, 10));
      try { status = await this.getStatus(); }
      catch (error) {
        let latest: NativeStatus | null = null;
        try { latest = await this.getStatus(); } catch { /* Preserve the last receipt when the host remains unreachable. */ }
        const latestItem = latest?.nativeLoopFrameScheduling?.requests?.[trackId - 1];
        if (latest && (latest.hostIncarnationId !== receipt.hostIncarnationId ||
            latestItem?.requestedRevision !== revision || latestItem.requestedIntentId !== receipt.intentId)) {
          throw new NativeRhythmScheduleOutcomeUnknownError(receipt, latest,
            new Error('Native host or intent changed while reconciling a lost cancellation response.'));
        }
        if (latestItem?.faultRevision === revision) {
          if (this.pendingRhythmSchedule?.revision === revision) this.pendingRhythmSchedule = null;
          throw new NativeRhythmScheduleTerminalError(receipt, latest!, 'fault',
            new Error(`Native Rhythm-scheduled request failed during cancellation (fault ${latestItem.fault}).`));
        }
        throw new NativeRhythmScheduleOutcomeUnknownError(receipt, latest ?? status, error);
      }
    }
  }

  private async waitForRhythmSchedule(receipt: NativeRhythmScheduleReceipt & { revision: number }): Promise<NativeStatus> {
    const pollDelay = callbackPollDelay();
    let status: NativeStatus | null = null;
    try {
      for (;;) {
        status = await this.getStatus();
        if (status.hostIncarnationId !== receipt.hostIncarnationId) throw new Error('Native host restarted while this scheduled request was pending.');
        const item = status.nativeLoopFrameScheduling?.requests?.[receipt.trackId - 1];
        if (!item || item.requestedRevision !== receipt.revision) throw new Error('Native Rhythm-scheduled request was superseded; inspect track state.');
        if (item.requestedIntentId !== receipt.intentId) throw new Error('Native Rhythm schedule intent ID does not match the accepted request.');
        if (item.appliedRevision === receipt.revision) {
          if (item.appliedAbsoluteFrame !== receipt.absoluteFrame) throw new Error('Native callback ACK frame differs from the scheduled transition frame.');
          this.pendingRhythmSchedule = null;
          return status;
        }
        if (item.cancelledRevision === receipt.revision) {
          this.pendingRhythmSchedule = null;
          throw new Error('Native Rhythm-scheduled request was cancelled before dispatch.');
        }
        if (item.faultRevision === receipt.revision) {
          this.pendingRhythmSchedule = null;
          throw new Error(`Native Rhythm-scheduled REC/STOP failed (fault ${item.fault}).`);
        }
        const delay = pollDelay(status, receipt.absoluteFrame);
        if (!delay) throw new Error('Native callback ACK wait timed out.');
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    } catch (error) {
      try {
        const reconciled = status ?? await this.getStatus();
        return await this.finishRhythmCancellationReconcile(receipt.trackId, receipt.revision, receipt, reconciled, error);
      } catch (reconcileError) {
        if (reconcileError instanceof NativeRhythmScheduleOutcomeUnknownError) throw reconcileError;
        if (reconcileError instanceof NativeRhythmScheduleTerminalError) throw reconcileError;
        throw new NativeRhythmScheduleOutcomeUnknownError(receipt, status, reconcileError);
      }
    }
  }

  private async reconcileRhythmScheduledLoop(receipt: NativeRhythmScheduleReceipt, cause: unknown): Promise<NativeStatus> {
    let lastStatus: NativeStatus | null = null;
    try {
      const status = await this.getStatus();
      lastStatus = status;
      if (status.hostIncarnationId !== receipt.hostIncarnationId) {
        throw new NativeRhythmScheduleOutcomeUnknownError(receipt, status,
          new Error('Native host incarnation changed; this pending intent belongs to another process.'));
      }
      let resolved = receipt;
      if (resolved.revision === null) {
        const item = status.nativeLoopFrameScheduling?.requests?.[resolved.trackId - 1];
        if (!item || item.requestedRevision <= resolved.baselineRevision || !this.rhythmScheduleMatchesIntent(item, resolved)) {
          throw new NativeRhythmScheduleOutcomeUnknownError(receipt, status,
            new Error('No unique host revision matches this unresolved request intent; no cancellation was sent.'));
        }
        resolved = { ...resolved, revision: item.requestedRevision };
        this.pendingRhythmSchedule = resolved;
      }
      if (resolved.revision === null) throw new Error('Could not bind the pending request to a host revision.');
      const exact = { ...resolved, revision: resolved.revision };
      return await this.finishRhythmCancellationReconcile(resolved.trackId, exact.revision, exact, status, cause);
    } catch (error) {
      if (error instanceof NativeRhythmScheduleOutcomeUnknownError) throw error;
      if (error instanceof NativeRhythmScheduleTerminalError) throw error;
      throw new NativeRhythmScheduleOutcomeUnknownError(receipt, lastStatus, error);
    }
  }

  private async finishRhythmCancellationReconcile(trackId: number, revision: number,
      receipt: NativeRhythmScheduleReceipt & { revision: number }, initialStatus: NativeStatus, cause: unknown,
      allowCancel = true): Promise<NativeStatus> {
    if (initialStatus.hostIncarnationId !== receipt.hostIncarnationId) {
      throw new NativeRhythmScheduleOutcomeUnknownError(receipt, initialStatus,
        new Error('Native host incarnation changed; the pending request belongs to another process.'));
    }
    const item = initialStatus.nativeLoopFrameScheduling?.requests?.[trackId - 1];
    if (!item || item.requestedRevision !== revision || item.requestedIntentId !== receipt.intentId) {
      throw new NativeRhythmScheduleOutcomeUnknownError(receipt, initialStatus,
        new Error('Native status does not identify this exact request; no cancellation was sent.'));
    }
    if (item?.appliedRevision === revision) {
      if (receipt.absoluteFrame > 0 && item.appliedAbsoluteFrame !== receipt.absoluteFrame) {
        this.pendingRhythmSchedule = null;
        throw new NativeRhythmScheduleTerminalError(receipt, initialStatus, 'appliedFrameMismatch',
          new Error(`Callback applied at frame ${item.appliedAbsoluteFrame}, expected ${receipt.absoluteFrame}; inspect track PCM before retrying.`));
      }
      this.pendingRhythmSchedule = null;
      return initialStatus;
    }
    if (item?.cancelledRevision === revision) {
      this.pendingRhythmSchedule = null;
      throw new NativeRhythmScheduleTerminalError(receipt, initialStatus, 'cancelled',
        new Error('The host confirms it was cancelled before dispatch.'));
    }
    if (item?.faultRevision === revision) {
      this.pendingRhythmSchedule = null;
      throw new NativeRhythmScheduleTerminalError(receipt, initialStatus, 'fault',
        new Error(`The host reports callback fault ${item.fault}; inspect track status.`));
    }
    if (item?.requestedRevision !== revision) throw new NativeRhythmScheduleOutcomeUnknownError(receipt, initialStatus, cause);
    if (!allowCancel) throw new NativeRhythmScheduleOutcomeUnknownError(receipt, initialStatus,
      new Error('Cancellation write timed out while this revision remains pending; reconcile status before further action.'));
    try {
      return await this.cancelRhythmScheduledLoop(receipt);
    } catch (cancelError) {
      if (cancelError instanceof NativeRhythmScheduleOutcomeUnknownError) throw cancelError;
      if (cancelError instanceof NativeRhythmScheduleTerminalError) throw cancelError;
      let latest: NativeStatus | null = null;
      try { latest = await this.getStatus(); } catch { /* The saved receipt remains available for recovery after reconnect. */ }
      const latestItem = latest?.nativeLoopFrameScheduling?.requests?.[trackId - 1];
      if (latestItem?.appliedRevision === revision) {
        this.pendingRhythmSchedule = null;
        return latest!;
      }
      if (latestItem?.cancelledRevision === revision) {
        this.pendingRhythmSchedule = null;
        throw new NativeRhythmScheduleTerminalError(receipt, latest!, 'cancelled',
          new Error('The host confirms it was cancelled before dispatch.'));
      }
      if (latestItem?.faultRevision === revision) {
        this.pendingRhythmSchedule = null;
        throw new NativeRhythmScheduleTerminalError(receipt, latest!, 'fault',
          new Error(`Native Rhythm-scheduled request failed during cancellation (fault ${latestItem.fault}).`));
      }
      throw new NativeRhythmScheduleOutcomeUnknownError(receipt, latest ?? initialStatus, cancelError);
    }
  }

  private rhythmScheduleMatchesIntent(item: NonNullable<NonNullable<NativeStatus['nativeLoopFrameScheduling']>['requests']>[number] | undefined,
      receipt: NativeRhythmScheduleReceipt): boolean {
    return item !== undefined && item.requestedAbsoluteFrame === receipt.absoluteFrame &&
      item.requestedPhaseEpoch === receipt.phaseEpoch && item.requestedSettingsRevision === receipt.settingsRevision &&
      item.requestedAction === receipt.action && item.requestedIntentId === receipt.intentId;
  }

  public async stopTransport(): Promise<NativeStatus> {
    return this.request<NativeStatus>('/v1/transport/stop', { method: 'POST' });
  }

  public async stopTrack(trackId: number, tempo?: NativeRecordTempoToken, callbackAckSupported = tempo !== undefined,
    wasRecording = tempo !== undefined): Promise<NativeStatus> {
    const status = await this.requestTrackTransport('/v1/transport/stop', trackId, tempo);
    return this.waitForStopAcknowledgement(trackId, status, callbackAckSupported, wasRecording);
  }

  public async emergencyStopTrack(trackId: number, tempo?: NativeRecordTempoToken): Promise<NativeStatus> {
    const status = await this.requestTrackTransport('/v1/transport/emergency-stop', trackId, tempo);
    return this.waitForStopAcknowledgement(trackId, status, true, true, true);
  }

  private async waitForStopAcknowledgement(trackId: number, initialStatus: NativeStatus, callbackAckSupported: boolean,
    requireCommit: boolean, emergencySynchronizedStop = false): Promise<NativeStatus> {
    let status = initialStatus;
    if (!callbackAckSupported) return status;
    const revision = status.nativeRecordPlay?.acceptedStopRequestRevision;
    if (!Number.isSafeInteger(revision) || revision! <= 0) throw new Error('Native STOP callback acknowledgement is unavailable.');
    const pollDelay = callbackPollDelay();
    for (;;) {
      if (status.hostIncarnationId !== initialStatus.hostIncarnationId) throw new Error('Native host changed during STOP.');
      if (status.nativeRecordPlay?.stopRequested?.[trackId - 1] !== revision) throw new Error('Native STOP request was superseded before callback acknowledgement.');
      if (emergencySynchronizedStop && status.nativeRecordPlay?.stopCancelled?.[trackId - 1] === revision) {
        throw new NativeBridgeHttpError('Native Rhythm phase changed before emergency STOP applied; the recording is retained. Retry measure STOP when phase is stable.', 409);
      }
      if (status.nativeRecordPlay?.stopCancelled?.[trackId - 1] === revision) throw new Error('Native STOP was cancelled.');
      const appliedRevision = status.nativeRecordPlay?.stopApplied?.[trackId - 1];
      if (appliedRevision === revision) {
        const committedRevision = status.nativeRecordPlay?.stopCommittedRevision?.[trackId - 1];
        const stoppedTrack = status.nativeTracks?.find(track => track.trackId === trackId);
        // Only finishing a take publishes a committed revision. Playback,
        // overdub and idle STOP publish the applied revision with commit 0.
        const committed = committedRevision === revision && stoppedTrack?.state === 'Stopped';
        const pendingMode = status.rc505PendingStopMode?.[trackId - 1];
        const stopping = (pendingMode === 1 || pendingMode === 2) && stoppedTrack?.state === 'Playing';
        const ordinary = !requireCommit && committedRevision === 0 &&
          (stopping || stoppedTrack?.state === 'Stopped' || stoppedTrack?.state === 'Empty');
        if (stoppedTrack && (committed || ordinary) &&
            Number.isSafeInteger(stoppedTrack.contentRevision) &&
            Number.isSafeInteger(stoppedTrack.loopLengthSamples) && stoppedTrack.loopLengthSamples! >= 0) {
          return { ...status, nativeStopTrackAcknowledgement: {
            trackId, requestedRevision: revision!, appliedRevision: appliedRevision!, committedRevision: committedRevision!,
          } };
        }
      }
      if (Number.isSafeInteger(appliedRevision) && appliedRevision! > revision!) {
        throw new Error('Native STOP callback acknowledgement for this request was superseded.');
      }
      const delay = pollDelay(status, status.rc505PendingFrame?.[trackId - 1]);
      if (!delay) throw new Error('Native STOP callback acknowledgement timed out; do not resend automatically.');
      await new Promise(resolve => setTimeout(resolve, delay)); status = await this.getStatus();
    }
  }

  public async play(): Promise<NativeStatus> {
    return this.request<NativeStatus>('/v1/transport/play', { method: 'POST' });
  }

  public async playTrack(trackId: number): Promise<NativeStatus> {
    return this.requestTrackTransport('/v1/transport/play', trackId);
  }

  public async toggleOverdub(): Promise<NativeStatus> {
    return this.request<NativeStatus>('/v1/transport/overdub-toggle', { method: 'POST' });
  }

  public async toggleTrackOverdub(trackId: number): Promise<NativeStatus> {
    return this.requestTrackTransport('/v1/transport/overdub-toggle', trackId);
  }

  public async clear(): Promise<NativeStatus> {
    return this.request<NativeStatus>('/v1/transport/clear', { method: 'POST' });
  }

  public async clearTrack(trackId: number): Promise<NativeStatus> {
    return this.requestTrackTransport('/v1/transport/clear', trackId);
  }

  public async undoTrack(trackId: number): Promise<NativeStatus> {
    return this.requestTrackTransport('/v1/transport/undo', trackId);
  }

  public async redoTrack(trackId: number): Promise<NativeStatus> {
    return this.requestTrackTransport('/v1/transport/redo', trackId);
  }

  public async setTrackMark(trackId: number, generation: number): Promise<NativeStatus> {
    return this.requestTrackMark('/v1/transport/mark-set', trackId, generation);
  }

  public async clearTrackMark(trackId: number, generation: number): Promise<NativeStatus> {
    return this.requestTrackMark('/v1/transport/mark-clear', trackId, generation);
  }

  public async setLoopTransport(trackId: number, config: NativeLoopTransportConfig, expectedRevision?: number): Promise<NativeStatus> {
    assertNativeTrackId(trackId);
    if (expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) {
      throw new RangeError('Native loop transport expectedRevision must be a non-negative safe integer.');
    }
    if (!isNativeLoopTransportConfig(config)) {
      throw new RangeError('Native loop transport settings are outside the supported mode, Beat Shift, or Vinyl Flick ranges.');
    }
    return this.request<NativeStatus>('/v1/native-loop-transport/config', {
      method: 'POST',
      body: JSON.stringify({ trackId, ...config, ...(expectedRevision === undefined ? {} : { expectedRevision }) }),
    });
  }

  /** Applies editor-owned transport FX fields while preserving REVERSE/1SHOT and CASing the host revision. */
  public async setLoopTransportFx(trackId: number, config: NativeLoopTransportConfig): Promise<NativeStatus> {
    assertNativeTrackId(trackId);
    const before = await this.getStatus();
    const current = before.nativeMemory?.loopTransports[trackId - 1];
    const beforeTrack = before.nativeTracks?.find((track) => track.trackId === trackId);
    const expectedRevision = beforeTrack?.loopTransportRequestedRevision;
    if (!current || !Number.isInteger(current.mode) || typeof expectedRevision !== 'number' ||
        !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
        beforeTrack?.loopTransportAppliedRevision !== expectedRevision) {
      throw new Error('Native source FX update requires a settled loop-transport config and revision.');
    }
    const mode = current.mode === 0 ? 'off' : current.mode === 1 ? 'beatShift' : current.mode === 2 ? 'vinylFlick' : null;
    if (!mode) throw new Error('Native loop transport readback contains an unsupported mode.');
    const expectedMode = config.mode === 'off' ? 0 : config.mode === 'beatShift' ? 1 : 2;
    const merged: NativeLoopTransportConfig = { ...config, mode: config.mode };
    if (typeof current.oneShot === 'boolean') merged.oneShot = current.oneShot;
    else delete merged.oneShot;
    if (typeof current.reverse === 'boolean') merged.reverse = current.reverse;
    else delete merged.reverse;

    let status = await this.setLoopTransport(trackId, merged, expectedRevision);
    const accepted = status.nativeTracks?.find((track) => track.trackId === trackId)?.loopTransportAcceptedRevision;
    if (typeof accepted !== 'number' || !Number.isSafeInteger(accepted) || accepted <= expectedRevision) {
      throw new Error('Native bridge did not identify an accepted source FX revision.');
    }
    const deadline = Date.now() + 2000;
    for (;;) {
      const track = status.nativeTracks?.find((item) => item.trackId === trackId);
      const requested = track?.loopTransportRequestedRevision;
      const applied = track?.loopTransportAppliedRevision;
      const faulted = track?.loopTransportFaultRevision;
      const readback = status.nativeMemory?.loopTransports[trackId - 1];
      if (typeof requested !== 'number' || typeof applied !== 'number' || typeof faulted !== 'number' || !readback) {
        throw new Error('Native bridge omitted source FX callback readback.');
      }
      if (faulted === accepted) throw new Error('Native callback rejected the source FX update; the prior settings remain active.');
      if (requested > accepted || applied > accepted) throw new Error('Native source FX update was superseded before callback acknowledgement.');
      const preservedOneShot = current.oneShot === undefined || readback.oneShot === current.oneShot;
      const preservedReverse = current.reverse === undefined || readback.reverse === current.reverse;
      if (requested === accepted && applied === accepted && readback.mode === expectedMode && preservedOneShot && preservedReverse) {
        this.latestStatus = status;
        return status;
      }
      if (Date.now() >= deadline) throw new Error('Native source FX callback acknowledgement timed out; check the track setting before retrying.');
      await new Promise((resolve) => setTimeout(resolve, 10));
      status = await this.getStatus();
    }
  }

  /** Changes Native 1SHOT only after the callback confirms the requested revision and readback. */
  public async setOneShot(trackId: number, enabled: boolean): Promise<NativeStatus> {
    assertNativeTrackId(trackId);
    if (typeof enabled !== 'boolean') throw new TypeError('Native 1SHOT must be a boolean.');
    const currentStatus = await this.getStatus();
    const current = currentStatus.nativeMemory?.loopTransports[trackId - 1];
    if (!current || !Number.isInteger(current.mode)) throw new Error('This Native bridge does not advertise 1SHOT settings.');
    const currentTrack = currentStatus.nativeTracks?.find((track) => track.trackId === trackId);
    const expectedRevision = currentTrack?.loopTransportRequestedRevision;
    if (typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
        currentTrack?.loopTransportAppliedRevision !== expectedRevision) {
      throw new Error('Native 1SHOT requires a settled loop-transport readback; the setting was not changed.');
    }
    const mode = current.mode === 0 ? 'off' : current.mode === 1 ? 'beatShift' : current.mode === 2 ? 'vinylFlick' : null;
    if (!mode) throw new Error('Native loop transport readback contains an unsupported mode.');
    let status = await this.setLoopTransport(trackId, { ...current, mode, oneShot: enabled }, expectedRevision);
    const accepted = status.nativeTracks?.find((track) => track.trackId === trackId)?.loopTransportAcceptedRevision;
    if (typeof accepted !== 'number' || !Number.isSafeInteger(accepted) || accepted <= 0) {
      throw new Error('Native bridge did not identify the accepted 1SHOT revision.');
    }
    const deadline = Date.now() + 2000;
    for (;;) {
      const track = status.nativeTracks?.find((item) => item.trackId === trackId);
      const requested = track?.loopTransportRequestedRevision;
      const applied = track?.loopTransportAppliedRevision;
      const faulted = track?.loopTransportFaultRevision;
      const appliedOneShot = track?.loopTransportAppliedOneShot;
      const requestedOneShot = status.nativeMemory?.loopTransports[trackId - 1]?.oneShot;
      if (typeof requested !== 'number' || typeof applied !== 'number' || typeof faulted !== 'number' ||
          typeof appliedOneShot !== 'boolean' || typeof requestedOneShot !== 'boolean') {
        throw new Error('Native bridge omitted 1SHOT revision or setting readback.');
      }
      if (faulted === accepted) throw new Error('Native callback rejected the 1SHOT setting; the prior setting remains active.');
      if (requested > accepted || applied > accepted) throw new Error('Native 1SHOT request was superseded before callback acknowledgement.');
      if (requested === accepted && applied === accepted && requestedOneShot === enabled && appliedOneShot === enabled) {
        this.latestStatus = status;
        return status;
      }
      if (Date.now() >= deadline) throw new Error('Native 1SHOT callback acknowledgement timed out; check the track setting before retrying.');
      await new Promise((resolve) => setTimeout(resolve, 10));
      status = await this.getStatus();
    }
  }

  /** Changes Native REVERSE only after the callback confirms its revision and readback. */
  public async setReverse(trackId: number, enabled: boolean): Promise<NativeStatus> {
    assertNativeTrackId(trackId);
    if (typeof enabled !== 'boolean') throw new TypeError('Native REVERSE must be a boolean.');
    const currentStatus = await this.getStatus();
    const current = currentStatus.nativeMemory?.loopTransports[trackId - 1];
    if (!current || !Number.isInteger(current.mode)) throw new Error('This Native bridge does not advertise REVERSE settings.');
    const currentTrack = currentStatus.nativeTracks?.find((track) => track.trackId === trackId);
    const expectedRevision = currentTrack?.loopTransportRequestedRevision;
    if (typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
        currentTrack?.loopTransportAppliedRevision !== expectedRevision) {
      throw new Error('Native REVERSE requires a settled loop-transport readback; the setting was not changed.');
    }
    const mode = current.mode === 0 ? 'off' : current.mode === 1 ? 'beatShift' : current.mode === 2 ? 'vinylFlick' : null;
    if (!mode) throw new Error('Native loop transport readback contains an unsupported mode.');
    let status = await this.setLoopTransport(trackId, { ...current, mode, reverse: enabled }, expectedRevision);
    const accepted = status.nativeTracks?.find((track) => track.trackId === trackId)?.loopTransportAcceptedRevision;
    if (typeof accepted !== 'number' || !Number.isSafeInteger(accepted) || accepted <= 0) {
      throw new Error('Native bridge did not identify the accepted REVERSE revision.');
    }
    const deadline = Date.now() + 2000;
    for (;;) {
      const track = status.nativeTracks?.find((item) => item.trackId === trackId);
      const requested = track?.loopTransportRequestedRevision;
      const applied = track?.loopTransportAppliedRevision;
      const faulted = track?.loopTransportFaultRevision;
      const appliedReverse = track?.loopTransportAppliedReverse;
      const requestedReverse = status.nativeMemory?.loopTransports[trackId - 1]?.reverse;
      if (typeof requested !== 'number' || typeof applied !== 'number' || typeof faulted !== 'number' ||
          typeof appliedReverse !== 'boolean' || typeof requestedReverse !== 'boolean') {
        throw new Error('Native bridge omitted REVERSE revision or setting readback.');
      }
      if (faulted === accepted) throw new Error('Native callback rejected REVERSE; the prior setting remains active.');
      if (requested > accepted || applied > accepted) throw new Error('Native REVERSE request was superseded before callback acknowledgement.');
      if (requested === accepted && applied === accepted && requestedReverse === enabled && appliedReverse === enabled) {
        this.latestStatus = status;
        return status;
      }
      if (Date.now() >= deadline) throw new Error('Native REVERSE callback acknowledgement timed out; check the track setting before retrying.');
      await new Promise((resolve) => setTimeout(resolve, 10));
      status = await this.getStatus();
    }
  }

  private trackPanReceiptKey(trackId: number): string { return `native-track-pan:${this.baseUrl}:${trackId}`; }

  public hasUnresolvedNativeTrackPanOperation(trackId: number, status: NativeStatus | null = null): boolean {
    assertNativeTrackId(trackId);
    try {
      const raw = globalThis.sessionStorage.getItem(this.trackPanReceiptKey(trackId));
      if (!raw) return false;
      const receipts: unknown = JSON.parse(raw);
      if (!Array.isArray(receipts) || !receipts.length || receipts.some(item => !item || !isNativeHostIncarnationId(item.hostIncarnationId) || !Number.isSafeInteger(item.expectedRevision) || item.expectedRevision < 0 || typeof item.id !== 'string')) return true;
      const pan = status?.nativeTracks?.find(track => track.trackId === trackId)?.pan;
      const remaining = receipts.filter(item => {
        if (!isNativeHostIncarnationId(status?.hostIncarnationId)) return true;
        if (status!.hostIncarnationId !== item.hostIncarnationId) return false;
        return !pan || pan.law !== 'webaudio-stereo-v1' || !Number.isInteger(pan.applied) || pan.applied < -50 || pan.applied > 50 || !Number.isInteger(pan.requested) || pan.requested < -50 || pan.requested > 50 || !Number.isSafeInteger(pan.requestedRevision) || pan.requestedRevision < 0 || !Number.isSafeInteger(pan.appliedRevision) || pan.appliedRevision < 0 || pan.appliedRevision > pan.requestedRevision || pan.appliedRevision <= item.expectedRevision;
      });
      if (remaining.length !== receipts.length) {
        if (remaining.length) globalThis.sessionStorage.setItem(this.trackPanReceiptKey(trackId), JSON.stringify(remaining));
        else globalThis.sessionStorage.removeItem(this.trackPanReceiptKey(trackId));
      }
      return remaining.length > 0;
    } catch { return true; }
  }

  public async setTrackPan(trackId: number, pan: number, expectedRevision: number, host: string): Promise<NativeStatus> {
    assertNativeTrackId(trackId);
    if (!Number.isInteger(pan) || pan < -50 || pan > 50 || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || !isNativeHostIncarnationId(host)) throw new RangeError('Invalid Native PAN request.');
    const key = this.trackPanReceiptKey(trackId);
    const receipt = { hostIncarnationId: host, expectedRevision, id: `${Date.now()}-${Math.random()}` };
    let receipts: typeof receipt[];
    try {
      const raw = globalThis.sessionStorage.getItem(key);
      receipts = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(receipts) || receipts.some(item => !item || !isNativeHostIncarnationId(item.hostIncarnationId) || !Number.isSafeInteger(item.expectedRevision) || typeof item.id !== 'string')) throw new Error('Invalid PAN receipt');
      receipts.push(receipt);
      const encoded = JSON.stringify(receipts); globalThis.sessionStorage.setItem(key, encoded);
      if (globalThis.sessionStorage.getItem(key) !== encoded) throw new Error('PAN receipt storage failed');
    } catch { throw new Error('Native PAN request identity could not be retained; no request was submitted.'); }
    try {
      return await this.request<NativeStatus>('/v1/native-track-pan/config', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Native-Host-Incarnation': host }, body: JSON.stringify({ trackId, pan, expectedRevision }) });
    } catch (error) {
      if (error instanceof NativeBridgeHttpError && error.status === 409) {
        try {
          const current = JSON.parse(globalThis.sessionStorage.getItem(key) || '[]') as typeof receipt[];
          const remaining = current.filter(item => item.id !== receipt.id);
          if (remaining.length) globalThis.sessionStorage.setItem(key, JSON.stringify(remaining)); else globalThis.sessionStorage.removeItem(key);
        } catch { /* retain uncertainty */ }
      }
      throw error;
    }
  }

  public async setDubMode(trackId: number, mode: NativeDubMode): Promise<NativeStatus> {
    assertNativeTrackId(trackId);
    if (mode !== 'OVERDUB' && mode !== 'REPLACE1' && mode !== 'REPLACE2') {
      throw new RangeError('Native DUB MODE must be OVERDUB, REPLACE1, or REPLACE2.');
    }
    const status = await this.request<NativeStatus>('/v1/native-dub-mode/config', {
      method: 'POST', body: JSON.stringify({ trackId, mode }),
    });
    const readback = status.nativeTracks?.find((track) => track.trackId === trackId)?.dubMode;
    if (!readback || readback.requested !== mode || typeof readback.acceptedRevision !== 'number' ||
        typeof readback.requestedRevision !== 'number' || typeof readback.appliedRevision !== 'number' ||
        !Number.isSafeInteger(readback.acceptedRevision) || !Number.isSafeInteger(readback.requestedRevision) ||
        !Number.isSafeInteger(readback.appliedRevision) ||
        readback.acceptedRevision !== readback.requestedRevision || readback.appliedRevision > readback.requestedRevision) {
      throw new Error('Native bridge did not identify the accepted DUB MODE revision.');
    }
    return status;
  }

  public async setNativeBounceSettings(settings: { bounceSw: boolean; bounceIn: boolean[]; bounceTrack: boolean[] }): Promise<NativeStatus> {
    if (typeof settings.bounceSw !== 'boolean' || settings.bounceIn.length !== 5 || settings.bounceTrack.length !== 5
      || settings.bounceIn.some((value) => typeof value !== 'boolean') || settings.bounceTrack.some((value) => typeof value !== 'boolean')) {
      throw new RangeError('Native Bounce requires BOUNCE SW and five BOUNCE IN / BOUNCE TRACK switches.');
    }
    const status = await this.request<NativeStatus>('/v1/native-bounce/settings', { method: 'POST', body: JSON.stringify(settings) });
    const revision = status.nativeBounce?.acceptedRevision;
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || !status.nativeBounce) throw new Error('Native bridge did not identify the accepted Bounce revision.');
    const acknowledged = (candidate: NativeStatus): boolean => {
      const bounce = candidate.nativeBounce;
      if (!bounce) throw new Error('Native bridge omitted Bounce readback.');
      if (bounce.requestedRevision > revision || bounce.appliedRevision > revision) {
        throw new Error('Native Bounce request was superseded before its callback acknowledgement.');
      }
      if (bounce.appliedRevision !== revision) return false;
      if (bounce.requestedRevision !== revision || bounce.bounceSw !== settings.bounceSw
        || bounce.bounceIn.length !== 5 || bounce.bounceTrack.length !== 5
        || bounce.bounceIn.some((value, index) => value !== settings.bounceIn[index])
        || bounce.bounceTrack.some((value, index) => value !== settings.bounceTrack[index])) {
        throw new Error('Native Bounce applied revision did not match the requested switches.');
      }
      return true;
    };
    if (acknowledged(status)) return status;
    const deadline = Date.now() + 2500;
    let latest = status;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      latest = await this.getStatus();
      if (acknowledged(latest)) return latest;
    }
    throw new Error('Native Bounce callback acknowledgement timed out; read back the current switches before retrying.');
  }

  private async requestTrackTransport(path: string, trackId: number, tempo?: NativeRecordTempoToken): Promise<NativeStatus> {
    if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5) {
      throw new RangeError('Native track ID must be an integer between 1 and 5.');
    }
    // Keep the original track-one routes unchanged for compatibility; higher
    // track IDs use the same command endpoint with an explicit 1-based selector.
    const params = new URLSearchParams();
    if (trackId !== 1) params.set('trackId', String(trackId));
    if (tempo) {
      if (!Number.isFinite(tempo.bpm) || tempo.bpm < 40 || tempo.bpm > 300 || !Number.isSafeInteger(tempo.revision) || tempo.revision < 0) {
        throw new RangeError('Native record tempo token must contain BPM 40..300 and a nonnegative safe revision.');
      }
      params.set('tempoBpm', String(tempo.bpm));
      params.set('tempoRevision', String(tempo.revision));
    }
    const suffix = params.size > 0 ? `?${params.toString()}` : '';
    return this.request<NativeStatus>(`${path}${suffix}`, { method: 'POST' });
  }

  private async requestTrackMark(path: string, trackId: number, generation: number): Promise<NativeStatus> {
    assertNativeTrackId(trackId);
    if (!Number.isSafeInteger(generation) || generation <= 0) {
      throw new RangeError('Native mark operation generation must be a positive safe integer.');
    }
    return this.request<NativeStatus>(`${path}?trackId=${trackId}&generation=${generation}`, { method: 'POST' });
  }

  public async setMonitoring(enabled: boolean): Promise<NativeStatus> {
    return this.request<NativeStatus>('/v1/monitoring', {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    });
  }

  public async setFractionalDelay(config: NativeFractionalDelayConfig): Promise<NativeStatus> {
    return this.request<NativeStatus>('/v1/native-fx/fractional-delay', {
      method: 'POST',
      body: JSON.stringify(config),
    });
  }

  public async setCompressor(config: NativeCompressorConfig): Promise<NativeStatus> {
    return this.request<NativeStatus>('/v1/native-fx/compressor', {
      method: 'POST',
      body: JSON.stringify(config),
    });
  }

  public async setChorus(config: NativeChorusConfig): Promise<NativeStatus> {
    return this.request<NativeStatus>('/v1/native-fx/chorus', {
      method: 'POST',
      body: JSON.stringify(config),
    });
  }

  public async setAutoPan(config: NativeAutoPanConfig): Promise<NativeStatus> {
    return this.request<NativeStatus>('/v1/native-fx/auto-pan', {
      method: 'POST',
      body: JSON.stringify(config),
    });
  }

  /** Exact retained identity, including an explicit invalid sentinel for corrupt storage. */
  public getPendingRhythmTempoIdentity(): { host: string; intent: string; baseline: number; receiptIntent?: string; owner?: string | null; bpm?: number } | null {
    let raw: string | null | undefined;
    try { raw = globalThis.sessionStorage?.getItem('rc505.native.rhythm-tempo-request'); }
    catch { return { host: '', intent: '', baseline: -1 }; }
    if (!raw) return null;
    try {
      const value: unknown = JSON.parse(raw);
      if (isObject(value) && isNativeHostIncarnationId(value.host) && isNativeHostIncarnationId(value.intent) &&
          !/^0+$/.test(value.intent) && Number.isSafeInteger(value.baseline) && (value.baseline as number) >= 0) {
        const config = value.config as NativeRhythmConfig | undefined;
        const receiptIntent = isObject(config) && config.bpm === value.baselineBpm &&
          isNativeHostIncarnationId(value.baselineTempoIntent) ? value.baselineTempoIntent : value.intent;
        return { host: value.host, intent: value.intent, baseline: value.baseline as number, receiptIntent,
          owner: value.owner === null || typeof value.owner === 'string' ? value.owner : undefined,
          bpm: isObject(config) && Number.isFinite(config.bpm) ? config.bpm : undefined };
      }
    } catch { /* Invalid storage must not authorize adoption. */ }
    return { host: '', intent: '', baseline: -1 };
  }

  /** Retire only an ordinary request proven superseded by a later confirmed host generation. */
  public releaseSupersededRhythmTempoIdentity(host: string, revision: number, intent: string): boolean {
    const key = 'rc505.native.rhythm-tempo-request';
    try {
      const storage = globalThis.sessionStorage;
      const raw = storage.getItem(key);
      if (!raw) return true;
      const value: unknown = JSON.parse(raw);
      if (!isObject(value) || value.owner !== null || value.host !== host || !isNativeHostIncarnationId(value.intent) ||
          value.intent === intent || !Number.isSafeInteger(value.baseline) || (value.baseline as number) < 0 ||
          !Number.isFinite(value.baselineBpm) || !isObject(value.config) ||
          !isNativeRhythmConfig(value.config as unknown as NativeRhythmConfig)) return false;
      const expected = (value.baseline as number) + (value.baselineBpm === (value.config as unknown as NativeRhythmConfig).bpm ? 0 : 1);
      if (!Number.isSafeInteger(revision) || revision <= expected) return false;
      storage.removeItem(key);
      return storage.getItem(key) === null;
    } catch { return false; }
  }

  public async reconcilePendingRhythmTempo(expectedBpm?: number, expectedHost?: string, expectedOwner?: string | null): Promise<NativeStatus | null> {
    const saved = globalThis.sessionStorage?.getItem('rc505.native.rhythm-tempo-request');
    if (!saved) return null;
    const pending = JSON.parse(saved) as { host: string; owner: string | null; config: NativeRhythmConfig };
    if ((expectedHost !== undefined && pending.host !== expectedHost) ||
        (expectedBpm !== undefined && pending.config?.bpm !== expectedBpm) ||
        (expectedOwner !== undefined && pending.owner !== expectedOwner)) {
      throw new Error('A different Native rhythm request is unresolved; it cannot be adopted for this project.');
    }
    return this.setRhythm(pending.config, pending.host, pending.owner ?? undefined);
  }

  /** Await one exact host-authored tempo generation without issuing a write. */
  public async waitForRhythmTempoBarrier(bpm: number, hostIncarnationId: string, initialStatus?: NativeStatus,
      expected?: { host: string; revision: number; intent: string; bpm: number }): Promise<NativeStatus> {
    const initial = initialStatus ?? await this.getStatus();
    const rhythm = initial.nativeRhythm;
    if (initial.hostIncarnationId !== hostIncarnationId || rhythm?.tempoRequestReceiptVersion !== 1 ||
        rhythm.bpm !== bpm || !Number.isSafeInteger(rhythm.tempoRequestedRevision) || !Number.isSafeInteger(rhythm.tempoAppliedRevision)) {
      throw new Error('Native rhythm tempo receipt is unavailable or belongs to another host; no BPM request was submitted.');
    }
    const revision = rhythm.tempoRequestedRevision!;
    const intent = rhythm.tempoRequestIntentId;
    if (expected && (expected.host !== hostIncarnationId || expected.bpm !== bpm ||
        expected.revision !== revision || expected.intent !== intent)) {
      throw new Error('Native rhythm tempo was superseded after the exact callback acknowledgement; recovery remains unpublished.');
    }
    if (!isNativeHostIncarnationId(intent) || (revision !== rhythm.tempoAppliedRevision && /^0+$/.test(intent))) {
      throw new Error('Pending Native rhythm BPM lacks an exact request identity; outcome remains unknown.');
    }
    return this.waitForRhythmTempoReceipt(hostIncarnationId, revision, bpm, intent, initial);
  }

  private async waitForRhythmTempoReceipt(host: string, revision: number, bpm: number, intent: string | undefined,
      initial: NativeStatus): Promise<NativeStatus> {
    let status = initial;
    const deadline = Date.now() + NATIVE_BRIDGE_REQUEST_TIMEOUT_MS;
    for (;;) {
      const rhythm = status.nativeRhythm;
      if (status.hostIncarnationId !== host || rhythm?.tempoRequestReceiptVersion !== 1 ||
          rhythm.tempoRequestedRevision !== revision || rhythm.bpm !== bpm ||
          (intent !== undefined && rhythm.tempoRequestIntentId !== intent)) {
        throw new Error('Native rhythm tempo request was superseded or its host changed; outcome remains unknown.');
      }
      if (rhythm.tempoAppliedValid === true && rhythm.tempoAppliedRevision === revision) return status;
      if (Date.now() >= deadline) throw new Error('Native rhythm tempo callback acknowledgement is pending; do not resend the request.');
      await new Promise(resolve => setTimeout(resolve, 10));
      status = await this.getStatus();
    }
  }

  public async setRhythm(config: NativeRhythmConfig, expectedHostIncarnationId?: string, receiptOwner?: string, patch?: Partial<NativeRhythmConfig>): Promise<NativeStatus> {
    if (!isNativeRhythmConfig(config)) throw new RangeError('Native rhythm settings require BPM 40–300, pattern 1–240, kit 1–16, variation A–D, a supported section, swing 50–75, quantize 1/16|1/8|1/4, and volume 0–100.');
    if (expectedHostIncarnationId !== undefined && !isNativeHostIncarnationId(expectedHostIncarnationId)) throw new RangeError('Native rhythm synchronization requires a valid host incarnation ID.');
    const key = 'rc505.native.rhythm-tempo-request';
    let pending: { host: string; intent: string; baseline: number; baselineConfig: number; baselineBpm: number; baselineTempoIntent: string; owner: string | null; config: NativeRhythmConfig };
    const saved = globalThis.sessionStorage?.getItem(key);
    let status: NativeStatus;
    if (saved) {
      pending = JSON.parse(saved) as typeof pending;
      if (!isNativeHostIncarnationId(pending.host) || !isNativeHostIncarnationId(pending.intent) || /^0+$/.test(pending.intent) ||
          !Number.isSafeInteger(pending.baseline) || pending.baseline < 0 || !Number.isSafeInteger(pending.baselineConfig) || pending.baselineConfig < 0 || !Number.isFinite(pending.baselineBpm) ||
          !isNativeHostIncarnationId(pending.baselineTempoIntent) || (pending.owner !== null && typeof pending.owner !== 'string') || !isNativeRhythmConfig(pending.config) ||
          JSON.stringify(pending.config) !== JSON.stringify(config) || pending.owner !== (receiptOwner ?? null) || (expectedHostIncarnationId && pending.host !== expectedHostIncarnationId)) {
        throw new Error('An earlier Native rhythm tempo request is unresolved; reconcile its exact receipt before changing settings.');
      }
      status = await this.getStatus();
    } else {
      status = await this.getStatus();
      if (patch && status.nativeRhythm && isNativeRhythmConfig(status.nativeRhythm)) {
        const current = status.nativeRhythm;
        const refreshed: NativeRhythmConfig = { enabled: current.enabled, bpm: current.bpm, kitIndex: current.kitIndex,
          patternIndex: current.patternIndex, variation: current.variation, section: current.section,
          swingPercent: current.swingPercent, quantizeGrid: current.quantizeGrid, volume: current.volume, ...patch };
        if (!isNativeRhythmConfig(refreshed)) throw new Error('Native rhythm patch is invalid for the current host settings.');
        config = refreshed;
      }
      if (!isNativeHostIncarnationId(status.hostIncarnationId) || (expectedHostIncarnationId && status.hostIncarnationId !== expectedHostIncarnationId) ||
          status.nativeRhythm?.tempoRequestReceiptVersion !== 1 || !Number.isSafeInteger(status.nativeRhythm.configRequestedRevision) || !Number.isSafeInteger(status.nativeRhythm.tempoRequestedRevision) ||
          !Number.isSafeInteger(status.nativeRhythm.tempoAppliedRevision) || status.nativeRhythm.tempoAppliedValid !== true ||
          (status.nativeRhythm.tempoAppliedRevision !== status.nativeRhythm.tempoRequestedRevision &&
            (config.bpm !== status.nativeRhythm.bpm || !isNativeHostIncarnationId(status.nativeRhythm.tempoRequestIntentId) ||
              /^0+$/.test(status.nativeRhythm.tempoRequestIntentId))) ||
          !isNativeHostIncarnationId(status.nativeRhythm.tempoRequestIntentId)) {
        throw new Error('Native rhythm cannot bind a new tempo request to a settled host revision; no request was submitted.');
      }
      if (globalThis.sessionStorage?.getItem(key)) return this.setRhythm(config, expectedHostIncarnationId, receiptOwner, patch);
      pending = { host: status.hostIncarnationId, intent: createNativeRhythmIntentId(), baseline: status.nativeRhythm.tempoRequestedRevision!, baselineConfig: status.nativeRhythm.configRequestedRevision!, baselineBpm: status.nativeRhythm.bpm, baselineTempoIntent: status.nativeRhythm.tempoRequestIntentId, owner: receiptOwner ?? null, config };
      const encoded = JSON.stringify(pending);
      try { globalThis.sessionStorage.setItem(key, encoded); if (globalThis.sessionStorage.getItem(key) !== encoded) throw new Error('storage verification failed'); }
      catch { throw new Error('Native rhythm request identity could not be retained; no request was submitted.'); }
      try {
        status = await this.request<NativeStatus>('/v1/native-rhythm/config', { method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Native-Host-Incarnation': pending.host,
            'X-Native-Operation-Id': pending.intent, 'X-Native-Tempo-Revision': String(pending.baseline),
            'X-Native-Rhythm-Revision': String(pending.baselineConfig) }, body: JSON.stringify(config) });
        if (status.nativeRhythm?.acceptedTempoRevision !== pending.baseline + (pending.baselineBpm === config.bpm ? 0 : 1)) throw new Error('Native rhythm acceptance did not identify this tempo revision.');
      } catch (error) {
        // This endpoint's explicit 409 paths return before setNativeRhythmConfig
        // succeeds. Its generic 400 exception handler also wraps response
        // serialization after the mutation, so a 400 is not proof of rejection.
        if (error instanceof NativeBridgeHttpError && error.status === 409) {
          globalThis.sessionStorage.removeItem(key); throw error;
        }
        status = await this.getStatus();
      }
    }
    const changesBpm = pending.baselineBpm !== pending.config.bpm;
    if (!changesBpm && status.nativeRhythm?.configRequestIntentId !== pending.intent) {
      throw new Error('Native rhythm configuration acceptance is unavailable or superseded; outcome remains unknown.');
    }
    const acknowledged = await this.waitForRhythmTempoReceipt(pending.host, pending.baseline + (changesBpm ? 1 : 0), pending.config.bpm,
      changesBpm ? pending.intent : pending.baselineTempoIntent, status);
    if (!changesBpm && (Object.keys(config) as Array<keyof NativeRhythmConfig>).some(field => acknowledged.nativeRhythm?.[field] !== config[field])) {
      throw new Error('Native rhythm settings changed after acceptance; outcome remains unknown.');
    }
    if (pending.owner === null) globalThis.sessionStorage.removeItem(key);
    return acknowledged;
  }

  public releaseRetainedRhythmTempoReceipt(expected: { host: string; revision: number; intent: string; bpm: number }, owner: string): void {
    const key = 'rc505.native.rhythm-tempo-request';
    const saved = globalThis.sessionStorage?.getItem(key);
    if (!saved) return;
    const pending = JSON.parse(saved) as { host: string; intent: string; baseline: number; baselineBpm: number; owner: string | null; config: NativeRhythmConfig };
    const changesBpm = pending.baselineBpm !== pending.config?.bpm;
    const tempoIntent = changesBpm ? pending.intent : (JSON.parse(saved) as { baselineTempoIntent: string }).baselineTempoIntent;
    if (pending.owner === null) return; // An unrelated ordinary Rhythm request is not part of this handoff.
    if (pending.owner !== owner || pending.host !== expected.host || pending.config?.bpm !== expected.bpm ||
        pending.baseline + (changesBpm ? 1 : 0) !== expected.revision || tempoIntent !== expected.intent) {
      throw new Error('Retained Native rhythm request does not match the imported tempo receipt.');
    }
    globalThis.sessionStorage.removeItem(key);
    if (globalThis.sessionStorage.getItem(key) !== null) throw new Error('Native rhythm request receipt could not be released.');
  }

  public async setPitch(config: NativePitchConfig): Promise<NativeStatus> {
    return this.request<NativeStatus>('/v1/native-pitch/config', {
      method: 'POST',
      body: JSON.stringify(config),
    });
  }

  public async setCatalogSlot(config: NativeCatalogSlotConfig): Promise<NativeStatus> {
    assertNativeFxTarget(config.path === undefined ? 'track' : config.path, config.trackId === undefined ? 0 : config.trackId);
    if (!(['A', 'B', 'C', 'D'] as const).includes(config.slot) ||
        typeof config.effectId !== 'string' ||
        (config.effectId !== '' && config.effectId !== 'hrm_auto_m' && !Object.prototype.hasOwnProperty.call(NATIVE_CATALOG_FX_LABELS, config.effectId)) ||
        typeof config.bypassed !== 'boolean' ||
        (config.replaceParameters !== undefined && typeof config.replaceParameters !== 'boolean') ||
        (config.parameters !== undefined && (!isObject(config.parameters) ||
          Object.entries(config.parameters).some(([key, value]) => !key || !Number.isFinite(value))))) {
      throw new RangeError('Native catalog slot has an invalid slot, effect type, bypass, or parameter value.');
    }
    return this.request<NativeStatus>('/v1/native-fx/catalog-slot', {
      method: 'POST',
      body: JSON.stringify(config),
    });
  }

  public async queueOscVocMidiEvent(event: NativeOscVocMidiEvent): Promise<NativeStatus> {
    assertNativeFxTarget(event.path, event.trackId === undefined ? 0 : event.trackId);
    if ((event.path !== 'input' && event.path !== 'track') ||
        !(['A', 'B', 'C', 'D'] as const).includes(event.slot) ||
        (event.type !== 'noteOn' && event.type !== 'noteOff') ||
        !Number.isInteger(event.channel) || event.channel < 1 || event.channel > 16 ||
        !Number.isInteger(event.note) || event.note < 0 || event.note > 127 ||
        !Number.isInteger(event.velocity) || event.velocity < 0 || event.velocity > 127 ||
        !Number.isSafeInteger(event.frame) || event.frame < 0) {
      throw new RangeError('Native OSC VOC MIDI event has an invalid path, slot, type, channel, note, velocity, or absolute frame.');
    }
    return this.request<NativeStatus>('/v1/native-fx/osc-voc-midi', {
      method: 'POST',
      body: JSON.stringify(event),
    });
  }

  public async queueCatalogMidiEvent(event: NativeCatalogMidiEvent): Promise<NativeStatus> {
    assertNativeFxTarget(event.path, event.trackId === undefined ? 0 : event.trackId);
    if ((event.effectId !== 'osc_voc_m' && event.effectId !== 'hrm_auto_m') ||
        (event.path !== 'input' && event.path !== 'track') ||
        !(['A', 'B', 'C', 'D'] as const).includes(event.slot) ||
        (event.type !== 'noteOn' && event.type !== 'noteOff') ||
        !Number.isInteger(event.channel) || event.channel < 1 || event.channel > 16 ||
        !Number.isInteger(event.note) || event.note < 0 || event.note > 127 ||
        !Number.isInteger(event.velocity) || event.velocity < 0 || event.velocity > 127 ||
        !Number.isSafeInteger(event.frame) || event.frame < 0) {
      throw new RangeError('Native catalog MIDI event has an invalid effect, path, slot, type, channel, note, velocity, or absolute frame.');
    }
    return this.request<NativeStatus>('/v1/native-fx/catalog-midi', {
      method: 'POST',
      body: JSON.stringify(event),
    });
  }

  private async request<T extends BridgeResponse>(path: string, init?: RequestInit): Promise<T> {
    const method = (init?.method ?? 'GET').toUpperCase();
    const controller = new AbortController();
    let timedOut = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeoutError = new Error(`Native bridge request ${path} timed out after ${NATIVE_BRIDGE_REQUEST_TIMEOUT_MS} ms.`);
    const deadline = new Promise<never>((_resolve, reject) => {
      timeoutId = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(timeoutError);
      }, NATIVE_BRIDGE_REQUEST_TIMEOUT_MS);
    });

    const operation = (async () => {
      let response: Response;
      try {
        response = await fetch(`${this.baseUrl}${path}`, {
          headers: {
            'Content-Type': 'application/json',
          },
          ...init,
          signal: controller.signal,
        });
      } catch (error) {
        if (timedOut) throw timeoutError;
        throw new Error(`Native bridge is unreachable at ${this.baseUrl}: ${error}`);
      }

      const payload = (await response.json()) as T;
      if (response.ok === false || !payload.ok) {
        throw new NativeBridgeHttpError(payload.error || `Native bridge request failed${response.status ? ` with HTTP ${response.status}` : ''}.`,
          response.status || 0);
      }
      return payload;
    })();

    try {
      // The timeout covers both receiving headers and reading the JSON body.
      // Timed-out commands are aborted and never replayed automatically.
      return await Promise.race([operation, deadline]);
    } catch (error) {
      if (!timedOut) throw error;

      // A timed-out write may have reached the host even though its response
      // did not reach us. Read the host state once; never replay the write.
      // GET timeouts do not enter this branch and therefore cannot recurse.
      let reconciledStatus: NativeStatus | null = null;
      let statusReadError: unknown | null = null;
      if (method === 'POST') {
        try {
          reconciledStatus = await this.getStatus();
        } catch (readError) {
          statusReadError = readError;
        }
      }
      throw new NativeBridgeRequestTimeoutError(
        path,
        method,
        NATIVE_BRIDGE_REQUEST_TIMEOUT_MS,
        reconciledStatus,
        statusReadError,
      );
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    }
  }

  private async readHttpError(response: Response, fallback: string): Promise<Error> {
    let message = `${fallback} with HTTP ${response.status}.`;
    try {
      const payload = await response.json() as BridgeResponse;
      if (payload.error) message = payload.error;
    } catch {
      // Keep the status-based message for non-JSON bridge errors.
    }
    return new Error(message);
  }
}

/** Input accepts only target 0; Track accepts legacy 0 or explicit loop IDs 1..5. */
export function assertNativeFxTarget(path: string, trackId: number): void {
  if ((path !== 'input' && path !== 'track') || !Number.isInteger(trackId) || trackId < 0 || trackId > 5 ||
      (path === 'input' && trackId !== 0)) {
    throw new RangeError('Native FX target requires Input track ID 0 or Track ID 0–5.');
  }
}

function assertNativeTrackId(trackId: number): void {
  if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5) {
    throw new RangeError('Native track ID must be an integer between 1 and 5.');
  }
}

/** Validate every Native endpoint before making a request, matching LooperCore's current transport ranges. */
export function isNativeLoopTransportConfig(config: NativeLoopTransportConfig): boolean {
  return (config.mode === 'off' || config.mode === 'beatShift' || config.mode === 'vinylFlick')
    && (config.oneShot === undefined || typeof config.oneShot === 'boolean')
    && (config.reverse === undefined || typeof config.reverse === 'boolean')
    && Number.isFinite(config.beatOffsetBeats) && config.beatOffsetBeats >= -4 && config.beatOffsetBeats <= 4
    && Number.isFinite(config.bpm) && config.bpm >= 20 && config.bpm <= 300
    && Number.isFinite(config.crossfadeMs) && config.crossfadeMs >= 1 && config.crossfadeMs <= 10
    && Number.isFinite(config.vinylSpeedPercent) && config.vinylSpeedPercent >= -100 && config.vinylSpeedPercent <= 100
    && Number.isFinite(config.motorReturnSeconds) && config.motorReturnSeconds >= 0.05 && config.motorReturnSeconds <= 10
    && Number.isFinite(config.brakePercent) && config.brakePercent >= 0 && config.brakePercent <= 100
    && Number.isFinite(config.vinylMixPercent) && config.vinylMixPercent >= 0 && config.vinylMixPercent <= 100;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function cancelResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Keep the metadata validation error; cancelling only releases the body early.
  }
}
