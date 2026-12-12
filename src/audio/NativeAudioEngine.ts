import { inputStrip, meterSignal, type MixerSignal } from './MixerSignal';
import { nativeBridgeEndpoint } from './nativeBridgeEndpoint';
import { type Rc505Settings, packRc505Settings, unpackRc505Settings } from './rc505Settings';
import type { RecordPlaySettings, RecordPlaySettingsPatch } from './RecordPlaySettings';
import { createNativeRc505MemoryRuntime } from './NativeRc505MemoryRuntime';
import { ProjectMemoryStore } from './projectMemoryStore';
import type { Rc505MemoryRuntime } from './Rc505Memory';
import { isOfficialFxSlotAllowed } from './fx/official/parameters';
import { findOfficialRuntimeParameter, isOfficialRuntimeValueValid, resolveOfficialEffect, officialParameterDomain, encodeOfficialValue } from './fx/official/parameters';
import { mixerState, mixerChannelIndex, assertMixerLevel, type MixerChannel, type MixerState } from './Mixer';
import { TrackState } from '../core/types';
import { Transport } from '../core/Transport';
import { assertNativeFxTarget, isNativeHostIncarnationId, nativeRecordTempoToken, nativeRecordTempoTokenMatches, NativeBridgeClient, NativeBridgeHttpError, NativeBridgeRequestTimeoutError, NativeTrackFxApplyAcknowledgementError, NativeProjectImportIndeterminateError, NativeAutoRecTriggerWonCancelError, type NativeCatalogSlotStatus, type NativeCatalogMidiSlotStatus, type NativeBackend, type NativeCatalogMidiEvent, type NativeCatalogSlotConfig, type NativeConfig, type NativeDeviceCatalog, type NativeDeviceInfo, type NativeFxParameterDescriptor, type NativeFxParameterSchema, type NativeFxSlot, type NativeHqEngine, type NativeDubMode, type NativeDubModeStatus, type NativeTrackPanStatus, type NativeTrackPanEditContext, type NativeLoopTransportConfig, type NativeLoopTransportStatus, type NativeOscVocMidiEvent, type NativePitchConfig, type NativePitchStatus, type NativeProjectImportStatus, type NativeRecordTempoToken, type NativeStatus, type NativeTrackHistoryStatus, type NativeTrackMarkStatus } from './NativeBridgeClient';
import {
  assertHqWavExportMemoryBudget,
  type HqWavExportOptions,
  type HqWavExportRequestOptions,
  type HqWavExportResult,
} from './export/hqWavExport';
import { encodeWav } from './export/wavEncoder';
import { NativeTrackProxy } from './NativeTrackProxy';
import type { TrackFxApplyStatus } from './TrackFxApplyStatus';
import { NativeRhythmEngine } from './NativeRhythmEngine';
import { NativeRhythmScheduleOutcomeUnknownError, NativeRhythmScheduleRecoveryBlockedError, NativeRhythmScheduleTerminalError } from './NativeBridgeClient';
import { NativeTransportBatchOutcomeUnknownError } from './NativeBridgeClient';
import { unsupportedTrackMarkState, type TrackMarkActionResult, type TrackMarkState } from './TrackMark';
import { encodeProjectArchive, PROJECT_ARCHIVE_LIMITS, type NativeProjectImportCommitReceipt, type NativeProjectRestoreToken, type ProjectArchive, type ProjectArchiveTrackList } from './projectArchive';
import { sanitizeNativeStepSlicerParameters, type NativeStepSlicerParameters } from './nativeStepSlicerParameters';
import {
  NATIVE_CATALOG_EMPTY_LABEL,
  NATIVE_CATALOG_FX_LABELS,
  NATIVE_FX_SLOT_IDS,
  canonicalNativeCatalogParameters,
  nativeCatalogEffectId,
  nativeCatalogFxOptions,
  nativeCatalogMacroParameters,
  nativeFilterAmount,
  nativeCatalogSlotConfig,
  type NativeCatalogFxState,
  type NativeFxPath,
} from './nativeFxCatalog';

export interface NativeDeviceSelection {
  backends: NativeBackend[];
  selectedBackend: NativeBackend;
  inputs: NativeDeviceInfo[];
  outputs: NativeDeviceInfo[];
  sampleRates: number[];
  bufferOptions: number[];
}

type NativeProjectTrackRevisionSnapshot = ReadonlyArray<{
  readonly trackId: number;
  readonly state: string;
  readonly contentRevision: number;
}>;

function nativeProjectTrackSnapshot(tracks: NativeStatus['nativeTracks']): NativeProjectTrackRevisionSnapshot | null {
  if (!Array.isArray(tracks) || tracks.length !== 5) return null;
  const snapshot = tracks.map((track) => {
    if (!Number.isInteger(track.trackId) || track.trackId < 1 || track.trackId > 5 ||
        typeof track.state !== 'string' || !Number.isSafeInteger(track.contentRevision) || track.contentRevision! < 0) return null;
    return { trackId: track.trackId, state: track.state, contentRevision: track.contentRevision! };
  });
  if (snapshot.some((track) => track === null) || new Set(snapshot.map((track) => track!.trackId)).size !== 5) return null;
  return snapshot.map((track) => track!).sort((left, right) => left.trackId - right.trackId);
}

function sameNativeProjectTrackSnapshot(left: NativeProjectTrackRevisionSnapshot, right: NativeProjectTrackRevisionSnapshot): boolean {
  return left.length === right.length && left.every((track, index) => {
    const other = right[index];
    return !!other && track.trackId === other.trackId && track.contentRevision === other.contentRevision && track.state === other.state;
  });
}

export interface LatencyInfo {
  backend: NativeBackend | null;
  sampleRate: number;
  bufferFrames: number;
  inputLatencyMs: number | null;
  outputLatencyMs: number | null;
  roundTripLatencyMs: number | null;
  inputPeak: number;
  outputPeak: number;
  xrunsOrDropouts: number;
  bridgeAvailable: boolean;
  engineRunning: boolean;
}

export interface NativeUiStatus {
  /** Read-only telemetry remains valid during a live transport acknowledgement. */
  nativeTransportPending?: boolean;
  bridgeAvailable: boolean;
  engineRunning: boolean;
  ready: boolean;
  message: string;
  lastError: string;
}

export class NativeProjectArchiveCommittedError extends Error {
  public readonly generation: number;
  public readonly archiveCommitted = true;
  public readonly projectContentRevision: number;
  public readonly recoveryUnavailable: boolean;

  public constructor(generation: number, projectContentRevision: number, cause: unknown, recoveryUnavailable = false) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`Project audio was imported successfully (generation ${generation}), but Native project reconciliation did not complete: ${detail}`);
    this.name = 'NativeProjectArchiveCommittedError';
    this.generation = generation;
    this.projectContentRevision = projectContentRevision;
    this.recoveryUnavailable = recoveryUnavailable;
  }
}

class CommittedImportRecoveryUnavailableError extends Error {}
class NativeProjectHostIncarnationMismatchError extends Error {}

export interface NativeCatalogFxSlotRuntime {
  path: NativeFxPath;
  slot: NativeFxSlot;
  trackId: number;
  requestedBypassed: boolean;
  appliedBypassed: boolean | null;
  prepared: boolean | null;
  processingFaulted: boolean;
  controlFaulted: boolean;
  pendingApply: boolean;
  /** A locally queued edit can precede the first host response. */
  editInFlight?: boolean;
  /** Only bypass changed. Parameter gestures can continue on this processor. */
  bypassOnlyPending?: boolean;
  /** A timed-out write is never replayed; reconcile its revision before deciding whether it applied. */
  outcomeUnknown?: boolean;
  baselineRequestedRevision?: number | null;
  requestedRevision: number | null;
  appliedRevision: number | null;
  requestedEffectId: string | null;
  acknowledgedEffectId: string | null;
  requestedParameters: Record<string, number>;
  acknowledgedParameters: Record<string, number> | null;
  acknowledged: boolean;
  pendingRestart: boolean;
  error: string;
}

export interface NativeTrackFxStatus {
  trackId: number;
  available: boolean;
  routeMode: 'per-track-pre-mix' | 'unavailable';
  perTrackFxChainAvailable: boolean;
  legacySharedPostmix: true;
  slots: Array<NativeCatalogFxSlotRuntime & {
    slotIndex: number;
    type: string | null;
    value: number;
    active: boolean;
    bypassed: boolean;
    parameters: Record<string, number>;
    state: 'empty' | 'loading' | 'ready' | 'error';
  }>;
}

export interface NativeOscVocFrameAnchor {
  /** Native callback frame sampled when the last status response arrived. */
  sampleFrame: number;
  /** `performance.now()` time paired with sampleFrame, in milliseconds. */
  observedAtPerformanceTimeMs: number;
  sampleRate: number;
  bufferFrames: number;
  /** Suggested future-frame margin for loopback and callback scheduling jitter. */
  suggestedLeadFrames: number;
}

const TRACK_STATE_VALUES = Object.values(TrackState);

function isNativeTrackMarkStatus(value: NativeTrackMarkStatus): boolean {
  return typeof value.exists === 'boolean'
    && typeof value.canSet === 'boolean'
    && typeof value.canClear === 'boolean'
    && typeof value.busy === 'boolean'
    && Number.isSafeInteger(value.retainedPcmBytes) && value.retainedPcmBytes >= 0
    && typeof value.unavailableReason === 'string'
    && Number.isSafeInteger(value.requestedGeneration) && value.requestedGeneration >= 0
    && Number.isSafeInteger(value.appliedGeneration) && value.appliedGeneration >= 0
    && value.appliedGeneration <= value.requestedGeneration;
}
export const DEFAULT_NATIVE_HQ_ENGINE: NativeHqEngine = 'R3';

export class NativeAudioEngine {
  private static instance: NativeAudioEngine;

  public readonly tracks: NativeTrackProxy[];
  public readonly rhythmEngine: NativeRhythmEngine;
  public readonly trackStates: Int32Array;
  public readonly trackPositions: Float32Array;
  public readonly sharedBuffer: SharedArrayBuffer;

  public selectedInputDeviceId: string | null = null;
  public selectedOutputDeviceId: string | null = null;
  public selectedBackend: NativeBackend = 'WASAPI';
  public selectedSampleRate = 48000;
  public selectedBufferFrames = 128;
  public nativeLooperStorageBudgetBytes = 768 * 1024 * 1024;
  public monitoringEnabled = false;
  // A stopped/unconfigured host reports false. That observation is not an
  // opt-out. Only a confirmed INPUT THRU gesture creates a preference.
  private inputThruPreference?: boolean;

  private readonly bridge = new NativeBridgeClient();
  private readonly monitoringListeners = new Set<(enabled: boolean) => void>();
  private readonly latencyListeners = new Set<(info: LatencyInfo) => void>();
  private readonly statusListeners = new Set<(status: NativeUiStatus) => void>();

  private deviceCatalog: NativeDeviceCatalog | null = null;
  private latestStatus: NativeStatus | null = null;
  private nativeOscVocFrameObservedAtMs = 0;
  private bridgeAvailable = false;
  private engineRunning = false;
  private deviceConfigStaged = false;
  private nativeRhythmScheduleRecoveryBlocked = false;
  private nativeTransportBatchPending = false;
  private nativeTransportBatchSettled: Promise<void> | null = null;
  private nativeReceiptRecoveryInFlight: Promise<string> | null = null;
  private nativeTrackTempoConfirmationInFlight: Promise<void> | null = null;
  private nativeTransportBatchRecoveryRetryAfter = 0;
  private nativeTempoRecoveryError = '';
  private nativeProjectTempoCleanupError = '';
  private suppressRecoveryTempoSync = false;
  private initInFlight: Promise<void> | null = null;
  private restartInFlight: Promise<void> | null = null;
  private pollHandle: number | null = null;
  private statusPollInFlight = false;
  private statusPollFailures = 0;
  private lastError = '';
  private nativeAllRejectedNotice = '';
  private readonly nativeCatalogFxStates: Record<NativeFxPath, NativeCatalogFxState[]> = {
    input: NATIVE_FX_SLOT_IDS.map(() => ({ type: '', value: 0, active: false, parameters: {} })),
    track: NATIVE_FX_SLOT_IDS.map(() => ({ type: '', value: 0, active: false, parameters: {} })),
  };
  private readonly nativeStepSlicerParameters: Record<NativeFxPath, NativeStepSlicerParameters[]> = {
    input: NATIVE_FX_SLOT_IDS.map(() => sanitizeNativeStepSlicerParameters(undefined)),
    track: NATIVE_FX_SLOT_IDS.map(() => sanitizeNativeStepSlicerParameters(undefined)),
  };
  private readonly nativePerTrackFxStates = Array.from({ length: 5 }, () =>
    NATIVE_FX_SLOT_IDS.map((): NativeCatalogFxState => ({ type: '', value: 0, active: false, parameters: {} })));
  private readonly nativePerTrackStepSlicerParameters = Array.from({ length: 5 }, () =>
    NATIVE_FX_SLOT_IDS.map(() => sanitizeNativeStepSlicerParameters(undefined)));
  private readonly nativePerTrackFxEdited = new Set<number>();
  private readonly nativeCatalogFxRuntime = new Map<string, NativeCatalogFxSlotRuntime>();
  private readonly nativeCatalogSlotEditRevisions = new Map<string, number>();
  /** Slots explicitly edited in this frontend session and not yet confirmed by host readback. */
  private readonly nativeCatalogFxDirtySlots = new Set<string>();
  /** Edit revision associated with each in-flight Native catalog write. */
  private readonly nativeCatalogFxSubmittedEditRevisions = new Map<string, number>();
  /** Unsent edits waiting for a previously accepted slot revision to render. */
  private readonly deferredNativeFxEdits = new Map<string, { path: NativeFxPath; slot: NativeFxSlot; trackId: number; revision: number }>();
  /** Host-authored snapshots adopted without issuing writes. */
  private readonly nativeCatalogFxHydratedSlots = new Set<string>();
  /** Legacy host status can omit parameters; bypass edits must then stay patch-only. */
  private readonly nativeCatalogFxUnknownParameterSlots = new Set<string>();
  private nativeFxSyncRevision = 0;
  private nativeFxSyncRunning = false;
  private nativeFxSyncScheduled = false;
  private syncingNativeRhythmBpm = false;
  private recoveryTempoAdoptionBlocked = false;
  private boundTempoHost: string | null = null;
  private readonly retiredTempoHosts = new Set<string>();
  private tempoHostChangeDetected = false;
  private confirmedTempoRevision = -1;
  private confirmedTempoBpm: number | null = null;
  private readonly locallyOwnedTempoIntents = new Set<string>();
  private lastObservedLocalTempoRevision = Transport.getInstance().tempoMutationRevision;
  private localTempoIntent: { revision: number; bpm: number; host: string | null; floor: number;
    state: 'unsent' | 'pending' | 'failed' } | null = null;
  private localTempoError = '';
  private localTempoNotice = '';
  private nativeMemoryTransportSyncSuppressions = 0;
  private readonly pendingProjectImportSync = new Map<number, Pick<ProjectArchive, 'bpm' | 'transport'> & {
    hostIncarnationId: string;
    operationStartTransport: NativeProjectRestoreToken['transport'];
    operationStartTransportRevision: number;
    synchronizationStarted: boolean;
    callbackTrackSnapshot?: NativeProjectTrackRevisionSnapshot;
    synchronizedTransportRevision?: number;
  }>();
  private readonly onTransportBpmChange = () => {
    this.scheduleNativeFxSync();
    const transport = Transport.getInstance();
    const revision = transport.tempoMutationRevision;
    if (revision === this.lastObservedLocalTempoRevision) return;
    this.lastObservedLocalTempoRevision = revision;
    if (this.syncingNativeRhythmBpm) return;
    this.localTempoIntent = { revision, bpm: transport.bpm, host: this.boundTempoHost,
      floor: this.confirmedTempoRevision, state: 'unsent' };
    this.localTempoError = '';
    this.localTempoNotice = '';
    this.emitAll();
    this.dispatchLocalTempoIntent();
  };

  private constructor() {
    this.rhythmEngine = new NativeRhythmEngine({
      bridge: () => this.bridge,
      status: () => this.latestStatus,
      bridgeAvailable: () => this.bridgeAvailable,
      applyStatus: (status, synchronizeRhythmBpm = true) => this.applyStatus(status, synchronizeRhythmBpm),
      reportError: (error) => {
        this.reportCommandFailure(error);
        this.syncNativeRhythmBpm();
      },
      notify: () => this.emitAll(),
    });
    this.sharedBuffer = new SharedArrayBuffer(1024);
    this.trackStates = new Int32Array(this.sharedBuffer, 0, 5);
    this.trackPositions = new Float32Array(this.sharedBuffer, 20, 5);
    this.tracks = Array.from({ length: 5 }, (_, index) => new NativeTrackProxy(this, index + 1));
    this.resetAllTrackTelemetry();
    this.loadPreferences();
    Transport.getInstance().on('bpm-change', this.onTransportBpmChange);
    Transport.getInstance().on('time-signature-change', this.onTransportBpmChange);
  }

  public static getInstance(): NativeAudioEngine {
    if (!NativeAudioEngine.instance) {
      NativeAudioEngine.instance = new NativeAudioEngine();
    }
    return NativeAudioEngine.instance;
  }

  public async applyRoutingGraph(graph: import('./DeskRouting').RoutingGraph | null) {
    await this.dispatchStatusRequest(() => this.bridge.applyDeskRoutes(graph));
    return this.getRoutingStatus();
  }

  public getRoutingStatus() {
    return this.latestStatus?.audioRouteStatus ?? [];
  }

  public getAudioRoutes() {
    return this.bridge.getAudioRoutes();
  }

  public async getAudioRouteStatus() {
    const status = await this.bridge.getStatus();
    // A settings probe must never open an audio device.
    if (!this.bridgeAvailable && !status.engineRunning) this.applyStatus(status);
    return status;
  }

  private inputThruForRoute(current: NativeStatus | null, route: Omit<NativeConfig, 'monitoringEnabled'>): boolean {
    const sameRoute = current?.inputDeviceId && current.backend === route.backend &&
      (current.outputBackend ?? current.backend) === (route.outputBackend ?? route.backend) &&
      current.inputDeviceId === route.inputDeviceId && current.outputDeviceId === route.outputDeviceId &&
      (current.inputChannel ?? 1) === (route.inputChannel ?? 1) &&
      (current.outputChannel ?? 1) === (route.outputChannel ?? 1) &&
      (current.inputChannelCount ?? 0) === (route.inputChannelCount ?? 0) &&
      (current.outputChannelCount ?? 0) === (route.outputChannelCount ?? 0);
    if (current?.engineRunning && sameRoute) return current.monitoringEnabled;
    return this.inputThruPreference ?? true;
  }

  public async configureDeviceStream(config: Omit<NativeConfig, 'monitoringEnabled'>): Promise<NativeStatus> {
    if (this.initInFlight || this.restartInFlight) throw new Error('Native audio is already starting.');
    const current = await this.bridge.getStatus();
    const route = { ...config, monitoringEnabled: this.inputThruForRoute(current, config) };
    if (current.engineRunning && this.isNativeReady()) {
      // A running host reopens the selected route in one transaction.
      // No second start request, no replay of the web page's FX preferences.
      await this.dispatchStatusRequest(() => this.bridge.applyConfig(route));
    } else {
      await this.init(route);
    }
    const started = this.latestStatus;
    if (!started?.engineRunning || started.monitoringEnabled !== route.monitoringEnabled || started.sampleRate !== route.sampleRate ||
        started.backend !== route.backend || started.outputBackend !== route.outputBackend ||
        started.inputDeviceId !== route.inputDeviceId || started.outputDeviceId !== route.outputDeviceId ||
        started.inputChannel !== route.inputChannel || started.inputChannelCount !== route.inputChannelCount ||
        started.outputChannel !== route.outputChannel || started.outputChannelCount !== route.outputChannelCount) {
      throw new Error('Native host did not confirm the selected device route.');
    }
    this.savePreferences();
    return started;
  }

  public async init(route?: NativeConfig) {
    if (this.initInFlight) {
      return this.initInFlight;
    }

    this.nativeAllRejectedNotice = '';
    this.restoreRetainedLocalTempoIntent();
    const tempoRevision = Transport.getInstance().tempoMutationRevision;
    this.recoveryTempoAdoptionBlocked = true;
    this.suppressRecoveryTempoSync = true;
    const operation = (async () => {
      await this.initializeNative(route);
      await this.reconcileLocalTempoIntent();
      this.suppressRecoveryTempoSync = false;
      this.recoveryTempoAdoptionBlocked = false;
      if (Transport.getInstance().tempoMutationRevision === tempoRevision) this.syncNativeRhythmBpm();
      this.dispatchLocalTempoIntent();
    })();
    this.initInFlight = operation;
    try { await operation; }
    finally {
      this.suppressRecoveryTempoSync = false;
      if (this.initInFlight === operation) this.initInFlight = null;
      this.emitAll();
    }
  }

  /** Stop the live host before applying saved FX type changes, then restore audio. */
  public async restartAudio(): Promise<void> {
    if (this.initInFlight) await this.initInFlight;
    if (this.restartInFlight) return this.restartInFlight;
    this.nativeAllRejectedNotice = '';

    const tempoRevision = Transport.getInstance().tempoMutationRevision;
    this.recoveryTempoAdoptionBlocked = true;
    this.suppressRecoveryTempoSync = true;
    const restart = (async () => {
      await this.performRestartAudio();
      await this.reconcileLocalTempoIntent();
      this.suppressRecoveryTempoSync = false;
      this.recoveryTempoAdoptionBlocked = false;
      if (Transport.getInstance().tempoMutationRevision === tempoRevision) this.syncNativeRhythmBpm();
      this.dispatchLocalTempoIntent();
    })();
    this.restartInFlight = restart;
    try { await restart; }
    finally {
      this.suppressRecoveryTempoSync = false;
      if (this.restartInFlight === restart) this.restartInFlight = null;
      this.emitAll();
    }
  }

  private async performRestartAudio(): Promise<void> {
    this.stopPolling();
    let failureHandled = false;
    let batchNotice = '';
    try {
      if (this.bridgeAvailable) {
        await this.bridge.health();
        batchNotice = await this.recoverNativeReceipts();
        this.bindTempoHostFromConnection(await this.bridge.getStatus());
      }
      if (!this.bridgeAvailable) {
        failureHandled = true;
        await this.init();
        return;
      }
      if (!this.deviceCatalog) await this.refreshCatalog();

      if (this.engineRunning) {
        const stopped = await this.bridge.stopEngine();
        this.applyStatus(stopped);
        if (stopped.engineRunning) {
          throw new Error('Native audio host acknowledged the stop request but still reports running; saved FX were not applied.');
        }
      }

      // applyAndStart applies the latest configuration, synchronizes every
      // shared and per-track catalog slot while stopped, then starts the host.
      failureHandled = true;
      await this.applyAndStart();
      if (batchNotice) this.lastError = batchNotice;
      this.emitAll();
    } catch (error) {
      if (!failureHandled && !this.nativeTempoRecoveryError && !this.nativeProjectTempoCleanupError) this.handleBridgeFailure(error, false);
      throw error;
    } finally {
      if (this.bridgeAvailable) this.startPolling();
    }
  }

  public async getDevices(): Promise<NativeDeviceSelection> {
    if (!this.deviceCatalog) {
      await this.refreshCatalog();
      if (!this.bridgeAvailable) {
        this.bridgeAvailable = true;
        this.emitAll();
      }
    }

    if (!this.deviceCatalog) {
      throw new Error('Native device catalog is unavailable.');
    }

    return this.buildSelectionFromCatalog(this.deviceCatalog);
  }

  public async setBackend(backend: NativeBackend) {
    if (backend !== this.selectedBackend && import.meta.env.VITE_RC505_NATIVE_HOST_PORT && !this.engineRunning) {
      this.selectedInputDeviceId = null;
      this.selectedOutputDeviceId = null;
    }
    this.selectedBackend = backend;
    const selection = await this.getDevices();
    this.selectedInputDeviceId = this.selectedInputDeviceId || this.deviceCatalog?.defaultInputIdByBackend[backend] || selection.inputs[0]?.id || null;
    this.selectedOutputDeviceId = this.selectedOutputDeviceId || this.deviceCatalog?.defaultOutputIdByBackend[backend] || selection.outputs[0]?.id || null;

    const supportedRates = this.deriveSampleRates(selection.inputs, selection.outputs);
    if (!supportedRates.includes(this.selectedSampleRate)) {
      this.selectedSampleRate = supportedRates[0] ?? 48000;
    }

    await this.applyDeviceEdit();
  }

  public async setInputDevice(deviceId: string) {
    this.selectedInputDeviceId = deviceId || null;
    await this.applyDeviceEdit();
  }

  public async setOutputDevice(deviceId: string) {
    this.selectedOutputDeviceId = deviceId || null;
    await this.applyDeviceEdit();
  }

  public async setSampleRate(sampleRate: number) {
    const previousSampleRate = this.selectedSampleRate;
    this.selectedSampleRate = sampleRate;
    try {
      await this.applyDeviceEdit();
    } catch (error) {
      this.selectedSampleRate = previousSampleRate;
      throw error;
    }
  }

  public async setNativeLooperStorageBudget(budgetBytes: number) {
    const previousBudget = this.nativeLooperStorageBudgetBytes;
    this.nativeLooperStorageBudgetBytes = budgetBytes;
    try {
      await this.applyDeviceEdit();
    } catch (error) {
      this.nativeLooperStorageBudgetBytes = previousBudget;
      throw error;
    }
  }

  public async setBufferFrames(bufferFrames: number) {
    this.selectedBufferFrames = bufferFrames;
    await this.applyDeviceEdit();
  }

  private async applyDeviceEdit(): Promise<void> {
    if (import.meta.env.VITE_RC505_NATIVE_HOST_PORT && !this.engineRunning) {
      this.deviceConfigStaged = true;
      return;
    }
    await this.applyAndStart(undefined, this.engineRunning);
  }

  public async setMonitoring(enabled: boolean) {
    const status = await this.dispatchStatusRequest(() => this.bridge.setMonitoring(enabled));
    if (status.monitoringEnabled !== enabled) throw new Error('Native host did not confirm INPUT THRU.');
    this.inputThruPreference = enabled;
    try {
      localStorage.setItem('nativeInputThru.v1', String(enabled));
    } catch { /* Storage may be unavailable. Keep the confirmed session setting. */ }
  }

  /**
   * Returns the latest Native sample-clock/Browser monotonic-time anchor.
   * Callers can convert Web MIDI `timeStamp` values to an absolute frame and
   * add suggestedLeadFrames before queueOscVocMidiEvent().
   */
  public getOscVocMidiFrameAnchor(): NativeOscVocFrameAnchor | null {
    const status = this.latestStatus;
    const sampleFrame = status?.nativeSampleFrame;
    const sampleRate = status?.sampleRate;
    const bufferFrames = status?.bufferFrames;
    if (!this.engineRunning || !Number.isSafeInteger(sampleFrame) || sampleFrame! < 0 ||
        !Number.isInteger(sampleRate) || sampleRate! <= 0 ||
        !Number.isInteger(bufferFrames) || bufferFrames! <= 0) {
      return null;
    }
    return {
      sampleFrame: sampleFrame!,
      observedAtPerformanceTimeMs: this.nativeOscVocFrameObservedAtMs,
      sampleRate: sampleRate!,
      bufferFrames: bufferFrames!,
      suggestedLeadFrames: Math.max(bufferFrames! * 2, Math.ceil(sampleRate! * 0.02)),
    };
  }

  /** Queues one bounded MIDI note event at an absolute Native sample frame. */
  public async queueOscVocMidiEvent(event: NativeOscVocMidiEvent): Promise<NativeStatus> {
    const status = await this.bridge.queueOscVocMidiEvent(event);
    this.applyStatus(status);
    return status;
  }

  /** Queues one event only to the exact selected MIDI-driven catalog slot. */
  public async queueCatalogMidiEvent(event: NativeCatalogMidiEvent): Promise<NativeStatus> {
    const status = await this.bridge.queueCatalogMidiEvent(event);
    this.applyStatus(status);
    return status;
  }

  /** Configures the single Native looper's callback-owned pitch route. */
  public async setPitch(config: NativePitchConfig): Promise<NativeStatus> {
    return this.dispatchStatusRequest(() => this.bridge.setPitch(config));
  }

  /** Applies source-aware Native transport to one stored loop and adopts the host's status acknowledgement. */
  public async setLoopTransport(trackId: number, config: NativeLoopTransportConfig): Promise<NativeStatus> {
    return this.dispatchStatusRequest(() => this.bridge.setLoopTransport(trackId, config));
  }

  public async setLoopTransportFx(trackId: number, config: NativeLoopTransportConfig): Promise<NativeStatus> {
    return this.dispatchStatusRequest(() => this.bridge.setLoopTransportFx(trackId, config));
  }

  public async setOneShot(trackId: number, enabled: boolean): Promise<NativeStatus> {
    return this.dispatchStatusRequest(() => this.bridge.setOneShot(trackId, enabled));
  }

  public async setReverse(trackId: number, enabled: boolean): Promise<NativeStatus> {
    return this.dispatchStatusRequest(() => this.bridge.setReverse(trackId, enabled));
  }

  private readonly pendingTrackPans = new Set<number>();

  public isNativeTrackPanWritePending(): boolean {
    return this.pendingTrackPans.size > 0 || (this.latestStatus?.nativeTracks?.some(track => !!track.pan && track.pan.requestedRevision !== track.pan.appliedRevision) ?? false);
  }

  public hasPendingNativeTrackPanChanges(): boolean {
    return this.isNativeTrackPanWritePending() || [1, 2, 3, 4, 5].some(id => this.bridge.hasUnresolvedNativeTrackPanOperation?.(id, this.latestStatus));
  }

  public getNativeTrackPanStatus(trackId: number): (NativeTrackPanStatus & { hostIncarnationId: string }) | null {
    if (this.nativeMemoryReadbackGeneration !== null || !Number.isInteger(trackId) || trackId < 1 || trackId > 5) return null;
    const status = this.latestStatus;
    const pan = status?.nativeTracks?.find(track => track.trackId === trackId)?.pan;
    const validValue = (value: number) => Number.isInteger(value) && value >= -50 && value <= 50;
    if (!isNativeHostIncarnationId(status?.hostIncarnationId) || !pan || pan.law !== 'webaudio-stereo-v1' || !validValue(pan.applied) || !validValue(pan.requested)
      || !Number.isSafeInteger(pan.requestedRevision) || pan.requestedRevision < 0 || !Number.isSafeInteger(pan.appliedRevision)
      || pan.appliedRevision < 0 || pan.appliedRevision > pan.requestedRevision || status?.nativeMemory?.trackPans?.length !== 5
      || !status.nativeMemory.trackPans.every(validValue) || status.nativeMemory.trackPans[trackId - 1] !== pan.requested) return null;
    return { ...pan, hostIncarnationId: status.hostIncarnationId };
  }

  public async setNativeTrackPan(trackId: number, value: number, context?: NativeTrackPanEditContext): Promise<NativeStatus> {
    if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5 || !Number.isInteger(value) || value < -50 || value > 50) throw new RangeError('Invalid Native PAN.');
    if (this.nativeMemoryReadbackGeneration !== null || this.pendingTrackPans.has(trackId)) throw new Error('Native PAN or Memory operation is pending.');
    this.pendingTrackPans.add(trackId); this.emitAll();
    try {
      let status = await this.bridge.getStatus(); this.applyStatus(status);
      const initial = this.getNativeTrackPanStatus(trackId); const host = status.hostIncarnationId;
      if (!status.engineRunning || !initial || !isNativeHostIncarnationId(host) || initial.hostIncarnationId !== host || initial.requestedRevision !== initial.appliedRevision) throw new Error('Native PAN readback is unavailable or pending; no request was submitted.');
      if (context && (context.hostIncarnationId !== host || context.expectedRevision !== initial.requestedRevision)) throw new Error('Native PAN edit context changed; no request was submitted.');
      let response: NativeStatus;
      try { response = await this.bridge.setTrackPan(trackId, value, initial.requestedRevision, host); }
      catch (error) {
        try { this.applyStatus(await this.bridge.getStatus()); } catch { /* retain confirmed readback */ }
        if (error instanceof NativeBridgeHttpError && error.status === 409) throw error;
        throw new Error('Native PAN POST outcome is unknown. Read back the current setting before retrying.');
      }
      this.applyStatus(response);
      const accepted = response.nativeTracks?.find(track => track.trackId === trackId)?.pan; const revision = accepted?.acceptedRevision;
      if (response.hostIncarnationId !== host || !Number.isSafeInteger(revision) || revision! <= initial.requestedRevision || accepted?.requestedRevision !== revision || accepted?.requested !== value) throw new Error('Native PAN request was superseded or its acknowledgement is invalid.');
      const deadline = Date.now() + 5000; status = response;
      for (;;) {
        const current = this.getNativeTrackPanStatus(trackId);
        if (status.hostIncarnationId !== host || !current || current.requestedRevision !== revision || current.requested !== value || current.appliedRevision > revision!) throw new Error('Native PAN request was superseded or its host changed.');
        if (current.appliedRevision === revision) { if (current.applied !== value) throw new Error('Native PAN callback acknowledgement did not match the request.'); return status; }
        if (Date.now() >= deadline) throw new Error('Native PAN callback acknowledgement timed out; read back before retrying.');
        await new Promise(resolve => setTimeout(resolve, 10)); status = await this.bridge.getStatus(); this.applyStatus(status);
      }
    } finally { this.pendingTrackPans.delete(trackId); this.emitAll(); }
  }

  /** Requests a bounded Native DUB MODE change and returns requested/applied revision readback. */
  public async setNativeDubMode(trackId: number, mode: NativeDubMode): Promise<NativeStatus> {
    if (this.nativeMemoryReadbackGeneration !== null) {
      throw new Error(`Wait for Native Memory generation ${this.nativeMemoryReadbackGeneration} DUB MODE readback.`);
    }
    try {
      const status = await this.bridge.setDubMode(trackId, mode);
      this.applyStatus(status);
      const accepted = status.nativeTracks?.find((track) => track.trackId === trackId)?.dubMode;
      const revision = accepted?.acceptedRevision;
      if (!Number.isSafeInteger(revision) || accepted?.requested !== mode) {
        throw new Error('Native DUB MODE request was superseded before acknowledgement.');
      }
      const deadline = Date.now() + 5_000;
      let latest = status;
      for (;;) {
        const applied = latest.nativeTracks?.find((track) => track.trackId === trackId)?.dubMode;
        if (!applied || applied.requestedRevision > revision! || applied.appliedRevision > revision!) {
          throw new Error('Native DUB MODE request was superseded before callback acknowledgement.');
        }
        if (applied.appliedRevision === revision) {
          if (applied.requestedRevision !== revision || applied.applied !== mode || applied.requested !== mode) {
            throw new Error('Native DUB MODE callback acknowledgement did not match the request.');
          }
          return latest;
        }
        if (Date.now() >= deadline) throw new Error(`Native DUB MODE revision ${revision} was accepted but not callback-applied within 5000 ms.`);
        await new Promise((resolve) => setTimeout(resolve, 10));
        latest = await this.bridge.getStatus();
        this.applyStatus(latest);
      }
    } catch (error) {
      this.reportCommandFailure(error);
      throw error;
    }
  }

  public getOneShot(trackId: number): boolean | null {
    if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5) return null;
    const value = this.latestStatus?.nativeTracks?.find((track) => track.trackId === trackId)?.loopTransportAppliedOneShot;
    return typeof value === 'boolean' ? value : null;
  }

  public getReverse(trackId: number): boolean | null {
    if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5) return null;
    const value = this.latestStatus?.nativeTracks?.find((track) => track.trackId === trackId)?.loopTransportAppliedReverse;
    return typeof value === 'boolean' ? value : null;
  }

  public getNativeBounceSettings(): Readonly<{ bounceSw: boolean; bounceIn: boolean[]; bounceTrack: boolean[] }> | null {
    const value = this.latestStatus?.nativeBounce;
    return value ? { bounceSw: value.bounceSw, bounceIn: [...value.bounceIn], bounceTrack: [...value.bounceTrack] } : null;
  }

  public async setNativeBounceSettings(settings: { bounceSw: boolean; bounceIn: boolean[]; bounceTrack: boolean[] }): Promise<NativeStatus> {
    return this.dispatchStatusRequest(() => this.bridge.setNativeBounceSettings(settings));
  }

  /** Latest per-track loop-transport runtime status; old bridge builds report no status. */
  public getLoopTransportStatus(trackId: number): NativeLoopTransportStatus | null {
    if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5) return null;
    return this.latestStatus?.nativeTracks?.find((track) => track.trackId === trackId)?.loopTransportStatus ?? null;
  }

  public getNativeDubModeStatus(trackId: number): NativeDubModeStatus | null {
    if (this.nativeMemoryReadbackGeneration !== null) return null;
    if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5) return null;
    const status = this.latestStatus;
    const memoryModes = status?.nativeMemory?.dubModes;
    const mode = status?.nativeTracks?.find((track) => track.trackId === trackId)?.dubMode;
    if (!memoryModes || memoryModes.length !== 5 || !mode || memoryModes[trackId - 1] !== mode.requested) return null;
    return mode;
  }

  /** Latest Native pitch route acknowledgement, including its selected track ID. */
  public getNativePitchStatus(): NativePitchStatus | null {
    return this.latestStatus?.nativePitch ?? null;
  }

  public getNativeSampleRate(): number {
    return this.latestStatus?.sampleRate ?? this.selectedSampleRate;
  }

  public onMonitoringChange(listener: (enabled: boolean) => void) {
    this.monitoringListeners.add(listener);
    listener(this.monitoringEnabled);
    return () => {
      this.monitoringListeners.delete(listener);
    };
  }

  public onLatencyInfoChange(listener: (info: LatencyInfo) => void) {
    this.latencyListeners.add(listener);
    listener(this.getLatencyInfo());
    return () => {
      this.latencyListeners.delete(listener);
    };
  }

  public onStatusChange(listener: (status: NativeUiStatus) => void) {
    this.statusListeners.add(listener);
    listener(this.getUiStatus());
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  public getLatencyInfo(): LatencyInfo {
    return {
      backend: this.latestStatus?.backend ?? null,
      sampleRate: this.latestStatus?.sampleRate ?? this.selectedSampleRate,
      bufferFrames: this.latestStatus?.bufferFrames ?? this.selectedBufferFrames,
      inputLatencyMs: this.latestStatus?.inputLatencyMs ?? null,
      outputLatencyMs: this.latestStatus?.outputLatencyMs ?? null,
      roundTripLatencyMs: this.latestStatus?.roundTripEstimateMs ?? null,
      inputPeak: this.latestStatus?.inputPeak ?? 0,
      outputPeak: this.latestStatus?.outputPeak ?? 0,
      xrunsOrDropouts: this.latestStatus?.xrunsOrDropouts ?? 0,
      bridgeAvailable: this.bridgeAvailable,
      engineRunning: this.engineRunning,
    };
  }

  private hasUnresolvedHostBatch(): boolean {
    return (this.latestStatus?.nativeLoopFrameScheduling?.requests ?? []).some(item =>
      !!item && (item.batchMask ?? 0) !== 0 && item.requestedRevision > 0 &&
      item.appliedRevision !== item.requestedRevision && item.cancelledRevision !== item.requestedRevision &&
      item.faultRevision !== item.requestedRevision);
  }

  public getUiStatus(): NativeUiStatus {
    const liveTransport = this.bridgeAvailable && this.engineRunning && !this.initInFlight && !this.restartInFlight &&
      !this.nativeReceiptRecoveryInFlight && !this.tempoHostChangeDetected && !this.recoveryTempoAdoptionBlocked &&
      !this.nativeTempoRecoveryError && !this.nativeProjectTempoCleanupError && !this.nativeRhythmScheduleRecoveryBlocked;
    if (this.localTempoIntent) {
      const failed = this.localTempoIntent.state === 'failed';
      return { bridgeAvailable: this.bridgeAvailable, engineRunning: this.engineRunning, ready: false,
        nativeTransportPending: liveTransport && !failed,
        message: failed ? 'NATIVE BPM OUTCOME UNKNOWN' : 'NATIVE BPM PENDING',
        lastError: failed ? (this.localTempoError || 'Native BPM outcome is unknown; the local intent is retained.')
          : 'Waiting for the exact Native BPM callback acknowledgement.' };
    }

    if (!this.bridgeAvailable) {
      return {
        bridgeAvailable: false,
        engineRunning: false,
        ready: false,
        message: 'NATIVE AUDIO UNAVAILABLE',
        lastError: this.lastError || 'Start native_bridge_host on ' + nativeBridgeEndpoint() + '.',
      };
    }

    if (this.tempoHostChangeDetected) {
      return { bridgeAvailable: true, engineRunning: this.engineRunning, ready: false,
        message: 'NATIVE HOST CHANGED', lastError: 'Retry audio to verify the new Native host before adopting its state.' };
    }

    if (this.nativeTempoRecoveryError) {
      return { bridgeAvailable: true, engineRunning: this.engineRunning, ready: false,
        message: 'NATIVE TEMPO RECEIPT NEEDS REVIEW', lastError: this.nativeTempoRecoveryError };
    }
    if (this.nativeProjectTempoCleanupError) {
      return { bridgeAvailable: this.bridgeAvailable, engineRunning: this.engineRunning, ready: false,
        message: 'NATIVE PROJECT RECEIPT NEEDS REVIEW', lastError: this.nativeProjectTempoCleanupError };
    }

    if (this.recoveryTempoAdoptionBlocked && !this.initInFlight && !this.restartInFlight) {
      return { bridgeAvailable: true, engineRunning: this.engineRunning, ready: false,
        message: 'NATIVE AUDIO NEEDS RETRY', lastError: this.lastError || 'Retry audio before adopting Native tempo.' };
    }

    if (this.nativeRhythmScheduleRecoveryBlocked) {
      return {
        bridgeAvailable: true,
        engineRunning: this.engineRunning,
        ready: false,
        message: 'NATIVE RHYTHM SCHEDULE NEEDS REVIEW',
        lastError: this.lastError || 'A scheduled Native REC/STOP has no local owner receipt; inspect the host status before continuing.',
      };
    }

    if (this.nativeTransportBatchPending) {
      return {
        bridgeAvailable: true,
        engineRunning: this.engineRunning,
        ready: false,
        nativeTransportPending: liveTransport,
        message: 'NATIVE ALL TRANSPORT WAITING FOR CALLBACK ACK',
        lastError: this.lastError || 'Native is applying the ALL request at one shared audio frame.',
      };
    }

    const pendingBatchReceipt = this.bridge.getPendingNativeTransportBatch();
    if (pendingBatchReceipt) {
      if (!this.nativeTransportBatchPending && Date.now() >= this.nativeTransportBatchRecoveryRetryAfter) {
        this.nativeTransportBatchRecoveryRetryAfter = Date.now() + 2000;
        queueMicrotask(() => { void this.reconcileNativeTransportBatch(); });
      }
      return {
        bridgeAvailable: true,
        engineRunning: this.engineRunning,
        ready: false,
        message: this.nativeTransportBatchPending ? 'NATIVE ALL TRANSPORT WAITING FOR ACK' : 'NATIVE ALL TRANSPORT RECEIPT RECOVERY',
        lastError: this.lastError || `Checking exact batch ${pendingBatchReceipt.batchId ?? pendingBatchReceipt.intentId}; no transport command will be replayed.`,
      };
    }

    if (this.hasUnresolvedHostBatch()) {
      return { bridgeAvailable: true, engineRunning: this.engineRunning, ready: false,
        message: 'NATIVE HOST BATCH PENDING', lastError: 'Another Native ALL batch is pending; waiting for host status.' };
    }

    if (this.initInFlight || this.restartInFlight || this.nativeReceiptRecoveryInFlight || this.nativeTrackTempoConfirmationInFlight) {
      return { bridgeAvailable: true, engineRunning: this.engineRunning, ready: false,
        nativeTransportPending: liveTransport && !!this.nativeTrackTempoConfirmationInFlight,
        message: 'NATIVE AUDIO RECOVERING', lastError: this.lastError };
    }

    if (!this.engineRunning) {
      return {
        bridgeAvailable: true,
        engineRunning: false,
        ready: false,
        message: 'NATIVE ENGINE STOPPED',
        lastError: this.lastError,
      };
    }

    return {
      bridgeAvailable: true,
      engineRunning: true,
      ready: true,
      message: 'NATIVE AUDIO READY',
      lastError: this.localTempoNotice || this.lastError,
    };
  }

  public isNativeReady() {
    return !this.localTempoIntent && !this.tempoHostChangeDetected && !this.recoveryTempoAdoptionBlocked && !this.hasUnresolvedHostBatch() && !this.initInFlight && !this.restartInFlight && !this.nativeReceiptRecoveryInFlight && !this.nativeTrackTempoConfirmationInFlight && this.bridgeAvailable && this.engineRunning && !this.nativeRhythmScheduleRecoveryBlocked && !this.nativeTempoRecoveryError && !this.nativeProjectTempoCleanupError &&
      !this.nativeTransportBatchPending && !this.bridge.getPendingNativeTransportBatch();
  }

  public isBridgeAvailable() {
    return this.bridgeAvailable;
  }

  public supportsFx() {
    return this.getCatalogFxOptions('input').length > 0 || this.getCatalogFxOptions('track').length > 0;
  }

  public supportsRhythm() {
    return this.rhythmEngine.available;
  }

  public supportsReverse() {
    return this.latestStatus?.nativeTracks?.length === 5 &&
      this.latestStatus.nativeTracks.every((track) => typeof track.loopTransportAppliedReverse === 'boolean');
  }

  public isTrackAvailable(trackId: number) {
    return this.isNativeTrackAvailable(trackId);
  }

  public getNativeTrackCount() {
    if (this.latestStatus?.nativeLooperMultiTrackImplemented !== true) return 1;
    const reported = this.latestStatus.nativeLooperTrackCount ?? 1;
    return Number.isInteger(reported) ? Math.max(1, Math.min(5, reported)) : 1;
  }

  public isNativeTrackAvailable(trackId: number) {
    if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5) return false;
    if (trackId === 1) return true;
    return this.latestStatus?.nativeLooperMultiTrackImplemented === true &&
      trackId <= (this.latestStatus.nativeLooperTrackCount ?? 0);
  }

  public nativeTrackState(trackId: number) {
    const reported = this.latestStatus?.nativeTracks?.find((track) => track.trackId === trackId);
    if (reported) return reported.state;
    return trackId === 1 ? this.latestStatus?.state ?? 'Empty' : 'Empty';
  }

  /** Latest callback-acknowledged Native PCM history for one loop track. */
  public getNativeTrackHistoryStatus(trackId: number): NativeTrackHistoryStatus | null {
    if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5) return null;
    return this.latestStatus?.nativeTracks?.find((track) => track.trackId === trackId)?.history ?? null;
  }

  public getMarkState(trackId: number): TrackMarkState {
    if (this.nativeMemoryReadbackGeneration !== null) return unsupportedTrackMarkState(
      `Memory generation ${this.nativeMemoryReadbackGeneration} committed; waiting for fresh Native MARK readback.`);
    const nativeMark = this.latestStatus?.nativeTracks?.find((track) => track.trackId === trackId)?.mark;
    if (this.latestStatus?.nativeMarkVersion !== 1 || !this.latestStatus.nativeMarks || !nativeMark
      || !this.isNativeTrackAvailable(trackId)) {
      return unsupportedTrackMarkState('The connected Native host does not advertise MARK SET/CLEAR version 1.');
    }
    if (!isNativeTrackMarkStatus(nativeMark)) {
      return unsupportedTrackMarkState('The connected Native host returned an invalid mark status.');
    }
    return {
      supported: true,
      exists: nativeMark.exists,
      canSet: nativeMark.canSet && !nativeMark.exists && !nativeMark.busy,
      canClear: nativeMark.canClear && nativeMark.exists && !nativeMark.busy,
      backSupported: false,
      busy: nativeMark.busy,
      retainedPcmBytes: nativeMark.retainedPcmBytes,
      unavailableReason: nativeMark.unavailableReason === 'none' ? null : nativeMark.unavailableReason,
      requestedGeneration: nativeMark.requestedGeneration,
      appliedGeneration: nativeMark.appliedGeneration,
    };
  }

  public async setMark(trackId: number): Promise<TrackMarkActionResult> {
    const before = this.getMarkState(trackId);
    if (!before.supported) return { ok: false, unsupported: true, reason: before.unavailableReason, state: before };
    if (!before.canSet) {
      const reason = before.unavailableReason ?? 'Native MARK SET is unavailable for this track.';
      return { ok: false, reason, state: before };
    }
    const generation = before.requestedGeneration + 1;
    try {
      this.applyStatus(await this.bridge.setTrackMark(trackId, generation));
      const state = this.getMarkState(trackId);
      if (state.appliedGeneration === generation && state.exists) return { ok: true, reason: null, state };
      const reason = state.unavailableReason ?? 'Native MARK SET did not return its applied-generation acknowledgement.';
      this.lastError = reason;
      this.emitAll();
      return { ok: false, reason, state };
    } catch (error) {
      const readback = await this.readBackMarkStatusAfterFailure(error);
      if (readback) this.applyStatus(readback);
      const state = this.getMarkState(trackId);
      if (state.supported && state.appliedGeneration === generation && state.exists) {
        return { ok: true, reason: null, state };
      }
      const reason = error instanceof NativeBridgeRequestTimeoutError && !readback
        ? 'Native MARK SET timed out and its status could not be read. Check mark status before trying again.'
        : state.unavailableReason ?? (error instanceof Error ? error.message : String(error));
      this.lastError = reason;
      this.emitAll();
      return { ok: false, unsupported: !state.supported, reason, state };
    }
  }

  public async clearMark(trackId: number): Promise<TrackMarkActionResult> {
    const before = this.getMarkState(trackId);
    if (!before.supported) return { ok: false, unsupported: true, reason: before.unavailableReason, state: before };
    if (!before.canClear) {
      const reason = before.unavailableReason ?? 'Native MARK CLEAR is unavailable for this track.';
      return { ok: false, reason, state: before };
    }
    const generation = before.requestedGeneration + 1;
    try {
      this.applyStatus(await this.bridge.clearTrackMark(trackId, generation));
      const state = this.getMarkState(trackId);
      if (state.appliedGeneration === generation && !state.exists) return { ok: true, reason: null, state };
      const reason = state.unavailableReason ?? 'Native MARK CLEAR did not return its applied-generation acknowledgement.';
      this.lastError = reason;
      this.emitAll();
      return { ok: false, reason, state };
    } catch (error) {
      const readback = await this.readBackMarkStatusAfterFailure(error);
      if (readback) this.applyStatus(readback);
      const state = this.getMarkState(trackId);
      if (state.supported && state.appliedGeneration === generation && !state.exists) {
        return { ok: true, reason: null, state };
      }
      const reason = error instanceof NativeBridgeRequestTimeoutError && !readback
        ? 'Native MARK CLEAR timed out and its status could not be read. Check mark status before trying again.'
        : state.unavailableReason ?? (error instanceof Error ? error.message : String(error));
      this.lastError = reason;
      this.emitAll();
      return { ok: false, unsupported: !state.supported, reason, state };
    }
  }

  public async backToMark(_trackId: number): Promise<TrackMarkActionResult> {
    const state = unsupportedTrackMarkState('MARK BACK is unsupported because its recording-state transition is ambiguous.');
    return { ok: false, unsupported: true, reason: state.unavailableReason, state };
  }

  private async readBackMarkStatusAfterFailure(error: unknown): Promise<NativeStatus | null> {
    if (error instanceof NativeBridgeRequestTimeoutError) return error.reconciledStatus;
    try { return await this.bridge.getStatus(); }
    catch { return null; }
  }

  public canExportHqWav(trackId = 1) {
    const state = this.nativeTrackState(trackId);
    return this.isNativeReady() && this.isNativeTrackAvailable(trackId) && this.getNativeHqRenderer().available &&
      (state === 'Stopped' || state === 'Playing');
  }

  /** Returns only explicitly advertised, supported Native Rubber Band engines. */
  public getNativeHqRenderer(): { available: boolean; engines: NativeHqEngine[] } {
    const capability = this.latestStatus?.nativeHqRenderer;
    if (capability?.available !== true || !Array.isArray(capability.engines)) {
      return { available: false, engines: [] };
    }
    const engines = [...new Set(capability.engines.filter((engine): engine is NativeHqEngine => engine === 'R2' || engine === 'R3'))];
    return { available: engines.length > 0, engines };
  }

  public async exportHqWav(
    options: HqWavExportRequestOptions,
    onProgress?: (fraction: number) => void,
    trackId = 1,
  ): Promise<HqWavExportResult> {
    if (!this.canExportHqWav(trackId)) {
      throw new Error('Native HQ WAV export requires a completed loop while stopped or playing.');
    }
    if (options.nativeHqEngine !== undefined && options.nativeHqEngine !== 'R2' && options.nativeHqEngine !== 'R3') {
      throw new TypeError('Native HQ engine must be R2 or R3.');
    }
    if (!Number.isFinite(options.semitones) || options.semitones < -24 || options.semitones > 24) {
      throw new RangeError('semitones must be between -24 and +24');
    }
    if (!Number.isFinite(options.playbackRate) || options.playbackRate < 0.5 || options.playbackRate > 2) {
      throw new RangeError('playbackRate must be between 0.5 and 2');
    }
    const engine = options.nativeHqEngine ?? DEFAULT_NATIVE_HQ_ENGINE;
    if (!this.getNativeHqRenderer().engines.includes(engine)) {
      throw new Error(`Native HQ renderer engine ${engine} is not available in the connected bridge.`);
    }

    // The metadata-only response lets us reject oversized renders before POST
    // starts the offline renderer or its Float32 response body is read.
    const metadata = await this.bridge.getTrackMetadata(trackId);
    if (metadata.trackId !== trackId || metadata.channels !== 2 || metadata.frameCount <= 0) {
      throw new Error('Native bridge returned inconsistent HQ render track metadata.');
    }
    const wavOptions: HqWavExportOptions = {
      sampleRate: metadata.sampleRate,
      semitones: options.semitones,
      playbackRate: options.playbackRate,
      format: options.format,
      memoryBudgetBytes: options.memoryBudgetBytes,
    };
    assertHqWavExportMemoryBudget(metadata.frameCount, metadata.channels, wavOptions, 'native');

    onProgress?.(0);
    const rendered = await this.bridge.renderHqTrack(trackId, {
      semitones: options.semitones,
      playbackRate: options.playbackRate,
      engine,
      memoryBudgetBytes: options.memoryBudgetBytes ?? 512 * 1024 * 1024,
      format: options.format,
    }, metadata);
    const expectedFrames = Math.ceil(metadata.frameCount / options.playbackRate);
    if (rendered.trackId !== trackId || rendered.sampleRate !== metadata.sampleRate ||
        rendered.frameCount !== expectedFrames || rendered.channels !== 2 || rendered.engine !== engine ||
        rendered.latencySamples !== 0 || rendered.samples.length !== expectedFrames * 2) {
      throw new Error('Native HQ renderer returned output with an unexpected engine, duration, or PCM shape.');
    }

    const left = new Float32Array(rendered.frameCount);
    const right = new Float32Array(rendered.frameCount);
    for (let frame = 0; frame < rendered.frameCount; frame += 1) {
      left[frame] = rendered.samples[frame * 2]!;
      right[frame] = rendered.samples[(frame * 2) + 1]!;
    }
    const bytes = encodeWav([left, right], { sampleRate: rendered.sampleRate, format: options.format });
    onProgress?.(1);
    return Object.freeze({
      mode: 'HQ_RENDER' as const,
      bytes,
      sampleRate: rendered.sampleRate,
      format: options.format,
      semitones: options.semitones,
      playbackRate: options.playbackRate,
      frameCount: rendered.frameCount,
      leadingLatencySamples: rendered.latencySamples,
    });
  }

  /**
   * Exports the same v1 PCM/transport archive as Browser. Native projects are
   * read through callback-pinned snapshots; every track's monotonic content
   * revision is checked before, during, and after capture so five sequential
   * HTTP reads can never be persisted as a mixed-generation project.
   */
  public createRc505MemoryRuntime(): Rc505MemoryRuntime {
    return this.rc505MemoryRuntime ??= createNativeRc505MemoryRuntime({
      bridge: this.bridge,
      status: () => this.latestStatus,
      editRevision: () => `${this.nativeFxSyncRevision}:${[...this.nativeCatalogSlotEditRevisions.values()].reduce((sum, value) => sum + value, 0)}`,
      archive: () => this.exportProjectArchive(''),
      publish: (status, synchronizeRhythmBpm = true) => this.applyStatus(status, synchronizeRhythmBpm),
      syncRhythmBpm: (bpm, hostIncarnationId) => this.rhythmEngine.setBpm(bpm, hostIncarnationId),
      suppressTransportSync: () => this.suppressMemoryTransportSync(),
      applyTransportBpm: (bpm) => {
        const wasSyncing = this.syncingNativeRhythmBpm;
        this.syncingNativeRhythmBpm = true;
        try { Transport.getInstance().setBpm(bpm); }
        finally { this.syncingNativeRhythmBpm = wasSyncing; }
      },
      committed: (generation) => {
        this.nativeMemoryReadbackGeneration = generation;
        // A host ACK installs a new graph, so every previous status snapshot and
        // cached slot ACK is obsolete even if the next HTTP read fails.
        this.latestStatus = null;
        for (const runtime of this.nativeCatalogFxRuntime.values()) {
          runtime.acknowledged = false; runtime.outcomeUnknown = true;
          runtime.acknowledgedEffectId = null; runtime.acknowledgedParameters = null;
          runtime.appliedBypassed = null; runtime.appliedRevision = null;
        }
        this.emitAll();
      },
      persistOperationIntent: (operationId, hostIncarnationId, expectedProjectContentRevision, archiveSha256) =>
        new ProjectMemoryStore().persistNativeImportOperationIntent(operationId, hostIncarnationId, expectedProjectContentRevision, archiveSha256),
      readOperationIntent: (operationId) => new ProjectMemoryStore().readNativeImportOperationIntent(operationId),
      listOperationIntents: () => new ProjectMemoryStore().listNativeImportOperationIntents(),
      clearOperationIntent: (operationId) => new ProjectMemoryStore().clearNativeImportOperationIntent(operationId),
      pendingEdits: () => this.nativeFxSyncRunning || this.nativeFxSyncScheduled || this.nativeCatalogFxDirtySlots.size > 0 || this.hasPendingNativeTrackPanChanges(),
      install: (status) => {
        this.nativeCatalogFxDirtySlots.clear();
        this.nativeCatalogFxSubmittedEditRevisions.clear();
        this.deferredNativeFxEdits.clear();
        this.nativeCatalogFxHydratedSlots.clear();
        this.nativeCatalogFxUnknownParameterSlots.clear();
        this.nativeCatalogFxRuntime.clear();
        this.nativePerTrackFxEdited.clear();
        this.applyStatus(status, false);
        this.hydrateNativeCatalogFromStatus(status);
        this.nativeMemoryReadbackGeneration = null;
        this.emitAll();
      },
    });
  }
  private rc505MemoryRuntime: Rc505MemoryRuntime | null = null;
  private nativeMemoryReadbackGeneration: number | null = null;

  /** Cached capability for UI availability; imports always verify a fresh host status. */
  public supportsProjectArchiveVersion(version: 1 | 2): boolean {
    if (version === 1) return true;
    return this.latestStatus?.projectArchiveV2Supported === true;
  }

  public async exportProjectArchive(name: string): Promise<Uint8Array> {
    const initial = await this.bridge.getStatus();
    if (!initial.engineRunning || initial.nativeLooperMultiTrackImplemented !== true ||
        initial.nativeLooperTrackCount !== 5 || !Array.isArray(initial.nativeTracks) || initial.nativeTracks.length !== 5) {
      throw new Error('Native project export requires a running five-track Native host with content-revision support');
    }
    const initialTracks = [1, 2, 3, 4, 5].map((trackId) => {
      const track = initial.nativeTracks!.find((entry) => entry.trackId === trackId);
      if (!track || !Number.isSafeInteger(track.contentRevision) || track.contentRevision! < 0) {
        throw new Error(`Native Track ${trackId} host does not report a valid content revision; update the Native host before saving project memory`);
      }
      if (track.state === 'Recording' || track.state === 'Overdubbing') {
        throw new Error(`Stop recording or overdubbing on Native Track ${trackId} before saving project memory`);
      }
      return track;
    });
    if (initial.sampleRate < 8_000 || initial.sampleRate > 192_000) {
      throw new Error('Native project sample rate is outside the archive-supported range');
    }

    const transport = Transport.getInstance();
    const transportSnapshot = {
      bpm: transport.bpm,
      masterTrackId: transport.masterTrackId,
      masterLoopLengthSamples: transport.masterLoopLengthSamples,
      timeSignatureNumerator: transport.timeSignature[0],
      timeSignatureDenominator: transport.timeSignature[1],
      measureLengthSeconds: transport.masterTrackId === null ? 0 : transport.getMeasureDuration(),
    };
    const archiveVersion = initial.projectArchiveV2Supported === true ? 2 : 1;
    const descriptors = new Array<null | { sampleRate: number; frameCount: number; channels: 2; contentRevision: number; originalTempoBpm: number | null }>(5).fill(null);
    let payloadBytes = 0;
    for (let index = 0; index < 5; index += 1) {
      const reported = initialTracks[index]!;
      if (reported.state === 'Empty') continue;
      const metadata = await this.bridge.getTrackMetadata(index + 1);
      if (metadata.trackId !== index + 1 || metadata.channels !== 2 || metadata.sampleRate !== initial.sampleRate ||
          !Number.isSafeInteger(metadata.contentRevision) || metadata.contentRevision !== reported.contentRevision) {
        throw new Error(`Native Track ${index + 1} changed or returned inconsistent metadata while project export was being prepared`);
      }
      if (!Number.isSafeInteger(metadata.frameCount * 2 * Float32Array.BYTES_PER_ELEMENT)) {
        throw new Error(`Native Track ${index + 1} PCM size is outside the supported integer range`);
      }
      payloadBytes += metadata.frameCount * 2 * Float32Array.BYTES_PER_ELEMENT;
      if (!Number.isSafeInteger(payloadBytes) || payloadBytes > PROJECT_ARCHIVE_LIMITS.maxPayloadBytes) {
        throw new Error(`Native project PCM exceeds the ${Math.floor(PROJECT_ARCHIVE_LIMITS.maxPayloadBytes / (1024 * 1024))} MiB archive payload limit`);
      }
      descriptors[index] = {
        sampleRate: metadata.sampleRate,
        frameCount: metadata.frameCount,
        channels: 2,
        contentRevision: metadata.contentRevision!,
        originalTempoBpm: archiveVersion >= 2 ? metadata.originalTempoBpm ?? null : null,
      };
    }

    if (transportSnapshot.masterTrackId !== null) {
      const masterId = transportSnapshot.masterTrackId;
      if (!Number.isInteger(masterId) || masterId < 1 || masterId > 5 || descriptors[masterId - 1] === null ||
          descriptors[masterId - 1]!.frameCount !== transportSnapshot.masterLoopLengthSamples) {
        throw new Error('Native project transport master does not match the referenced track PCM; project was not saved');
      }
    } else if (transportSnapshot.masterLoopLengthSamples !== 0) {
      throw new Error('Native project has loop timing without a master track; project was not saved');
    }

    const tracks: Array<null | { sampleRate: number; frameCount: number; channels: 2; pcm: Float32Array; originalTempoBpm?: number | null }> = new Array(5).fill(null);
    for (let index = 0; index < 5; index += 1) {
      const descriptor = descriptors[index];
      if (!descriptor) continue;
      const snapshot = await this.bridge.getLoopSnapshot(index + 1);
      if (snapshot.sampleRate !== descriptor.sampleRate || snapshot.frameCount !== descriptor.frameCount ||
          snapshot.channels !== 2 || snapshot.contentRevision !== descriptor.contentRevision ||
          snapshot.samples.length !== descriptor.frameCount * 2) {
        throw new Error(`Native Track ${index + 1} changed between metadata and PCM snapshot; project save was canceled`);
      }
      // contentRevision is a host consistency token, not part of the shared
      // archive schema. Original tempo is included only when the host advertises
      // v2 support; older hosts or takes with an unverified tempo remain null.
      tracks[index] = {
        sampleRate: descriptor.sampleRate,
        frameCount: descriptor.frameCount,
        channels: 2,
        pcm: snapshot.samples,
        ...(archiveVersion >= 2 ? { originalTempoBpm: descriptor.originalTempoBpm } : {}),
      };
    }

    const after = await this.bridge.getStatus();
    if (!after.engineRunning || after.sampleRate !== initial.sampleRate || !Array.isArray(after.nativeTracks) || after.nativeTracks.length !== 5 ||
        after.projectArchiveV2Supported !== initial.projectArchiveV2Supported ||
        after.nativeTracks.some((track, index) => track.contentRevision !== initialTracks[index]!.contentRevision ||
          track.state === 'Recording' || track.state === 'Overdubbing') ||
        transport.bpm !== transportSnapshot.bpm || transport.masterTrackId !== transportSnapshot.masterTrackId ||
        transport.masterLoopLengthSamples !== transportSnapshot.masterLoopLengthSamples ||
        transport.timeSignature[0] !== transportSnapshot.timeSignatureNumerator ||
        transport.timeSignature[1] !== transportSnapshot.timeSignatureDenominator) {
      throw new Error('Native project export canceled because a track or transport changed during snapshot capture');
    }

    return encodeProjectArchive({
      name,
      bpm: transportSnapshot.bpm,
      transport: {
        masterTrackId: transportSnapshot.masterTrackId,
        measureLengthSeconds: transportSnapshot.measureLengthSeconds,
        masterLoopLengthSamples: transportSnapshot.masterLoopLengthSamples,
        timeSignatureNumerator: transportSnapshot.timeSignatureNumerator,
        timeSignatureDenominator: transportSnapshot.timeSignatureDenominator,
      },
      tracks: tracks as unknown as ProjectArchiveTrackList,
    }, { version: archiveVersion });
  }

  /**
   * Restore Native PCM via the host's callback-boundary five-track transaction.
   * The decoded archive bytes are sent intact so the host independently checks
   * the manifest, hashes, sample values, rate, and all-track capacity.
   */
  public async captureProjectRestoreBaseline(): Promise<{ hostIncarnationId: string; projectContentRevision: number; sampleRate: number }> {
    // Read directly from the host, never from latestStatus: the latter is
    // polled asynchronously and may predate edits made just before load.
    const status = await this.bridge.getStatus();
    if (!isNativeHostIncarnationId(status.hostIncarnationId)) {
      throw new Error('Native host does not report a restart-safe incarnation ID; project import was not started. Update the Native host and retry.');
    }
    if (!status.engineRunning || status.nativeLooperMultiTrackImplemented !== true ||
        status.nativeLooperTrackCount !== 5 || !Array.isArray(status.nativeTracks) || status.nativeTracks.length !== 5) {
      throw new Error('Native project load requires a running five-track host with operation-start revision support.');
    }
    if (status.projectContentRevisionSnapshotStable !== true) {
      throw new Error('Native host could not capture a stable project revision/status snapshot; current loops were left unchanged. Retry project load.');
    }
    if (!Number.isSafeInteger(status.projectContentRevision) || (status.projectContentRevision ?? -1) < 0) {
      throw new Error('Native host does not provide the operation-start project content revision required to protect loops during archive decoding; update the Native host before loading project memory.');
    }
    if (status.projectContentRevision! >= Number.MAX_SAFE_INTEGER) {
      throw new Error('Native host project revision reached the safe integer limit; restart the Native host before loading project memory.');
    }
    if (!Number.isSafeInteger(status.sampleRate) || status.sampleRate < 8_000 || status.sampleRate > 192_000) {
      throw new Error('Native host reported an unsupported sample rate while project load was starting.');
    }
    const busy = status.nativeTracks.find((track) => track.state === 'Recording' || track.state === 'Overdubbing');
    if (busy) throw new Error(`Stop Native Track ${busy.trackId} recording or overdubbing before loading project memory.`);
    return { hostIncarnationId: status.hostIncarnationId, projectContentRevision: status.projectContentRevision!, sampleRate: status.sampleRate };
  }

  public captureProjectTransportMutationRevision(): number {
    const revision = Transport.getInstance().projectMutationRevision;
    if (revision >= Number.MAX_SAFE_INTEGER) {
      throw new Error('Native project load cannot safely track more transport changes in this session; restart the Native audio engine before loading project memory.');
    }
    return revision;
  }

  public async restoreProjectArchive(
    project: ProjectArchive,
    archive: ArrayBuffer | Uint8Array,
    operationStart: NativeProjectRestoreToken,
    operationStillCurrent: () => boolean,
    operationId?: string,
  ): Promise<NativeProjectImportCommitReceipt> {
    const bytes = archive instanceof Uint8Array ? archive : new Uint8Array(archive);
    if (bytes.byteLength < 12 || bytes.byteLength > PROJECT_ARCHIVE_LIMITS.maxArchiveBytes) {
      throw new Error('Project archive is empty or exceeds the supported Native import size');
    }
    if (typeof operationId !== 'string' || !/^[0-9a-f]{32}$/i.test(operationId)) {
      throw new Error('Native import requires its securely generated and persisted operation ID; no upload was attempted.');
    }
    const currentHostStatus = await this.bridge.getStatus();
    if (!isNativeHostIncarnationId(operationStart.hostIncarnationId) ||
        !isNativeHostIncarnationId(currentHostStatus.hostIncarnationId) ||
        currentHostStatus.hostIncarnationId !== operationStart.hostIncarnationId) {
      throw new Error('Native host incarnation changed or is unsupported before import submission; current PCM and transport were left unchanged.');
    }
    if (!currentHostStatus.engineRunning) {
      throw new Error('Start the Native audio engine before importing project memory');
    }
    if (project.version === 2 && currentHostStatus.projectArchiveV2Supported !== true) {
      throw new Error('This Native host does not advertise ProjectArchive v2 support; the archive was not uploaded and current loops were left unchanged. Use Browser mode or a Native host with v2 support.');
    }
    if (!Number.isFinite(project.bpm) || project.bpm < 40 || project.bpm > 300) {
      throw new Error('Project BPM must be between 40 and 300');
    }
    const saved = project.transport;
    const master = saved.masterTrackId === null ? null : project.tracks[saved.masterTrackId - 1];
    if (!Number.isInteger(saved.timeSignatureNumerator) || saved.timeSignatureNumerator < 1 || saved.timeSignatureNumerator > 32 ||
        ![1, 2, 4, 8, 16, 32].includes(saved.timeSignatureDenominator) ||
        !Number.isFinite(saved.measureLengthSeconds) || saved.measureLengthSeconds < 0 ||
        !Number.isSafeInteger(saved.masterLoopLengthSamples) || saved.masterLoopLengthSamples < 0 ||
        (saved.masterTrackId !== null && (!Number.isInteger(saved.masterTrackId) || saved.masterTrackId < 1 || saved.masterTrackId > 5 ||
          !master || master.frameCount !== saved.masterLoopLengthSamples)) ||
        (saved.masterTrackId === null && (saved.masterLoopLengthSamples !== 0 || saved.measureLengthSeconds !== 0))) {
      throw new Error('Project transport metadata does not match its imported loops');
    }
    if (saved.masterTrackId !== null) {
      const quarterNotesPerMeasure = saved.timeSignatureNumerator * 4 / saved.timeSignatureDenominator;
      const expectedMeasureLength = quarterNotesPerMeasure * 60 / project.bpm;
      if (Math.abs(saved.measureLengthSeconds - expectedMeasureLength) > Math.max(1e-9, expectedMeasureLength * 1e-9)) {
        throw new Error('Project master measure timing is inconsistent with its BPM and time signature');
      }
    }

    if (!operationStillCurrent()) {
      throw new Error('Native project load was canceled because the user changed transport before the host import was submitted; the existing project remains loaded. Retry the load.');
    }
    let acceptance: { generation: number; hostIncarnationId: string };
    try {
      acceptance = await this.bridge.beginProjectArchiveImport(bytes, operationStart.projectContentRevision, operationStart.hostIncarnationId, operationId);
    } catch (error) {
      if (error instanceof NativeProjectImportIndeterminateError) {
        this.pendingProjectImportSync.set(error.generation, {
          hostIncarnationId: operationStart.hostIncarnationId,
          bpm: project.bpm, transport: saved,
          operationStartTransport: operationStart.transport,
          operationStartTransportRevision: operationStart.projectTransportMutationRevision,
          synchronizationStarted: false,
        });
      }
      throw error;
    }
    const { generation } = acceptance;
    this.pendingProjectImportSync.set(generation, {
      hostIncarnationId: operationStart.hostIncarnationId,
      bpm: project.bpm,
      transport: saved,
      operationStartTransport: operationStart.transport,
      operationStartTransportRevision: operationStart.projectTransportMutationRevision,
      synchronizationStarted: false,
    });
    if (acceptance.hostIncarnationId !== operationStart.hostIncarnationId) {
      throw new NativeProjectImportIndeterminateError(generation,
        'The host incarnation changed while the import was accepted; the recovery candidate remains pending and transport was not synchronized.');
    }
    const status = await this.bridge.waitForProjectArchiveImport(generation, operationStart.hostIncarnationId, 10_000, operationStillCurrent);
    if (status.state === 'unavailable') {
      throw new NativeProjectImportIndeterminateError(generation,
        'Native host incarnation changed or its identity is missing; the saved recovery candidate was retained and no transport was synchronized.');
    }
    if (status.state !== 'committed') {
      this.pendingProjectImportSync.delete(generation);
      throw new Error(status.error || `Native project import generation ${generation} was cancelled; the previous project remains loaded`);
    }

    return this.synchronizeCommittedProjectArchive(generation, status.projectContentRevision!);
  }

  /** Reconcile a previously accepted generation without uploading/mutating again. */
  public async getProjectArchiveImportStatus(generation: number, expectedHostIncarnationId?: string): Promise<NativeProjectImportStatus> {
    const status = await this.bridge.getProjectArchiveImportStatus(generation);
    const local = this.pendingProjectImportSync.get(generation);
    const expectedHost = expectedHostIncarnationId ?? local?.hostIncarnationId;
    if (!isNativeHostIncarnationId(expectedHost) || !isNativeHostIncarnationId(status.hostIncarnationId) ||
        status.hostIncarnationId !== expectedHost) {
      return { ...status, state: 'unavailable', hostIncarnationMismatch: true };
    }
    if (status.state === 'committed') {
      if (!local) {
        // The host's exact generation status is authoritative, but a restarted
        // page has lost the operation-start transport and sync receipt. Never
        // reconstruct that state from the current project; resolve the commit
        // without publishing an undo candidate.
        return { ...status, recoveryUnavailable: true };
      }
      const receipt = await this.synchronizeCommittedProjectArchive(generation, status.projectContentRevision!);
      return { ...status, committedProjectContentRevision: status.projectContentRevision,
        projectContentRevision: receipt.projectContentRevision,
        projectTransportMutationRevision: receipt.projectTransportMutationRevision };
    }
    else if (status.state === 'cancelled') this.pendingProjectImportSync.delete(generation);
    return status;
  }

  public async getProjectArchiveImportStatusByOperationId(operationId: string, expectedHostIncarnationId: string): Promise<NativeProjectImportStatus> {
    const status = await this.bridge.getProjectArchiveImportStatusByOperationId(operationId, expectedHostIncarnationId);
    const local = this.pendingProjectImportSync.get(status.generation);
    if (status.state === 'committed') {
      if (!local) return { ...status, recoveryUnavailable: true };
      const receipt = await this.synchronizeCommittedProjectArchive(status.generation, status.projectContentRevision!);
      return { ...status, committedProjectContentRevision: status.projectContentRevision,
        projectContentRevision: receipt.projectContentRevision,
        projectTransportMutationRevision: receipt.projectTransportMutationRevision };
    }
    if (status.state === 'cancelled') this.pendingProjectImportSync.delete(status.generation);
    return status;
  }

  private async synchronizeCommittedProjectArchive(generation: number, committedContentRevision: number): Promise<NativeProjectImportCommitReceipt> {
    const savedProject = this.pendingProjectImportSync.get(generation);
    if (!savedProject) throw new Error('Native project import commit receipt is unavailable for this generation.');
    const { bpm, transport: saved, operationStartTransport, operationStartTransportRevision } = savedProject;
    // The five PCM banks are already atomically committed at this point.
    // Keep that fact explicit if a UI listener or transport sync rejects.
    try {
      // Confirm the exact callback commit before the app-owned rhythm BPM
      // synchronization, which can advance the broader host revision. On a
      // later retry, bind to the original per-loop revisions instead.
      const callbackCommitStatus = await this.bridge.getStatus();
      if (callbackCommitStatus.hostIncarnationId !== savedProject.hostIncarnationId) {
        throw new NativeProjectHostIncarnationMismatchError('Native host incarnation changed before committed import reconciliation.');
      }
      const tempoStorageKey = `rc505.native.import-tempo.${generation}`;
      let retainedImportTempo: { host: string; revision: number; intent: string; bpm: number } | undefined;
      const retainedTempoJson = globalThis.sessionStorage?.getItem(tempoStorageKey);
      if (retainedTempoJson) {
        const value = JSON.parse(retainedTempoJson) as { host: string; revision: number; intent: string; bpm: number };
        if (!isNativeHostIncarnationId(value.host) || !isNativeHostIncarnationId(value.intent) ||
            !Number.isSafeInteger(value.revision) || value.revision < 0 || value.bpm !== bpm || value.host !== savedProject.hostIncarnationId ||
            callbackCommitStatus.nativeRhythm?.tempoRequestedRevision !== value.revision ||
            callbackCommitStatus.nativeRhythm?.tempoRequestIntentId !== value.intent || callbackCommitStatus.nativeRhythm?.bpm !== value.bpm) {
          throw new CommittedImportRecoveryUnavailableError('Native imported BPM receipt was superseded; later tempo values were preserved.');
        }
        retainedImportTempo = value;
      }
      const callbackTrackSnapshot = nativeProjectTrackSnapshot(callbackCommitStatus.nativeTracks);
      const transport = Transport.getInstance();
      if (callbackCommitStatus.projectContentRevisionSnapshotStable !== true) {
        throw new Error('Native host did not provide a stable project snapshot while reconciling the committed generation.');
      }
      if (!callbackTrackSnapshot) throw new Error('Native host did not provide five revisioned loop snapshots after archive commit.');
      if (!savedProject.synchronizationStarted) {
        if (!Number.isSafeInteger(callbackCommitStatus.projectContentRevision)) {
          throw new Error('Native host did not provide an authoritative project revision while reconciling the committed generation.');
        }
        if (callbackCommitStatus.projectContentRevision !== committedContentRevision) {
          this.pendingProjectImportSync.delete(generation);
          throw new CommittedImportRecoveryUnavailableError(`Native project content changed after generation ${generation} committed ` +
            `(committed=${committedContentRevision}, current=${String(callbackCommitStatus.projectContentRevision)}); recovery was not published.`);
        }
        if (!this.matchesProjectRestoreTransport(operationStartTransport, operationStartTransportRevision)) {
          this.pendingProjectImportSync.delete(generation);
          throw new CommittedImportRecoveryUnavailableError('Transport changed while the Native import was pending. The new PCM is committed, and the user\'s newer transport values were preserved; the imported BPM and loop metadata were not applied.');
        }
        savedProject.synchronizationStarted = true;
        savedProject.callbackTrackSnapshot = callbackTrackSnapshot;
      } else {
        if (savedProject.callbackTrackSnapshot &&
            !sameNativeProjectTrackSnapshot(savedProject.callbackTrackSnapshot, callbackTrackSnapshot)) {
          this.pendingProjectImportSync.delete(generation);
          throw new CommittedImportRecoveryUnavailableError('Native loop state or per-track content revisions changed after the first BPM synchronization attempt; recovery was not published.');
        }
        if (savedProject.synchronizedTransportRevision !== undefined &&
            transport.projectMutationRevision !== savedProject.synchronizedTransportRevision) {
          this.pendingProjectImportSync.delete(generation);
          throw new CommittedImportRecoveryUnavailableError('Transport changed after the first BPM synchronization attempt; the newer values were preserved and recovery was not published.');
        }
        if (!savedProject.callbackTrackSnapshot) {
          throw new Error('Native loop revision receipt is unavailable while reconciling the committed generation.');
        }
        if (savedProject.synchronizedTransportRevision !== undefined) {
          if (!this.matchesImportedProjectTransportValues(transport, savedProject, bpm)) {
            throw new Error('Transport values do not match the last synchronization receipt, but its revision is unchanged; recovery remains pending until the state can be verified.');
          }
        } else if (!this.matchesProjectRestoreTransport(operationStartTransport, operationStartTransportRevision)) {
          throw new CommittedImportRecoveryUnavailableError('Transport changed before the imported BPM was acknowledged; newer values were preserved.');
        }
      }
      this.pendingProjectImportSync.set(generation, savedProject);
      const syncFailures: string[] = [];
      this.syncingNativeRhythmBpm = true;
      const pendingTempo = await this.bridge.reconcilePendingRhythmTempo(bpm, savedProject.hostIncarnationId, `import:${generation}`);
      let exactTempoReceipt: { host: string; revision: number; intent: string; bpm: number } | undefined = retainedImportTempo;
      if (pendingTempo) {
        if (!Number.isSafeInteger(pendingTempo.nativeRhythm?.tempoRequestedRevision) ||
            !isNativeHostIncarnationId(pendingTempo.nativeRhythm?.tempoRequestIntentId)) {
          throw new Error('Native rhythm returned no exact pending BPM receipt; recovery remains unpublished.');
        }
        const pendingReceipt = { host: savedProject.hostIncarnationId, revision: pendingTempo.nativeRhythm!.tempoRequestedRevision!,
          intent: pendingTempo.nativeRhythm!.tempoRequestIntentId!, bpm };
        if (exactTempoReceipt && JSON.stringify(exactTempoReceipt) !== JSON.stringify(pendingReceipt)) {
          throw new CommittedImportRecoveryUnavailableError('Native imported BPM receipt no longer matches the retained intent.');
        }
        exactTempoReceipt = pendingReceipt;
        if (pendingTempo.hostIncarnationId !== savedProject.hostIncarnationId || pendingTempo.nativeRhythm?.bpm !== bpm) {
          throw new Error('An earlier Native rhythm request belongs to a different host or tempo; import recovery remains pending.');
        }
        this.applyStatus(pendingTempo, false);
      }
      if (this.rhythmEngine.available && this.rhythmEngine.settings?.bpm !== bpm) {
        if (!await this.rhythmEngine.setBpm(bpm, savedProject.hostIncarnationId, `import:${generation}`)) {
          throw new Error(this.rhythmEngine.error || 'Native rhythm did not acknowledge the imported project BPM');
        }
        exactTempoReceipt = this.rhythmEngine.tempoAcknowledgement ?? undefined;
        if (!exactTempoReceipt || exactTempoReceipt.host !== savedProject.hostIncarnationId || exactTempoReceipt.bpm !== bpm) {
          throw new Error('Native rhythm did not return the exact imported BPM receipt; recovery remains unpublished.');
        }
      }
      // The remote BPM request is asynchronous and may cross a host restart.
      // Revalidate incarnation before changing any app-owned transport values.
      let synchronizedStatus: NativeStatus | null = null;
      let recoveryInvalidation: string | null = null;
      try {
        synchronizedStatus = await this.bridge.getStatus();
        if (!isNativeHostIncarnationId(synchronizedStatus.hostIncarnationId) ||
            synchronizedStatus.hostIncarnationId !== savedProject.hostIncarnationId) {
          throw new NativeProjectHostIncarnationMismatchError('Native host incarnation changed while import BPM was being reconciled.');
        }
      } catch (error) {
        if (error instanceof NativeProjectHostIncarnationMismatchError) throw error;
        throw error;
      }
      if (!synchronizedStatus) throw new Error('Native status readback is unavailable after BPM synchronization.');
      if (synchronizedStatus.nativeRhythm?.available) {
        synchronizedStatus = await this.bridge.waitForRhythmTempoBarrier(bpm, savedProject.hostIncarnationId, synchronizedStatus, exactTempoReceipt);
        const rhythm = synchronizedStatus.nativeRhythm!;
        if (!Number.isSafeInteger(rhythm.tempoRequestedRevision) || !isNativeHostIncarnationId(rhythm.tempoRequestIntentId)) {
          throw new Error('Native imported BPM lacks an exact callback receipt.');
        }
        exactTempoReceipt = { host: savedProject.hostIncarnationId, revision: rhythm.tempoRequestedRevision!, intent: rhythm.tempoRequestIntentId, bpm };
        const encodedTempo = JSON.stringify(exactTempoReceipt);
        try {
          globalThis.sessionStorage.setItem(tempoStorageKey, encodedTempo);
          if (globalThis.sessionStorage.getItem(tempoStorageKey) !== encodedTempo) throw new Error('storage verification failed');
        } catch { throw new Error('Native imported BPM receipt could not be retained; recovery remains unpublished.'); }
        // Recheck after persisting the identity, before touching app transport.
        synchronizedStatus = await this.bridge.waitForRhythmTempoBarrier(
          bpm, savedProject.hostIncarnationId, await this.bridge.getStatus(), exactTempoReceipt);
      }
      if (savedProject.synchronizedTransportRevision === undefined) {
        if (!this.matchesProjectRestoreTransport(operationStartTransport, operationStartTransportRevision)) {
          this.pendingProjectImportSync.delete(generation);
          throw new CommittedImportRecoveryUnavailableError('Transport changed while Native BPM was being acknowledged. The PCM is committed; newer user transport values were preserved and imported transport metadata was not applied.');
        }
        try { transport.stop(); } catch (error) { syncFailures.push(error instanceof Error ? error.message : String(error)); }
        transport.resetMasterTrack();
        transport.timeSignature = [saved.timeSignatureNumerator, saved.timeSignatureDenominator];
        transport.masterTrackId = saved.masterTrackId;
        transport.measureLength = saved.measureLengthSeconds;
        transport.masterLoopLengthSamples = saved.masterLoopLengthSamples;
        try { transport.setBpm(bpm); }
        catch (error) { syncFailures.push(error instanceof Error ? error.message : String(error)); }
        savedProject.synchronizedTransportRevision = transport.projectMutationRevision;
        this.pendingProjectImportSync.set(generation, savedProject);
      }
      const synchronizedTransportRevision = savedProject.synchronizedTransportRevision;
      try {
        const synchronizedTrackSnapshot = nativeProjectTrackSnapshot(synchronizedStatus.nativeTracks);
        if (synchronizedStatus.projectContentRevisionSnapshotStable === true && synchronizedTrackSnapshot &&
            !sameNativeProjectTrackSnapshot(callbackTrackSnapshot, synchronizedTrackSnapshot)) {
          recoveryInvalidation = 'Native loop state or per-track content revisions changed during BPM synchronization; recovery was not published.';
        } else if (synchronizedStatus.projectContentRevisionSnapshotStable !== true ||
            !Number.isSafeInteger(synchronizedStatus.projectContentRevision) || !synchronizedTrackSnapshot) {
          syncFailures.push('Native loop state or per-track content revisions changed during BPM synchronization; recovery was not published.');
        }
        if (synchronizedStatus.nativeRhythm?.available && synchronizedStatus.nativeRhythm.bpm !== bpm) {
          syncFailures.push('Native rhythm BPM did not remain at the imported project tempo; recovery was not published.');
        }
        if (synchronizedStatus.nativeRhythm?.available && synchronizedStatus.nativeRhythm.tempoAppliedValid === false) {
          syncFailures.push('Native rhythm BPM is not callback-acknowledged; recovery was not published.');
        }
        if (synchronizedStatus.nativeRhythm?.available &&
            Number.isSafeInteger(synchronizedStatus.nativeRhythm.tempoRequestedRevision) &&
            Number.isSafeInteger(synchronizedStatus.nativeRhythm.tempoAppliedRevision) &&
            synchronizedStatus.nativeRhythm.tempoRequestedRevision !== synchronizedStatus.nativeRhythm.tempoAppliedRevision) {
          syncFailures.push('Native rhythm BPM request and callback revisions do not match; recovery was not published.');
        }
      }
      catch (error) { syncFailures.push(error instanceof Error ? error.message : String(error)); }
      if (transport.projectMutationRevision !== synchronizedTransportRevision) {
        recoveryInvalidation = 'Transport changed after archive commit; the newer values were preserved and recovery was not published.';
      }
      if (transport.projectMutationRevision !== synchronizedTransportRevision || transport.bpm !== bpm ||
          transport.state !== 'STOPPED' || transport.masterTrackId !== saved.masterTrackId ||
          transport.measureLength !== saved.measureLengthSeconds || transport.masterLoopLengthSamples !== saved.masterLoopLengthSamples ||
          transport.timeSignature[0] !== saved.timeSignatureNumerator || transport.timeSignature[1] !== saved.timeSignatureDenominator) {
        syncFailures.push('Transport changed after archive commit; recovery was not published.');
      }
      if (synchronizedStatus) this.applyStatus(synchronizedStatus);
      this.syncingNativeRhythmBpm = false;
      if (transport.projectMutationRevision !== synchronizedTransportRevision) {
        recoveryInvalidation = 'Transport changed after archive commit; the newer values were preserved and recovery was not published.';
      }
      if (transport.projectMutationRevision !== synchronizedTransportRevision || transport.bpm !== bpm ||
          transport.state !== 'STOPPED' || transport.masterTrackId !== saved.masterTrackId ||
          transport.measureLength !== saved.measureLengthSeconds || transport.masterLoopLengthSamples !== saved.masterLoopLengthSamples ||
          transport.timeSignature[0] !== saved.timeSignatureNumerator || transport.timeSignature[1] !== saved.timeSignatureDenominator) {
        syncFailures.push('Transport changed after archive commit; recovery was not published.');
      }
      if (recoveryInvalidation) {
        this.pendingProjectImportSync.delete(generation);
        throw new CommittedImportRecoveryUnavailableError(recoveryInvalidation);
      }
      if (syncFailures.length > 0) throw new Error(syncFailures.join('; '));
      this.pendingProjectImportSync.delete(generation);
      return { generation, hostIncarnationId: savedProject.hostIncarnationId, projectContentRevision: synchronizedStatus!.projectContentRevision!,
        committedProjectContentRevision: committedContentRevision,
        projectTransportMutationRevision: synchronizedTransportRevision };
    } catch (error) {
      this.syncingNativeRhythmBpm = false;
      if (error instanceof NativeProjectHostIncarnationMismatchError) {
        throw new NativeProjectImportIndeterminateError(generation, error);
      }
      const recoveryUnavailable = error instanceof CommittedImportRecoveryUnavailableError;
      if (recoveryUnavailable) this.pendingProjectImportSync.delete(generation);
      // Failed or indeterminate BPM requests never drive the app-owned Transport.
      try { this.applyStatus(await this.bridge.getStatus(), false); } catch { /* The committed-generation error remains primary. */ }
      throw new NativeProjectArchiveCommittedError(generation, committedContentRevision, error, recoveryUnavailable);
    }
  }

  public releaseProjectImportTempoReceipt(generation: number, host: string): void {
    const key = `rc505.native.import-tempo.${generation}`;
    const saved = globalThis.sessionStorage?.getItem(key);
    if (!saved) return;
    try {
      const receipt = JSON.parse(saved) as { host: string; revision: number; intent: string; bpm: number };
      if (receipt.host !== host || !isNativeHostIncarnationId(receipt.intent) || !Number.isSafeInteger(receipt.revision)) {
        throw new Error('Native project handoff does not match its retained tempo receipt.');
      }
      this.bridge.releaseRetainedRhythmTempoReceipt(receipt, `import:${generation}`);
      globalThis.sessionStorage.removeItem(key);
      if (globalThis.sessionStorage.getItem(key) !== null) throw new Error('Native project tempo receipt could not be released.');
      this.nativeProjectTempoCleanupError = '';
    } catch (error) {
      this.nativeProjectTempoCleanupError = `Native published project receipt cleanup failed. Retry audio; no import will be repeated. ${error instanceof Error ? error.message : String(error)}`;
      this.emitAll();
      throw new Error(this.nativeProjectTempoCleanupError);
    }
  }

  private async cleanupPublishedProjectTempoReceipt(): Promise<void> {
    try {
      const storage = globalThis.sessionStorage;
      const prefix = 'rc505.native.import-tempo.';
      const keys: string[] = [];
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (key?.startsWith(prefix)) keys.push(key);
      }
      const pending = storage.getItem('rc505.native.rhythm-tempo-request');
      let pendingOwner: unknown = null;
      if (pending) {
        const parsed: unknown = JSON.parse(pending);
        if (!parsed || typeof parsed !== 'object' || !('owner' in parsed)) {
          throw new Error('The retained Native rhythm request has no verifiable owner.');
        }
        pendingOwner = (parsed as { owner: unknown }).owner;
        if (pendingOwner !== null && typeof pendingOwner !== 'string') {
          throw new Error('The retained Native rhythm request owner is invalid.');
        }
        if (typeof pendingOwner === 'string' && !/^import:[1-9][0-9]*$/.test(pendingOwner)) {
          throw new Error('The retained Native rhythm request owner is unsupported; inspect project recovery before retrying.');
        }
        if (typeof pendingOwner === 'string' && pendingOwner.startsWith('import:') &&
            !keys.includes(`${prefix}${pendingOwner.slice('import:'.length)}`)) {
          throw new Error('The imported rhythm request has no matching retained project receipt; inspect project recovery before retrying.');
        }
      }
      if (!keys.length) { this.nativeProjectTempoCleanupError = ''; return; }
      const metadata = await new ProjectMemoryStore().readNativeImportRecoveryMetadata();
      if (metadata?.state !== 'active' || !Number.isSafeInteger(metadata.generation) || metadata.generation! <= 0 ||
          !isNativeHostIncarnationId(metadata.availableAtHostIncarnationId) || keys.length !== 1 ||
          keys[0] !== `${prefix}${metadata.generation}` ||
          (typeof pendingOwner === 'string' && pendingOwner.startsWith('import:') && pendingOwner !== `import:${metadata.generation}`)) {
        throw new Error('Retained Native project tempo receipt lacks matching published recovery metadata; inspect project recovery before retrying.');
      }
      this.releaseProjectImportTempoReceipt(metadata.generation!, metadata.availableAtHostIncarnationId);
      if (storage.getItem(keys[0]!) !== null) throw new Error('Native project tempo receipt was not released.');
      this.nativeProjectTempoCleanupError = '';
    } catch (error) {
      this.nativeProjectTempoCleanupError = `Native published project receipt cleanup failed. Retry audio; no import will be repeated. ${error instanceof Error ? error.message : String(error)}`;
      throw new Error(this.nativeProjectTempoCleanupError);
    }
  }

  private matchesProjectRestoreTransport(
    expected: NativeProjectRestoreToken['transport'],
    expectedRevision?: number,
  ): boolean {
    const current = Transport.getInstance();
    return (expectedRevision === undefined || current.projectMutationRevision === expectedRevision)
      && current.bpm === expected.bpm
      && current.state === expected.state
      && current.masterTrackId === expected.masterTrackId
      && current.measureLength === expected.measureLengthSeconds
      && current.masterLoopLengthSamples === expected.masterLoopLengthSamples
      && current.timeSignature[0] === expected.timeSignatureNumerator
      && current.timeSignature[1] === expected.timeSignatureDenominator;
  }

  private matchesImportedProjectTransportValues(current: Transport,
    saved: Pick<ProjectArchive, 'bpm' | 'transport'> & { synchronizedTransportRevision?: number }, bpm: number): boolean {
    const expected = saved.transport;
    return saved.synchronizedTransportRevision !== undefined &&
      current.bpm === bpm &&
      current.state === 'STOPPED' && current.masterTrackId === expected.masterTrackId &&
      current.measureLength === expected.measureLengthSeconds && current.masterLoopLengthSamples === expected.masterLoopLengthSamples &&
      current.timeSignature[0] === expected.timeSignatureNumerator && current.timeSignature[1] === expected.timeSignatureDenominator;
  }

  public getRc505MaxRecordSeconds(): number | null {
    return this.latestStatus?.nativeLooperMaxRecordSeconds ?? null;
  }

  public getExternalTempo(): number | null {
    const bpm = this.latestStatus?.midiTempoBpm;
    return this.latestStatus?.engineRunning && typeof bpm === 'number' && bpm >= 40 && bpm <= 300 ? bpm : null;
  }

  public getRc505Settings(): Rc505Settings | null {
    return unpackRc505Settings(this.latestStatus?.rc505Settings);
  }

  public async setRc505Settings(settings: Rc505Settings): Promise<boolean> {
    const host = this.latestStatus?.hostIncarnationId;
    if (!this.getRc505Settings() || !isNativeHostIncarnationId(host) || this.nativeMemoryReadbackGeneration != null) return false;
    try {
      const values = packRc505Settings(settings);
      const status = await this.bridge.setRc505Settings(values, host);
      if (this.latestStatus?.hostIncarnationId !== host ||
          (this.latestStatus.rc505SettingsAppliedRevision ?? 0) > status.rc505SettingsAppliedRevision!) return false;
      this.applyStatus(status);
      return true;
    } catch (error) {
      this.reportCommandFailure(error);
      return false;
    }
  }

  public getRecordPlaySettings(): RecordPlaySettings {
    const settings = this.latestStatus?.nativeRecordPlay;
    const available = settings?.version === 1 && settings.recActionAvailable === true &&
      settings.requestedRevision === settings.appliedRevision && ['REC->PLAY', 'REC->DUB'].includes(settings.recAction);
    const quantizeAvailable = available && settings?.quantizeAvailable === true && ['OFF', 'MEASURE'].includes(settings.quantize ?? '');
    return Object.freeze({ available, recActionAvailable: available, quantizeAvailable,
      reason: !available ? 'Native REC ACTION readback is unavailable or pending.' : quantizeAvailable ? '' : 'Native REC QUANTIZE requires the Native Rhythm measure source.',
      recAction: available ? settings!.recAction : null, quantize: quantizeAvailable ? settings!.quantize! : null, autoRecAvailable: false, bounceAvailable: false });
  }
  public getNativeAutoRecStatus(): NativeStatus['nativeAutoRec'] | null {
    const status = this.latestStatus?.nativeAutoRec;
    if (!status || status.available !== true || status.detectorModel !== 'raw-peak-dbfs-v1'
      || typeof status.settings?.enabled !== 'boolean' || !Number.isInteger(status.settings.sensitivity)
      || status.settings.sensitivity < 1 || status.settings.sensitivity > 100
      || !Number.isSafeInteger(status.settings.requestedRevision) || !Number.isSafeInteger(status.settings.appliedRevision)
      || !Array.isArray(status.tracks) || status.tracks.length !== 5
      || status.tracks.some((track, index) => track.trackId !== index + 1 || !Number.isSafeInteger(track.armRequestedRevision)
        || !Number.isSafeInteger(track.armAppliedRevision) || !Number.isSafeInteger(track.triggerAppliedRevision)
        || !Number.isSafeInteger(track.triggerContentRevision) || track.triggerContentRevision < 0
        || !Number.isSafeInteger(track.cancelAppliedRevision) || typeof track.armed !== 'boolean')) return null;
    return status;
  }
  public getNativeAutoRecSettings(): Readonly<{ enabled: boolean; sensitivity: number }> | null {
    const status = this.getNativeAutoRecStatus();
    if (!status || !Number.isSafeInteger(status.settings.appliedRevision)) return null;
    return Object.freeze({ enabled: status.settings.enabled, sensitivity: status.settings.sensitivity });
  }
  public isNativeAutoRecSettingsPending(): boolean {
    const status = this.getNativeAutoRecStatus();
    return !!status && status.settings.requestedRevision !== status.settings.appliedRevision;
  }
  public isNativeAutoRecTrackResolving(trackId: number): boolean {
    const track = this.latestStatus?.nativeAutoRec?.tracks.find((item) => item.trackId === trackId);
    if (!track) return false;
    const generation = track.armRequestedRevision;
    return track.armed === true || generation > 0 && (track.armAppliedRevision !== generation
      || (track.triggerAppliedRevision < generation && track.cancelAppliedRevision < generation));
  }
  public isNativeAutoRecTrackArmed(trackId: number): boolean {
    const status = this.latestStatus;
    const track = status?.nativeAutoRec?.tracks.find((item) => item.trackId === trackId);
    return !!status && track?.armed === true && this.bridge.isNativeAutoRecArmConfirmed(trackId, status);
  }
  public hasUnresolvedNativeAutoRecOperation(trackId: number): boolean {
    return this.bridge.hasUnresolvedNativeAutoRecOperation(trackId, this.latestStatus);
  }
  public async setNativeAutoRecSettings(settings: { enabled: boolean; sensitivity: number }): Promise<void> {
    if (typeof settings.enabled !== 'boolean' || !Number.isInteger(settings.sensitivity) || settings.sensitivity < 1 || settings.sensitivity > 100) {
      throw new RangeError('Native AUTO REC requires enabled:boolean and integer sensitivity 1..100.');
    }
    const current = this.getNativeAutoRecStatus();
    const settingsOutcome = this.bridge.reconcileNativeAutoRecSettings(this.latestStatus);
    if (settingsOutcome === 'unknown') throw new Error('Native AUTO REC settings outcome is unknown; read host status before another update.');
    if (settingsOutcome === 'superseded') throw new Error('Prior Native AUTO REC settings were superseded; inspect current settings.');
    if (!current) throw new Error('Native AUTO REC is unavailable on this host or its status is not valid.');
    if (current.settings.requestedRevision !== current.settings.appliedRevision) {
      throw new Error('Native AUTO REC settings are pending; read status before another update.');
    }
    if (current.tracks.some((track) => this.isNativeAutoRecTrackResolving(track.trackId))
      || current.tracks.some((track) => this.hasUnresolvedNativeAutoRecOperation(track.trackId))) {
      throw new Error('Cancel or reconcile every Native AUTO REC generation before changing settings.');
    }
    const incarnation = this.latestStatus?.hostIncarnationId;
    if (!isNativeHostIncarnationId(incarnation)) throw new Error('Native host incarnation is unavailable; AUTO REC settings were not submitted.');
    // Exactly one CAS submission. Any lost response remains unresolved and is not resent.
    const accepted = await this.dispatchStatusRequest(() => this.bridge.setNativeAutoRecSettings(
      settings, current.settings.requestedRevision, incarnation));
    const acceptedAutoRec = accepted.nativeAutoRec;
    const expectedRevision = current.settings.requestedRevision + 1;
    if (!acceptedAutoRec || acceptedAutoRec.settings.requestedRevision !== expectedRevision) {
      throw new Error('Native AUTO REC settings request was not acknowledged; check host status before another update.');
    }
    const deadline = Date.now() + 3000;
    for (;;) {
      const readback = await this.bridge.getStatus();
      if (readback.hostIncarnationId !== incarnation) throw new Error('Native host restarted during AUTO REC settings acknowledgement; outcome is unknown.');
      this.applyStatus(readback);
      const value = readback.nativeAutoRec?.settings;
      if (value?.requestedRevision === expectedRevision && value.appliedRevision === expectedRevision
        && value.enabled === settings.enabled && value.sensitivity === settings.sensitivity) {
        this.bridge.reconcileNativeAutoRecSettings(readback);
        return;
      }
      if (value?.appliedRevision === expectedRevision && (value.enabled !== settings.enabled || value.sensitivity !== settings.sensitivity)) {
        this.bridge.reconcileNativeAutoRecSettings(readback);
        throw new Error('Native AUTO REC applied settings differ from the requested values; inspect host status.');
      }
      if (value?.requestedRevision !== expectedRevision) throw new Error('Native AUTO REC settings request was superseded; check status before retrying.');
      if (Date.now() >= deadline) throw new Error('Native AUTO REC callback acknowledgement timed out; do not resend automatically.');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  public async setRecordPlaySettings(patch: RecordPlaySettingsPatch): Promise<void> {
    if (Object.keys(patch).some(key => key !== 'recAction' && key !== 'quantize')) throw new Error('Unsupported Native record setting.');
    if (!this.getRecordPlaySettings().recActionAvailable) throw new Error(this.getRecordPlaySettings().reason);
    if (patch.quantize !== undefined && !this.getRecordPlaySettings().quantizeAvailable) throw new Error(this.getRecordPlaySettings().reason);
    if (!this.getRc505Settings() && patch.quantize === 'OFF' && this.latestStatus?.nativeMemory?.loopSync?.some(Boolean)) {
      throw new Error('Native REC QUANTIZE OFF cannot be combined with LOOP SYNC until OFF stop-length behavior is implemented.');
    }
    if (!this.getRc505Settings() && patch.recAction === 'REC->DUB' && this.latestStatus?.nativeMemory?.loopSync?.some(Boolean)) {
      throw new Error('Native REC->DUB cannot be combined with LOOP SYNC; use REC->PLAY or disable LOOP SYNC.');
    }
    if (patch.recAction !== undefined || patch.quantize !== undefined) {
      const applied = await this.dispatchStatusRequest(() => this.bridge.setRecordSettings({
        ...(patch.recAction ? { recAction: patch.recAction } : {}),
        ...(patch.quantize ? { quantize: patch.quantize } : {}),
      }));
      if ((patch.recAction !== undefined && applied.nativeRecordPlay?.recAction !== patch.recAction) ||
          (patch.quantize !== undefined && applied.nativeRecordPlay?.quantize !== patch.quantize)) {
        throw new Error('Native record setting was not acknowledged by status readback.');
      }
    }
  }

  public getTrackLoopSync(trackId: number): boolean {
    const settings = this.getRc505Settings();
    return settings ? settings.tracks[trackId - 1]?.loopSync === 1 : this.latestStatus?.nativeMemory?.loopSync?.[trackId - 1] === true;
  }

  // Older hosts require Rhythm-only scheduling and lack the integrated musical clock.
  private requiresLegacyRhythmSchedule(trackId: number): boolean {
    return !this.getRc505Settings() && this.getTrackLoopSync(trackId);
  }
  public async setTrackLoopSync(trackId: number, enabled: boolean): Promise<void> {
    if (!this.assertNoUnresolvedNativeTransportBatch('change LOOP SYNC')) throw new Error(this.lastError);
    const settings = this.getRc505Settings();
    if (settings) {
      const track = settings.tracks[trackId - 1];
      if (!track || typeof enabled !== 'boolean') throw new RangeError('Invalid Native LOOP SYNC setting.');
      track.loopSync = enabled ? 1 : 0;
      if (!await this.setRc505Settings(settings)) throw new Error('Native LOOP SYNC setting was not acknowledged.');
      return;
    }
    if (enabled && this.getRecordPlaySettings().quantize !== 'MEASURE') {
      throw new Error('Set Native REC QUANTIZE to MEASURE before enabling LOOP SYNC.');
    }
    if (enabled && this.getRecordPlaySettings().recAction === 'REC->DUB') {
      throw new Error('Set Native REC ACTION to REC->PLAY before enabling LOOP SYNC.');
    }
    const status = await this.dispatchStatusRequest(() => this.bridge.setTrackLoopSync(trackId, enabled));
    if (status.nativeMemory?.loopSync?.[trackId - 1] !== enabled) throw new Error('Native LOOP SYNC setting was not acknowledged.');
    const track = this.tracks.find((candidate) => candidate.trackId === trackId);
    if (track) track.track.loopSyncSw = enabled ? 'ON' : 'OFF';
  }
  private assertTempoRecoveryClear(): void {
    if (this.nativeTrackTempoConfirmationInFlight || this.nativeReceiptRecoveryInFlight || this.initInFlight || this.restartInFlight) {
      throw new Error('Native receipt recovery or tempo confirmation is still in progress.');
    }
    if (this.nativeTempoRecoveryError) throw new Error(this.nativeTempoRecoveryError);
  }
  private assertPublishedProjectTempoCleanup(): void {
    if (this.nativeProjectTempoCleanupError) throw new Error(this.nativeProjectTempoCleanupError);
  }

  public async finishRecordingTrack(trackId: number): Promise<void> {
    if (!this.assertNoUnresolvedNativeTransportBatch('finish recording')) throw new Error(this.lastError);
    this.assertTempoRecoveryClear();
    this.assertPublishedProjectTempoCleanup();
    if (this.requiresLegacyRhythmSchedule(trackId)) {
      await this.stopTrack(trackId);
      return;
    }
    const finishToken = this.nativeRecordTempoTokenForTrack(trackId);
    const status = await this.dispatchTrackTransition(trackId, () => this.bridge.finishRecordingTrack(trackId, finishToken));
    if (!status || !finishToken) return;
    const finishedTrack = status.nativeTracks?.find(track => track.trackId === trackId);
    if (!finishedTrack || !Number.isSafeInteger(finishedTrack.contentRevision)) return;
    await this.confirmCommittedTakeTempo(trackId, finishToken, finishedTrack.contentRevision!);
  }

  private async confirmCommittedTakeTempo(trackId: number, finishToken: NativeRecordTempoToken,
      expectedContentRevision: number, expectedStopRevision?: number): Promise<void> {
    while (this.nativeReceiptRecoveryInFlight || this.nativeTrackTempoConfirmationInFlight) {
      if (this.nativeReceiptRecoveryInFlight) await this.nativeReceiptRecoveryInFlight;
      else if (this.nativeTrackTempoConfirmationInFlight) await this.nativeTrackTempoConfirmationInFlight;
    }
    const confirmation = this.performCommittedTakeTempoConfirmation(trackId, finishToken, expectedContentRevision, expectedStopRevision);
    this.nativeTrackTempoConfirmationInFlight = confirmation;
    this.emitAll();
    try { await confirmation; }
    finally {
      if (this.nativeTrackTempoConfirmationInFlight === confirmation) {
        this.nativeTrackTempoConfirmationInFlight = null;
        // The barrier has replayed any genuine user edits first. A host estimate
        // is now safe to adopt synchronously under the normal echo guard.
        if (this.latestStatus?.nativeRhythm) this.syncNativeRhythmBpm();
      }
      this.emitAll();
    }
  }

  private async performCommittedTakeTempoConfirmation(trackId: number, finishToken: NativeRecordTempoToken,
      expectedContentRevision: number, expectedStopRevision?: number): Promise<void> {
    const transport = Transport.getInstance();
    const releaseTempoBarrier = transport.beginTempoCommitBarrier();
    let tempoConfirmed = false;
    try {
      const currentToken = nativeRecordTempoToken(this.latestStatus, transport.bpm, transport.tempoMutationRevision);
      if (!nativeRecordTempoTokenMatches(finishToken, currentToken)) return;
      await this.dispatchStatusRequest(() => this.bridge.confirmTrackTempoProvenance(
        trackId, expectedContentRevision, finishToken, expectedStopRevision));
      tempoConfirmed = true;
      // Status has been applied locally; only then may the terminal receipt be released.
      await this.bridge.releaseTrackTempoConfirmation(trackId);
    } catch (error) {
      // PCM was committed by the prior ACK. A failed second phase leaves its
      // provenance null and must not make that completed take look verified.
      this.lastError = tempoConfirmed
        ? `Native REC tempo was confirmed, but its receipt release remains unresolved: ${error instanceof Error ? error.message : String(error)}`
        : `Native REC completed with unknown tempo provenance: ${error instanceof Error ? error.message : String(error)}`;
      if (this.bridge.getRetainedTrackTempoConfirmations().length) this.nativeTempoRecoveryError = `${this.lastError} Retry audio to query the retained receipt.`;
      this.emitAll();
    } finally {
      releaseTempoBarrier();
    }
  }
  public getMixerSignal(channel: string): MixerSignal {
    const s = this.latestStatus;
    if (!s || !this.bridgeAvailable || !this.engineRunning || !s.engineRunning) return {};
    const meters = s.mixerMeters?.version === 1 ? s.mixerMeters : undefined;
    const index = ['INPUT', 'LOOP', 'MAIN', 'RHYTHM', 'MASTER', 'TRACK1', 'TRACK2', 'TRACK3', 'TRACK4', 'TRACK5'].indexOf(channel);
    if (index < 0) return {};
    const pair = meters?.peaks?.[index];
    const signal = meterSignal(pair, index === 0 ? s.inputChannelCount === 1 : s.outputChannelCount === 1);
    if (index === 0) {
      const source = s.inputDeviceName;
      return {
        ...signal, meter: signal.meter ?? (Number.isFinite(s.inputPeak) ? s.inputPeak : undefined),
        inputLabel: inputStrip(source), source: source + ':' + s.inputChannel,
        muted: meters?.inputMuted, canMute: typeof meters?.inputMuted === 'boolean'
          && meters.inputMuted === meters.inputMuteRequested,
      };
    }
    if (index === 4 && !meters && Number.isFinite(s.outputPeak)) return { meter: s.outputPeak };
    return signal;
  }

  public getPanelValues(): readonly number[] | null {
    const panel = this.latestStatus?.panelDsp;
    return this.latestStatus?.engineRunning && panel?.version === 1 && Array.isArray(panel.values)
      && panel.values.length === 17 && panel.values.every(Number.isInteger)
      && Number.isSafeInteger(panel.revision) && Number.isSafeInteger(panel.requested)
      ? panel.values : null;
  }

  public async setPanelValue(index: number, value: number): Promise<void> {
    const host = this.latestStatus?.hostIncarnationId;
    const panel = this.latestStatus?.panelDsp;
    if (!isNativeHostIncarnationId(host) || !panel || !this.getPanelValues() || panel.requested !== panel.revision)
      throw new Error('Panel DSP unavailable or still applying a previous change.');
    const revision = panel.revision;
    let status: NativeStatus;
    try { status = await this.bridge.setPanelValue(index, value, revision, host); }
    catch (error) {
      // A timed-out POST can have reached the render thread. Read back, never replay it.
      status = await this.bridge.getStatus();
      if (status.panelDsp?.requested !== revision + 1) throw error;
    }
    for (let attempt = 0; ; ++attempt) {
      if (this.latestStatus?.hostIncarnationId !== host || status.hostIncarnationId !== host)
        throw new Error('Audio host changed during panel edit.');
      this.applyStatus(status);
      const applied = status.panelDsp;
      if (applied?.revision === revision + 1 && applied.values[index] === value) return;
      if (!status.engineRunning || attempt >= 12 || applied?.requested !== revision + 1)
        throw new Error('No render confirmation for panel edit.');
      await new Promise(resolve => setTimeout(resolve, 15));
      status = await this.bridge.getStatus();
    }
  }

  public async setMixerInputMute(muted: boolean): Promise<void> {
    const host = this.latestStatus?.hostIncarnationId;
    if (!isNativeHostIncarnationId(host) || !this.getMixerSignal('INPUT').canMute)
      throw new Error('Selected input mute is unavailable.');
    // Never display a request as confirmed or retry a write with an unknown outcome.
    let status: NativeStatus;
    try { status = await this.bridge.setMixerInputMute(muted, host); }
    catch (error) {
      await this.refreshMixerState();
      if (this.latestStatus?.hostIncarnationId === host && this.getMixerSignal('INPUT').muted === muted) return;
      throw error;
    }
    for (let attempt = 0; ; ++attempt) {
      if (this.latestStatus?.hostIncarnationId !== host || status.hostIncarnationId !== host)
        throw new Error('Mixer host changed during input mute.');
      this.applyStatus(status);
      if (status.mixerMeters?.inputMuted === muted && status.mixerMeters.inputMuteRequested === muted) return;
      if (attempt >= 12 || !status.engineRunning) throw new Error('Input mute was not acknowledged by the audio callback.');
      await new Promise(resolve => setTimeout(resolve, 15));
      status = await this.bridge.getStatus();
    }
  }

  public getMixerState(): MixerState { return mixerState(this.latestStatus?.mixerLevels, this.latestStatus?.mixerLoopLevel, this.latestStatus?.mixerInputLevel); }
  public supportsTrackFader(): boolean {
    const positions = this.latestStatus?.trackFaderLevels;
    return Array.isArray(positions) && positions.length === 5 &&
      positions.every(position => Number.isInteger(position) && position >= 0 && position <= 100);
  }
  public getTrackFader(trackId: number): number {
    return this.supportsTrackFader() ? this.latestStatus?.trackFaderLevels?.[trackId - 1] ?? 100 : 100;
  }
  public async setTrackFader(trackId: number, percent: number): Promise<void> {
    if (!this.supportsTrackFader()) throw new Error('Native host does not expose independent track faders.');
    await this.dispatchStatusRequest(() => this.bridge.setTrackFader(trackId, percent));
  }

  /** Host identity fences UI gestures; this is not a DSP or wire-protocol change. */
  public getMixerControlIdentity(): string {
    return `${this.latestStatus?.hostIncarnationId ?? 'unknown'}:${this.bridgeAvailable}:${this.engineRunning}`;
  }

  /** Explicit readback after an uncertain mixer write. Never repeats a mutation. */
  public async refreshMixerState(): Promise<MixerState> {
    const host = this.latestStatus?.hostIncarnationId;
    if (!isNativeHostIncarnationId(host)) throw new Error('Native mixer host is unavailable.');
    const status = await this.bridge.getStatus();
    if (status.hostIncarnationId !== host || this.latestStatus?.hostIncarnationId !== host) {
      throw new Error('Native mixer host changed during readback.');
    }
    this.applyStatus(status);
    const state = this.getMixerState();
    if (!state.available) throw new Error(state.reason);
    return state;
  }


  public async setMixerLevel(channel: MixerChannel, percent: number): Promise<void> {
    assertMixerLevel(percent);
    const mixer = this.getMixerState();
    if (!mixer.available) throw new Error(mixer.reason);
    if ((channel === 'LOOP' && mixer.loop == null) || (channel === 'INPUT' && mixer.input == null)) {
      throw new Error('The Native host does not expose this mixer bus.');
    }
    await this.dispatchStatusRequest(() => this.bridge.setMixerLevel(mixerChannelIndex(channel), percent));
  }

  public nativeAutoRecArmDisabledReason(trackId: number): string {
    const sync = this.latestStatus?.nativeMemory?.loopSync?.[trackId - 1];
    if (sync === true) return 'Native AUTO REC requires LOOP SYNC OFF on this track.';
    if (sync !== false) return 'Native AUTO REC requires confirmed LOOP SYNC OFF on this track.';
    const quantize = this.latestStatus?.nativeRecordPlay?.quantize;
    if (quantize === 'MEASURE') return 'Native AUTO REC requires REC QUANTIZE OFF.';
    if (quantize !== 'OFF') return 'Native AUTO REC requires confirmed REC QUANTIZE OFF.';
    return '';
  }

  public async recordTrack(trackId = 1) {
    if (!this.assertNoUnresolvedNativeTransportBatch('record')) throw new Error(this.lastError);
    this.assertTempoRecoveryClear();
    this.assertPublishedProjectTempoCleanup();
    const autoRecStatus = this.getNativeAutoRecStatus();
    if (this.hasUnresolvedNativeAutoRecOperation(trackId)) {
      throw new Error('Native AUTO REC has an unresolved host-bound intent; reconcile that generation before recording.');
    }
    if (autoRecStatus && autoRecStatus.settings.requestedRevision !== autoRecStatus.settings.appliedRevision) {
      throw new Error('Native AUTO REC settings are pending; refresh host status before recording.');
    }
    const autoRecEnabled = autoRecStatus?.settings.enabled === true;
    const track = this.tracks.find((candidate) => candidate.trackId === trackId);
    if (autoRecEnabled && track?.state === TrackState.EMPTY) {
      const reason = this.nativeAutoRecArmDisabledReason(trackId);
      if (reason) throw new Error(reason);
      const armed = await this.bridge.armNativeAutoRecTrack(trackId);
      this.applyStatus(armed);
      return;
    }
    if (this.requiresLegacyRhythmSchedule(trackId) && this.getRecordPlaySettings().quantize === 'MEASURE') {
      await this.scheduleNativeRhythmAction(trackId, 'record');
      return;
    }
    // AUTO REC arm time is not take start time; the host samples tempo only when its input callback triggers.
    await this.dispatchTrackTransition(trackId, () => this.bridge.recordTrack(trackId,
      autoRecEnabled ? undefined : this.nativeRecordTempoToken()));
  }

  public async stopTrack(trackId = 1) {
    if (!this.assertNoUnresolvedNativeTransportBatch('stop a track')) throw new Error(this.lastError);
    this.assertTempoRecoveryClear();
    this.assertPublishedProjectTempoCleanup();
    if (this.isNativeAutoRecTrackResolving(trackId) || this.hasUnresolvedNativeAutoRecOperation(trackId)) {
      try {
        const status = await this.bridge.cancelNativeAutoRecTrack(trackId);
        this.applyStatus(status);
        return;
      } catch (error) {
        if (!(error instanceof NativeAutoRecTriggerWonCancelError)) throw error;
        const wonTrack = error.status.nativeTracks?.find((track) => track.trackId === trackId);
        const wonAutoRec = error.status.nativeAutoRec?.tracks.find((track) => track.trackId === trackId);
        if (error.trackId !== trackId || wonAutoRec?.intentId !== error.intentId
          || wonAutoRec.armRequestedRevision !== error.armRevision || wonAutoRec.triggerAppliedRevision !== error.armRevision
          || wonTrack?.state !== 'Recording' || !Number.isSafeInteger(wonTrack.contentRevision)
          || wonAutoRec.triggerContentRevision !== wonTrack.contentRevision) throw error;
        // Callback CAS binds this one follow-up STOP to the confirmed trigger generation and content revision.
        const stopped = await this.bridge.stopNativeAutoRecTriggeredTrack(trackId, wonTrack.contentRevision!);
        this.applyStatus(stopped);
        return;
      }
    }
    const beforeTrack = this.latestStatus?.nativeTracks?.find(track => track.trackId === trackId);
    const autoTrack = this.latestStatus?.nativeAutoRec?.tracks.find(track => track.trackId === trackId);
    if (beforeTrack?.state === 'Recording' && autoTrack && autoTrack.armRequestedRevision > 0
      && autoTrack.armAppliedRevision === autoTrack.armRequestedRevision
      && autoTrack.triggerAppliedRevision === autoTrack.armRequestedRevision
      && Number.isSafeInteger(autoTrack.triggerContentRevision)
      && autoTrack.triggerContentRevision === beforeTrack.contentRevision) {
      const stopped = await this.bridge.stopNativeAutoRecTriggeredTrack(trackId, beforeTrack.contentRevision!);
      this.applyStatus(stopped);
      return;
    }
    const wasRecording = beforeTrack?.state === 'Recording';
    const beforeContentRevision = beforeTrack?.contentRevision;
    const stopToken = wasRecording ? this.nativeRecordTempoTokenForTrack(trackId) : undefined;
    const callbackAckSupported = this.latestStatus?.nativeTempoRecordProvenanceVersion === 1;
    let stopStatus: NativeStatus;
    let emergencyStop = false;
    const synchronizedStop = wasRecording && this.requiresLegacyRhythmSchedule(trackId);
    const phaseSnapshot = this.latestStatus?.nativeRhythm?.phase;
    if (synchronizedStop && phaseSnapshot?.snapshotStable === true && phaseSnapshot.available === true) {
      stopStatus = await this.scheduleNativeRhythmAction(trackId, 'stop');
    } else {
      if (synchronizedStop) {
        if (phaseSnapshot?.snapshotStable !== true) {
          const message = 'Native Rhythm phase snapshot is unstable; STOP was not submitted. Refresh Native status and retry.';
          this.lastError = message;
          this.emitAll();
          throw new Error(message);
        }
        emergencyStop = true;
        try {
          // Emergency STOP may be rejected if the phase recovered between our
          // last status and the host's atomic check. Such a 409 is a command
          // rejection, not evidence that the Native bridge disappeared.
          stopStatus = await this.bridge.emergencyStopTrack(trackId, stopToken);
          this.applyStatus(stopStatus);
        } catch (error) {
          this.lastError = `Native LOOP SYNC emergency STOP was not acknowledged; the last Native track state is retained: ${error instanceof Error ? error.message : String(error)}`;
          this.emitAll();
          throw error;
        }
        const stopAck = stopStatus.nativeStopTrackAcknowledgement;
        const stoppedTrack = stopStatus.nativeTracks?.find(track => track.trackId === trackId);
        const retainedFrames = stoppedTrack?.loopLengthSamples;
        if (!stopAck || stopAck.trackId !== trackId || !Number.isSafeInteger(stopAck.requestedRevision) ||
            stopAck.requestedRevision <= 0 || stopAck.appliedRevision !== stopAck.requestedRevision ||
            stopAck.committedRevision !== stopAck.requestedRevision || !stoppedTrack ||
            stoppedTrack.state !== 'Stopped' || !Number.isSafeInteger(stoppedTrack.contentRevision) ||
            !Number.isSafeInteger(retainedFrames) || retainedFrames! < 0 ||
            (Number.isSafeInteger(beforeContentRevision) && stoppedTrack.contentRevision! <= beforeContentRevision!)) {
          const message = 'Native LOOP SYNC emergency STOP did not confirm a stopped track, committed STOP revision, and finalized PCM frame count.';
          this.lastError = message;
          this.emitAll();
          throw new Error(message);
        }
        const retainedSummary = retainedFrames! > 0 ? `(${retainedFrames} frames)` : '(0 frames recorded)';
        this.lastError = `Native Rhythm phase was unavailable; emergency STOP retained the captured PCM ${retainedSummary}. The phrase may not end on a measure boundary.`;
        this.emitAll();
      } else {
        const applied = await this.dispatchTrackTransition(trackId, () => this.bridge.stopTrack(trackId, stopToken, callbackAckSupported, wasRecording));
        if (!applied) return;
        stopStatus = applied;
      }
    }
    if (emergencyStop) return;
    if (!wasRecording || !stopToken || !callbackAckSupported || !Number.isSafeInteger(beforeContentRevision)) return;
    const stopAck = stopStatus.nativeStopTrackAcknowledgement;
    if (!stopAck || stopAck.trackId !== trackId || !Number.isSafeInteger(stopAck.requestedRevision) ||
        stopAck.requestedRevision <= 0 || stopAck.appliedRevision !== stopAck.requestedRevision ||
        stopAck.committedRevision !== stopAck.requestedRevision) return;
    const stoppedTrack = stopStatus.nativeTracks?.find(track => track.trackId === trackId);
    const stoppedContentRevision = stoppedTrack?.contentRevision;
    if (!stoppedTrack || stoppedTrack.state !== 'Stopped' || !Number.isSafeInteger(stoppedContentRevision) ||
        stoppedContentRevision! <= beforeContentRevision!) return;
    await this.confirmCommittedTakeTempo(trackId, stopToken, stoppedContentRevision!, stopAck.requestedRevision);
  }

  private async scheduleNativeRhythmAction(trackId: number, action: 'record' | 'stop' | 'play'): Promise<NativeStatus> {
    const status = this.latestStatus;
    const phase = status?.nativeRhythm?.phase;
    const rhythm = status?.nativeRhythm;
    if (!status || !rhythm?.enabled || !phase?.available || phase.snapshotStable !== true ||
        phase.frameSchedulingAvailable !== true || !Number.isSafeInteger(phase.nextMeasureFrame) ||
        !Number.isSafeInteger(phase.epoch) || !Number.isSafeInteger(rhythm.tempoAppliedRevision)) {
      throw new Error('Native Rhythm measure phase is unavailable; synchronized REC/STOP was not submitted.');
    }
    return this.dispatchStatusRequest(() => this.bridge.scheduleRhythmRecordOrStop(trackId, action, {
      absoluteFrame: phase.nextMeasureFrame, epoch: phase.epoch,
      settingsRevision: rhythm.tempoAppliedRevision!,
    }, status.hostIncarnationId));
  }

  private nativeRecordTempoToken(): NativeRecordTempoToken | undefined {
    const transport = Transport.getInstance();
    return nativeRecordTempoToken(this.latestStatus, transport.bpm, transport.tempoMutationRevision);
  }

  private nativeRecordTempoTokenForTrack(trackId: number): NativeRecordTempoToken | undefined {
    const auto = this.latestStatus?.nativeAutoRec?.tracks.find((track) => track.trackId === trackId);
    if (auto && auto.armRequestedRevision > 0 && auto.triggerAppliedRevision === auto.armRequestedRevision) {
      const confirmed = this.latestStatus?.nativeRecordingTempoTokens?.find((token) => token.trackId === trackId);
      if (!confirmed?.valid || typeof confirmed.bpm !== 'number' || !Number.isFinite(confirmed.bpm)
        || confirmed.bpm < 40 || confirmed.bpm > 300 || !Number.isSafeInteger(confirmed.revision) || confirmed.revision < 0) return undefined;
      return { bpm: confirmed.bpm, revision: confirmed.revision };
    }
    return this.nativeRecordTempoToken();
  }

  public async playTrack(trackId = 1) {
    if (!this.assertNoUnresolvedNativeTransportBatch('start a track')) throw new Error(this.lastError);
    this.assertTempoRecoveryClear();
    this.assertPublishedProjectTempoCleanup();
    if (this.requiresLegacyRhythmSchedule(trackId)) {
      const availability = this.getRhythmSyncPlayAvailability(trackId);
      if (!availability.available) throw new Error(availability.reason);
      await this.scheduleNativeRhythmAction(trackId, 'play');
      return;
    }
    await this.dispatchTrackTransition(trackId, () => this.bridge.playTrack(trackId));
  }

  public getRhythmSyncPhaseAvailability(trackId: number): {available: boolean; reason: string} {
    if (!this.requiresLegacyRhythmSchedule(trackId)) return { available: true, reason: '' };
    const phase = this.latestStatus?.nativeRhythm?.phase;
    if (!this.latestStatus?.nativeRhythm?.enabled || !phase?.available || phase.snapshotStable !== true ||
        phase.frameSchedulingAvailable !== true || !Number.isSafeInteger(phase.nextMeasureFrame) ||
        !Number.isSafeInteger(phase.epoch)) {
      return { available: false, reason: 'Native LOOP SYNC transport requires active Native Rhythm with a stable measure phase.' };
    }
    return { available: true, reason: '' };
  }

  public getRhythmSyncPlayAvailability(trackId: number): {available: boolean; reason: string} {
    if (!this.requiresLegacyRhythmSchedule(trackId)) return { available: true, reason: '' };
    const status = this.latestStatus;
    const track = status?.nativeTracks?.find(candidate => candidate.trackId === trackId);
    const provenance = track?.phaseProvenance;
    const phase = status?.nativeRhythm?.phase;
    if (!status?.engineRunning || !status.nativeRhythm?.enabled || phase?.available !== true ||
        phase.snapshotStable !== true || phase.frameSchedulingAvailable !== true) {
      return { available: false, reason: 'Native LOOP SYNC playback requires an active Native Rhythm measure phase.' };
    }
    if (!track || track.state !== 'Stopped' || !Number.isSafeInteger(track.loopLengthSamples) || track.loopLengthSamples! <= 0 ||
        !Number.isSafeInteger(track.contentRevision) || !provenance?.verified ||
        provenance.contentRevision !== track.contentRevision || provenance.pcmFrames !== track.loopLengthSamples ||
        provenance.sampleRate !== status.sampleRate || provenance.firstMeasureFrames <= 0 ||
        provenance.stopFrame - provenance.startFrame !== provenance.pcmFrames ||
        !Number.isSafeInteger(provenance.measureCount) || provenance.measureCount <= 0 ||
        provenance.stopMeasureOrdinal - provenance.startMeasureOrdinal !== provenance.measureCount) {
      return { available: false, reason: 'This track PCM has no current, verified Native Rhythm phase provenance.' };
    }
    const stepsNumerator = phase.meterNumerator * 16;
    const bpm = status.nativeRhythm.bpm;
    const startOrdinal = phase.measureOrdinal + 1;
    const endOrdinal = startOrdinal + provenance.measureCount;
    const boundary = (ordinal: number): number | null => {
      const stepOrdinal = ordinal * stepsNumerator / phase.meterDenominator;
      const offset = stepOrdinal * status.sampleRate * 15 / bpm;
      // Native schedules rounded cumulative boundaries, including fractional frames per measure.
      const roundedOffset = Math.floor(offset + 0.5);
      const frame = phase.originFrame + roundedOffset;
      return Number.isSafeInteger(stepOrdinal) && offset >= 0 && Number.isSafeInteger(roundedOffset) && Number.isSafeInteger(frame) ? frame : null;
    };
    const startFrame = boundary(startOrdinal);
    const endFrame = boundary(endOrdinal);
    if (!Number.isSafeInteger(startOrdinal) || !Number.isSafeInteger(endOrdinal) ||
        stepsNumerator % phase.meterDenominator !== 0 || !Number.isFinite(bpm) || bpm <= 0 ||
        startFrame === null || endFrame === null || startFrame !== phase.nextMeasureFrame ||
        endFrame - startFrame !== track.loopLengthSamples) {
      return { available: false, reason: 'This PCM length does not match the current Native Rhythm measure boundaries.' };
    }
    if (track.loopTransportAppliedOneShot || track.loopTransportAppliedReverse) {
      return { available: false, reason: 'Native LOOP SYNC playback is unavailable with 1SHOT or REVERSE.' };
    }
    return { available: true, reason: '' };
  }

  public async toggleOverdub(trackId = 1) {
    if (!this.assertNoUnresolvedNativeTransportBatch('toggle overdub')) throw new Error(this.lastError);
    this.assertTempoRecoveryClear();
    this.assertPublishedProjectTempoCleanup();
    if (this.requiresLegacyRhythmSchedule(trackId)) throw new Error('This Native host does not support LOOP SYNC overdub.');
    if (this.latestStatus?.rc505PendingStopMode?.[trackId - 1]) return;
    await this.dispatchTrackTransition(trackId, () => this.bridge.toggleTrackOverdub(trackId));
  }

  public async clearTrack(trackId = 1) {
    if (!this.assertNoUnresolvedNativeTransportBatch('clear a track')) throw new Error(this.lastError);
    this.assertTempoRecoveryClear();
    this.assertPublishedProjectTempoCleanup();
    await this.dispatchTrackTransition(trackId, () => this.bridge.clearTrack(trackId));
  }

  public async undoTrack(trackId = 1) {
    if (!this.assertNoUnresolvedNativeTransportBatch('undo a track')) throw new Error(this.lastError);
    this.assertTempoRecoveryClear();
    this.assertPublishedProjectTempoCleanup();
    await this.dispatchHistoryStatusRequest(() => this.bridge.undoTrack(trackId));
  }

  public async redoTrack(trackId = 1) {
    if (!this.assertNoUnresolvedNativeTransportBatch('redo a track')) throw new Error(this.lastError);
    this.assertTempoRecoveryClear();
    this.assertPublishedProjectTempoCleanup();
    await this.dispatchHistoryStatusRequest(() => this.bridge.redoTrack(trackId));
  }

  public stopAllTracks() {
    this.nativeAllRejectedNotice = '';
    if (this.nativeProjectTempoCleanupError) { this.lastError = this.nativeProjectTempoCleanupError; this.emitAll(); return; }
    if (this.nativeTempoRecoveryError) { this.lastError = this.nativeTempoRecoveryError; this.emitAll(); return; }
    if (!this.assertNoUnresolvedNativeTransportBatch('stop all tracks')) return;
    void this.scheduleNativeAllTransport('stop');
  }

  public playAllTracks() {
    // An empty panel has nothing to start. Don't publish a pending state for
    // all five strips or submit a batch that cannot contain any track.
    const tracks = this.latestStatus?.nativeTracks;
    if (tracks?.length === 5 && this.isNativeReady() &&
        tracks.every((track, i) => track?.trackId === i + 1 && track.state === 'Empty' &&
          track.stateCode === 0 && track.loopLengthSamples === 0)) return;
    this.nativeAllRejectedNotice = '';
    if (this.nativeProjectTempoCleanupError) { this.lastError = this.nativeProjectTempoCleanupError; this.emitAll(); return; }
    if (this.nativeTempoRecoveryError) { this.lastError = this.nativeTempoRecoveryError; this.emitAll(); return; }
    if (!this.assertNoUnresolvedNativeTransportBatch('start all tracks')) return;
    void this.scheduleNativeAllTransport('play');
  }

  private assertNoUnresolvedNativeTransportBatch(action: string): boolean {
    if (this.nativeTempoRecoveryError || this.nativeProjectTempoCleanupError) {
      this.lastError = this.nativeTempoRecoveryError || this.nativeProjectTempoCleanupError;
      this.emitAll();
      return false;
    }
    if (this.localTempoIntent) {
      this.lastError = `Cannot ${action} until the Native BPM intent is resolved.`;
      this.emitAll();
      return false;
    }
    if (this.recoveryTempoAdoptionBlocked && !this.initInFlight && !this.restartInFlight) {
      this.lastError = `Cannot ${action} until Native audio recovery succeeds.`;
      this.emitAll();
      return false;
    }
    if (this.tempoHostChangeDetected) {
      this.lastError = `Cannot ${action} until the new Native host is verified by Retry audio.`;
      this.emitAll();
      return false;
    }
    if (this.nativeTrackTempoConfirmationInFlight || this.nativeReceiptRecoveryInFlight || this.initInFlight || this.restartInFlight) {
      this.lastError = `Cannot ${action} while Native receipt recovery or tempo confirmation is in progress.`;
      this.emitAll();
      return false;
    }
    const receipt = this.bridge.getPendingNativeTransportBatch();
    if (!receipt && !this.hasUnresolvedHostBatch()) return true;
    if (!receipt) {
      this.lastError = `Cannot ${action} while another Native ALL batch is pending on the host.`;
      this.emitAll();
      return false;
    }
    this.lastError = `Cannot ${action} while Native ALL batch ${receipt.batchId ?? receipt.intentId} has an unresolved outcome. Reconcile or cancel that exact batch first.`;
    this.emitAll();
    return false;
  }

  private async scheduleNativeAllTransport(action: 'play' | 'stop'): Promise<void> {
    this.nativeAllRejectedNotice = '';
    if (this.nativeTransportBatchPending) {
      this.lastError = `Native ALL ${action.toUpperCase()} is waiting for the previous exact batch receipt; no second action was sent.`;
      this.emitAll();
      return;
    }
    this.nativeTransportBatchPending = true;
    let settleBatch!: () => void;
    this.nativeTransportBatchSettled = new Promise<void>(resolve => { settleBatch = resolve; });
    this.nativeTransportBatchRecoveryRetryAfter = 0;
    this.lastError = `Native ALL ${action.toUpperCase()} is waiting for one shared audio-frame callback acknowledgement.`;
    this.emitAll();
    try {
      const status = await this.bridge.scheduleNativeTransportBatch(action);
      this.applyStatus(status, false);
      if (status.nativeTransportBatchNoTargets) return;
      const acknowledgement = status.nativeTransportBatchAcknowledgement;
      if (!acknowledgement || acknowledgement.action !== action || acknowledgement.trackMask === 0 ||
          acknowledgement.revisions.length !== 5 || acknowledgement.appliedAbsoluteFrame <= 0) {
        throw new Error(`Native ALL ${action.toUpperCase()} returned no exact host-bound batch acknowledgement.`);
      }
      this.lastError = await this.completeNativeBatchTempoHandoff();
    } catch (error) {
      if (error instanceof NativeTransportBatchOutcomeUnknownError) {
        this.lastError = `Native ALL ${action.toUpperCase()} outcome is unknown. Reconcile batch ${error.receipt.batchId ?? error.receipt.intentId} before any new transport action; no replay was sent.`;
      } else {
        this.lastError = `Native ALL ${action.toUpperCase()} failed: ${error instanceof Error ? error.message : String(error)}`;
        if (!this.bridge.getPendingNativeTransportBatch()) this.nativeAllRejectedNotice = this.lastError;
      }
    } finally {
      this.nativeTransportBatchPending = false;
      this.nativeTransportBatchSettled = null;
      settleBatch();
      this.emitAll();
    }
  }

  /** Complete only identities retained by the exact acknowledged batch. */
  private async completeNativeBatchTempoHandoff(): Promise<string> {
    const initial = this.bridge.getPendingNativeTransportBatch();
    if (!initial) return '';
    if (!initial.tempoHandoff) throw new Error('Native ALL tempo handoff has no exact committed take identity.');
    for (let index = 0; index < 5; index += 1) {
      let receipt = this.bridge.getPendingNativeTransportBatch();
      let item = receipt?.tempoHandoff?.[index];
      const token = receipt?.recordingTempoTokens[index];
      if (!item || !token || item.released) continue;
      const trackId = index + 1;
      const takeWasSuperseded = async (): Promise<boolean> => {
        const current = await this.bridge.getStatus();
        if (current.hostIncarnationId !== initial.hostIncarnationId) throw new Error('Native host changed during batch tempo recovery.');
        const track = current.nativeTracks?.find(value => value.trackId === trackId);
        if (!track || !Number.isSafeInteger(track.contentRevision)) throw new Error(`Track ${trackId} current content revision is unavailable.`);
        this.applyStatus(current, false);
        return track.contentRevision !== item!.contentRevision;
      };
      if (!item.confirmed && !item.superseded && !item.rejected) {
        const retained = this.bridge.getRetainedTrackTempoConfirmations().some(entry => entry.trackId === trackId);
        if (!retained && await takeWasSuperseded()) {
          this.bridge.updateNativeBatchTempoHandoff(trackId, 'superseded');
        } else {
          try {
            const confirmed = await this.bridge.confirmTrackTempoProvenance(trackId, item.contentRevision, token, item.stopRevision);
            this.applyStatus(confirmed, false);
            this.bridge.updateNativeBatchTempoHandoff(trackId, 'confirmed');
          } catch (error) {
            const rejected = this.bridge.getRetainedTrackTempoConfirmations().find(entry => entry.trackId === trackId)?.rejected;
            if (!rejected) throw error;
            this.bridge.updateNativeBatchTempoHandoff(trackId, await takeWasSuperseded() ? 'superseded' : 'rejected');
          }
        }
        receipt = this.bridge.getPendingNativeTransportBatch();
        item = receipt?.tempoHandoff?.[index];
        if (!item) throw new Error(`Track ${trackId} tempo handoff disappeared.`);
      }
      const releaseWasStarted = item.releaseStarted;
      if (!item.releaseStarted) this.bridge.updateNativeBatchTempoHandoff(trackId, 'releaseStarted');
      const retained = this.bridge.getRetainedTrackTempoConfirmations().some(entry => entry.trackId === trackId);
      if (retained) await this.bridge.releaseTrackTempoConfirmation(trackId);
      else if (!releaseWasStarted && !item.superseded) throw new Error(`Track ${trackId} exact tempo receipt disappeared before release.`);
      this.bridge.updateNativeBatchTempoHandoff(trackId, 'released');
    }
    const superseded = this.bridge.getPendingNativeTransportBatch()?.tempoHandoff?.flatMap((item, index) =>
      item?.superseded ? [index + 1] : []) ?? [];
    const rejected = this.bridge.getPendingNativeTransportBatch()?.tempoHandoff?.flatMap((item, index) =>
      item?.rejected ? [index + 1] : []) ?? [];
    this.bridge.finishNativeBatchTempoHandoff();
    const notices = [];
    if (superseded.length) notices.push(`Native ALL STOP was applied; Track ${superseded.join(', ')} was subsequently edited, so its newer PCM was preserved without assigning the earlier take tempo.`);
    if (rejected.length) notices.push(`Native ALL STOP was applied; tempo confirmation for Track ${rejected.join(', ')} was rejected, so its PCM retains unknown tempo provenance.`);
    return notices.join(' ');
  }

  /** One owner serializes batch recovery with startup and retry recovery. */
  private async recoverNativeBatchBeforeTempo(): Promise<string> {
    if (this.nativeTransportBatchPending) {
      const owner = this.nativeTransportBatchSettled;
      if (!owner) throw new Error('Native ALL batch recovery has no owner barrier.');
      await owner;
      return this.recoverNativeBatchBeforeTempo();
    }
    if (!this.bridge.getPendingNativeTransportBatch()) return '';
    this.nativeTransportBatchPending = true;
    let settleBatch!: () => void;
    this.nativeTransportBatchSettled = new Promise<void>(resolve => { settleBatch = resolve; });
    try {
      const status = await this.bridge.reconcilePendingNativeTransportBatch();
      this.applyStatus(status, false);
      return await this.completeNativeBatchTempoHandoff();
    } catch (error) {
      this.nativeTempoRecoveryError = `Native ALL receipt recovery is unresolved; no transport or confirmation was replayed. ${error instanceof Error ? error.message : String(error)}`;
      throw new Error(this.nativeTempoRecoveryError);
    } finally {
      this.nativeTransportBatchPending = false;
      this.nativeTransportBatchSettled = null;
      settleBatch();
    }
  }

  /** Share one recovery owner across automatic reconciliation, init and retry. */
  private async recoverNativeReceipts(): Promise<string> {
    if (this.nativeReceiptRecoveryInFlight) return this.nativeReceiptRecoveryInFlight;
    const recovery = (async () => {
      if (this.nativeTrackTempoConfirmationInFlight) await this.nativeTrackTempoConfirmationInFlight;
      await this.cleanupPublishedProjectTempoReceipt();
      const batchNotice = await this.recoverNativeBatchBeforeTempo();
      const tempoNotice = await this.reconcileRetainedTempoConfirmations();
      return [batchNotice, tempoNotice].filter(Boolean).join(' ');
    })();
    this.nativeReceiptRecoveryInFlight = recovery;
    try { return await recovery; }
    finally { if (this.nativeReceiptRecoveryInFlight === recovery) this.nativeReceiptRecoveryInFlight = null; }
  }

  public async reconcileNativeTransportBatch(): Promise<void> {
    if (this.nativeTransportBatchPending) return;
    this.lastError = 'Checking the exact Native ALL batch receipt; no transport command will be replayed.';
    this.emitAll();
    try {
      this.lastError = await this.recoverNativeReceipts();
    } catch (error) {
      this.lastError = `Native ALL batch recovery is not complete: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      this.emitAll();
    }
  }

  public setFxType(location: NativeFxPath, slotIndex: number, type: string, trackId = 0) {
    const state = this.nativeCatalogStates(location, trackId)[slotIndex];
    if (!state || typeof type !== 'string') return;
    const nextType = type === NATIVE_CATALOG_EMPTY_LABEL ? '' : type;
    if (state.type !== nextType) {
      state.parameters = {};
      const key = this.nativeCatalogSlotKey(location, NATIVE_FX_SLOT_IDS[slotIndex]!, trackId);
      this.nativeCatalogFxHydratedSlots.delete(key);
      this.nativeCatalogFxUnknownParameterSlots.delete(key);
    }
    state.type = nextType;
    this.nativeCatalogSlotEdited(location, slotIndex, trackId);
  }

  public setFxParam(location: NativeFxPath, slotIndex: number, value: number, trackId = 0) {
    const state = this.nativeCatalogStates(location, trackId)[slotIndex];
    if (!state || !Number.isFinite(value)) return;
    state.value = Math.max(0, Math.min(100, value));
    this.nativeCatalogFxUnknownParameterSlots.delete(this.nativeCatalogSlotKey(location, NATIVE_FX_SLOT_IDS[slotIndex]!, trackId));
    if (this.nativeCatalogFxHydratedSlots.has(this.nativeCatalogSlotKey(location, NATIVE_FX_SLOT_IDS[slotIndex]!, trackId))) {
      const macro = state.type === 'STEP SLICER'
        ? this.nativeStepSlicerBridgeParameters(location, slotIndex, trackId)
        : nativeCatalogMacroParameters(state.type, state.value);
      state.parameters = { ...state.parameters, ...macro };
    }
    this.nativeCatalogSlotEdited(location, slotIndex, trackId);
  }

  public setFxActive(location: NativeFxPath, slotIndex: number, active: boolean, trackId = 0) {
    const state = this.nativeCatalogStates(location, trackId)[slotIndex];
    if (!state) return;
    state.active = Boolean(active);
    this.nativeCatalogSlotEdited(location, slotIndex, trackId);
  }

  public setTrackFxType(trackId: number, slotIndex: number, type: string): boolean {
    if (!this.isValidTrackFxSlot(trackId, slotIndex) || typeof type !== 'string') return false;
    this.setFxType('track', slotIndex, type, trackId);
    const effectId = nativeCatalogEffectId(type);
    return !type || type === NATIVE_CATALOG_EMPTY_LABEL || (effectId !== null && effectId !== 'vinyl_flick' && effectId !== 'beat_shift' &&
      this.latestStatus?.nativeFx?.catalogEffectAvailability?.find((entry) => entry.effectId === effectId)?.perTrackInsert !== false);
  }

  public setTrackFxParameter(trackId: number, slotIndex: number, value: number): boolean {
    if (!this.isValidTrackFxSlot(trackId, slotIndex) || !Number.isFinite(value) || value < 0 || value > 100) return false;
    this.setFxParam('track', slotIndex, value, trackId);
    return true;
  }

  public setTrackFxNamedParameters(trackId: number, slotIndex: number, parameters: Record<string, number>): boolean {
    if (!this.isValidTrackFxSlot(trackId, slotIndex) || !this.isValidCatalogParameters(parameters)) return false;
    const state = this.nativeCatalogStates('track', trackId)[slotIndex]!;
    if (!this.areOfficialCatalogParametersSupported(state.type, 'track', trackId, parameters, slotIndex)) return false;
    this.setCatalogFxParameters('track', slotIndex, parameters, trackId);
    return true;
  }

  public setTrackFxActive(trackId: number, slotIndex: number, active: boolean): boolean {
    if (!this.isValidTrackFxSlot(trackId, slotIndex) || typeof active !== 'boolean') return false;
    this.setFxActive('track', slotIndex, active, trackId);
    return true;
  }

  public getTrackFxStatus(trackId?: number): NativeTrackFxStatus[] {
    if (trackId !== undefined && !this.isValidTrackFxSlot(trackId, 0)) return [];
    return (trackId === undefined ? [1, 2, 3, 4, 5] : [trackId]).map((id) => {
      const available = this.isPerTrackCatalogAvailable(id);
      return {
        trackId: id,
        available,
        routeMode: available ? 'per-track-pre-mix' : 'unavailable',
        perTrackFxChainAvailable: available,
        legacySharedPostmix: true,
        slots: this.nativeCatalogStates('track', id).map((state, slotIndex) => {
          const runtime = this.getCatalogFxSlotStatus('track', slotIndex, id);
          return {
            ...runtime, slotIndex, type: state.type || null, value: state.value,
            active: state.active, bypassed: runtime.appliedBypassed ?? !state.active,
            parameters: { ...state.parameters },
            state: runtime.error || (!available && state.type) ? 'error'
              : !state.type ? 'empty'
                : runtime.acknowledged ? 'ready' : 'loading',
          };
        }),
      };
    });
  }

  public getTrackFxApply(trackId?: number): TrackFxApplyStatus[] {
    if (trackId !== undefined && (!Number.isInteger(trackId) || trackId < 1 || trackId > 5)) return [];
    const requestedTracks = trackId === undefined ? [1, 2, 3, 4, 5] : [trackId];
    const advertised = this.nativeMemoryReadbackGeneration === null && this.latestStatus?.nativeFx?.trackFxApplyAvailable === true;
    return requestedTracks.map((id) => {
      const runtime = this.latestStatus?.nativeFx?.trackFxApply?.find((item) => item.trackId === id);
      const available = advertised && runtime !== undefined && this.isNativeTrackAvailable(id);
      const requestedRevision = runtime?.requestedRevision ?? 0;
      const appliedRevision = runtime?.appliedRevision ?? 0;
      const requested = available ? runtime!.requested : false;
      const applied = available ? runtime!.applied : false;
      const pending = available && appliedRevision < requestedRevision;
      return {
        trackId: id,
        available,
        requested,
        applied,
        requestedRevision,
        appliedRevision,
        semanticRevision: runtime?.semanticRevision ?? 0,
        inputAppliedRevision: appliedRevision,
        trackAppliedRevision: appliedRevision,
        pending,
        controlFaulted: available && runtime!.controlFaulted,
        peak: available ? runtime!.peak : 0,
        rms: available ? runtime!.rms : 0,
        error: !available ? 'Native host does not expose callback-acknowledged per-track shared Track FX routing.'
          : runtime!.controlFaulted ? 'Native callback rejected the requested shared Track FX route.' : '',
      };
    });
  }

  public async setTrackFxApply(trackId: number, enabled: boolean): Promise<TrackFxApplyStatus> {
    if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5) {
      throw new RangeError('Native Track FX apply requires a track ID between 1 and 5.');
    }
    if (typeof enabled !== 'boolean') throw new TypeError('Native Track FX apply must be a boolean.');
    const current = this.getTrackFxApply(trackId)[0];
    if (!current?.available) throw new Error(current?.error || 'Native per-track shared Track FX routing is unavailable.');
    try {
      const status = await this.bridge.setTrackFxApply(trackId, enabled);
      this.applyStatus(status);
      const applied = this.getTrackFxApply(trackId)[0]!;
      if (applied.applied !== enabled || applied.appliedRevision < applied.requestedRevision || applied.pending || applied.controlFaulted) {
        throw new NativeTrackFxApplyAcknowledgementError(
          `Native callback did not leave Track ${trackId} shared Track FX at the requested state.`, status,
        );
      }
      return applied;
    } catch (error) {
      if (error instanceof NativeBridgeRequestTimeoutError) {
        if (error.reconciledStatus) this.applyStatus(error.reconciledStatus);
      } else if (error instanceof NativeTrackFxApplyAcknowledgementError && error.reconciledStatus) {
        this.applyStatus(error.reconciledStatus);
      }
      throw error;
    }
  }

  public isPerTrackCatalogAvailable(trackId: number): boolean {
    return this.isValidTrackFxSlot(trackId, 0) && this.bridgeAvailable &&
      this.latestStatus?.nativeFx?.perTrackCatalogAvailable === true &&
      this.latestStatus.nativeFx.perTrackCatalogBanks?.some((bank) => bank.trackId === trackId) === true;
  }

  /** Stores the editable Native Step Slicer sequence for one target's A–D slot. */
  public setCatalogStepSlicerParameters(path: NativeFxPath, slotIndex: number, parameters: NativeStepSlicerParameters, trackId = 0) {
    assertNativeFxTarget(path, trackId);
    const bank = trackId ? this.nativePerTrackStepSlicerParameters[trackId - 1]! : this.nativeStepSlicerParameters[path];
    if (!bank[slotIndex]) return;
    bank[slotIndex] = sanitizeNativeStepSlicerParameters(parameters);
    const key = this.nativeCatalogSlotKey(path, NATIVE_FX_SLOT_IDS[slotIndex]!, trackId);
    if (this.nativeCatalogFxHydratedSlots.has(key)) {
      const state = this.nativeCatalogStates(path, trackId)[slotIndex]!;
      // The typed sequence editor owns these fields even when the slot was
      // hydrated from Native. Keep unrelated host-authored fields intact.
      state.parameters = { ...state.parameters, ...this.nativeStepSlicerBridgeParameters(path, slotIndex, trackId) };
    }
    this.nativeCatalogSlotEdited(path, slotIndex, trackId);
  }

  /** Stores per-slot named controls; caller supplies a complete current parameter set. */
  public setCatalogFxParameters(path: NativeFxPath, slotIndex: number, parameters: Record<string, number>, trackId = 0) {
    const state = this.nativeCatalogStates(path, trackId)[slotIndex];
    if (!state || !this.isValidCatalogParameters(parameters) || !this.areOfficialCatalogParametersSupported(state.type, path, trackId, parameters, slotIndex)) return;
    state.parameters = { ...canonicalNativeCatalogParameters(state.type, parameters) };
    this.nativeCatalogFxUnknownParameterSlots.delete(this.nativeCatalogSlotKey(path, NATIVE_FX_SLOT_IDS[slotIndex]!, trackId));
    this.nativeCatalogSlotEdited(path, slotIndex, trackId);
  }

  private areOfficialCatalogParametersSupported(type: string, path: NativeFxPath, trackId: number, parameters: Record<string, number>, slotIndex = 0): boolean {
    const entries = Object.entries(parameters).filter(([key]) => key.startsWith('official_'));
    if (!entries.length) return true;
    const schema = this.getCatalogFxParameterSchema(type, path, trackId, parameters, slotIndex);
    const official = resolveOfficialEffect(type, parameters);
    return entries.every(([key, value]) => {
      if (key === 'official_variant') return (value === 1 || value === 2) && !!schema?.parameters.some(item => item.id === key && item.provenance === 'routing');
      const parameter = findOfficialRuntimeParameter(official, key);
      const descriptor = schema?.parameters.find(item => item.id === key && item.provenance === 'official-interface');
      // A host may implement a strict subset of the documented domain, such as
      // track carriers without physical inputs. Never accept the wider manual
      // range merely because the parameter name is advertised.
      return !!parameter && !!descriptor && isOfficialRuntimeValueValid(parameter, value) &&
        value >= descriptor.minimum && value <= descriptor.maximum &&
        (!descriptor.discrete || descriptor.discreteValues?.includes(value) === true);
    });
  }

  public getCatalogFxOptions(path: NativeFxPath, trackId = 0) {
    assertNativeFxTarget(path, trackId);
    if (trackId && !this.isPerTrackCatalogAvailable(trackId)) return [];
    const options = nativeCatalogFxOptions(this.latestStatus, path);
    return trackId ? options.filter((type) => {
      const effectId = nativeCatalogEffectId(type);
      return effectId !== 'vinyl_flick' && effectId !== 'beat_shift' &&
        this.latestStatus?.nativeFx?.catalogEffectAvailability?.find((entry) => entry.effectId === effectId)?.perTrackInsert !== false;
    }) : options;
  }

  /** Returns validated host-authored bounds/choices; null means an old/invalid schema. */
  public getCatalogFxParameterSchema(type: string, path: NativeFxPath, trackId = 0, currentParameters: Record<string, number> = {}, slotIndex = 0): NativeFxParameterSchema | null {
    assertNativeFxTarget(path, trackId);
    const effectId = nativeCatalogEffectId(type);
    const nativeFx = this.latestStatus?.nativeFx;
    if (!effectId || nativeFx?.parameterSchemaVersion !== 1) return null;
    const entry = nativeFx.catalogEffectAvailability?.find((item) => item.effectId === effectId);
    if (!entry || entry[path] !== true || (trackId !== 0 && entry.perTrackInsert === false)) {
      return { version: 1, parameters: [], legacyAliases: [] };
    }
    const readList = (items: NativeFxParameterDescriptor[] | undefined): NativeFxParameterDescriptor[] | null => {
      if (!Array.isArray(items)) return null;
      // Some Native adapters expose descriptors through float32 storage. Turn
      // those exact float32 encodings back into their shortest practical
      // decimal values so range controls do not submit e.g. 2.50000000074506
      // for a user-selected 2.5 step. Preserve genuine JS/double precision.
      const normalizeDescriptorNumber = (value: number) => {
        const float32 = Math.fround(value);
        return float32 === value ? Number(value.toPrecision(7)) : value;
      };
      const output: NativeFxParameterDescriptor[] = [];
      const ids = new Set<string>();
      for (const item of items) {
        if (item?.id?.startsWith('official_') && !isOfficialFxSlotAllowed(type, path, slotIndex)) continue;
        if (!item || typeof item.id !== 'string' || item.id.length === 0 || ids.has(item.id) ||
            typeof item.label !== 'string' || !Number.isFinite(item.minimum) || !Number.isFinite(item.maximum) ||
            item.minimum > item.maximum || !Number.isFinite(item.defaultValue) ||
            item.defaultValue < item.minimum || item.defaultValue > item.maximum ||
            !Number.isFinite(item.smoothingMs) || item.smoothingMs < 0 || typeof item.discrete !== 'boolean') return null;
        const discreteValues = item.discreteValues;
        if (item.discrete && (!Array.isArray(discreteValues) || discreteValues.length === 0 ||
            discreteValues.some((value) => !Number.isFinite(value) || value < item.minimum || value > item.maximum) ||
            !discreteValues.includes(item.defaultValue))) return null;
        if (!item.discrete && discreteValues !== undefined) return null;
        ids.add(item.id);
        const minimum = normalizeDescriptorNumber(item.minimum);
        const maximum = normalizeDescriptorNumber(item.maximum);
        const defaultValue = normalizeDescriptorNumber(item.defaultValue);
        const smoothingMs = normalizeDescriptorNumber(item.smoothingMs);
        const normalizedDiscreteValues = item.discrete ? discreteValues!.map(normalizeDescriptorNumber) : undefined;
        if (minimum > maximum || defaultValue < minimum || defaultValue > maximum ||
            (item.discrete && (!normalizedDiscreteValues || !normalizedDiscreteValues.includes(defaultValue) ||
              normalizedDiscreteValues.some((value) => value < minimum || value > maximum)))) return null;
        output.push({
          id: item.id, label: item.label, minimum, maximum,
          defaultValue, smoothingMs, discrete: item.discrete,
          ...(item.discrete ? { discreteValues: normalizedDiscreteValues } : {}),
          ...(item.legacyAlias === true ? { legacyAlias: true } : {}),
          ...((item.semanticSupport === 'partial_live_stream' || item.semanticSupport === 'partial_source_modes') ? { semanticSupport: item.semanticSupport, limitation: typeof item.limitation === 'string' ? item.limitation : (item.semanticSupport === 'partial_source_modes' ? 'Source-aware loop playback only; recording/overdub modes are not supported.' : 'Partial live-history implementation; not source-aware transport.') } : {}),
        });
      }
      return output;
    };
    const parameters = readList(entry.parameters);
    const legacyAliases = readList(entry.legacyParameterAliases);
    if (!parameters || !legacyAliases) return null;
    const officialParameters = entry.officialParameters === undefined ? [] : readList(entry.officialParameters);
    if (!officialParameters) return null;
    const officialEffect = resolveOfficialEffect(type, currentParameters);
    for (const parameter of parameters) parameter.provenance = 'extension';
    const enrichedOfficial = officialParameters.flatMap((descriptor): NativeFxParameterDescriptor[] => {
      if (descriptor.id === 'official_variant' && ['TAPE ECHO', 'ROLL'].includes(type)) return [{ ...descriptor, label: 'Algorithm variant', provenance: 'routing', options: [{ value: 1, label: `${type} 1` }, { value: 2, label: `${type} 2` }] }];
      const parameter = findOfficialRuntimeParameter(officialEffect, descriptor.id);
      if (!parameter) return []; // never present private adapter state as a hardware control
      const domain = officialParameterDomain(parameter);
      const bounds = domain.options.map(option => option.runtime);
      if (domain.range) bounds.push(domain.range.min, domain.range.max);
      if (!bounds.length) return [];
      const minimum = Math.max(descriptor.minimum, Math.min(...bounds));
      const maximum = Math.min(descriptor.maximum, Math.max(...bounds));
      if (minimum > maximum) return [];
      const documentedDefault = parameter.default === null ? null : encodeOfficialValue(parameter, parameter.default);
      return [{ ...descriptor, minimum, maximum, ...(descriptor.discrete ? { discreteValues: descriptor.discreteValues?.filter(value => value >= minimum && value <= maximum && isOfficialRuntimeValueValid(parameter, value)) } : {}), step: domain.range?.step ?? 1,
        defaultValue: documentedDefault !== null && documentedDefault >= minimum && documentedDefault <= maximum ? documentedDefault : Math.min(maximum, Math.max(minimum, descriptor.defaultValue)), label: /^official_step_level_\d+$/.test(descriptor.id) ? `${parameter.name} ${descriptor.id.replace('official_step_level_', '')}` : parameter.name, provenance: 'official-interface', unit: domain.unit,
        sourcePage: officialEffect!.page, officialEffectName: officialEffect!.name,
        documentedDefault: parameter.default === null ? null : encodeOfficialValue(parameter, parameter.default),
        options: domain.options.map(option => ({ value: option.runtime, label: option.label })) }];
    });
    return { version: 1, parameters: [...enrichedOfficial, ...parameters], legacyAliases };
  }

  public getCatalogFxSlotStatus(path: NativeFxPath, slotIndex: number, trackId = 0): NativeCatalogFxSlotRuntime {
    const state = this.nativeCatalogStates(path, trackId)[slotIndex];
    const slot = NATIVE_FX_SLOT_IDS[slotIndex];
    if (!state || !slot) throw new RangeError('Invalid Native catalog slot index; expected 0–3.');
    if (this.nativeMemoryReadbackGeneration !== null) return {
      path, slot, trackId, requestedEffectId: null, acknowledgedEffectId: null,
      requestedParameters: {}, acknowledgedParameters: null, requestedBypassed: false,
      appliedBypassed: null, prepared: null, processingFaulted: false, controlFaulted: false,
      pendingApply: false, outcomeUnknown: true, requestedRevision: null, appliedRevision: null,
      acknowledged: false, pendingRestart: false,
      error: `Memory generation ${this.nativeMemoryReadbackGeneration} committed; waiting for fresh Native FX readback.`,
    };
    const reported = this.nativeCatalogSlotFromStatus(path, slot, trackId);
    const runtime = this.nativeCatalogFxRuntime.get(this.nativeCatalogSlotKey(path, slot, trackId));
    return runtime ? {
      ...runtime,
      editInFlight: !runtime.error && this.nativeCatalogFxDirtySlots.has(this.nativeCatalogSlotKey(path, slot, trackId)),
      bypassOnlyPending: runtime.pendingApply && !runtime.outcomeUnknown && !runtime.pendingRestart &&
        !runtime.processingFaulted && !runtime.controlFaulted && runtime.prepared === true &&
        !!runtime.acknowledgedEffectId && runtime.requestedEffectId === runtime.acknowledgedEffectId &&
        runtime.appliedBypassed !== null && runtime.requestedBypassed !== runtime.appliedBypassed &&
        this.nativeCatalogParametersMatch(runtime.requestedParameters, runtime.acknowledgedParameters ?? undefined),
      requestedParameters: { ...runtime.requestedParameters },
      acknowledgedParameters: runtime.acknowledgedParameters ? { ...runtime.acknowledgedParameters } : null,
    } : {
      path, slot, trackId,
      requestedEffectId: nativeCatalogEffectId(state.type),
      acknowledgedEffectId: this.nativeCatalogEffectIdFromStatus(path, slot, trackId),
      requestedParameters: this.nativeCatalogParameters(path, slotIndex, trackId),
      acknowledgedParameters: null,
      requestedBypassed: state.type ? !state.active : false,
      appliedBypassed: reported?.appliedBypassed ?? reported?.bypassed ?? null,
      prepared: reported?.prepared ?? null, processingFaulted: reported?.processingFaulted === true,
      controlFaulted: reported?.controlFaulted === true, pendingApply: false,
      requestedRevision: null, appliedRevision: reported?.appliedRevision ?? null,
      acknowledged: false, pendingRestart: false,
      error: trackId && !this.isPerTrackCatalogAvailable(trackId) ? 'Native per-track catalog FX is unavailable in this bridge status.' : '',
    };
  }

  public getCatalogMidiSlotStatus(path: NativeFxPath, slotIndex: number, trackId = 0): NativeCatalogMidiSlotStatus | null {
    assertNativeFxTarget(path, trackId);
    const slot = NATIVE_FX_SLOT_IDS[slotIndex];
    if (!slot) throw new RangeError('Invalid Native catalog slot index; expected 0–3.');
    const slots = trackId
      ? this.latestStatus?.nativeFx?.perTrackCatalogBanks?.find((bank) => bank.trackId === trackId)?.midiSlots
      : path === 'input' ? this.latestStatus?.nativeFx?.catalogMidi?.inputSlots : this.latestStatus?.nativeFx?.catalogMidi?.trackSlots;
    const reported = slots?.find((entry) => entry.slot === slot);
    return reported ? { ...reported } : null;
  }

  public getCatalogFxSlotStates(path: NativeFxPath, trackId = 0): NativeCatalogFxState[] {
    return this.nativeCatalogStates(path, trackId).map((state) => ({ ...state, parameters: { ...state.parameters } }));
  }

  private isValidTrackFxSlot(trackId: number, slotIndex: number): boolean {
    return Number.isInteger(trackId) && trackId >= 1 && trackId <= 5 &&
      Number.isInteger(slotIndex) && slotIndex >= 0 && slotIndex < 4;
  }

  private isValidCatalogParameters(parameters: Record<string, number>): boolean {
    return parameters !== null && typeof parameters === 'object' && !Array.isArray(parameters) &&
      Object.entries(parameters).every(([key, value]) => key.length > 0 && Number.isFinite(value));
  }

  private nativeCatalogStates(path: NativeFxPath, trackId: number): NativeCatalogFxState[] {
    assertNativeFxTarget(path, trackId);
    return trackId ? this.nativePerTrackFxStates[trackId - 1]! : this.nativeCatalogFxStates[path];
  }

  /** Canonical submission snapshot, including typed STEP SLICER state. Does not mutate or send. */
  public getCatalogFxParameterSnapshot(path: NativeFxPath, slotIndex: number, trackId = 0, overrides?: Record<string, number>): Record<string, number> | null {
    if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= NATIVE_FX_SLOT_IDS.length) return null;
    if (!this.nativeCatalogStates(path, trackId)[slotIndex]?.type) return null;
    const desired = this.nativeCatalogParameters(path, slotIndex, trackId, overrides);
    // The UI submits named edits as a complete authored snapshot. After an
    // explicit restart the local override map may be empty while the host
    // retains macro controls. Preserve that confirmed baseline when composing
    // an edit; explicit reset/removal remains the caller's separate intent.
    const reported = overrides === undefined ? undefined
      : this.nativeCatalogSlotFromStatus(path, NATIVE_FX_SLOT_IDS[slotIndex]!, trackId);
    const baseline = reported?.effectId === nativeCatalogEffectId(this.nativeCatalogStates(path, trackId)[slotIndex]!.type)
      ? reported?.parameters : undefined;
    const snapshot = { ...baseline, ...desired };
    // A caller editing a control feeds this snapshot back through schema
    // validation. Transport metadata belongs only to the wire payload.
    if (overrides !== undefined) {
      delete snapshot.official_bpm;
      delete snapshot.official_quarter_notes_per_measure;
    }
    return snapshot;
  }

  private nativeCatalogParameters(path: NativeFxPath, slotIndex: number, trackId: number, overrides?: Record<string, number>): Record<string, number> {
    const state = this.nativeCatalogStates(path, trackId)[slotIndex]!;
    const key = this.nativeCatalogSlotKey(path, NATIVE_FX_SLOT_IDS[slotIndex]!, trackId);
    const authored = canonicalNativeCatalogParameters(state.type, overrides ?? state.parameters);
    if (this.nativeCatalogFxUnknownParameterSlots?.has(key)) return overrides ? { ...authored } : {};
    if (this.nativeCatalogFxHydratedSlots?.has(key)) {
      return { ...canonicalNativeCatalogParameters(state.type, state.parameters), ...authored };
    }
    const parameters = state.type === 'STEP SLICER'
      ? { ...this.nativeStepSlicerBridgeParameters(path, slotIndex, trackId), ...authored }
      : state.type ? { ...nativeCatalogMacroParameters(state.type, state.value), ...authored } : {};
    if (Object.keys(parameters).some(key => key.startsWith('official_'))) {
      const effectId = nativeCatalogEffectId(state.type);
      const advertised = this.latestStatus?.nativeFx?.catalogEffectAvailability?.find(entry => entry.effectId === effectId)?.officialParameters;
      if (advertised?.length) {
        const tempo = Transport.getInstance().bpm;
        parameters.official_bpm = Number.isFinite(tempo) ? Math.max(40, Math.min(300, tempo)) : 120;
        parameters.official_quarter_notes_per_measure = Transport.getInstance().quarterNotesPerMeasure;
      }
    }
    return parameters;
  }

  private nativeCatalogSlotEdited(path: NativeFxPath, slotIndex: number, trackId: number) {
    if (trackId) this.nativePerTrackFxEdited.add(trackId);
    const slot = NATIVE_FX_SLOT_IDS[slotIndex]!;
    const key = this.nativeCatalogSlotKey(path, slot, trackId);
    this.nativeCatalogFxDirtySlots.add(key);
    this.nativeCatalogSlotEditRevisions.set(key, (this.nativeCatalogSlotEditRevisions.get(key) ?? 0) + 1);
    const runtime = this.nativeCatalogFxRuntime.get(key);
    if (runtime) {
      const state = this.nativeCatalogStates(path, trackId)[slotIndex]!;
      runtime.requestedEffectId = nativeCatalogEffectId(state.type);
      runtime.requestedParameters = this.nativeCatalogParameters(path, slotIndex, trackId);
      runtime.requestedBypassed = state.type ? !state.active : false;
      runtime.acknowledged = false;
      runtime.pendingApply = false;
      runtime.error = '';
    }
    this.scheduleNativeFxSync();
  }
  public playTestTone() { return; }
  public runLoopbackTest() { return Promise.reject(new Error('Loopback test is not implemented in native v1.')); }
  public setLatency(_latencyMs: number) { return; }

  public getReportedTrackPlaybackProgress(trackId: number): number | null {
    const status = this.getUiStatus();
    if (!status.ready && !status.nativeTransportPending) return null;
    const track = this.latestStatus?.nativeTracks?.find(entry => entry.trackId === trackId);
    const progress = track?.loopProgress;
    return typeof progress === 'number' && Number.isFinite(progress) && progress >= 0 && progress <= 1
      ? progress : null;
  }

  public getReportedTrackLoopDuration(trackId: number): number | null {
    const status = this.latestStatus;
    const frames = status?.nativeTracks?.find(entry => entry.trackId === trackId)?.loopLengthSamples;
    if (!status?.engineRunning || !Number.isFinite(status.sampleRate) || status.sampleRate <= 0
      || typeof frames !== 'number' || !Number.isSafeInteger(frames) || frames <= 0) return null;
    return frames / status.sampleRate;
  }

  public updateTrackTelemetry(trackId: number, state: TrackState, progress: number) {
    const stateIndex = TRACK_STATE_VALUES.indexOf(state);
    Atomics.store(this.trackStates, trackId - 1, Math.max(0, stateIndex));
    this.trackPositions[trackId - 1] = progress;
  }

  private async initializeNative(route?: NativeConfig) {
    try {
      await this.bridge.health();
      this.bridgeAvailable = true;

      const receiptRecoveryNotice = await this.recoverNativeReceipts();
      await this.refreshCatalog();
      // The receipt is historical; obtain current state after reconciliation.
      let status = await this.bridge.getStatus();
      this.bindTempoHostFromConnection(status);
      const scheduleRecovery = await this.reconcileRhythmScheduleForInit(status);
      status = scheduleRecovery.status;
      this.applyStatus(status);
      this.nativeRhythmScheduleRecoveryBlocked = false;
      if (scheduleRecovery.terminalNotice) this.lastError = scheduleRecovery.terminalNotice;
      this.hydrateNativeCatalogFromStatus(status);
      if (!status.engineRunning && !route && (status.standaloneAudio?.waitingForConfiguration ||
          (typeof location !== 'undefined' && new URLSearchParams(location.search).get('wiring') === '1'))) {
        // A new host needs an explicit interface pair, not the OS defaults.
        this.emitAll();
        return;
      }
      if (status.engineRunning && route) {
        this.applyStatus(await this.bridge.applyConfig(route));
      } else if (status.engineRunning) {
        // Connecting to an already-running host is observational: applying a
        // device config here can reopen WASAPI, interrupt transport and make
        // otherwise valid live FX writes return HTTP 409.
        await this.syncNativeFxCatalogSlots(false);
      } else {
        await this.applyAndStart(route);
      }
      await this.refreshStatus();
      if (receiptRecoveryNotice) this.lastError = receiptRecoveryNotice;
      this.startPolling();
      this.emitAll();
    } catch (error) {
      if (this.nativeTempoRecoveryError) {
        this.emitAll();
        throw error;
      }
      if (this.nativeProjectTempoCleanupError) { this.emitAll(); throw error; }
      const lastStatus = error instanceof NativeRhythmScheduleOutcomeUnknownError ||
        error instanceof NativeRhythmScheduleRecoveryBlockedError ? error.lastStatus : null;
      if (lastStatus) {
        // Keep the host's explicit unresolved request visible and keep Native
        // controls disabled; this is a known orphan status, not a lost bridge.
        this.applyStatus(lastStatus, false);
        this.nativeRhythmScheduleRecoveryBlocked = true;
        this.lastError = error instanceof Error ? error.message : String(error);
        this.emitAll();
      } else {
        this.handleBridgeFailure(error, !this.bridgeAvailable);
      }
      throw error;
    }
  }

  private async reconcileRetainedTempoConfirmations(): Promise<string> {
    const retained = this.bridge.getRetainedTrackTempoConfirmations();
    if (!retained.length) { this.nativeTempoRecoveryError = ''; return ''; }
    const rejectedTracks: number[] = [];
    this.nativeTempoRecoveryError = 'Native tempo receipt recovery is in progress; transport remains disabled.';
    this.emitAll();
    // Batch owns its receipts and must finish its own durable handoff first.
    const batchBridge = this.bridge as NativeBridgeClient & { getPendingNativeTransportBatch?: () => unknown };
    if (batchBridge.getPendingNativeTransportBatch?.()) {
      this.nativeTempoRecoveryError = 'Native ALL batch recovery owns a tempo receipt; reconcile that exact batch before retrying audio.';
      throw new Error(this.nativeTempoRecoveryError);
    }
    try {
      for (const entry of retained) {
        if (!entry.releasePending && !entry.rejected) {
          try {
            const current = await this.bridge.reconcileTrackTempoConfirmation(entry.trackId);
            // This is a fresh status read after the exact ACK, not an old batch snapshot.
            this.applyStatus(current, false);
          } catch (error) {
            const rejected = this.bridge.getRetainedTrackTempoConfirmations().find(item => item.trackId === entry.trackId)?.rejected;
            if (!rejected) throw error;
            rejectedTracks.push(entry.trackId);
          }
        } else if (entry.rejected) rejectedTracks.push(entry.trackId);
        await this.bridge.releaseTrackTempoConfirmation(entry.trackId);
      }
      this.nativeTempoRecoveryError = '';
      return rejectedTracks.length ? `Native tempo confirmation was rejected for Track ${rejectedTracks.join(', ')}; its PCM remains available with unknown tempo provenance.` : '';
    } catch (error) {
      this.nativeTempoRecoveryError = `Native tempo receipt recovery is unresolved. Retry audio to query it; no confirmation will be resent. ${error instanceof Error ? error.message : String(error)}`;
      throw new Error(this.nativeTempoRecoveryError);
    }
  }

  private async reconcileRhythmScheduleForInit(initialStatus: NativeStatus): Promise<{
    status: NativeStatus;
    terminalNotice?: string;
  }> {
    const ownerReceipt = this.bridge.getPendingRhythmSchedule();
    const pending = (initialStatus.nativeLoopFrameScheduling?.requests ?? []).filter((item) =>
      item && item.requestedRevision > 0 && item.appliedRevision !== item.requestedRevision &&
      item.cancelledRevision !== item.requestedRevision && item.faultRevision !== item.requestedRevision);
    if (ownerReceipt) {
      // Resolve this tab's own receipt even if the host has already reached a
      // terminal ACK; otherwise the client would reject every later schedule.
      let reconciled: NativeStatus;
      let terminalNotice: string | undefined;
      try {
        reconciled = await this.bridge.reconcilePendingRhythmSchedule();
      } catch (error) {
        if (!(error instanceof NativeRhythmScheduleTerminalError)) throw error;
        reconciled = error.lastStatus;
        terminalNotice = error.message;
      }
      if (!terminalNotice) {
        const ownerItem = reconciled.nativeLoopFrameScheduling?.requests?.[ownerReceipt.trackId - 1];
        if (ownerItem?.requestedIntentId === ownerReceipt.intentId && ownerItem.cancelledRevision === ownerItem.requestedRevision) {
          terminalNotice = `Native scheduled ${ownerReceipt.action.toUpperCase()} on Track ${ownerReceipt.trackId} was cancelled; the host confirmed the terminal status.`;
        } else if (ownerItem?.requestedIntentId === ownerReceipt.intentId && ownerItem.faultRevision === ownerItem.requestedRevision) {
          terminalNotice = `Native scheduled ${ownerReceipt.action.toUpperCase()} on Track ${ownerReceipt.trackId} faulted (${ownerItem.fault}); the host confirmed the terminal status.`;
        }
      }
      const stillPending = (reconciled.nativeLoopFrameScheduling?.requests ?? []).filter((item) =>
        item && item.requestedRevision > 0 && item.appliedRevision !== item.requestedRevision &&
        item.cancelledRevision !== item.requestedRevision && item.faultRevision !== item.requestedRevision);
      if (stillPending.length > 0) {
        if (stillPending.length !== 1) throw new NativeRhythmScheduleRecoveryBlockedError(reconciled,
          'Native host reports multiple unresolved Rhythm schedules; inspect host track state before transport is enabled.');
        // The owner receipt was cleared, so this is now an orphaned request.
        // The client will only observe it and block; it will not cancel it.
        const status = await this.bridge.reconcilePendingRhythmSchedule();
        return terminalNotice ? { status, terminalNotice } : { status };
      }
      return terminalNotice ? { status: reconciled, terminalNotice } : { status: reconciled };
    }
    if (pending.length === 0) return { status: initialStatus };
    if (pending.length !== 1) throw new NativeRhythmScheduleRecoveryBlockedError(initialStatus,
      'Native host reports multiple unresolved Rhythm schedules; inspect host track state before transport is enabled.');
    // With no owner receipt, the client reports and blocks on an orphan. It
    // must never cancel an action based solely on another tab's status.
    return { status: await this.bridge.reconcilePendingRhythmSchedule() };
  }

  private async refreshCatalog() {
    this.deviceCatalog = await this.bridge.getDevices();
  }

  private hydrateNativeCatalogFromStatus(status: NativeStatus) {
    const targets: Array<{ path: NativeFxPath; trackId: number }> = [
      { path: 'input', trackId: 0 }, { path: 'track', trackId: 0 },
      ...[1, 2, 3, 4, 5].map((trackId) => ({ path: 'track' as const, trackId })),
    ];
    for (const { path, trackId } of targets) {
      for (let slotIndex = 0; slotIndex < NATIVE_FX_SLOT_IDS.length; slotIndex += 1) {
        const slot = NATIVE_FX_SLOT_IDS[slotIndex]!;
        const key = this.nativeCatalogSlotKey(path, slot, trackId);
        if (this.nativeCatalogFxDirtySlots.has(key)) continue;
        const reported = trackId
          ? status.nativeFx?.perTrackCatalogBanks?.find((bank) => bank.trackId === trackId)?.slots.find((item) => item.slot === slot)
          : path === 'input' ? status.nativeFx?.inputCatalogSlots?.find((item) => item.slot === slot)
            : status.nativeFx?.catalogSlots?.find((item) => item.slot === slot);
        if (!reported) continue;
        const effectId = reported.effectId || '';
        const type = effectId ? (NATIVE_CATALOG_FX_LABELS[effectId] ?? '') : '';
        const previous = this.nativeCatalogFxRuntime.get(key);
        const runtime: NativeCatalogFxSlotRuntime = previous ? { ...previous } : {
          path, slot, trackId, requestedBypassed: reported.bypassed, appliedBypassed: null,
          prepared: null, processingFaulted: false, controlFaulted: false, pendingApply: false,
          requestedRevision: null, appliedRevision: null, requestedEffectId: effectId || null,
          acknowledgedEffectId: effectId || null, requestedParameters: {}, acknowledgedParameters: null,
          acknowledged: false, pendingRestart: false, error: '',
        };
        if (effectId && !type) {
          runtime.requestedEffectId = effectId;
          runtime.acknowledgedEffectId = effectId;
          runtime.acknowledged = false;
          runtime.pendingApply = false;
          runtime.error = `Native host effect “${effectId}” is not mapped by this frontend; its slot was preserved without a write.`;
          this.nativeCatalogFxRuntime.set(key, runtime);
          continue;
        }

        const state = this.nativeCatalogStates(path, trackId)[slotIndex]!;
        const parameters = reported.parameters && typeof reported.parameters === 'object'
          ? { ...reported.parameters } : {};
        state.type = type;
        state.active = Boolean(type) && !reported.bypassed;
        state.parameters = parameters;
        state.value = this.nativeCatalogMacroValue(type, parameters, state.value);
        if (reported.parameters && typeof reported.parameters === 'object') {
          this.nativeCatalogFxHydratedSlots.add(key);
          this.nativeCatalogFxUnknownParameterSlots.delete(key);
        } else {
          this.nativeCatalogFxHydratedSlots.delete(key);
          if (effectId) this.nativeCatalogFxUnknownParameterSlots.add(key);
          else this.nativeCatalogFxUnknownParameterSlots.delete(key);
        }
        runtime.requestedEffectId = effectId || null;
        runtime.requestedParameters = { ...parameters };
        runtime.requestedBypassed = Boolean(type) && reported.bypassed;
        runtime.requestedRevision = reported.requestedRevision ?? null;
        runtime.baselineRequestedRevision = reported.requestedRevision ?? null;
        runtime.acknowledged = false;
        runtime.pendingApply = false;
        runtime.pendingRestart = false;
        runtime.outcomeUnknown = false;
        runtime.error = '';
        this.reconcileNativeCatalogRuntime(runtime);
        this.nativeCatalogFxRuntime.set(key, runtime);
      }
    }
  }

  private nativeCatalogMacroValue(type: string, parameters: Record<string, number>, fallback: number) {
    const cutoff = nativeFilterAmount(nativeCatalogEffectId(type), parameters);
    if (cutoff !== undefined) return cutoff;
    const macroParameter = nativeCatalogEffectId(type) === 'phaser' || nativeCatalogEffectId(type) === 'flanger'
      ? parameters.depth
      : nativeCatalogEffectId(type) === 'dist' ? parameters.mix_percent
        : parameters.mix ?? parameters.wet_mix;
    return Number.isFinite(macroParameter) ? Math.max(0, Math.min(100, macroParameter! <= 1 ? macroParameter! * 100 : macroParameter!)) : fallback;
  }

  private buildSelectionFromCatalog(catalog: NativeDeviceCatalog): NativeDeviceSelection {
    const selectedBackend = catalog.backends.includes(this.selectedBackend) ? this.selectedBackend : (catalog.backends[0] ?? 'WASAPI');
    const inputs = catalog.inputsByBackend[selectedBackend] ?? [];
    const outputs = catalog.outputsByBackend[selectedBackend] ?? [];

    if (!this.selectedInputDeviceId || !inputs.some((device) => device.id === this.selectedInputDeviceId)) {
      this.selectedInputDeviceId = catalog.defaultInputIdByBackend[selectedBackend] || inputs[0]?.id || null;
    }
    if (!this.selectedOutputDeviceId || !outputs.some((device) => device.id === this.selectedOutputDeviceId)) {
      this.selectedOutputDeviceId = catalog.defaultOutputIdByBackend[selectedBackend] || outputs[0]?.id || null;
    }

    const sampleRates = this.deriveSampleRates(inputs, outputs);
    if (!sampleRates.includes(this.selectedSampleRate)) {
      this.selectedSampleRate = sampleRates[0] ?? 48000;
    }

    if (!(catalog.bufferOptions ?? []).includes(this.selectedBufferFrames)) {
      this.selectedBufferFrames = catalog.bufferOptions[0] ?? 128;
    }

    this.selectedBackend = selectedBackend;

    return {
      backends: catalog.backends,
      selectedBackend,
      inputs,
      outputs,
      sampleRates,
      bufferOptions: catalog.bufferOptions,
    };
  }

  private deriveSampleRates(inputs: NativeDeviceInfo[], outputs: NativeDeviceInfo[]) {
    const inputRates = new Set((inputs.find((device) => device.id === this.selectedInputDeviceId) ?? inputs[0])?.sampleRates ?? []);
    const outputRates = new Set((outputs.find((device) => device.id === this.selectedOutputDeviceId) ?? outputs[0])?.sampleRates ?? []);
    const overlap = [...inputRates].filter((rate) => outputRates.has(rate)).sort((a, b) => a - b);
    return overlap.length > 0 ? overlap : [44100, 48000];
  }

  private savedRoute?: NativeConfig;

  private currentConfig(): NativeConfig {
    const source = this.latestStatus?.inputDeviceId ? this.latestStatus : this.savedRoute;
    const sameDevices = source && source.backend === this.selectedBackend &&
      source.inputDeviceId === this.selectedInputDeviceId && source.outputDeviceId === this.selectedOutputDeviceId;
    const route = {
      ...(sameDevices && source.inputChannelCount && source.outputChannelCount ? {
        inputDeviceName: source.inputDeviceName, outputDeviceName: source.outputDeviceName,
        outputBackend: source.outputBackend, inputChannel: source.inputChannel, inputChannelCount: source.inputChannelCount,
        outputChannel: source.outputChannel, outputChannelCount: source.outputChannelCount,
      } : {}),
      backend: this.selectedBackend,
      inputDeviceId: this.selectedInputDeviceId || '',
      outputDeviceId: this.selectedOutputDeviceId || '',
      sampleRate: this.selectedSampleRate,
      bufferFrames: this.selectedBufferFrames,
      nativeLooperStorageBudgetBytes: this.nativeLooperStorageBudgetBytes,
    };
    return { ...route, monitoringEnabled: this.inputThruForRoute(this.latestStatus, route),
      ...(this.latestStatus?.audioRoutes ? { audioRoutes: this.latestStatus.audioRoutes } : {}) };
  }

  private async applyAndStart(route?: NativeConfig, liveDeviceEdit = false) {
    if (!this.deviceCatalog) {
      await this.refreshCatalog();
    }

    try {
      const applied = await this.bridge.applyConfig(route ?? this.currentConfig());
      this.applyStatus(applied);
      // The Native host currently permits effect type replacement only while
      // stopped. Rebuild shared and per-loop A–D banks before audio starts.
      await this.syncNativeFxCatalogSlots(true);
      const started = await this.bridge.startEngine();
      this.applyStatus(started);
      // Stream startup may have filled previously empty shared FX slots.
      this.hydrateNativeCatalogFromStatus(started);
      this.savePreferences();
    } catch (error) {
      if (liveDeviceEdit) {
        this.reportCommandFailure(error);
        if (this.pollHandle !== null) void this.pollStatus(this.pollHandle);
      } else this.handleBridgeFailure(error, false);
      throw error;
    }
  }

  // A delayed STOP or finish reply must not repaint a cleared or re-recorded track.
  private readonly trackTransitions = new Map<number, symbol>();

  private async dispatchTrackTransition(trackId: number, request: () => Promise<NativeStatus>): Promise<NativeStatus | null> {
    if (!this.getRc505Settings()) return this.dispatchStatusRequest(request);
    const intent = Symbol();
    this.trackTransitions.set(trackId, intent);
    try {
      const status = await request();
      if (this.trackTransitions.get(trackId) !== intent) return null;
      this.applyStatus(status);
      return status;
    } catch (error) {
      if (this.trackTransitions.get(trackId) !== intent) return null;
      this.reportCommandFailure(error);
      throw error;
    } finally {
      if (this.trackTransitions.get(trackId) === intent) this.trackTransitions.delete(trackId);
    }
  }

  private async dispatchStatusRequest<T extends NativeStatus>(request: () => Promise<T>): Promise<T> {
    try {
      const status = await request();
      this.applyStatus(status);
      return status;
    } catch (error) {
      this.reportCommandFailure(error);
      throw error;
    }
  }

  // A command can fail while the stream and all other tracks are healthy.
  // Only the independent status poll/handshake may declare the host lost.
  private reportCommandFailure(error: unknown) {
    const observed = error instanceof NativeBridgeRequestTimeoutError ? error.reconciledStatus
      : error instanceof NativeRhythmScheduleTerminalError || error instanceof NativeRhythmScheduleOutcomeUnknownError ||
        error instanceof NativeRhythmScheduleRecoveryBlockedError ? error.lastStatus : null;
    if (observed) this.applyStatus(observed, false);
    this.lastError = error instanceof Error ? error.message : String(error);
    this.emitAll();
  }

  private async dispatchHistoryStatusRequest(request: () => Promise<NativeStatus>) {
    await this.dispatchStatusRequest(request);
  }

  /** Coalesce rapid UI edits and keep desired states separate from Native ACKs. */
  private scheduleNativeFxSync() {
    this.nativeFxSyncRevision += 1;
    if (!this.bridgeAvailable || this.nativeFxSyncRunning || this.nativeFxSyncScheduled) return;
    this.nativeFxSyncScheduled = true;
    queueMicrotask(() => {
      this.nativeFxSyncScheduled = false;
      if (this.bridgeAvailable && !this.nativeFxSyncRunning) void this.runNativeFxSync();
    });
  }

  private async runNativeFxSync() {
    this.nativeFxSyncRunning = true;
    let attemptedRevision = this.nativeFxSyncRevision;
    try {
      do {
        attemptedRevision = this.nativeFxSyncRevision;
        await this.syncNativeFxCatalogSlots(false);
      } while (this.bridgeAvailable && attemptedRevision !== this.nativeFxSyncRevision);
    } finally {
      this.nativeFxSyncRunning = false;
      if (this.bridgeAvailable && attemptedRevision !== this.nativeFxSyncRevision) this.scheduleNativeFxSync();
    }
  }

  private async syncNativeFxCatalogSlots(allowTypeChange: boolean) {
    const targets: Array<{ path: NativeFxPath; trackId: number }> = [{ path: 'input', trackId: 0 }, { path: 'track', trackId: 0 }];
    for (let trackId = 1; trackId <= 5; trackId += 1) {
      if (this.isPerTrackCatalogAvailable(trackId) || this.nativePerTrackFxEdited.has(trackId)) targets.push({ path: 'track', trackId });
    }
    for (const { path, trackId } of targets) {
      for (let slotIndex = 0; slotIndex < NATIVE_FX_SLOT_IDS.length; slotIndex += 1) {
        const state = this.nativeCatalogStates(path, trackId)[slotIndex]!;
        const slot = NATIVE_FX_SLOT_IDS[slotIndex]!;
        let config = nativeCatalogSlotConfig(path, slotIndex, state);
        if (config) config = {
          ...config, ...(trackId ? { trackId } : {}),
          parameters: this.nativeCatalogParameters(path, slotIndex, trackId),
          ...(this.latestStatus?.nativeFx?.catalogParameterReplacement === true && !this.nativeCatalogFxUnknownParameterSlots.has(this.nativeCatalogSlotKey(path, slot, trackId)) ? { replaceParameters: true } : {}),
        };
        const requestedId = config?.effectId || null;
        const currentId = this.nativeCatalogEffectIdFromStatus(path, slot, trackId);
        const key = this.nativeCatalogSlotKey(path, slot, trackId);
        const options = this.getCatalogFxOptions(path, trackId);
        const editRevision = this.nativeCatalogSlotEditRevisions.get(key) ?? 0;
        const isDirty = this.nativeCatalogFxDirtySlots.has(key);
        const previousRuntime = this.nativeCatalogFxRuntime.get(key);
        const reportedBeforeWrite = this.nativeCatalogSlotFromStatus(path, slot, trackId);
        let statusToApplyAfterSave: NativeStatus | null = null;
        if (!isDirty && (!allowTypeChange || !this.nativeCatalogFxHydratedSlots.has(key))) {
          // A connection must never turn frontend constructor defaults into
          // writes. Only explicit edits, or a previously hydrated bank being
          // restored after an intentional stopped reconfiguration, are eligible.
          continue;
        }
        if (isDirty && previousRuntime?.outcomeUnknown) {
          const runtime = { ...previousRuntime };
          this.reconcileNativeCatalogRuntime(runtime);
          if (runtime.acknowledged && (this.nativeCatalogSlotEditRevisions.get(key) ?? 0) === editRevision) {
            this.nativeCatalogFxDirtySlots.delete(key);
            this.nativeCatalogFxSubmittedEditRevisions.delete(key);
            this.nativeCatalogFxHydratedSlots.add(key);
            this.nativeCatalogFxUnknownParameterSlots.delete(key);
          }
          this.nativeCatalogFxRuntime.set(key, runtime);
          this.emitAll();
          // A timed-out POST is never replayed automatically. Keep the desired
          // state pending until status uniquely identifies its callback ACK.
          continue;
        }
        if (!allowTypeChange && isDirty && config && this.engineRunning) {
          // A stale poll may predate the accepted edit. Only applyStatus
          // observing the awaited render revision can release this barrier.
          if (this.deferredNativeFxEdits?.has(key) ||
              (previousRuntime?.pendingApply && this.nativeCatalogFxSubmittedEditRevisions.get(key) === editRevision)) continue;
          // A POST can return before its callback. Avoid resending that edit
          // while another knob moves. Shared type swaps validate all four
          // slots, so even an adjacent pending slot would cause HTTP 409.
          const barriers = !trackId && requestedId !== currentId ? NATIVE_FX_SLOT_IDS : [slot];
          const blocking = barriers.map(id => this.nativeCatalogSlotFromStatus(path, id, trackId))
            .find(item => item && !item.controlFaulted && !item.processingFaulted &&
              item.requestedRevision != null && item.appliedRevision != null &&
              item.requestedRevision > item.appliedRevision);
          if (blocking) {
            if (this.nativeCatalogFxSubmittedEditRevisions.get(key) !== editRevision) {
              this.deferredNativeFxEdits.set(key, { path, slot: blocking.slot, trackId, revision: blocking.requestedRevision! });
            }
            continue;
          }
        }
        this.deferredNativeFxEdits?.delete(key);
        if (config && reportedBeforeWrite && this.nativeCatalogReadbackMatchesConfig(config, reportedBeforeWrite)) {
          const runtime: NativeCatalogFxSlotRuntime = previousRuntime ? { ...previousRuntime } : {
            path, slot, trackId, requestedEffectId: requestedId, acknowledgedEffectId: currentId,
            requestedParameters: {}, acknowledgedParameters: null, requestedBypassed: config.bypassed,
            appliedBypassed: null, prepared: null, processingFaulted: false, controlFaulted: false,
            pendingApply: false, requestedRevision: null, appliedRevision: null,
            acknowledged: false, pendingRestart: false, error: '',
          };
          runtime.requestedEffectId = requestedId;
          runtime.requestedParameters = { ...(config.parameters ?? {}) };
          runtime.requestedBypassed = config.bypassed;
          runtime.requestedRevision = reportedBeforeWrite.requestedRevision ?? null;
          runtime.baselineRequestedRevision = reportedBeforeWrite.requestedRevision ?? null;
          runtime.outcomeUnknown = false;
          runtime.error = '';
          this.reconcileNativeCatalogRuntime(runtime);
          if (runtime.acknowledged && (this.nativeCatalogSlotEditRevisions.get(key) ?? 0) === editRevision) {
            this.nativeCatalogFxDirtySlots.delete(key);
            this.nativeCatalogFxSubmittedEditRevisions.delete(key);
            this.nativeCatalogFxHydratedSlots.add(key);
          }
          this.nativeCatalogFxRuntime.set(key, runtime);
          this.emitAll();
          continue;
        }
        if (trackId && !allowTypeChange && config && previousRuntime &&
            (previousRuntime.acknowledged || previousRuntime.pendingApply) &&
            previousRuntime.requestedEffectId === requestedId && previousRuntime.requestedBypassed === config.bypassed &&
            JSON.stringify(previousRuntime.requestedParameters) === JSON.stringify(config.parameters ?? {})) {
          // Poll the original application revision instead of queueing unchanged
          // controls for all other tracks on every slider edit.
          this.reconcileNativeCatalogRuntime(previousRuntime);
          if (previousRuntime.acknowledged || previousRuntime.pendingApply) continue;
        }
        // A UI edit may arrive while this request awaits its response. Keep the
        // in-flight request snapshot separate so an old ACK cannot accept it.
        const runtime: NativeCatalogFxSlotRuntime = previousRuntime ? { ...previousRuntime } : {
          path, slot, trackId, requestedEffectId: requestedId, acknowledgedEffectId: currentId,
          requestedParameters: config?.parameters ?? {}, acknowledgedParameters: null,
          requestedBypassed: config?.bypassed ?? false, appliedBypassed: null,
          prepared: null, processingFaulted: false, controlFaulted: false, pendingApply: false,
          requestedRevision: null, appliedRevision: null,
          acknowledged: false, pendingRestart: false, error: '',
        };
        runtime.requestedEffectId = requestedId;
        runtime.requestedParameters = { ...(config?.parameters ?? {}) };
        runtime.requestedBypassed = config?.bypassed ?? false;
        runtime.error = '';
        runtime.pendingRestart = false;
        runtime.pendingApply = false;
        runtime.outcomeUnknown = false;
        runtime.baselineRequestedRevision = reportedBeforeWrite?.requestedRevision ?? null;

        const sourceTransportEffect = (id: string | null) => id === 'beat_shift' || id === 'vinyl_flick';
        const fxCapabilities = this.latestStatus?.nativeFx;
        const liveSharedTypeChange = !trackId && (
          (fxCapabilities?.liveSharedCatalogReplacement === true && !!requestedId &&
            !sourceTransportEffect(currentId) && !sourceTransportEffect(requestedId)) ||
          (fxCapabilities?.liveSharedFilterReplacement === true &&
            (requestedId === 'filter.lpf' || requestedId === 'lo_fi') &&
            (!currentId || currentId === 'filter.lpf' || currentId === 'lo_fi'))
        );
        if (trackId && !this.isPerTrackCatalogAvailable(trackId)) {
          runtime.acknowledged = false;
          runtime.error = 'Native per-track catalog FX is unavailable in this bridge status.';
        } else if (!config || (requestedId && !options.includes(state.type))) {
          const error = config
            ? `Native ${path} catalog does not support ${state.type}.`
            : `Native catalog selection “${state.type}” has no implemented effect ID.`;
          await this.rejectUnsupportedCatalogSelection(path, slot, currentId, allowTypeChange, runtime, error, trackId);
        } else if (this.latestStatus?.nativeFx?.catalogParameterReplacement !== true &&
            [config.parameters, requestedId === currentId ? previousRuntime?.acknowledgedParameters : undefined].some(parameters =>
              Object.keys(parameters ?? {}).some(key => key.startsWith('official_')))) {
          // Old patch-only hosts cannot truthfully acknowledge removed official
          // fields or leaving official mode. Keep their legacy-only path intact.
          runtime.acknowledged = false;
          runtime.error = 'Native host lacks safe official parameter replacement; update the Native host before applying these controls.';
        } else if (this.engineRunning && !allowTypeChange && requestedId !== currentId && !liveSharedTypeChange) {
          runtime.acknowledgedEffectId = currentId;
          runtime.acknowledged = false;
          runtime.pendingRestart = true;
          runtime.error = 'Effect type changes are saved and apply after restarting Native audio; the running engine rejects live slot replacement.';
        } else if (requestedId === currentId && !requestedId) {
          // An empty selection is acknowledged only by a matching host snapshot;
          // do not issue an empty-slot write during live reconnect.
          runtime.requestedRevision = reportedBeforeWrite?.requestedRevision ?? null;
          runtime.error = 'Native host did not provide a complete readback for the empty FX slot.';
        } else {
          try {
            this.nativeCatalogFxSubmittedEditRevisions.set(key, editRevision);
            const status = await this.bridge.setCatalogSlot(config);
            this.applyStatus(status);
            const reported = this.nativeCatalogSlotFromStatus(path, slot, trackId);
            if (this.nativeCatalogFxUnknownParameterSlots.has(key) && reported?.parameters &&
                reported.effectId === requestedId && reported.bypassed === config.bypassed &&
                Object.keys(config.parameters ?? {}).length === 0 && !config.replaceParameters) {
              // Legacy host had no parameter snapshot before this bypass-only
              // patch. Adopt the returned authored set rather than inventing
              // macro defaults or claiming an empty replacement.
              runtime.requestedParameters = { ...reported.parameters };
              this.nativeCatalogStates(path, trackId)[slotIndex]!.parameters = { ...reported.parameters };
            }
            runtime.requestedRevision = reported?.requestedRevision ?? null;
            this.reconcileNativeCatalogRuntime(runtime);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            runtime.acknowledgedEffectId = currentId;
            runtime.acknowledged = false;
            runtime.pendingRestart = /stop native audio|live parameter edits require/i.test(message);
            if (error instanceof NativeBridgeRequestTimeoutError) {
              // Never resend a possibly accepted Native write. Keep its
              // outcome explicitly indeterminate until a later status read
              // reports a revision beyond the pre-request baseline.
              runtime.outcomeUnknown = true;
              runtime.pendingApply = true;
              runtime.error = `Native catalog FX write timed out; outcome unknown. Checking host revision. ${message}`;
              if (error.reconciledStatus) {
                const reported = trackId
                  ? error.reconciledStatus.nativeFx?.perTrackCatalogBanks?.find((bank) => bank.trackId === trackId)?.slots.find((item) => item.slot === slot)
                  : path === 'input' ? error.reconciledStatus.nativeFx?.inputCatalogSlots?.find((item) => item.slot === slot)
                    : error.reconciledStatus.nativeFx?.catalogSlots?.find((item) => item.slot === slot);
                runtime.requestedRevision = reported?.requestedRevision ?? null;
                statusToApplyAfterSave = error.reconciledStatus;
              } else if (this.pollHandle !== null) {
                void this.pollStatus(this.pollHandle);
              }
            } else {
              runtime.error = message;
            }
            this.lastError = message;
          }
        }
        if ((this.nativeCatalogSlotEditRevisions.get(key) ?? 0) !== editRevision) {
          const desired = this.nativeCatalogStates(path, trackId)[slotIndex]!;
          runtime.requestedEffectId = nativeCatalogEffectId(desired.type);
          runtime.requestedParameters = this.nativeCatalogParameters(path, slotIndex, trackId);
          runtime.requestedBypassed = desired.type ? !desired.active : false;
          runtime.acknowledged = false;
          runtime.pendingApply = false;
          runtime.pendingRestart = false;
          runtime.error = '';
        }
        if (runtime.acknowledged && (this.nativeCatalogSlotEditRevisions.get(key) ?? 0) === editRevision) {
          this.nativeCatalogFxDirtySlots.delete(key);
          this.nativeCatalogFxSubmittedEditRevisions.delete(key);
          this.nativeCatalogFxHydratedSlots.add(key);
          this.nativeCatalogFxUnknownParameterSlots.delete(key);
        }
        this.nativeCatalogFxRuntime.set(key, runtime);
        this.emitAll();
        if (statusToApplyAfterSave) {
          const status = statusToApplyAfterSave;
          statusToApplyAfterSave = null;
          this.applyStatus(status);
        }
        if (runtime.pendingApply && !runtime.outcomeUnknown && this.pollHandle != null) {
          // A bypass POST often returns one audio block ahead of the render
          // acknowledgement. Read it back promptly without replaying the POST.
          void this.pollStatus(this.pollHandle);
        }
      }
    }
  }

  private async rejectUnsupportedCatalogSelection(
    path: NativeFxPath,
    slot: NativeFxSlot,
    currentId: string | null,
    allowTypeChange: boolean,
    runtime: NativeCatalogFxSlotRuntime,
    reason: string,
    trackId = 0,
  ) {
    runtime.acknowledged = false;
    runtime.acknowledgedEffectId = currentId;
    runtime.pendingRestart = Boolean(currentId && this.engineRunning && !allowTypeChange);
    runtime.error = currentId && this.engineRunning && !allowTypeChange
      ? `${reason} The previous Native effect is being bypassed; restart audio to clear it.`
      : reason;

    if (!currentId) return;
    const canReplace = allowTypeChange || !this.engineRunning;
    const safetyConfig: NativeCatalogSlotConfig = {
      path, slot, ...(trackId ? { trackId } : {}),
      effectId: canReplace ? '' : currentId, parameters: {}, bypassed: !canReplace,
    };
    try {
      const status = await this.bridge.setCatalogSlot(safetyConfig);
      this.applyStatus(status);
      runtime.acknowledgedEffectId = this.nativeCatalogEffectIdFromStatus(path, slot, trackId);
      runtime.acknowledgedParameters = canReplace ? {} : null;
      this.updateNativeCatalogTelemetry(runtime);
      runtime.pendingRestart = !canReplace;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      runtime.error = `${runtime.error} ${message}`;
    }
  }

  private nativeCatalogSlotKey(path: NativeFxPath, slot: NativeFxSlot, trackId = 0) {
    return trackId ? `${path}:${trackId}:${slot}` : `${path}:${slot}`;
  }

  private nativeCatalogParametersMatch(expected: Record<string, number>, actual: Record<string, number> | undefined) {
    if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false;
    const comparable = (values: Record<string, number>) => Object.fromEntries(
      Object.entries(values)
        // Tempo/meter are derived from the live transport and intentionally not
        // retained in the host's authored FX snapshot.
        .filter(([key]) => key !== 'official_bpm' && key !== 'official_quarter_notes_per_measure')
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, value]) => [key, Math.fround(value)]),
    );
    return JSON.stringify(comparable(expected)) === JSON.stringify(comparable(actual));
  }

  private nativeCatalogReadbackMatchesConfig(
    config: NativeCatalogSlotConfig,
    reported: Pick<NativeCatalogSlotStatus, 'slot' | 'effectId' | 'bypassed'> & Partial<NativeCatalogSlotStatus>,
  ) {
    if (reported.effectId !== config.effectId || reported.bypassed !== config.bypassed ||
        reported.appliedBypassed !== config.bypassed || reported.processingFaulted || reported.controlFaulted ||
        (config.effectId !== '' && reported.prepared !== true) ||
        !Number.isSafeInteger(reported.requestedRevision) || reported.requestedRevision !== reported.appliedRevision) return false;
    return this.nativeCatalogParametersMatch(config.parameters ?? {}, reported.parameters);
  }

  private nativeStepSlicerBridgeParameters(path: NativeFxPath, slotIndex: number, trackId = 0): Record<string, number> {
    const bpm = Transport.getInstance().bpm;
    const bank = trackId ? this.nativePerTrackStepSlicerParameters[trackId - 1]! : this.nativeStepSlicerParameters[path];
    return {
      ...bank[slotIndex],
      bpm: Number.isFinite(bpm) ? Math.max(30, Math.min(300, bpm)) : 120,
    };
  }

  private nativeCatalogSlotFromStatus(path: NativeFxPath, slot: NativeFxSlot, trackId: number):
    (Pick<NativeCatalogSlotStatus, 'slot' | 'effectId' | 'bypassed'> & Partial<NativeCatalogSlotStatus>) | undefined {
    const slots = trackId
      ? this.latestStatus?.nativeFx?.perTrackCatalogBanks?.find((bank) => bank.trackId === trackId)?.slots
      : path === 'input' ? this.latestStatus?.nativeFx?.inputCatalogSlots : this.latestStatus?.nativeFx?.catalogSlots;
    return slots?.find((entry) => entry.slot === slot);
  }

  private nativeCatalogEffectIdFromStatus(path: NativeFxPath, slot: NativeFxSlot, trackId = 0): string | null {
    return this.nativeCatalogSlotFromStatus(path, slot, trackId)?.effectId || null;
  }

  /** Confirm the complete host snapshot, including callback-applied revision and authored parameters. */
  private reconcileNativeCatalogRuntime(runtime: NativeCatalogFxSlotRuntime) {
    const reported = this.nativeCatalogSlotFromStatus(runtime.path, runtime.slot, runtime.trackId);
    const requestedRevision = runtime.requestedRevision;
    const reportedRevision = reported?.requestedRevision;
    if ((runtime.pendingApply || runtime.acknowledged) && requestedRevision != null && reportedRevision != null &&
        Number.isSafeInteger(requestedRevision) && Number.isSafeInteger(reportedRevision) && reportedRevision < requestedRevision) {
      // A status poll can finish after the write response it predates.
      // Keep waiting for, or keep, the already observed newer revision.
      return;
    }
    this.updateNativeCatalogTelemetry(runtime, reported);
    runtime.acknowledged = false;
    runtime.pendingApply = false;
    if (runtime.outcomeUnknown) {
      const baseline = runtime.baselineRequestedRevision;
      const expectedRevision = baseline !== null && baseline !== undefined && Number.isSafeInteger(baseline)
        ? baseline + 1
        : null;
      const uniquelyMatchesRequest = expectedRevision !== null && Number.isSafeInteger(expectedRevision) &&
        reported?.requestedRevision === expectedRevision && reported.appliedRevision === expectedRevision &&
        reported.effectId === runtime.requestedEffectId && reported.bypassed === runtime.requestedBypassed &&
        reported.appliedBypassed === runtime.requestedBypassed &&
        (!runtime.requestedEffectId || reported.prepared === true) &&
        !reported.processingFaulted && !reported.controlFaulted &&
        this.nativeCatalogParametersMatch(runtime.requestedParameters, reported.parameters);
      if (!uniquelyMatchesRequest) {
        runtime.pendingApply = true;
        runtime.error = 'Native catalog FX write outcome is still unknown; host status does not confirm the exact slot revision, parameters and applied state.';
        return;
      }
      runtime.requestedRevision = reported?.requestedRevision ?? null;
      runtime.outcomeUnknown = false;
    }
    if (!reported || !Number.isSafeInteger(runtime.requestedRevision) || runtime.requestedRevision! < 0 ||
        !Number.isSafeInteger(reported.requestedRevision) || !Number.isSafeInteger(reported.appliedRevision) ||
        !reported.parameters || typeof reported.parameters !== 'object') {
      runtime.error = 'Native host status lacks the parameter and revision readback required to confirm this FX slot.';
    } else if (runtime.controlFaulted) {
      runtime.error = 'Native FX control application failed; reconfigure the slot to retry.';
    } else if (runtime.processingFaulted) {
      runtime.error = 'Native FX processor faulted; reconfigure the slot to retry.';
    } else if (runtime.acknowledgedEffectId !== runtime.requestedEffectId ||
        reported.bypassed !== runtime.requestedBypassed || reported.requestedRevision !== runtime.requestedRevision ||
        !this.nativeCatalogParametersMatch(runtime.requestedParameters, reported.parameters)) {
      runtime.error = 'Native returned an ACK for a different FX selection, bypass state, parameter snapshot or revision.';
    } else if ((runtime.appliedRevision ?? -1) < (runtime.requestedRevision ?? 0)) {
      runtime.pendingApply = true;
      runtime.error = 'Native accepted the FX request but its audio callback has not acknowledged the requested revision yet.';
    } else if (runtime.appliedRevision !== runtime.requestedRevision || runtime.appliedBypassed !== runtime.requestedBypassed) {
      runtime.error = 'Native audio callback applied a different FX bypass state or revision.';
    } else {
      runtime.acknowledged = !runtime.requestedEffectId || runtime.prepared === true;
      runtime.pendingApply = false;
      runtime.error = runtime.acknowledged ? '' : 'Native FX processor is not prepared for the requested configuration.';
      if (runtime.acknowledged) runtime.acknowledgedParameters = { ...reported.parameters };
    }
  }

  private updateNativeCatalogTelemetry(runtime: NativeCatalogFxSlotRuntime,
    reported = this.nativeCatalogSlotFromStatus(runtime.path, runtime.slot, runtime.trackId)) {
    runtime.acknowledgedEffectId = reported?.effectId || null;
    runtime.appliedBypassed = reported?.appliedBypassed ?? null;
    runtime.prepared = reported?.prepared ?? null;
    runtime.processingFaulted = reported?.processingFaulted === true;
    runtime.controlFaulted = reported?.controlFaulted === true;
    runtime.appliedRevision = reported?.appliedRevision ?? null;
  }

  private async refreshStatus() {
    try {
      const status = await this.bridge.getStatus();
      this.applyStatus(status);
    } catch (error) {
      this.handleBridgeFailure(error);
    }
  }

  /** Only a health-checked init/retry may select a new host incarnation. */
  private bindTempoHostFromConnection(status: NativeStatus): void {
    const host = status.hostIncarnationId;
    if (!isNativeHostIncarnationId(host)) return;
    if (this.retiredTempoHosts?.has(host)) throw new Error('A retired Native host response cannot establish a new connection.');
    if (this.boundTempoHost !== host) {
      if (this.boundTempoHost) this.retiredTempoHosts?.add(this.boundTempoHost);
      this.boundTempoHost = host;
      this.confirmedTempoRevision = -1;
      this.confirmedTempoBpm = null;
      if (this.localTempoIntent?.host && this.localTempoIntent.host !== host) this.localTempoIntent.state = 'failed';
    }
    this.tempoHostChangeDetected = false;
  }

  /** Suppress host writes/adoption, but continue collecting actual user edits. */
  private suppressMemoryTransportSync(): () => void {
    this.nativeMemoryTransportSyncSuppressions += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.nativeMemoryTransportSyncSuppressions -= 1;
      if (this.nativeMemoryTransportSyncSuppressions === 0) this.dispatchLocalTempoIntent();
    };
  }

  private dispatchLocalTempoIntent(): void {
    const pending = this.localTempoIntent;
    if (!pending || pending.state !== 'unsent' || this.suppressRecoveryTempoSync || this.recoveryTempoAdoptionBlocked ||
        this.syncingNativeRhythmBpm || this.nativeMemoryTransportSyncSuppressions > 0 || !this.boundTempoHost || !this.rhythmEngine.available) return;
    pending.host = this.boundTempoHost;
    pending.floor = this.confirmedTempoRevision;
    pending.state = 'pending';
    void this.rhythmEngine.setBpm(pending.bpm, this.boundTempoHost!, undefined, (receipt) => {
      this.locallyOwnedTempoIntents.add(receipt.intent);
      if (this.locallyOwnedTempoIntents.size > 64) {
        const oldest = this.locallyOwnedTempoIntents.values().next().value;
        if (oldest !== undefined) this.locallyOwnedTempoIntents.delete(oldest);
      }
      if (receipt.host === this.boundTempoHost && receipt.revision >= this.confirmedTempoRevision) {
        this.confirmedTempoRevision = receipt.revision;
        this.confirmedTempoBpm = receipt.bpm;
      }
      const latest = this.localTempoIntent;
      if (latest && latest.revision === pending.revision && latest.bpm === pending.bpm &&
          receipt.host === pending.host && receipt.bpm === pending.bpm &&
          Transport.getInstance().tempoMutationRevision === pending.revision) {
        this.localTempoIntent = null;
        this.localTempoError = '';
        this.emitAll();
      }
    }, (failure) => {
      const latest = this.localTempoIntent;
      if (!latest || latest.revision !== pending.revision || Transport.getInstance().tempoMutationRevision !== pending.revision) return;
      if (failure.rejected && pending.host === this.boundTempoHost && this.confirmedTempoBpm !== null &&
          this.rhythmEngine.getPendingTempoIdentity() === null) {
        this.localTempoIntent = null;
        this.localTempoError = '';
        this.localTempoNotice = `Native BPM change was rejected; restored the last confirmed BPM. ${failure.message}`;
        this.syncingNativeRhythmBpm = true;
        try { Transport.getInstance().setBpm(this.confirmedTempoBpm); }
        finally { this.syncingNativeRhythmBpm = false; }
      } else {
        latest.state = 'failed';
        this.localTempoError = `Native BPM outcome is unknown; the local intent is retained. ${failure.message}`;
      }
      this.emitAll();
    }).then((accepted) => {
      if (!accepted && this.localTempoIntent?.revision === pending.revision) {
        this.localTempoIntent.state = 'failed';
        this.localTempoError ||= 'Native BPM outcome is unknown; the local intent is retained.';
        this.emitAll();
      }
    }).catch((error: unknown) => {
      if (this.localTempoIntent?.revision === pending.revision) {
        this.localTempoIntent.state = 'failed';
        this.localTempoError = `Native BPM outcome is unknown; the local intent is retained. ${error instanceof Error ? error.message : String(error)}`;
        this.emitAll();
      }
    });
  }

  private restoreRetainedLocalTempoIntent(): void {
    if (this.localTempoIntent || typeof this.bridge.getPendingRhythmTempoIdentity !== 'function') return;
    const identity = this.rhythmEngine.getPendingTempoIdentity();
    if (!identity || typeof identity.owner === 'string') return; // Project imports own their separate handoff.
    const transport = Transport.getInstance();
    if (identity.owner === null && typeof identity.bpm === 'number' && Number.isFinite(identity.bpm)) {
      this.syncingNativeRhythmBpm = true;
      try { transport.setBpm(identity.bpm); } finally { this.syncingNativeRhythmBpm = false; }
    }
    this.localTempoIntent = { revision: transport.tempoMutationRevision, bpm: transport.bpm,
      host: identity.host || null, floor: identity.baseline, state: 'failed' };
    this.localTempoError = 'Native BPM outcome is unknown; retry checks the retained request without resending it.';
  }

  /** Retry a retained ordinary request by reading its exact receipt, never by posting it again. */
  private async reconcileLocalTempoIntent(): Promise<void> {
    const local = this.localTempoIntent;
    if (!local || local.state !== 'failed' || !local.host || local.host !== this.boundTempoHost ||
        typeof this.bridge.reconcilePendingRhythmTempo !== 'function') return;
    const identity = this.rhythmEngine.getPendingTempoIdentity();
    if (!identity || identity.host !== local.host) return;
    try {
      const status = await this.bridge.reconcilePendingRhythmTempo(local.bpm, local.host, null);
      const rhythm = status?.nativeRhythm;
      if (!status || status.hostIncarnationId !== local.host || rhythm?.tempoAppliedValid !== true ||
          rhythm.tempoRequestedRevision !== rhythm.tempoAppliedRevision || rhythm.bpm !== local.bpm ||
          rhythm.tempoRequestIntentId !== (identity.receiptIntent ?? identity.intent) || !Number.isSafeInteger(rhythm.tempoAppliedRevision)) return;
      this.locallyOwnedTempoIntents.add(identity.receiptIntent ?? identity.intent);
      if (this.localTempoIntent === local && Transport.getInstance().tempoMutationRevision === local.revision) {
        this.localTempoIntent = null;
        this.localTempoError = '';
      }
      this.applyStatus(status, false);
    } catch {
      // The original identity remains authoritative; a later retry may query it again.
    }
  }

  private observeConfirmedTempo(status: NativeStatus): void {
    const rhythm = status.nativeRhythm;
    if (status.hostIncarnationId !== this.boundTempoHost || !rhythm || rhythm.tempoRequestReceiptVersion !== 1 ||
        rhythm.tempoAppliedValid !== true || !Number.isSafeInteger(rhythm.tempoRequestedRevision) ||
        rhythm.tempoRequestedRevision !== rhythm.tempoAppliedRevision || !isNativeHostIncarnationId(rhythm.tempoRequestIntentId)) return;
    const revision = rhythm.tempoRequestedRevision!;
    if (revision > this.confirmedTempoRevision) {
      this.confirmedTempoRevision = revision;
      this.confirmedTempoBpm = rhythm.bpm;
    }
  }

  private syncNativeRhythmBpm() {
    // During take confirmation Transport defers BPM notifications. An adoption
    // here would fire after syncingNativeRhythmBpm resets and echo to the host.
    if (this.nativeTrackTempoConfirmationInFlight || this.suppressRecoveryTempoSync || this.recoveryTempoAdoptionBlocked ||
        this.nativeMemoryTransportSyncSuppressions > 0 || this.syncingNativeRhythmBpm) return;
    const status = this.latestStatus;
    const rhythm = status?.nativeRhythm;
    if (!this.rhythmEngine.available || !rhythm || status?.hostIncarnationId !== this.boundTempoHost ||
        rhythm.tempoRequestReceiptVersion !== 1 || rhythm.tempoAppliedValid !== true ||
        !Number.isSafeInteger(rhythm.tempoRequestedRevision) || rhythm.tempoRequestedRevision !== rhythm.tempoAppliedRevision ||
        !isNativeHostIncarnationId(rhythm.tempoRequestIntentId)) return;
    const revision = rhythm.tempoRequestedRevision!;
    if (revision < this.confirmedTempoRevision || (revision === this.confirmedTempoRevision &&
        this.confirmedTempoBpm !== null && this.confirmedTempoBpm !== rhythm.bpm)) return;
    this.confirmedTempoRevision = revision;
    this.confirmedTempoBpm = rhythm.bpm;
    const local = this.localTempoIntent;
    if (local) {
      if (local.state !== 'failed' || local.host !== this.boundTempoHost || revision <= local.floor ||
          /^0+$/.test(rhythm.tempoRequestIntentId) || this.locallyOwnedTempoIntents.has(rhythm.tempoRequestIntentId)) return;
      const retained = this.rhythmEngine.getPendingTempoIdentity();
      if (retained && (!retained.host || retained.host !== this.boundTempoHost || retained.intent === rhythm.tempoRequestIntentId ||
          !this.rhythmEngine.releaseSupersededTempoIdentity(this.boundTempoHost, revision, rhythm.tempoRequestIntentId))) return;
      this.localTempoIntent = null;
      this.localTempoError = '';
      this.localTempoNotice = 'A newer confirmed Native BPM superseded the earlier unresolved local intent.';
    }
    if (rhythm.bpm === Transport.getInstance().bpm) return;
    this.syncingNativeRhythmBpm = true;
    try { Transport.getInstance().setBpm(rhythm.bpm); }
    finally { this.syncingNativeRhythmBpm = false; }
  }

  private applyStatus(status: NativeStatus, synchronizeRhythmBpm = true) {
    if (isNativeHostIncarnationId(status.hostIncarnationId) && this.boundTempoHost && status.hostIncarnationId !== this.boundTempoHost) {
      if (!this.retiredTempoHosts?.has(status.hostIncarnationId)) this.tempoHostChangeDetected = true;
      this.emitAll();
      return;
    }
    const tempo = status.nativeRhythm;
    if (status.hostIncarnationId === this.boundTempoHost && tempo?.tempoRequestReceiptVersion === 1 &&
        Number.isSafeInteger(tempo.tempoRequestedRevision) && Number.isSafeInteger(tempo.tempoAppliedRevision) &&
        (tempo.tempoRequestedRevision! < this.confirmedTempoRevision ||
          (tempo.tempoRequestedRevision === this.confirmedTempoRevision && tempo.tempoAppliedRevision! < this.confirmedTempoRevision))) return;
    this.observeConfirmedTempo(status);
    this.statusPollFailures = 0;
    this.latestStatus = status;
    if (mixerState(status.mixerLevels).available) this.tracks.forEach((track, index) => { track.track.playLevel = status.mixerLevels![index + 2]!; });
    this.nativeOscVocFrameObservedAtMs = performance.now();
    this.bridgeAvailable = true;
    this.engineRunning = status.engineRunning;
    this.monitoringEnabled = status.monitoringEnabled;
    // The pre-start handshake reads the stopped host's previous config.
    // An explicit preview selection remains staged until the stream starts.
    if (status.engineRunning) this.deviceConfigStaged = false;
    if (!this.deviceConfigStaged) {
      if (status.inputDeviceId || !this.savedRoute) this.selectedBackend = status.backend;
      this.selectedInputDeviceId = status.inputDeviceId || this.selectedInputDeviceId;
      this.selectedOutputDeviceId = status.outputDeviceId || this.selectedOutputDeviceId;
      this.selectedSampleRate = status.sampleRate || this.selectedSampleRate;
      if (status.inputDeviceId) this.selectedBufferFrames = status.requestedBufferFrames ?? (status.bufferFrames || this.selectedBufferFrames);
      this.nativeLooperStorageBudgetBytes = status.nativeLooperStorageBudgetBytes || this.nativeLooperStorageBudgetBytes;
    }
    this.lastError = status.lastError || this.nativeAllRejectedNotice || '';
    if (synchronizeRhythmBpm && !this.suppressRecoveryTempoSync) this.syncNativeRhythmBpm();
    for (const runtime of this.nativeCatalogFxRuntime.values()) {
      if (runtime.pendingApply || runtime.acknowledged || runtime.outcomeUnknown) this.reconcileNativeCatalogRuntime(runtime);
      else this.updateNativeCatalogTelemetry(runtime);
      if (runtime.acknowledged) {
        const key = this.nativeCatalogSlotKey(runtime.path, runtime.slot, runtime.trackId);
        const submittedRevision = this.nativeCatalogFxSubmittedEditRevisions.get(key);
        const currentEditRevision = this.nativeCatalogSlotEditRevisions.get(key) ?? 0;
        if (this.nativeCatalogFxDirtySlots.has(key) && submittedRevision === currentEditRevision) {
          this.nativeCatalogFxDirtySlots.delete(key);
          this.nativeCatalogFxSubmittedEditRevisions.delete(key);
        }
        if (status.nativeFx) {
          const reported = this.nativeCatalogSlotFromStatus(runtime.path, runtime.slot, runtime.trackId);
          if (reported?.parameters && typeof reported.parameters === 'object') {
            this.nativeCatalogFxHydratedSlots.add(key);
            this.nativeCatalogFxUnknownParameterSlots.delete(key);
          }
        }
      }
    }

    // Only wake a parked target after the relevant callback has caught up.
    // Newer gestures replace the desired state in place, never the ACK.
    for (const [key, waiting] of this.deferredNativeFxEdits ?? []) {
      const rendered = this.nativeCatalogSlotFromStatus(waiting.path, waiting.slot, waiting.trackId);
      if (rendered && (rendered.appliedRevision ?? -1) >= waiting.revision) {
        this.deferredNativeFxEdits.delete(key);
        if (this.nativeCatalogFxDirtySlots.has(key) && status.engineRunning && !rendered.controlFaulted && !rendered.processingFaulted) {
          this.scheduleNativeFxSync();
        }
      }
    }

    const settings = this.getRc505Settings();
    for (const track of this.tracks) {
      const index = track.trackId - 1;
      const applied = settings?.tracks[index];
      if (applied) {
        track.track.loopSyncSw = applied.loopSync ? 'ON' : 'OFF';
        track.track.tempoSyncSw = applied.tempoSync ? 'ON' : 'OFF';
        track.track.startMode = applied.startMode ? 'FADE' : 'IMMEDIATE';
        track.track.stopMode = applied.stopMode === 2 ? 'LOOP' : applied.stopMode === 1 ? 'FADE' : 'IMMEDIATE';
      }
      const reported = status.nativeTracks?.find((entry) => entry.trackId === track.trackId);
      this.bridge.hasUnresolvedNativeTrackPanOperation?.(track.trackId, status);
      const pan = this.getNativeTrackPanStatus(track.trackId);
      if (pan) track.track.pan = pan.applied;
      const dubMode = reported?.dubMode;
      if (dubMode && (dubMode.applied === 'OVERDUB' || dubMode.applied === 'REPLACE1' || dubMode.applied === 'REPLACE2')
        && Number.isSafeInteger(dubMode.appliedRevision)) track.track.dubMode = dubMode.applied;
      const state = reported?.state ?? (track.trackId === 1 ? status.state : 'Empty');
      const progress = reported?.loopProgress ?? (track.trackId === 1 ? status.loopProgress : 0);
      const record = status.nativeRecordPlay;
      const finish = record?.finishRequested?.[index];
      const finishing = !!finish && finish !== record?.finishApplied?.[index] && finish !== record?.finishCancelled?.[index];
      track.syncNativeState(state, progress, status.rc505PendingFrame?.[index], status.rc505PendingStopMode?.[index], finishing);
    }

    this.emitAll();
    this.dispatchLocalTempoIntent();
  }

  private handleBridgeFailure(error: unknown, markBridgeMissing = true) {
    if (error instanceof NativeBridgeRequestTimeoutError && error.reconciledStatus) {
      // The request may have been applied before its response timed out. Keep
      // the bridge's acknowledged transport state, but surface the timeout so
      // the user can see that the command response itself was lost.
      this.applyStatus(error.reconciledStatus);
      this.lastError = error.message;
      this.emitAll();
      return;
    }

    if (markBridgeMissing) {
      this.bridgeAvailable = false;
      this.engineRunning = false;
      this.stopPolling();
    }

    this.lastError = error instanceof Error ? error.message : String(error);
    this.latestStatus = null;
    for (const runtime of this.nativeCatalogFxRuntime.values()) {
      runtime.acknowledged = false;
      runtime.pendingApply = false;
      runtime.error = this.lastError;
    }
    this.monitoringEnabled = false;
    this.resetAllTrackTelemetry();
    this.emitAll();
  }

  private resetAllTrackTelemetry() {
    for (let trackId = 1; trackId <= 5; trackId += 1) {
      this.updateTrackTelemetry(trackId, TrackState.EMPTY, 0);
    }
  }

  private startPolling() {
    if (this.pollHandle !== null) {
      return;
    }
    this.statusPollFailures = 0;
    const handle = window.setInterval(() => { void this.pollStatus(handle); }, 100);
    this.pollHandle = handle;
  }

  private async pollStatus(handle: number) {
    // A slow GET must not build a backlog of requests that time out after
    // a successful FX POST. A single missed poll cannot retire its ACK.
    if (this.statusPollInFlight || this.pollHandle !== handle) return;
    this.statusPollInFlight = true;
    const before = this.latestStatus;
    try {
      const status = await this.bridge.getStatus();
      if (this.pollHandle !== handle) return;
      this.statusPollFailures = 0;
      // A command completed while this GET was in flight. The next poll
      // will observe the callback, without regressing to a pre-command state.
      if (before === this.latestStatus) this.applyStatus(status);
    } catch (error) {
      if (this.pollHandle !== handle || before !== this.latestStatus) return;
      if (++this.statusPollFailures >= 2) this.handleBridgeFailure(error);
      else {
        this.lastError = error instanceof Error ? error.message : String(error);
        this.emitAll();
      }
    } finally {
      this.statusPollInFlight = false;
    }
  }

  private stopPolling() {
    if (this.pollHandle !== null) {
      clearInterval(this.pollHandle);
      this.pollHandle = null;
    }
  }

  private emitAll() {
    const latency = this.getLatencyInfo();
    const status = this.getUiStatus();
    this.monitoringListeners.forEach((listener) => listener(this.monitoringEnabled));
    this.latencyListeners.forEach((listener) => listener(latency));
    this.statusListeners.forEach((listener) => listener(status));
  }

  private savePreferences() {
    if (this.latestStatus?.engineRunning && this.latestStatus.inputChannelCount && this.latestStatus.outputChannelCount) {
      this.savedRoute = this.currentConfig();
      localStorage.setItem('nativeAudioRoute.v1', JSON.stringify(this.savedRoute));
    }
    localStorage.setItem('nativeBackend', this.selectedBackend);
    localStorage.setItem('nativeInputDeviceId', this.selectedInputDeviceId || '');
    localStorage.setItem('nativeOutputDeviceId', this.selectedOutputDeviceId || '');
    localStorage.setItem('nativeSampleRate', String(this.selectedSampleRate));
    localStorage.setItem('nativeBufferFrames', String(this.selectedBufferFrames));
    localStorage.setItem('nativeLooperStorageBudgetBytes', String(this.nativeLooperStorageBudgetBytes));
  }

  private loadPreferences() {
    try {
      const inputThru = localStorage.getItem('nativeInputThru.v1');
      if (inputThru === 'true' || inputThru === 'false') this.inputThruPreference = inputThru === 'true';
      const route = JSON.parse(localStorage.getItem('nativeAudioRoute.v1') ?? 'null') as NativeConfig | null;
      if (route && (route.outputBackend === 'WASAPI' || route.outputBackend === 'ASIO') &&
          [route.inputChannel, route.outputChannel].every(value => Number.isSafeInteger(value) && value! > 0) &&
          [route.inputChannelCount, route.outputChannelCount].every(value => value === 1 || value === 2)) {
        this.savedRoute = route;
        if (route.bufferFrames === 0) this.selectedBufferFrames = 0;
      }
    } catch { /* Malformed local data is not an audio configuration. */ }
    const backend = localStorage.getItem('nativeBackend');
    if (backend === 'WASAPI' || backend === 'ASIO') {
      this.selectedBackend = backend;
    }

    this.selectedInputDeviceId = localStorage.getItem('nativeInputDeviceId') || null;
    this.selectedOutputDeviceId = localStorage.getItem('nativeOutputDeviceId') || null;

    const sampleRate = Number(localStorage.getItem('nativeSampleRate') || '');
    if (Number.isFinite(sampleRate) && sampleRate > 0) {
      this.selectedSampleRate = sampleRate;
    }

    const bufferFrames = Number(localStorage.getItem('nativeBufferFrames') || '');
    if (Number.isFinite(bufferFrames) && bufferFrames > 0) {
      this.selectedBufferFrames = bufferFrames;
    }

    const loopStorageBudgetBytes = Number(localStorage.getItem('nativeLooperStorageBudgetBytes') || '');
    if ([768, 1536, 2560].some((mibibytes) => loopStorageBudgetBytes === mibibytes * 1024 * 1024)) {
      this.nativeLooperStorageBudgetBytes = loopStorageBudgetBytes;
    }
  }
}
