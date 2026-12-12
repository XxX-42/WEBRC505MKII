import type { RoutingGraph, RoutingStatus } from './DeskRouting';
import { BrowserDeskRouter } from './BrowserDeskRouter';
import { inputStrip, meterSignal, type MixerSignal } from './MixerSignal';
import { assertBrowserAutoRecSettings, DEFAULT_BROWSER_AUTO_REC, type BrowserAutoRecSettings } from './BrowserAutoRecSettings';
import { assertBrowserBounceSettings, browserBounceSourceMask, normalizeBrowserBounceSettings, type BrowserBounceSettings } from './BrowserBounceSettings';
import { assertRecordPlaySettings, type RecordPlaySettings, type RecordPlaySettingsPatch } from './RecordPlaySettings';
import { mixerState, mixerChannelIndex, assertMixerLevel, type MixerChannel, type MixerState } from './Mixer';
import { translateBrowserOfficialSourceParameters } from './fx/dsp/OfficialBrowserSourceParameters';
import { isOfficialFxSlotAllowed } from './fx/official/parameters';
import { BROWSER_OFFICIAL_PARAMETER_KEYS } from './fx/official/browserBindings';
import { BROWSER_OFFICIAL_PARAMETER_KEYS as BROWSER_OFFICIAL_STREAM_KEYS } from './fx/dsp/OfficialBrowserParameters';
import { findOfficialRuntimeParameter, resolveOfficialEffect, isOfficialRuntimeValueValid, mergeOfficialParameterEdit } from './fx/official/parameters';
import { TrackAudio, type ProjectTrackPcmSnapshot } from './TrackAudio';
import { cppFxParameters, cppFxWorkletEffectId, loadCppFxWorklet, usesBrowserWasmEngine } from './wasm/cppFxWorklet';
import { BrowserWasmRack, wasmProjectFrames, wasmSourceSettings } from './wasm/BrowserWasmRack';
import { createBrowserWasmMixers, disposeBrowserWasmMixer } from './wasm/BrowserWasmMixer';
import { BrowserPerformanceRecorder, unavailablePerformanceRecorderStatus } from './export/BrowserPerformanceRecorder';
import { browserMemoryMeasure, browserMemoryRc505Settings, createBrowserRc505MemoryRuntime, type BrowserMemoryConfiguration } from './BrowserRc505Memory';
import { configureBrowserRc505, type BrowserRc505Clock } from './BrowserRc505Transport';
import { defaultRc505Settings, packRc505Settings, unpackRc505Settings, type Rc505Settings } from './rc505Settings';
import { BrowserRc505Midi } from './BrowserRc505Midi';
import { rc505MemoryContentKey, type Rc505MemoryRuntime } from './Rc505Memory';
import { Track, TrackState, TransportState } from '../core/types';
import { Transport } from '../core/Transport';
import { FXChain } from './FXChain';
import type { FXBase } from './fx/FXBase';
import { fxCatalogIdForDisplayLabel } from './fx/fxTypeIdentity';
import { FilterFX } from './fx/FilterFX';
import { DelayFX } from './fx/DelayFX';
import { ReverbFX } from './fx/ReverbFX';
import { SlicerFX } from './fx/SlicerFX';
import { PhaserFX } from './fx/PhaserFX';
import { BrowserAutoRiffFX } from './fx/BrowserAutoRiffFX';
import { BrowserTransposeFX } from './fx/BrowserTransposeFX';
import { BrowserPitchBendFX } from './fx/BrowserPitchBendFX';
import { BrowserManualHarmonistFX } from './fx/BrowserManualHarmonistFX';
import { BrowserHrmAutoFX } from './fx/BrowserHrmAutoFX';
import { isNativeLoopTransportConfig, type NativeLoopTransportConfig } from './NativeBridgeClient';
import { BrowserRobotFX } from './fx/BrowserRobotFX';
import { BrowserOctaveFX } from './fx/BrowserOctaveFX';
import { BrowserVocoderFX } from './fx/BrowserVocoderFX';
import { MidiInputController, type MidiInputState, type MidiNoteEvent } from './MidiInputController';
import type { BrowserFxAlgorithm, BrowserFxParameters } from './fx/dsp/BrowserFxDspCore';
import { copyRecoveryFxParameters, type BrowserRecoveryFxSlot, type BrowserRecoverySnapshot } from './BrowserRecoverySnapshot';
import { BrowserWorkletFX, BROWSER_WORKLET_FX_TYPES, type BrowserWorkletFxName } from './fx/BrowserWorkletFX';
import { BrowserTrackFxChain, type BrowserTrackFxStatus } from './BrowserTrackFxChain';
import { unsupportedTrackMarkState, type TrackMarkActionResult, type TrackMarkState } from './TrackMark';
import type { TrackFxApplyStatus } from './TrackFxApplyStatus';
import { createBrowserPcmHistoryBudget, getBrowserPcmHistoryBudget } from './PcmHistoryBudget';
import {
    encodeProjectArchive,
    PROJECT_ARCHIVE_LIMITS,
    type ProjectArchive,
    type ProjectArchiveInput,
    type ProjectArchiveTrackList,
    type BrowserProjectRestoreToken,
} from './projectArchive';

import { RhythmEngine } from './RhythmEngine';
import type { BrowserMidiSyncMode, IAudioEngine, InputCaptureSession } from './AudioEngineInterface';
import {
    addAudioWorkletModuleWithTimeout,
    getUserMediaWithTimeout,
    resumeAudioContextWithTimeout,
    withBrowserAudioTimeout,
} from './browserAudioStartup';

export interface BrowserAudioLatencyInfo {
    sampleRate: number;
    baseLatencyMs: number | null;
    outputLatencyMs: number | null;
    estimatedMonitoringLatencyMs: number | null;
    roundTripLatencyMs: number | null;
}

function disconnectAudioNodeIfConnected(node: AudioNode, destination: AudioNode): void {
    try {
        node.disconnect(destination);
    } catch (error) {
        // Web Audio specifies InvalidAccessError when that exact edge is absent.
        // Other graph failures remain visible to the caller.
        if (error && typeof error === 'object' && 'name' in error
            && (error as { name?: unknown }).name === 'InvalidAccessError') return;
        throw error;
    }
}

export interface BrowserAudioUiStatus {
    mode: 'browser';
    bridgeAvailable: boolean;
    engineRunning: boolean;
    ready: boolean;
    message: string;
    lastError: string;
    /** Input readiness is independent of output/worklet readiness. */
    inputReady?: boolean;
    /** The shared input worklet has a contiguous pre-roll ring for exact-frame capture. */
    inputCaptureReady?: boolean;
    /** Input is connected but the shared capture ring is warming or rewarming. */
    inputCaptureWarming?: boolean;
    inputCaptureWarmupReason?: string;
    inputCaptureUnavailableReason?: string;
    inputState?: 'not-requested' | 'requesting' | 'ready' | 'error';
    inputError?: string;
    /** Last shared-input capture error with main-thread context and device state. */
    lastInputCaptureError?: BrowserInputCaptureErrorDiagnostic | null;
    /** Candidate recovery is installed, muted and suspended until an explicit resume click. */
    recoveryAwaitingUserResume?: boolean;
}

export interface BrowserInputCaptureErrorDiagnostic {
    readonly capturedAtEpochMs: number;
    readonly reason: string;
    readonly trackIndex: number | null;
    readonly sessionId: number | null;
    readonly inputGeneration: number | null;
    readonly worklet: {
        readonly requestedStartFrame: number | null;
        readonly stopFrame: number | null;
        readonly startReceivedFrame: number | null;
        readonly oldestAvailableFrame: number | null;
        readonly latestAvailableFrame: number | null;
        readonly callbackFrameStart: number | null;
        readonly callbackFrameCount: number | null;
        readonly previousCallbackEndFrame: number | null;
        readonly callbackGapFrames: number | null;
        readonly preRollEndAtCallbackStart: number | null;
        readonly preRollCapacityFrames: number | null;
        readonly preRollValidFrames: number | null;
        readonly inputReady: boolean | null;
        readonly currentInputGeneration: number | null;
        readonly captureReadyEpoch: number | null;
        readonly rhythmPhaseInvalidationReasonCode: number | null;
        readonly rhythmPhaseInvalidationFrame: number | null;
        readonly sampleRate: number | null;
    };
    readonly audioContext: {
        readonly state: string;
        readonly sampleRate: number;
        readonly currentTimeSeconds: number;
        readonly currentFrameEstimate: number;
        readonly baseLatencySeconds: number | null;
        readonly outputLatencySeconds: number | null;
        readonly visibilityState: string | null;
    };
    readonly input: {
        readonly state: string;
        readonly generation: number;
        readonly deviceSelected: boolean;
        readonly captureReady: boolean;
        readonly captureReadyGeneration: number;
        readonly captureReadyEpoch: number | null;
        readonly tracks: ReadonlyArray<{
            readonly kind: string;
            readonly readyState: string;
            readonly muted: boolean;
            readonly enabled: boolean;
        }>;
    };
}

const CLOSED_AUDIO_CONTEXT_ERROR = 'Browser AudioContext is permanently closed. Existing loops remain in memory; export them from Memory before reloading because reloading without an exported project loses unsaved loops.';
const MINIMUM_EXACT_CAPTURE_PREROLL_FRAMES = 8_192;
const BROWSER_WASM_LOOP_CAPACITY_SECONDS = 300;

// Wire order and domains in native-mvp/engine-cpp/include/rc505_panel_dsp.hpp.
export const BROWSER_PANEL_DEFAULTS: readonly number[] = Object.freeze([
    0, 0, 0, 250, 10, 0, 800, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0,
]);
const PANEL_MIN = [0, -20, -20, 20, 5, -20, 20, 5, -20, -20, 0, 0, 0, 0, 0, 0, 0];
const PANEL_MAX = [1, 20, 20, 10000, 160, 20, 10000, 160, 20, 20, 800, 12500, 100, 100, 40, 40, 1];
const PANEL_MODULE = '/worklets/browser-panel.js?v=1';
interface PanelRoute {
    node: AudioWorkletNode;
    trim: GainNode | null;
    release(restore: boolean): void;
}

export type BrowserStepSlicerControl = 'step_count' | 'rate_beats' | 'pan_depth_percent' | 'filter_hz';
export interface BrowserMidiInputTarget {
    readonly path: 'input' | 'track';
    readonly slot: 'A' | 'B' | 'C' | 'D';
    /** OSC VOC is the default; HRM AUTO (M) may target a shared bank or one private A–D slot. */
    readonly effectId?: 'osc_voc_m' | 'hrm_auto_m';
    /** 1–5 selects that private Track A–D chain; 0/omitted keeps legacy Input+shared Track OSC broadcast. */
    readonly trackId?: number;
}

export type BrowserLoopTransportFxName = 'BEAT SHIFT' | 'VINYL FLICK';
export interface BrowserTrackTransportStatus {
    readonly trackIndex: number;
    readonly trackId: number;
    /** Experimental source transport; legacy Track-bank processing remains shared after TrackMix. */
    readonly routeMode: 'experimental-source-pre-track-mix-shared-postmix';
    readonly perTrackFxChainAvailable: boolean;
    /** True while a source-aware reader is currently driving this track. */
    readonly active: boolean;
    /** Active source-aware A–D slots, even if the track is stopped or unavailable. */
    readonly configuredEffects: ReadonlyArray<{
        readonly slot: 'A' | 'B' | 'C' | 'D';
        readonly type: BrowserLoopTransportFxName;
    }>;
    readonly unsupportedEffects: ReadonlyArray<{
        readonly slot: 'A' | 'B' | 'C' | 'D';
        readonly type: BrowserLoopTransportFxName;
        readonly reason: string;
    }>;
    /** Reverse, LIVE_MONO, and LIVE_POLY conflicts are reported here per track. */
    readonly unavailableReason: string | null;
}

export class BrowserAudioEngine implements IAudioEngine {
    private readonly wantsWasmTransport = usesBrowserWasmEngine('transport');
    private wasmRack: BrowserWasmRack | null = null;
    private wasmMixers: {
        tracks: AudioWorkletNode; buses: AudioWorkletNode; master: AudioWorkletNode;
        mainGain: AudioParam; monitorGain: AudioParam; outputGain: AudioParam;
    } | null = null;
    public context: AudioContext;
    /** Transparent master-bus worklet that reports the actual browser quantum. */
    public workletNode: AudioWorkletNode | null = null;
    /** Optional clean-room DSP worklet inserted on the Browser output path. */
    public outputDspFxNode: AudioWorkletNode | null = null;
    public tracks: TrackAudio[] = [];
    public sharedBuffer: SharedArrayBuffer | null = null;
    public readonly rhythmPhaseEpochBuffer: SharedArrayBuffer;
    private readonly rhythmPhaseEpochView: Int32Array;
    public trackStates: Int32Array | null = null; // State enum
    public trackPositions: Float32Array | null = null; // 0.0 to 1.0
    public roundTripLatency: number = 0; // in seconds

    // ========================================
    // AUDIO I/O MANAGEMENT (CRITICAL SAFETY)
    // ========================================

    private currentMediaSource: MediaStreamAudioSourceNode | null = null;
    private inputGainValue = 1;
    // Both raw capture and the Input FX branch originate after this trim.
    private currentInputStream: GainNode | null = null;
    private panelValues = [...BROWSER_PANEL_DEFAULTS];
    private panelModuleReady = false;
    private panelLoading: Promise<void> | null = null;
    private panelInput: PanelRoute | null = null;
    private panelMaster: PanelRoute | null = null;
    private deskGraph: RoutingGraph | null = null;
    private deskRouter: BrowserDeskRouter | null = null;
    private deskWarmup: Promise<void> | null = null;
    private deskInserts = new Set<BrowserAudioEngine>();

    /** A distinct source selection needs independent FX state (delay tails, filters, etc.).
     * The same selection is shared between recorders, and the full mix uses the original bank. */
    private createDeskInsert() {
        const bank = Object.create(this) as BrowserAudioEngine;
        bank.deskInserts = new Set();
        bank.deskRouter = null;
        bank.inputFxChain = new FXChain(this.context);
        bank.inputFxInstances = [null, null, null, null];
        bank.inputFxTypes = [null, null, null, null];
        bank.inputFxAmounts = [null, null, null, null];
        bank.inputFxActive = [false, false, false, false];
        bank.selectedHrmAutoMidiTarget = null;
        bank.perTrackFxChains = [];
        bank.trackFxInstances = [];
        bank.officialFxParameterOverrides = new WeakMap();
        bank.emitStatus = () => {};
        const dispose = () => {
            this.deskInserts.delete(bank);
            bank.inputFxInstances.forEach(fx => fx?.dispose());
            bank.inputFxChain.dispose();
        };
        try {
            this.syncDeskInsert(bank);
            this.deskInserts.add(bank);
            return { input: bank.inputFxChain.input, output: bank.inputFxChain.output, dispose };
        } catch (error) { dispose(); throw error; }
    }

    private syncDeskInsert(bank: BrowserAudioEngine) {
        this.getSharedFxSnapshot('input').forEach((slot, i) => {
            bank.setFxType('input', i, slot.type ?? '');
            if (!slot.type) return;
            if (slot.amount !== null) bank.setFxParam('input', i, slot.amount);
            const params = Object.entries(slot.parameters).filter(([key,v]) => key !== 'bypassed' && typeof v === 'number');
            bank.setFxNamedParameters('input', i, Object.fromEntries(params) as Record<string, number>);
            bank.setFxActive('input', i, slot.active);
        });
        const clock = Transport.getInstance();
        bank.syncFxClock(clock.bpm, clock.quarterNotesPerMeasure);
    }

    public getRoutingStatus(): RoutingStatus[] {
        return this.deskRouter?.status() ?? this.deskGraph?.audioRoutes.map(({ portId }) => ({ portId, online: false })) ?? [];
    }

    /** Pre-init configuration never asks for microphone permission or opens a sink. */
    public async applyRoutingGraph(graph: RoutingGraph | null): Promise<RoutingStatus[]> {
        this.deskGraph = graph;
        if (!graph) {
            const router = this.deskRouter;
            if (!router) return [];
            this.deskRouter = null;
            this.releaseDeskInput();
            await router.dispose();
            if (!this.deskGraph && !this.isAudioContextClosed()) {
                if ('setSinkId' in this.context) await this.setOutputDevice(this.selectedOutputDeviceId || '');
                this.inputFxChain.output.connect(this.monitorGainNode!);
                (this.workletNode ?? this.masterGainNode).connect(this.context.destination);
                if (this.initialized && this.selectedInputDeviceId !== null) await this.setInputDevice(this.selectedInputDeviceId);
            }
            return [];
        }
        if (this.initialized) await this.installDeskRouting(graph);
        return this.getRoutingStatus();
    }

    private async installDeskRouting(graph: RoutingGraph) {
        if (!this.deskRouter) {
            ++this.inputDeviceRequestGeneration;
            this.detachInputTrackEndedHandlers();
            this.disposeInputCaptureTap('input-disconnected');
            const muted = this.currentMediaStream?.getAudioTracks().some(track => !track.enabled) ?? false;
            this.panelInput?.release(false);
            this.panelInput = null;
            this.currentMediaSource?.disconnect();
            this.currentMediaSource = null;
            this.currentInputStream?.disconnect();
            if (this.currentMediaStream) this.stopInputMediaStream(this.currentMediaStream);
            this.currentInputStream = null;
            this.currentMediaStream = null;
            this.deskRouter = new BrowserDeskRouter(this.context, {
                singleCaptureMix: this.wantsWasmTransport,
                mix: this.workletNode ?? this.masterGainNode, program: this.sharedTrackFxJoinNode,
                monitor: this.monitorGainNode!, rhythm: this.rhythmEngine.outputNode,
                tracks: this.tracks.map(track => track.postFaderOutput),
                raw: this.inputFxChain.input, processed: this.inputFxChain.output,
                onChange: () => this.syncDeskInput(), createInsert: () => this.createDeskInsert(),
                gains: () => ({
                    main: this.mainMixGain.value, master: this.masterOutputGain.value,
                    monitor: this.wasmMixers ? Number(this.monitoringEnabled) : 1,
                }),
            });
            this.deskRouter.setInputMute(muted);
        }
        await this.deskRouter.apply(graph.audioRoutes);
        await this.deskWarmup;
    }

    private releaseDeskInput() {
        ++this.inputDeviceRequestGeneration;
        this.wasmRack?.invalidateInputGrid();
        if (this.wasmRack && this.currentInputStream) disconnectAudioNodeIfConnected(this.currentInputStream, this.wasmRack.node);
        this.currentInputStream = null;
        this.currentMediaStream = null;
        this.inputState = 'not-requested';
        this.inputError = '';
        this.deskWarmup = null;
        this.disposeInputCaptureTap('input-disconnected');
        this.releaseMixerTap('INPUT');
        this.emitStatus();
    }

    private syncDeskInput() {
        const router = this.deskRouter;
        if (!router) return;
        const stream = router.currentInput?.stream;
        if (!stream) {
            if (this.currentInputStream || this.inputCaptureNode) this.releaseDeskInput();
            this.emitStatus();
            return;
        }
        // The bus remains stable when one of several sources ends. Keep active sessions alive.
        this.currentMediaStream = stream;
        this.inputState = 'ready';
        this.inputError = '';
        if (this.currentInputStream !== router.raw) {
            const generation = ++this.inputDeviceRequestGeneration;
            this.currentInputRequestGeneration = generation;
            this.currentInputStream = router.raw;
            if (this.wasmRack) router.raw.connect(this.wasmRack.node, 0, 0);
            this.deskWarmup = this.activateInputCaptureTap(generation, router.raw)
                .catch(error => {
                    if (this.deskRouter === router && this.isCurrentInputDeviceRequest(generation))
                        this.inputCaptureUnavailableReason = error instanceof Error ? error.message : String(error);
                }).finally(() => this.emitStatus());
        }
        this.emitStatus();
    }

    private currentMediaStream: MediaStream | null = null;
    private inputDeviceRequestGeneration = 0;
    private currentInputRequestGeneration = 0;
    private inputTrackEndedHandlers: Array<{ track: MediaStreamTrack; listener: EventListener }> = [];
    private monitorGainNode: GainNode | null = null;
    private inputCaptureNode: AudioWorkletNode | null = null;
    private inputCaptureRawSource: GainNode | null = null;
    private inputCaptureBounceSources: Array<GainNode | null> = [null, null, null, null, null];
    private trackFxRouterNode: AudioWorkletNode | null = null;
    private trackFxRouterUnavailableReason = '';
    private inputCaptureMuteGainNode: GainNode | null = null;
    private inputCaptureGeneration = 0;
    private nextInputCaptureSessionId = 1;
    private inputCaptureReady = false;
    private inputCaptureReadyGeneration = 0;
    private inputCaptureReadyEpoch: number | null = null;
    private inputCaptureWarmupReason = '';
    private inputCaptureUnavailableReason = '';
    public lastInputCaptureError: BrowserInputCaptureErrorDiagnostic | null = null;
    private closedAudioContextHandled = false;
    private readonly inputCaptureSessions = new Map<number, {
        readonly session: InputCaptureSession;
        readonly listener: (message: unknown) => void;
        retiring: boolean;
    }>();
    private readonly inputCaptureSlotWaiters = new Map<number, Set<{
        readonly inputGeneration: number;
        resolve: () => void;
        reject: (error: Error) => void;
        timeout: ReturnType<typeof setTimeout>;
    }>>();
    private readonly inputCaptureReadyWaiters = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();
    private readonly inputCaptureRewarmWaiters = new Set<{ resolve: () => void; reject: (error: Error) => void }>();
    private readonly trackFxApplyWaiters = new Map<string, {
        resolve: () => void; reject: (error: Error) => void; timeout: ReturnType<typeof setTimeout>;
        readonly enabled: boolean; readonly applyFrame: number; inputAck: boolean; trackAck: boolean;
    }>();
    private readonly trackFxApplyRequested = [true, true, true, true, true];
    private readonly trackFxApplyApplied = [true, true, true, true, true];
    private readonly trackFxApplyInputValue = [true, true, true, true, true];
    private readonly trackFxApplyTrackValue = [true, true, true, true, true];
    private readonly trackFxApplyRequestedRevision = [0, 0, 0, 0, 0];
    private readonly trackFxApplyInputRevision = [0, 0, 0, 0, 0];
    private readonly trackFxApplyTrackRevision = [0, 0, 0, 0, 0];
    private readonly trackFxApplySemanticRevision = [0, 0, 0, 0, 0];
    private readonly trackFxApplyFaulted = [false, false, false, false, false];
    private readonly trackFxApplyErrors = ['', '', '', '', ''];
    private readonly trackFxApplyQueues = new Map<number, Promise<unknown>>();
    private readonly inputCaptureRecycleMessage = {
        type: 'RECYCLE_CHUNK', trackIndex: 0, sessionId: 0, inputGeneration: 0, chunkIndex: 0,
        channels: [] as Float32Array[],
    };
    private readonly inputCaptureRecycleTransfers: Transferable[] = [new ArrayBuffer(0), new ArrayBuffer(0)];
    private readonly handleAudioContextStateChange = () => {
        if (this.isAudioContextClosed()) {
            this.handleClosedAudioContext();
            return;
        }
        // Suspended contexts are not output-ready. Publish both suspension and
        // resume transitions so the UI never advertises a live audio graph
        // while the browser has stopped its render thread.
        this.emitStatus();
    };
    private readonly transportBpmChangeListener = () => this.handleTransportBpmChange();
    private readonly wasmMasterPhaseChangeListener = () => this.wasmRack?.invalidateGrid();
    private transportBpmChangeSubscribed = false;

    // FX Chains & Mixing
    public inputFxChain: FXChain;
    public outputFxChain: FXChain;
    public trackMixNode: GainNode;
    private dryTrackMixGainNode: GainNode;
    private browserAutoRecSettings: BrowserAutoRecSettings = { ...DEFAULT_BROWSER_AUTO_REC };
    public getBrowserAutoRecSettings(): Readonly<BrowserAutoRecSettings> { return { ...this.browserAutoRecSettings }; }
    public setBrowserAutoRecSettings(settings: BrowserAutoRecSettings): void {
        assertBrowserAutoRecSettings(settings);
        for (const track of this.tracks) {
            if (track.autoRecArmed) void Promise.resolve(track.triggerStop()).catch(error => {
                this.lastError = error instanceof Error ? error.message : String(error);
                this.emitStatus();
            });
        }
        this.browserAutoRecSettings = { ...settings };
    }
    private browserBounceSettings: BrowserBounceSettings = normalizeBrowserBounceSettings();
    public getBrowserBounceSettings(): Readonly<BrowserBounceSettings> {
        return { bounceSw: this.browserBounceSettings.bounceSw, bounceIn: [...this.browserBounceSettings.bounceIn], bounceTrack: [...this.browserBounceSettings.bounceTrack] };
    }
    public getBrowserBounceSourceMask(destinationTrackIndex: number): number {
        return browserBounceSourceMask(this.browserBounceSettings, destinationTrackIndex);
    }
    public setBrowserBounceSettings(settings: BrowserBounceSettings): void {
        assertBrowserBounceSettings(settings);
        // The source mask is fixed for each capture session. Do not advertise
        // a new route as active until the current recording has finished.
        if (this.tracks.some(track => track.historyBusy || track.state === 'RECORDING' || track.state === 'OVERDUBBING')) {
            throw new Error('Finish or cancel recording and overdubbing before changing Bounce routing.');
        }
        this.browserBounceSettings = normalizeBrowserBounceSettings(settings);
    }
    private recordPlaySettings: BrowserMemoryConfiguration['recordPlay'] = { recAction: 'REC->PLAY', quantize: 'MEASURE' };
    public readonly rc505Midi: BrowserRc505Midi;
    private rc505Settings = defaultRc505Settings();
    private rc505Pending: Promise<void> | null = null;
    private rc505ClockQueued = false;
    private publishingWasmProject = false;
    private rc505ExternalClock = false;
    private rc505ExternalOrigin = -1;

    public getRc505Settings(): Rc505Settings | null {
        return this.wasmRack ? { ...this.rc505Settings, tracks: this.rc505Settings.tracks.map(track => ({ ...track })) } : null;
    }

    public getRc505MaxRecordSeconds(): number | null {
        return this.wasmRack ? BROWSER_WASM_LOOP_CAPACITY_SECONDS : null;
    }

    public hasPendingRc505Settings(): boolean {
        return !!this.rc505Pending || this.tracks.some(track => {
            const operation = track.wasmOperation;
            return operation?.operationStatus === 'scheduled' || track.pendingStopMode || operation?.tempoPending;
        });
    }

    public async setRc505Settings(settings: Rc505Settings): Promise<boolean> {
        if (!this.wasmRack) return false;
        const snapshot = unpackRc505Settings(packRc505Settings(settings));
        if (!snapshot) return false;
        await this.updateRc505Transport(snapshot);
        return true;
    }

    private adoptRc505Settings(settings: Rc505Settings): void {
        this.rc505Settings = settings;
        this.tracks.forEach((controller, index) => {
            const t = settings.tracks[index]!;
            const track = controller.track;
            track.startMode = t.startMode ? 'FADE' : 'IMMEDIATE';
            track.stopMode = t.stopMode === 2 ? 'LOOP' : t.stopMode ? 'FADE' : 'IMMEDIATE';
            const changed = (track.loopSyncSw === 'ON') !== Boolean(t.loopSync);
            track.loopSyncSw = t.loopSync ? 'ON' : 'OFF';
            track.tempoSyncSw = t.tempoSync ? 'ON' : 'OFF';
            const measure = browserMemoryMeasure(t.measure);
            if (track.measure.type !== measure.type || track.measure.value !== measure.value) track.measure = measure;
            if (changed) controller.updateSettings();
        });
    }

    public setRc505ExternalClock(active: boolean, originFrame?: number): void {
        const origin = !active ? -1 : originFrame ?? this.rc505ExternalOrigin;
        if (active === this.rc505ExternalClock && origin === this.rc505ExternalOrigin) return;
        this.rc505ExternalClock = active;
        this.rc505ExternalOrigin = origin;
        this.refreshRc505Clock();
    }

    public getExternalTempo(): number | null {
        return this.rc505ExternalClock ? Transport.getInstance().bpm : null;
    }

    public getRc505MidiClock(): { bpm: number; beat: number; frame: number; running: boolean } {
        const clock = this.wasmRack?.getClock();
        const frame = Math.round(this.context.currentTime * this.context.sampleRate);
        const bpm = clock?.bpm ?? Transport.getInstance().bpm;
        const beat = (clock?.beat ?? 0) + (frame - (clock?.frame ?? 0)) * bpm / (60 * this.context.sampleRate);
        const running = this.rhythmEngine.isRunning || this.tracks.some(({ state, track }) =>
            track.oneShot !== 'ON' && track.loopSyncSw === 'ON' &&
            (state === TrackState.PLAYING || state === TrackState.RECORDING ||
             state === TrackState.REC_FINISHING || state === TrackState.OVERDUBBING));
        return { bpm, beat, frame, running };
    }

    private rc505Clock(): BrowserRc505Clock {
        const transport = Transport.getInstance();
        const phase = this.rhythmEngine.measurePhaseSnapshot;
        const rhythm = this.rhythmEngine.isRunning && phase && this.isBrowserRhythmPhaseEpochCurrent(phase.epoch) ? phase : null;
        return {
            bpm: transport.bpm, beatsPerBar: rhythm ? rhythm.stepsPerBar / 4 : transport.quarterNotesPerMeasure,
            rhythmOrigin: this.rc505ExternalOrigin >= 0 ? this.rc505ExternalOrigin : rhythm?.originFrame ?? -1,
            externalClock: this.rc505ExternalClock,
        };
    }

    // Serialize read-modify-write commands so MIDI tempo updates cannot restore
    // the previous panel settings while a knob or REC edit awaits its receipt.
    private updateRc505Transport(settings?: Rc505Settings, patch?: RecordPlaySettingsPatch): Promise<void> {
        const rack = this.wasmRack;
        const send = async () => {
            if (!rack || this.wasmRack !== rack) throw new Error('The WASM rack changed.');
            const recordPlay = { recAction: patch?.recAction ?? this.recordPlaySettings.recAction,
                quantize: patch?.quantize ?? this.recordPlaySettings.quantize };
            const applied = await configureBrowserRc505(rack, settings ?? this.rc505Settings, recordPlay, this.rc505Clock());
            if (this.wasmRack !== rack) throw new Error('The WASM rack changed before settings were confirmed.');
            if (settings) this.adoptRc505Settings(applied);
            if (patch) this.recordPlaySettings = recordPlay;
        };
        const operation = this.rc505Pending ? this.rc505Pending.then(send, send) : send();
        this.rc505Pending = operation;
        const complete = () => {
            if (this.rc505Pending !== operation) return;
            this.rc505Pending = null;
            if (this.rc505ClockQueued) this.refreshRc505Clock();
        };
        void operation.then(complete, complete);
        return operation;
    }

    private refreshRc505Clock(): void {
        if (!this.wasmRack || this.context.state === 'closed' || this.publishingWasmProject) return;
        this.rc505ClockQueued = !!this.rc505Pending;
        if (this.rc505ClockQueued) return;
        const rack = this.wasmRack;
        void this.updateRc505Transport().catch(error => {
            if (this.wasmRack !== rack) return;
            this.lastError = error instanceof Error ? error.message : String(error);
            this.emitStatus();
        });
    }
    private midiClockSyncMode: BrowserMidiSyncMode = 'off';
    public getMidiClockSyncMode(): BrowserMidiSyncMode { return this.midiClockSyncMode; }
    public setMidiClockSyncMode(mode: BrowserMidiSyncMode): void { this.midiClockSyncMode = mode; }
    public getRecordPlaySettings(): RecordPlaySettings {
        return Object.freeze({ available: true, reason: '', ...this.recordPlaySettings, autoRecAvailable: true, bounceAvailable: true });
    }
    public isBrowserRhythmRunning(): boolean { return this.rhythmEngine.isRunning; }
    public getBrowserRhythmMeasurePhaseSnapshot() { return this.rhythmEngine.measurePhaseSnapshot; }
    public onBrowserRhythmPhaseChange(listener: () => void): () => void {
        return this.rhythmEngine.onMeasurePhaseChange(listener);
    }
    public isBrowserRhythmPhaseEpochCurrent(epoch: number): boolean {
        if (!Number.isSafeInteger(epoch) || epoch <= 0) return false;
        const phase = this.rhythmPhaseEpochView;
        const ticket = this.wantsWasmTransport ? Atomics.load(phase, 4) : 0;
        return Atomics.load(phase, 0) === epoch
            && (!this.wantsWasmTransport || (ticket > 0 && Atomics.load(phase, 5) === ticket));
    }
    public getBrowserRhythmPhaseInvalidation(): { reasonCode: number; frame: number } {
        const reasonCode = Atomics.load(this.rhythmPhaseEpochView, 1);
        const low = Atomics.load(this.rhythmPhaseEpochView, 2) >>> 0;
        const high = Atomics.load(this.rhythmPhaseEpochView, 3) >>> 0;
        return { reasonCode, frame: high * 0x1_0000_0000 + low };
    }
    public isBrowserTrackLoopSyncEnabled(trackId: number): boolean | null {
        const track = this.tracks.find((candidate) => candidate.track.id === trackId);
        return track ? track.track.loopSyncSw === 'ON' : null;
    }
    public setRecordPlaySettings(patch: RecordPlaySettingsPatch): void | Promise<void> {
        assertRecordPlaySettings(patch);
        if (this.tracks.some(track => track.state === 'RECORDING' || track.state === 'REC_FINISHING' || track.state === 'REC_STANDBY')) throw new Error('Finish or cancel recording before changing record/play settings');
        if (this.wasmRack) return this.updateRc505Transport(undefined, { ...patch });
        this.recordPlaySettings = { recAction: patch.recAction ?? this.recordPlaySettings.recAction, quantize: patch.quantize ?? this.recordPlaySettings.quantize };
    }
    // Lazily tap the actual buses. These analysers have no destination and are
    // never inserted in series with recording, monitoring or playback.
    private readonly mixerTaps = new Map<string, {
        sources: AudioNode[]; split: ChannelSplitterNode; left: AnalyserNode; right: AnalyserNode; samples: Float32Array<ArrayBuffer>;
    }>();

    private releaseMixerTap(channel: string): void {
        const tap = this.mixerTaps.get(channel);
        if (!tap) return;
        for (const source of tap.sources) {
            try { source.disconnect(tap.split); } catch { /* route already detached */ }
        }
        tap.split.disconnect();
        this.mixerTaps.delete(channel);
    }

    public getMixerSignal(channel: string): MixerSignal {
        if (this.context.state !== 'running') return {};
        const streamTrack = this.currentMediaStream?.getAudioTracks()[0];
        const sources: AudioNode[] = [];
        let gain = 1;
        let input: MixerSignal = {};
        if (channel === 'INPUT') {
            if (!streamTrack || streamTrack.readyState !== 'live' || !this.currentInputStream) {
                this.releaseMixerTap(channel);
                return {};
            }
            input = { source: streamTrack.id, inputLabel: inputStrip(streamTrack.label),
                muted: !streamTrack.enabled || streamTrack.muted, canMute: !streamTrack.muted };
            sources.push(this.currentInputStream);
        } else if (channel === 'RHYTHM') sources.push(this.rhythmEngine.outputNode);
        else if (channel === 'MASTER') sources.push(this.masterGainNode);
        else if (channel === 'MAIN') {
            sources.push(this.mainGainNode);
            if (this.wasmMixers) {
                sources.push(this.rhythmEngine.outputNode);
                gain = this.mainMixGain.value;
            }
        } else if (channel === 'LOOP') sources.push(this.sharedTrackFxJoinNode);
        else return {};
        let tap = this.mixerTaps.get(channel);
        if (!tap || tap.sources.length !== sources.length || sources.some((node, i) => node !== tap?.sources[i])) {
            this.releaseMixerTap(channel);
            const split = this.context.createChannelSplitter(2);
            const left = this.context.createAnalyser(), right = this.context.createAnalyser();
            left.fftSize = right.fftSize = 4096;
            split.connect(left, 0); split.connect(right, 1);
            for (const source of sources) source.connect(split);
            tap = { sources, split, left, right, samples: new Float32Array(left.fftSize) };
            this.mixerTaps.set(channel, tap);
        }
        const { samples } = tap;
        const peak = (node: AnalyserNode) => {
            node.getFloatTimeDomainData(samples);
            let value = 0;
            for (let i = 0; i < samples.length; i++) value = Math.max(value, Math.abs(samples[i]!));
            return value * gain;
        };
        return { ...input, ...meterSignal([peak(tap.left), peak(tap.right)],
            channel === 'INPUT' && streamTrack?.getSettings().channelCount === 1) };
    }

    public setMixerInputMute(muted: boolean): void {
        const tracks = this.deskRouter?.liveInputs.flatMap(c => c.stream.getAudioTracks()) ?? this.currentMediaStream?.getAudioTracks();
        if (!tracks?.length || tracks.some(t => t.readyState !== 'live' || t.muted))
            throw new Error('Selected audio input is unavailable.');
        if (this.deskRouter) this.deskRouter.setInputMute(muted);
        else for (const track of tracks) track.enabled = !muted;
        // Also silence any pending EQ state downstream of the muted media track.
        if (this.panelInput && this.currentInputStream) this.currentInputStream.gain.value = muted ? 0 : 1;
    }

    public getPanelValues(): readonly number[] | null {
        return this.isAudioContextClosed() ? null : this.panelValues.slice();
    }

    public setPanelValue(index: number, value: number): void {
        if (!Number.isInteger(index) || index < 0 || index >= PANEL_MIN.length ||
            !Number.isInteger(value) || value < PANEL_MIN[index]! || value > PANEL_MAX[index]! ||
            (index === 10 && value !== 0 && value < 20) || (index === 11 && value !== 0 && value < 630)) {
            throw new RangeError('Invalid Browser panel parameter or value.');
        }
        if (this.isAudioContextClosed()) throw new Error(CLOSED_AUDIO_CONTEXT_ERROR);
        if (this.panelValues[index] === value) return;
        this.panelValues[index] = value;
        const existing = index < 14 ? this.panelInput : this.panelMaster;
        if (existing) existing.node.port.postMessage(this.panelValues);
        else this.refreshPanelRoutes();
    }

    // Bypassed projects keep the original graph and pay no additional startup
    // fetch. Coalesce edits while loading and install only on the current input.
    private refreshPanelRoutes(): void {
        const v = this.panelValues;
        const input = !this.panelInput && this.currentMediaSource && this.currentInputStream && (v[0] || v[12] || v[13]);
        const master = !this.panelMaster && (!this.wantsWasmTransport || this.wasmMixers) && v[16] && (v[14] || v[15]);
        if ((!input && !master) || this.isAudioContextClosed()) return;
        if (!this.panelModuleReady) {
            this.panelLoading ??= this.loadAudioWorkletModule(PANEL_MODULE).then(() => {
                this.panelModuleReady = true;
                this.refreshPanelRoutes();
            }).catch((error: unknown) => this.panelFailed(error)).finally(() => { this.panelLoading = null; });
            return;
        }
        try {
            if (input) this.panelInput = this.installPanel(false);
            if (master) this.panelMaster = this.installPanel(true);
            if (this.lastError.startsWith('Browser panel bypassed. ')) {
                this.lastError = '';
                this.emitStatus();
            }
        } catch (error) {
            this.panelFailed(error);
        }
    }

    private installPanel(master: boolean): PanelRoute {
        // Keep capture, monitor, recorder and meter endpoints stable. In WASM
        // mode transfer final volume downstream of the tail, retaining the C++ sum.
        const output = master ? this.masterGainNode : this.currentInputStream!;
        const sources: AudioNode[] = master
            ? (this.wasmMixers ? [this.wasmMixers.master] : [this.mainGainNode, this.monitorGainNode!])
            : [this.currentMediaSource!];
        const trim = master ? null : this.context.createGain();
        const wasmGain = master ? this.wasmMixers?.outputGain : null;
        const node = new AudioWorkletNode(this.context, 'rc505-browser-panel-v1', {
            ...(master ? { outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit' } : {}),
            processorOptions: { master, values: this.panelValues },
        });
        node.onprocessorerror = () => this.panelFailed(new Error('Browser panel processor failed.'));
        const release = (restore: boolean) => {
            node.onprocessorerror = null;
            node.port.postMessage(null);
            node.port.close?.();
            node.disconnect();
            trim?.disconnect();
            if (!restore) return;
            if (trim) output.gain.value = trim.gain.value;
            if (wasmGain) {
                wasmGain.value = output.gain.value;
                output.gain.cancelScheduledValues(this.context.currentTime);
                output.gain.value = 1;
            }
            for (const source of sources) {
                disconnectAudioNodeIfConnected(source, trim ?? node);
                source.connect(output);
            }
        };
        try {
            if (trim) {
                trim.gain.value = output.gain.value;
                trim.connect(node);
                output.gain.cancelScheduledValues(this.context.currentTime);
                output.gain.value = this.currentMediaStream?.getAudioTracks()[0]?.enabled === false ? 0 : 1;
            } else if (wasmGain) {
                output.gain.value = wasmGain.value;
                wasmGain.cancelScheduledValues(this.context.currentTime);
                wasmGain.value = 1;
            }
            for (const source of sources) {
                source.connect(trim ?? node);
                source.disconnect(output);
            }
            node.connect(output);
            return { node, trim, release };
        } catch (error) {
            release(true);
            throw error;
        }
    }

    private panelFailed(error: unknown): void {
        this.panelInput?.release(true);
        this.panelMaster?.release(true);
        this.panelInput = this.panelMaster = null;
        this.panelValues = [...BROWSER_PANEL_DEFAULTS];
        this.lastError = 'Browser panel bypassed. ' + (error instanceof Error ? error.message : String(error));
        this.emitStatus();
    }

    public getMixerState(): MixerState {
        return mixerState([Math.round(this.mainMixGain.value * 100), Math.round(this.masterOutputGain.value * 100), ...this.tracks.map(track => track.track.playLevel)],
            Math.round(this.sharedTrackFxJoinNode?.gain?.value * 100),
            this.currentInputStream ? Math.round((this.panelInput?.trim ?? this.currentInputStream).gain.value * 100) : undefined);
    }
    public setMixerLevel(channel: MixerChannel, percent: number): void {
        assertMixerLevel(percent);
        if (channel === 'LOOP' || channel === 'INPUT') {
            const bus = channel === 'LOOP' ? this.sharedTrackFxJoinNode : this.panelInput?.trim ?? this.currentInputStream;
            if (!bus) throw new Error('The selected mixer bus is unavailable.');
            bus.gain.setValueAtTime(percent / 100, this.context.currentTime);
            if (channel === 'INPUT') this.inputGainValue = percent / 100;
            return;
        }
        const index = mixerChannelIndex(channel);
        if (index < 2) (index === 0 ? this.mainMixGain : this.masterOutputGain).setValueAtTime(percent / 100, this.context.currentTime);
        else { const track = this.tracks[index - 2]!; track.track.playLevel = percent; track.updateSettings(); }
        this.deskRouter?.refreshLevels();
    }
    public mainGainNode: GainNode;
    public masterGainNode: GainNode;
    public get masterOutputGain(): AudioParam { return this.panelMaster ? this.masterGainNode.gain : this.wasmMixers?.outputGain ?? this.masterGainNode.gain; }
    private get mainMixGain(): AudioParam { return this.wasmMixers?.mainGain ?? this.mainGainNode.gain; }
    private get monitorMixGain(): AudioParam { return this.wasmMixers?.monitorGain ?? this.monitorGainNode!.gain; }
    private performanceRecorder: BrowserPerformanceRecorder | null = null;

    private getPerformanceRecorder(): BrowserPerformanceRecorder {
        return this.performanceRecorder ??= new BrowserPerformanceRecorder(
            this.context, this.masterGainNode, url => this.loadAudioWorkletModule(url), () => this.emitStatus(),
        );
    }

    public getPerformanceRecordingStatus() {
        if (!this.performanceRecorder && !this.getUiStatus().ready) {
            return unavailablePerformanceRecorderStatus('Start Browser audio before recording the Master output.');
        }
        return this.getPerformanceRecorder().getStatus();
    }

    public async startPerformanceRecording(): Promise<void> {
        if (!this.getUiStatus().ready) throw new Error('Start Browser audio before recording the Master output.');
        await this.getPerformanceRecorder().start();
    }

    public async stopPerformanceRecording(): Promise<void> {
        if (!this.performanceRecorder) throw new Error('No performance recording is running.');
        await this.performanceRecorder.stop();
    }

    public async exportPerformanceWav(): Promise<Blob> {
        if (!this.performanceRecorder) throw new Error('Finish a performance recording before exporting WAV.');
        return this.performanceRecorder.exportWav();
    }

    /** Keep the confirmed software Master take available after a closed-context recovery. */
    public inheritPerformanceRecording(previous: BrowserAudioEngine): void {
        const source = previous.performanceRecorder;
        if (!source) return;
        source.interrupt('Browser output closed. Saved all confirmed performance frames.');
        this.getPerformanceRecorder().adoptTakeFrom(source);
    }

    /** Shared Track FX wet sum; each track gates its post-fader signal into this bus. */
    public sharedTrackFxInputBus: GainNode;
    /** Shared Track FX bypass sum, recombined with wet output before TrackMix. */
    public dryTrackFxMixBus: GainNode;
    public sharedTrackFxJoinNode: GainNode;

    // Rhythm Engine
    public rhythmEngine: RhythmEngine;

    public selectedInputDeviceId: string | null = null;
    public selectedOutputDeviceId: string | null = null;
    /** Last render-quantum size observed from the browser; 0 means not yet known. */
    public selectedBufferFrames: number = 0;
    public monitoringEnabled: boolean = false; // DEFAULT: FALSE to prevent feedback!
    private monitoringListeners = new Set<(enabled: boolean) => void>();
    private latencyListeners = new Set<(info: BrowserAudioLatencyInfo) => void>();
    private statusListeners = new Set<(status: BrowserAudioUiStatus) => void>();
    private midiInputListeners = new Set<(state: MidiInputState) => void>();
    private midiInputState: MidiInputState = 'disconnected';
    private readonly midiInput: MidiInputController;
    private initialized = false;
    private lastError = '';
    private inputState: 'not-requested' | 'requesting' | 'ready' | 'error' = 'not-requested';
    private inputError = '';
    private workletModulePromises = new Map<string, Promise<void>>();
    private fxWorkletModuleReady: Promise<void> | null = null;
    private fxWorkletGeneration = 0;
    private outputDspAlgorithmValue: BrowserFxAlgorithm | null = null;
    private outputDspWasmEffectId: string | undefined;
    private outputDspParametersValue: BrowserFxParameters = {};
    private outputDspEnabledValue = false;
    private recoveryAdoptionState: 'new' | 'prepared' | 'claimed' | 'adopted' = 'new';
    /** Stays pending across a partial output-runtime failure after AudioContext.resume(). */
    private recoveredOutputRuntimeReady = false;
    private preparedRecoverySnapshot: BrowserRecoverySnapshot | null = null;
    /** Real private A–D banks before TrackMix; legacy trackFxInstances stay postmix. */
    private perTrackFxChains: BrowserTrackFxChain[] = [];
    private inputFxAmounts: Array<number | null> = [null, null, null, null];
    private trackFxAmounts: Array<number | null> = [null, null, null, null];
    /** Explicit one-track source-transport overrides; they never enter shared A–D processing. */
    private trackLoopTransportOverrides = new Map<number, NativeLoopTransportConfig>();
    private handleTransportBpmChange(): void {
        const transport = Transport.getInstance();
        this.refreshRc505Clock();
        this.syncFxClock(transport.bpm, transport.quarterNotesPerMeasure);
        for (const track of this.tracks ?? []) track.refreshLoopTransportTempo();
    }

    private syncFxClock(bpm: number, quarterNotesPerMeasure: number): void {
        for (const bank of this.deskInserts ?? []) bank.syncFxClock(bpm, quarterNotesPerMeasure);
        const legacyTempo = new Set(['beat-repeat', 'beat-scatter', 'roll', 'beat-shift', 'pattern-slicer', 'step-slicer', 'isolator', 'reverse-delay', 'reverse-reverb', 'osc-bot', 'warp']);
        for (const fx of [...this.trackFxInstances, ...this.inputFxInstances]) {
            if (fx instanceof BrowserWorkletFX && (legacyTempo.has(fx.algorithm) || BROWSER_OFFICIAL_STREAM_KEYS[fx.algorithm])) fx.setParam('bpm', bpm);
            if (fx instanceof BrowserWorkletFX && BROWSER_OFFICIAL_STREAM_KEYS[fx.algorithm]) fx.setParam('quarterNotesPerMeasure', quarterNotesPerMeasure);
            if (fx instanceof BrowserAutoRiffFX) { fx.setParam('bpm', bpm); fx.setParam('quarterNotesPerMeasure', quarterNotesPerMeasure); }
        }
        for (const bank of this.perTrackFxChains ?? []) bank.setBpm(bpm);
    }

    public constructor(options: {
        context?: AudioContext;
        deferTransportBpmChangeSubscription?: boolean;
        loadDevicePreferences?: boolean;
        historyBudgetBytes?: number;
        trackTransport?: Transport;
    } = {}) {
        this.context = options.context ?? new AudioContext({
            latencyHint: 'interactive',
            sampleRate: 44100,
        });
        this.context.addEventListener?.('statechange', this.handleAudioContextStateChange);
        const historyBudget = options.historyBudgetBytes === undefined
            ? getBrowserPcmHistoryBudget(this)
            : createBrowserPcmHistoryBudget(this, options.historyBudgetBytes);

        this.midiInput = new MidiInputController(
            (event) => this.handleMidiNote(event),
            { onStateChange: (state) => {
                this.midiInputState = state;
                for (const listener of this.midiInputListeners) listener(state);
            } },
        );

        // Initialize SharedArrayBuffer
        this.sharedBuffer = new SharedArrayBuffer(1024);
        this.trackStates = new Int32Array(this.sharedBuffer, 0, 5);
        this.trackPositions = new Float32Array(this.sharedBuffer, 20, 5);
        // [epoch, reason code, absolute frame low word, frame high word].
        // Codes: 1 main configure, 2 main stop, 3 main invalidation, 4 processor error,
        // 5 worklet configure, 6 worklet stop, 7 timeline rewind, 8 timeline recovery,
        // 9 phase origin was missed.
        this.rhythmPhaseEpochBuffer = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT * (this.wantsWasmTransport ? 6 : 4));
        this.rhythmPhaseEpochView = new Int32Array(this.rhythmPhaseEpochBuffer);

        // Create monitor gain node (for software monitoring)
        this.monitorGainNode = this.context.createGain();
        this.monitorGainNode.gain.value = 0; // MUTED by default (SAFETY!)


        // Initialize FX Chains & Mixing
        this.inputFxChain = new FXChain(this.context);
        this.outputFxChain = new FXChain(this.context);
        this.trackMixNode = this.context.createGain();
        this.dryTrackMixGainNode = this.context.createGain();
        this.mainGainNode = this.context.createGain();
        this.masterGainNode = this.context.createGain();
        this.sharedTrackFxInputBus = this.context.createGain();
        this.dryTrackFxMixBus = this.context.createGain();
        this.sharedTrackFxJoinNode = this.context.createGain();

        // Track-only gates split post-fader playback into shared wet and dry
        // sums. Both paths rejoin before the existing global TrackMix/Pitch/output.
        this.sharedTrackFxInputBus.connect(this.trackMixNode);
        this.trackMixNode.connect(this.outputFxChain.input);
        this.outputFxChain.output.connect(this.sharedTrackFxJoinNode);
        this.dryTrackFxMixBus.connect(this.dryTrackMixGainNode);
        this.dryTrackMixGainNode.connect(this.sharedTrackFxJoinNode);
        this.sharedTrackFxJoinNode.connect(this.mainGainNode);
        this.mainGainNode.connect(this.masterGainNode);
        this.monitorGainNode.connect(this.masterGainNode);
        this.masterGainNode.connect(this.context.destination);
        this.inputFxChain.output.connect(this.monitorGainNode);

        const trackTransport = options.trackTransport ?? Transport.getInstance();

        // Initialize Rhythm Engine
        this.rhythmEngine = new RhythmEngine(this.context, () => this.emitStatus(), this.rhythmPhaseEpochBuffer,
            trackTransport, this.wantsWasmTransport);
        this.rhythmEngine.connect(this.mainGainNode);
        this.rhythmEngine.onMeasurePhaseChange(() => this.refreshRc505Clock());
        this.rc505Midi = new BrowserRc505Midi(this);

        // Initialize 5 tracks
        for (let i = 0; i < 5; i++) {
            const trackData = new Track(i + 1);
            const track = new TrackAudio(this, trackData, i, this.trackStates, this.trackPositions, historyBudget, trackTransport);
            track.installSharedTrackFxRouting(this.sharedTrackFxInputBus, this.dryTrackFxMixBus, true);
            const bank = new BrowserTrackFxChain(this.context, () => this.ensureFxWorkletModule(), () => this.emitStatus(), () => trackTransport.bpm, () => trackTransport.quarterNotesPerMeasure, (trackId) => this.tracks[trackId - 1]?.playbackSourceOutput ?? null);
            track.installTrackFxInsert(bank.input, bank.output);
            this.perTrackFxChains.push(bank);
            this.tracks.push(track);
        }

        // Load saved device preferences
        if (options.loadDevicePreferences !== false) this.loadDevicePreferences();
        if (!options.deferTransportBpmChangeSubscription) this.attachTransportBpmChangeSubscription();
    }

    /** Build the actual, stopped five-track graph from candidate-context PCM. */
    public async restoreRecoverySnapshot(snapshot: BrowserRecoverySnapshot): Promise<void> {
        if (this.recoveryAdoptionState !== 'new' || this.context.state !== 'suspended'
            || this.context.sampleRate !== snapshot.source.sampleRate || this.tracks.length !== 5
            || this.hasTransportBpmChangeSubscription() || this.currentMediaStream || this.currentInputStream
            || this.midiInputState !== 'disconnected') {
            throw new Error('Browser recovery graph must be a new, suspended, disconnected five-track engine.');
        }
        // Recovery promises to restore every authored Track FX route. Do not
        // publish a partially wired replacement when the required router
        // cannot be prepared; let the caller surface the failure and retain
        // the closed source engine for export/retry.
        if (snapshot.pcmHistoryBudget.limitBytes < 0 || !Number.isSafeInteger(snapshot.pcmHistoryBudget.limitBytes)
            || this.tracks.some((track) => track.historyBudgetBytes !== snapshot.pcmHistoryBudget.limitBytes)) {
            throw new Error('Candidate Browser engine did not receive the saved shared PCM history budget.');
        }
        if (snapshot.wasm) {
            await this.restoreClosedWasmRack(snapshot, snapshot.wasm);
        } else {
            const pcm = TrackAudio.restoreRecoverySnapshotsAtomically(this.tracks, snapshot.tracks);
            if (!pcm.ok) throw new Error(pcm.reason || 'Candidate Browser engine could not restore all five PCM/history snapshots.');
        }
        await this.ensureTrackFxApplyRouter();

        const rhythmApplied = this.rhythmEngine.setSettings({
            patternIndex: snapshot.rhythm.patternIndex,
            kitIndex: snapshot.rhythm.kitIndex,
            variation: snapshot.rhythm.variation as 'A' | 'B' | 'C',
            section: snapshot.rhythm.section as 'intro' | 'main' | 'fill' | 'ending',
            swingPercent: snapshot.rhythm.swingPercent,
            quantizeGrid: snapshot.rhythm.quantizeGrid as '1/16' | '1/8' | '1/4',
        });
        if (!rhythmApplied || this.rhythmEngine.isRunning) throw new Error('Candidate Browser rhythm settings could not be restored in stopped state.');
        this.rhythmEngine.setVolume(snapshot.rhythm.volumePercent);

        const restoreSharedBank = (location: 'input' | 'track', savedSlots: readonly BrowserRecoveryFxSlot[]) => {
            for (let index = 0; index < savedSlots.length; index += 1) {
                const saved = savedSlots[index]!;
                if (!saved.type) continue;
                this.setFxType(location, index, saved.type);
                const parameters: Record<string, number> = {};
                for (const [key, value] of Object.entries(saved.parameters)) {
                    if (key === 'bypassed' && saved.type.trim().toUpperCase() === 'SLICER') continue;
                    if (typeof value !== 'number' || !Number.isFinite(value)) {
                        throw new Error(`Candidate Browser ${location} ${saved.type} slot ${saved.slot} has a parameter that cannot be applied to its live adapter.`);
                    }
                    parameters[key] = value;
                }
                if (saved.amount !== null) this.setFxParam(location, index, saved.amount);
                if (Object.keys(parameters).length > 0) this.setFxNamedParameters(location, index, parameters);
                this.setFxActive(location, index, saved.active);
            }
        };
        restoreSharedBank('input', snapshot.fx.input);
        restoreSharedBank('track', snapshot.fx.sharedTrack);

        for (let trackIndex = 0; trackIndex < snapshot.fx.privateTracks.length; trackIndex += 1) {
            const trackId = trackIndex + 1;
            for (let slotIndex = 0; slotIndex < snapshot.fx.privateTracks[trackIndex]!.length; slotIndex += 1) {
                const saved = snapshot.fx.privateTracks[trackIndex]![slotIndex]!;
                if (!saved.type) continue;
                if (!this.setTrackFxType(trackId, slotIndex, saved.type)) {
                    throw new Error(`Candidate Browser Track ${trackId} slot ${saved.slot} rejected ${saved.type}.`);
                }
                if (saved.amount !== null && !this.setTrackFxParameter(trackId, slotIndex, saved.amount)) {
                    throw new Error(`Candidate Browser Track ${trackId} ${saved.type} rejected its saved amount.`);
                }
                const parameters: Record<string, number> = {};
                for (const [key, value] of Object.entries(saved.parameters)) {
                    if (typeof value !== 'number' || !Number.isFinite(value)) {
                        throw new Error(`Candidate Browser Track ${trackId} ${saved.type} slot ${saved.slot} has a non-numeric named parameter.`);
                    }
                    parameters[key] = value;
                }
                if (Object.keys(parameters).length > 0 && !this.setTrackFxNamedParameters(trackId, slotIndex, parameters)) {
                    throw new Error(`Candidate Browser Track ${trackId} ${saved.type} rejected its saved named parameters.`);
                }
                if (!this.setTrackFxActive(trackId, slotIndex, saved.active)) {
                    throw new Error(`Candidate Browser Track ${trackId} ${saved.type} rejected its saved active state.`);
                }
            }
        }
        await this.waitForRecoveryFxReady(snapshot);

        for (const override of snapshot.fx.sourceOverrides) {
            if (!isNativeLoopTransportConfig(override.config) || !this.setLoopTransport(override.trackId, override.config)) {
                throw new Error(`Candidate Browser Track ${override.trackId} rejected its saved source-reader override.`);
            }
        }

        if (snapshot.fx.outputDsp.algorithm !== null) {
            const configured = await this.setOutputDspFx(
                snapshot.fx.outputDsp.algorithm as BrowserFxAlgorithm,
                snapshot.fx.outputDsp.parameters as BrowserFxParameters,
                snapshot.fx.outputDsp.enabled,
            );
            if (!configured) throw new Error('Candidate Browser output DSP could not be created.');
        }

        for (const [index, saved] of (snapshot.wasm ? [] : snapshot.tracks).entries()) {
            const track = this.tracks[index]!;
            if (saved.pitch.mode === 'LIVE_MONO') {
                await track.setLiveMonoPitchEnabled(true, {
                    semitones: saved.pitch.liveMono.semitones,
                    minimumFrequencyHz: saved.pitch.liveMono.minimumFrequencyHz,
                    maximumFrequencyHz: saved.pitch.liveMono.maximumFrequencyHz,
                });
            } else if (saved.pitch.mode === 'LIVE_POLY') {
                await track.setLivePolyPitchEnabled(true, {
                    semitones: saved.pitch.livePoly.semitones,
                    playbackRate: saved.pitch.livePoly.playbackRate,
                    tonalityLimitHz: saved.pitch.livePoly.tonalityLimitHz,
                });
            }
        }
        this.restoreDisconnectedMidiTarget(snapshot.midi.target);
        this.trackMixNode.gain.setValueAtTime(snapshot.trackMixGainValue, this.context.currentTime);
        this.dryTrackMixGainNode.gain.setValueAtTime(snapshot.trackMixGainValue, this.context.currentTime);
        this.sharedTrackFxJoinNode?.gain?.setValueAtTime(snapshot.loopGainValue ?? 1, this.context.currentTime);
        this.inputGainValue = snapshot.inputGainValue ?? 1;
        this.mainMixGain.value = snapshot.mainGainValue;
        this.mainMixGain.setValueAtTime(snapshot.mainGainValue, this.context.currentTime);
        // AudioParam.value can continue reporting the intrinsic default while
        // a suspended context has a scheduled value at currentTime. Set the
        // immediate value too so the zero-gain invariant is observable and
        // remains in force if the context resumes before later setup.
        this.monitorMixGain.value = 0;
        this.monitorMixGain.setValueAtTime(0, this.context.currentTime);
        this.masterOutputGain.value = 0;
        this.masterOutputGain.setValueAtTime(0, this.context.currentTime);
        this.monitoringEnabled = false;
        if (this.context.state !== 'suspended') throw new Error('Candidate Browser AudioContext left the suspended state while restoring its graph.');
    }

    private async restoreClosedWasmRack(snapshot: BrowserRecoverySnapshot, source: NonNullable<BrowserRecoverySnapshot['wasm']>): Promise<void> {
        if (!this.wantsWasmTransport || this.wasmRack) throw new Error('The recovery context must use the C++ loop rack.');
        snapshot.tracks.forEach((saved, index) => this.tracks[index]!.prepareMemorySettings(saved).commit());
        source.trackFxApply.forEach((enabled, index) => {
            this.trackFxApplyRequested[index] = enabled;
            this.trackFxApplyApplied[index] = enabled;
        });
        this.recordPlaySettings = { ...source.recordPlay };
        this.browserAutoRecSettings = { ...source.autoRec };
        this.browserBounceSettings = normalizeBrowserBounceSettings(source.bounce);
        this.masterOutputGain.value = 0;
        await this.installWasmMixers();
        const rack = await BrowserWasmRack.create(this.context, BROWSER_WASM_LOOP_CAPACITY_SECONDS, true, true,
            this.rhythmPhaseEpochBuffer, {
                tracks: source.tracks,
                controls: snapshot.tracks.map((track, index) => ({
                    oneShot: track.settings.oneShot === 'ON',
                    reverse: track.isReverse,
                    dubMode: ['OVERDUB', 'REPLACE1', 'REPLACE2'].indexOf(track.settings.dubMode),
                    applyFx: source.trackFxApply[index]!,
                    source: wasmSourceSettings(track.sourceTransport, snapshot.transport.bpm),
                })),
            });
        try {
            const settings = source.rc505Settings === undefined
                ? browserMemoryRc505Settings({ ...this.captureMemoryConfiguration(), tracks: [...snapshot.tracks] })
                : unpackRc505Settings(source.rc505Settings);
            if (!settings) throw new Error('The recovery snapshot has invalid RC-505 settings.');
            const [numerator, denominator] = snapshot.transport.timeSignature;
            const applied = await configureBrowserRc505(rack, settings, source.recordPlay,
                { bpm: snapshot.transport.bpm, beatsPerBar: numerator * 4 / denominator },
                snapshot.tracks.map(track => track.originalRecordingBpm ?? 0));
            let expectedHistoryBytes = 0;
            const confirmed = source.tracks.map(({ state: saved }, index) => {
                const actual = rack.getTrack(index);
                expectedHistoryBytes += saved.historyBytes + saved.markBytes;
                if (!actual || actual.frames !== saved.frames || actual.state !== (saved.frames ? 2 : 0) ||
                    actual.historyBytes !== saved.historyBytes || actual.markBytes !== saved.markBytes ||
                    actual.canUndo !== saved.canUndo || actual.canRedo !== saved.canRedo ||
                    actual.hasMark !== saved.hasMark || actual.markGeneration !== saved.markGeneration ||
                    actual.committedOverdub !== saved.committedOverdub || actual.pitch.mode !== saved.pitch.mode ||
                    actual.sourceMode !== saved.sourceMode || actual.originalBpm !== (snapshot.tracks[index]!.originalRecordingBpm ?? 0) ||
                    actual.pitch.mode !== 0 && actual.pitch.semitones !== saved.pitch.semitones) {
                    throw new Error(`The C++ recovery rack did not confirm track ${index + 1}.`);
                }
                return actual;
            });
            if (expectedHistoryBytes !== snapshot.pcmHistoryBudget.retainedBytes ||
                confirmed.some(track => track.totalHistoryBytes !== expectedHistoryBytes) ||
                this.context.state !== 'suspended') {
                throw new Error('The C++ recovery rack did not confirm the stopped project and its history budget.');
            }
            this.inputFxChain.output.connect(rack.node, 0, 1);
            this.rhythmEngine.outputNode.connect(rack.node, 0, 2);
            this.tracks.forEach((track, index) => {
                rack.node.connect(track.playbackSourceOutput, index, 0);
                track.adoptRecoveredWasmTrack(rack, confirmed[index]!, snapshot.tracks[index]!);
            });
            this.wasmRack = rack;
            this.adoptRc505Settings(applied);
            this.observeWasmRack(rack);
        } catch (error) {
            disconnectAudioNodeIfConnected(this.inputFxChain.output, rack.node);
            disconnectAudioNodeIfConnected(this.rhythmEngine.outputNode, rack.node);
            rack.dispose();
            throw error;
        }
    }

    private async waitForRecoveryFxReady(snapshot: BrowserRecoverySnapshot, restoredTransportOwnsClock = false): Promise<void> {
        const deadline = Date.now() + 12_000;
        while (true) {
            const privateStatuses = this.getTrackFxStatus();
            const sharedStatuses = [
                this.getSharedFxRecoverySnapshot('input'),
                this.getSharedFxRecoverySnapshot('track'),
            ];
            const error = [...privateStatuses.flatMap((bank) => bank.slots), ...sharedStatuses.flat()]
                .find((slot) => slot.state === 'error');
            if (error) throw new Error(`Candidate Browser FX ${error.type ?? error.slot} failed readiness: ${error.error ?? 'unknown error'}.`);
            const loading = [...privateStatuses.flatMap((bank) => bank.slots), ...sharedStatuses.flat()]
                .some((slot) => slot.state === 'loading');
            if (!loading) break;
            if (Date.now() >= deadline) throw new Error('Candidate Browser FX readiness timed out; old PCM remains available.');
            await new Promise<void>((resolve) => setTimeout(resolve, 10));
        }
        const comparable = (slots: readonly BrowserRecoveryFxSlot[]) => restoredTransportOwnsClock ? slots.map(slot => {
            // Older Memory files omit the default meter or include the clock
            // of the project they were converted from. Transport owns both.
            const { bpm, quarterNotesPerMeasure, ...parameters } = slot.parameters;
            return { ...slot, parameters };
        }) : slots;
        const privateActual = this.perTrackFxChains.map(bank => comparable(bank.getRecoverySnapshot()));
        if (rc505MemoryContentKey(privateActual) !== rc505MemoryContentKey(snapshot.fx.privateTracks.map(comparable))) {
            throw new Error('Candidate Browser per-track FX parameters differ from the saved acknowledged configuration.');
        }
        for (const location of ['input', 'track'] as const) {
            const actual = comparable(this.getSharedFxRecoverySnapshot(location));
            const expected = comparable(location === 'input' ? snapshot.fx.input : snapshot.fx.sharedTrack);
            if (rc505MemoryContentKey(actual) !== rc505MemoryContentKey(expected)) {
                const index = actual.findIndex((slot, i) => rc505MemoryContentKey(slot) !== rc505MemoryContentKey(expected[i]));
                const observed = actual[index], saved = expected[index];
                const fields = observed && saved ? (Object.keys(observed) as (keyof BrowserRecoveryFxSlot)[])
                    .filter(key => rc505MemoryContentKey(observed[key]) !== rc505MemoryContentKey(saved[key])) : [];
                throw new Error(`Candidate Browser ${location} FX differ from the saved acknowledged configuration${observed ? ` at ${observed.slot} (${fields.join(', ')})` : ''}.`);
            }
        }
    }

    private restoreDisconnectedMidiTarget(target: BrowserRecoverySnapshot['midi']['target']): void {
        this.midiInput.disconnect();
        this.midiInputState = 'disconnected';
        this.clearMidiTargetState();
        this.midiRoutingMode = 'legacy-broadcast';
        if (!target) return;
        const slotIndex = this.slotIndex(target.slot as BrowserMidiInputTarget['slot']);
        if (slotIndex < 0) throw new Error('Saved Browser MIDI target has an invalid slot.');
        if ((target.effectId === 'osc_voc_m' || target.effectId === 'hrm_auto_m') && Number.isInteger(target.trackId) && target.trackId! > 0) {
            const bank = target.path === 'track' ? this.getPerTrackFxChain(target.trackId!) : undefined;
            const effectId = target.effectId;
            if (!bank?.canReceiveMidiNotes(slotIndex, effectId)) throw new Error('Saved Browser private MIDI target is not ready in the candidate graph.');
            this.selectedTrackMidiTarget = { trackId: target.trackId!, slotIndex, effectId };
            this.midiRoutingMode = effectId === 'hrm_auto_m' ? 'private-track-hrm-auto' : 'private-track-osc-voc';
            return;
        }
        if (target.effectId === 'hrm_auto_m' && (target.path === 'input' || target.path === 'track')) {
            const effect = (target.path === 'input' ? this.inputFxInstances : this.trackFxInstances)[slotIndex];
            if (!(effect instanceof BrowserHrmAutoFX) || !effect.processorReady || effect.error) {
                throw new Error('Saved Browser shared HRM AUTO MIDI target is not ready in the candidate graph.');
            }
            this.selectedHrmAutoMidiTarget = { path: target.path, slot: target.slot as BrowserMidiInputTarget['slot'], effect };
            this.midiRoutingMode = 'hrm-auto';
            return;
        }
        throw new Error('Saved Browser MIDI target is unsupported by the recovery graph.');
    }

    /**
     * Recovery candidates are prepared against a private suspended context and
     * must not observe the shared Transport until the facade publishes them.
     * This explicit, idempotent hook makes that ownership boundary reversible.
     */
    public attachTransportBpmChangeSubscription(): void {
        if (this.transportBpmChangeSubscribed) return;
        Transport.getInstance().on('bpm-change', this.transportBpmChangeListener);
        Transport.getInstance().on('time-signature-change', this.transportBpmChangeListener);
        Transport.getInstance().on('master-phase-change', this.wasmMasterPhaseChangeListener);
        this.transportBpmChangeSubscribed = true;
    }

    public detachTransportBpmChangeSubscription(): void {
        if (!this.transportBpmChangeSubscribed) return;
        Transport.getInstance().off('bpm-change', this.transportBpmChangeListener);
        Transport.getInstance().off('time-signature-change', this.transportBpmChangeListener);
        Transport.getInstance().off('master-phase-change', this.wasmMasterPhaseChangeListener);
        this.transportBpmChangeSubscribed = false;
    }

    /**
     * Retire a successfully replaced, already-closed engine. Track PCM and
     * history buffers deliberately remain on the retired object for export;
     * only context-bound graph ownership and global subscriptions are released.
     */
    public retireAfterRecoveryAdoption(): void {
        this.assertRetirableAfterRecoveryAdoption();
        this.detachTransportBpmChangeSubscription();
        this.rc505Midi.dispose();
        this.context.removeEventListener?.('statechange', this.handleAudioContextStateChange);
        this.midiInput.disconnect();
        for (const track of this.tracks) track.dispose();
        for (const key of this.mixerTaps.keys()) this.releaseMixerTap(key);
        this.rhythmEngine.dispose();
        for (const bank of this.perTrackFxChains) bank.dispose();
        for (const effect of this.inputFxInstances) effect?.dispose?.();
        for (const effect of this.trackFxInstances) effect?.dispose?.();
        this.inputFxChain.dispose();
        this.outputFxChain.dispose();
        if (this.outputDspFxNode) {
            this.outputDspFxNode.port.onmessage = null;
            this.outputDspFxNode.onprocessorerror = null;
            try { this.outputDspFxNode.disconnect(); } catch { /* old context is closed */ }
            try { this.outputDspFxNode.port.close(); } catch { /* already closed */ }
            this.outputDspFxNode = null;
        }
        if (this.trackFxRouterNode) {
            this.trackFxRouterNode.port.onmessage = null;
            this.trackFxRouterNode.onprocessorerror = null;
            try { this.trackFxRouterNode.disconnect(); } catch { /* old context is closed */ }
            try { this.trackFxRouterNode.port.close(); } catch { /* already closed */ }
            this.trackFxRouterNode = null;
        }
        if (this.wasmMixers) {
            for (const node of [this.wasmMixers.tracks, this.wasmMixers.buses, this.wasmMixers.master]) {
                try { disposeBrowserWasmMixer(node); } catch { /* old context is closed */ }
            }
            this.wasmMixers = null;
        }
        try { this.monitorGainNode?.disconnect(); } catch { /* old context is closed */ }
        try { this.trackMixNode.disconnect(); } catch { /* old context is closed */ }
        try { this.dryTrackMixGainNode.disconnect(); } catch { /* old context is closed */ }
        try { this.sharedTrackFxInputBus.disconnect(); } catch { /* old context is closed */ }
        try { this.dryTrackFxMixBus.disconnect(); } catch { /* old context is closed */ }
        try { this.sharedTrackFxJoinNode.disconnect(); } catch { /* old context is closed */ }
        try { this.masterGainNode.disconnect(); } catch { /* old context is closed */ }
        // Do not clear tracks or their history budget: the caller owns this
        // retired object until it no longer needs PCM export/diagnostics.
    }

    public assertRetirableAfterRecoveryAdoption(): void {
        if (this.context.state !== 'closed') {
            throw new Error('An old Browser engine can be retired only after its AudioContext is closed.');
        }
        if (this.tracks.length !== 5) throw new Error('Old Browser engine does not own all five PCM tracks.');
        for (const track of this.tracks) track.assertRetirableAfterContextClosed();
    }

    public hasTransportBpmChangeSubscription(): boolean {
        return this.transportBpmChangeSubscribed;
    }

    /** Return false if a closed-engine snapshot changed while recovery prepared. */
    public isRecoverySnapshotCurrent(snapshot: BrowserRecoverySnapshot): boolean {
        if (this.context.state !== 'closed') return false;
        try {
            const current = this.getRecoverySnapshot();
            if (snapshot.schemaVersion !== current.schemaVersion
                || snapshot.source.sampleRate !== current.source.sampleRate
                || snapshot.source.inputDevicePreference !== current.source.inputDevicePreference
                || snapshot.source.outputDevicePreference !== current.source.outputDevicePreference
                || snapshot.source.lastObservedRenderBlockFrames !== current.source.lastObservedRenderBlockFrames
                || JSON.stringify(snapshot.transport) !== JSON.stringify(current.transport)
                || JSON.stringify(snapshot.rhythm) !== JSON.stringify(current.rhythm)
                || JSON.stringify(snapshot.fx) !== JSON.stringify(current.fx)
                || JSON.stringify(snapshot.midi) !== JSON.stringify(current.midi)
                || snapshot.monitoringWasEnabled !== current.monitoringWasEnabled
                || snapshot.outputGainValue !== current.outputGainValue
                || snapshot.mainGainValue !== current.mainGainValue
                || snapshot.trackMixGainValue !== current.trackMixGainValue
                || (snapshot.inputGainValue ?? 1) !== (current.inputGainValue ?? 1)
                || (snapshot.loopGainValue ?? 1) !== (current.loopGainValue ?? 1)
                || JSON.stringify(snapshot.recoveryPolicy) !== JSON.stringify(current.recoveryPolicy)
                || snapshot.pcmHistoryBudget.retainedBytes !== current.pcmHistoryBudget.retainedBytes
                || snapshot.pcmHistoryBudget.limitBytes !== current.pcmHistoryBudget.limitBytes
                || snapshot.tracks.length !== current.tracks.length) return false;
            if (!!snapshot.wasm !== !!current.wasm) return false;
            if (snapshot.wasm && current.wasm) {
                const { tracks: saved, ...savedSettings } = snapshot.wasm;
                const { tracks: actual, ...actualSettings } = current.wasm;
                if (JSON.stringify(savedSettings) !== JSON.stringify(actualSettings) || saved.some((track, index) => {
                    const next = actual[index];
                    if (!next || track.historyFlags !== next.historyFlags || track.undoFirstFrame !== next.undoFirstFrame ||
                        track.undoCapacityFrames !== next.undoCapacityFrames || track.markGeneration !== next.markGeneration ||
                        track.state.revision !== next.state.revision) return true;
                    return (['pcm', 'undoPcm', 'markPcm'] as const).some(key => track[key].buffer !== next[key].buffer ||
                        track[key].byteOffset !== next[key].byteOffset || track[key].length !== next[key].length);
                })) return false;
            }
            return snapshot.tracks.every((saved, index) => {
                const now = current.tracks[index];
                if (!now || saved.buffer !== now.buffer || saved.history.buffer !== now.history.buffer
                    || (saved.mark?.buffer ?? null) !== (now.mark?.buffer ?? null)) return false;
                const emptyMark = { buffer: null, committedOverdub: false, retainedBytes: 0 } as const;
                const strip = (track: typeof saved) => ({
                    ...track,
                    buffer: null,
                    history: { ...track.history, buffer: null },
                    mark: { ...(track.mark ?? emptyMark), buffer: null },
                });
                return JSON.stringify(strip(saved)) === JSON.stringify(strip(now));
            });
        } catch {
            return false;
        }
    }

    /** Validate and mute a fully materialized, unpublished recovery engine. */
    public prepareRecoveryAdoption(snapshot: BrowserRecoverySnapshot): void {
        if (this.recoveryAdoptionState === 'claimed' || this.recoveryAdoptionState === 'adopted') {
            throw new Error('Recovery engine ownership has already been claimed or adopted.');
        }
        if (this.recoveryAdoptionState === 'prepared') {
            if (this.preparedRecoverySnapshot === snapshot) return;
            throw new Error('Recovery engine is already prepared for a different snapshot.');
        }
        if (this.context.state !== 'suspended' || this.context.sampleRate !== snapshot.source.sampleRate) {
            throw new Error('Recovery engine must use the saved sample rate in a suspended AudioContext.');
        }
        const savedControls = snapshot.wasm?.rc505Settings;
        if (savedControls && (!this.wasmRack ||
            !packRc505Settings(this.rc505Settings).every((value, index) => value === savedControls[index]))) {
            throw new Error('Recovery engine playback settings differ from the closed project.');
        }
        if (this.tracks.length !== 5 || this.tracks.some((track, index) => {
            const saved = snapshot.tracks[index];
            if (!saved || track.historyBusy) return true;
            const current = track.getRecoverySnapshot();
            const savedMark = saved.mark ?? { buffer: null, committedOverdub: false, retainedBytes: 0 };
            const currentMark = current.mark ?? { buffer: null, committedOverdub: false, retainedBytes: 0 };
            return current.buffer !== saved.buffer || current.history.buffer !== saved.history.buffer
                || (currentMark.buffer ?? null) !== (savedMark.buffer ?? null)
                || current.state !== (saved.buffer || snapshot.wasm?.tracks[index]?.pcm.length ? TrackState.STOPPED : TrackState.EMPTY)
                || current.isReverse !== saved.isReverse
                || JSON.stringify(current.settings) !== JSON.stringify(saved.settings)
                || JSON.stringify(current.pitch) !== JSON.stringify(saved.pitch)
                || JSON.stringify(current.sourceTransport) !== JSON.stringify(saved.sourceTransport)
                || JSON.stringify({ ...current.history, buffer: null }) !== JSON.stringify({ ...saved.history, buffer: null })
                || JSON.stringify({ ...currentMark, buffer: null }) !== JSON.stringify({ ...savedMark, buffer: null });
        })) {
            throw new Error('Recovery engine does not contain the complete stopped five-track PCM/history snapshot.');
        }
        const transport = Transport.getInstance();
        if (transport.bpm !== snapshot.transport.bpm
            || transport.timeSignature[0] !== snapshot.transport.timeSignature[0]
            || transport.timeSignature[1] !== snapshot.transport.timeSignature[1]
            || transport.masterTrackId !== snapshot.transport.masterTrackId
            || transport.masterLoopLengthSamples !== snapshot.transport.masterLoopLengthSamples
            || transport.measureLength !== snapshot.transport.measureLength) {
            throw new Error('Recovery engine transport does not match the still-current project snapshot.');
        }
        const candidatePrivateFx = this.perTrackFxChains.map((bank) => bank.getRecoverySnapshot());
        const candidateSourceOverrides = Array.from(this.trackLoopTransportOverrides.entries())
            .map(([trackId, config]) => ({ trackId, config }));
        const candidateMidiTarget = this.selectedTrackMidiTarget
            ? { path: 'track', slot: ['A', 'B', 'C', 'D'][this.selectedTrackMidiTarget.slotIndex] ?? 'A',
                effectId: this.selectedTrackMidiTarget.effectId, trackId: this.selectedTrackMidiTarget.trackId }
            : this.selectedHrmAutoMidiTarget
                ? { path: this.selectedHrmAutoMidiTarget.path, slot: this.selectedHrmAutoMidiTarget.slot,
                    effectId: 'hrm_auto_m', trackId: null }
                : null;
        const mismatched = [
            ['Rhythm', this.rhythmEngine.getRecoverySnapshot(), snapshot.rhythm],
            ['per-track FX', candidatePrivateFx, snapshot.fx.privateTracks],
            ['Input FX', this.getSharedFxRecoverySnapshot('input'), snapshot.fx.input],
            ['Track FX', this.getSharedFxRecoverySnapshot('track'), snapshot.fx.sharedTrack],
            ['source reader', candidateSourceOverrides, snapshot.fx.sourceOverrides],
            ['output DSP', {
                algorithm: this.outputDspAlgorithmValue, parameters: this.outputDspParametersValue, enabled: this.outputDspEnabledValue,
            }, snapshot.fx.outputDsp],
            ['MIDI target', candidateMidiTarget, snapshot.midi.target],
        ].find(([, observed, saved]) => rc505MemoryContentKey(observed) !== rc505MemoryContentKey(saved));
        if (mismatched) throw new Error(`Recovery engine ${mismatched[0]} does not match the prepared snapshot.`);
        if (this.rhythmEngine.isRunning || this.monitoringEnabled || this.currentMediaStream || this.currentInputStream
            || this.inputCaptureNode || this.midiInputState !== 'disconnected') {
            throw new Error('Recovery engine must remain stopped, muted, disconnected from input and MIDI, and free of capture nodes.');
        }
        if (this.hasTransportBpmChangeSubscription()) {
            throw new Error('Recovery engine subscribed to shared Transport before adoption; discard this candidate and prepare it with deferred subscription.');
        }
        // The context is suspended, so these zeroes cannot produce an audible
        // transition. Keep it muted until an explicit user-activation resume.
        this.monitorMixGain.value = 0;
        this.monitorMixGain.setValueAtTime(0, this.context.currentTime);
        this.masterOutputGain.value = 0;
        this.masterOutputGain.setValueAtTime(0, this.context.currentTime);
        this.mainMixGain.value = snapshot.mainGainValue;
        this.mainMixGain.setValueAtTime(snapshot.mainGainValue, this.context.currentTime);
        this.trackMixNode.gain.setValueAtTime(snapshot.trackMixGainValue, this.context.currentTime);
        this.dryTrackMixGainNode.gain.setValueAtTime(snapshot.trackMixGainValue, this.context.currentTime);
        this.sharedTrackFxJoinNode?.gain?.setValueAtTime(snapshot.loopGainValue ?? 1, this.context.currentTime);
        this.inputGainValue = snapshot.inputGainValue ?? 1;
        this.selectedInputDeviceId = snapshot.source.inputDevicePreference;
        this.selectedOutputDeviceId = snapshot.source.outputDevicePreference;
        this.preparedRecoverySnapshot = snapshot;
        this.recoveryAdoptionState = 'prepared';
    }

    public claimRecoveryAdoption(snapshot: BrowserRecoverySnapshot): boolean {
        if (this.recoveryAdoptionState !== 'prepared' || this.preparedRecoverySnapshot !== snapshot) return false;
        this.recoveryAdoptionState = 'claimed';
        return true;
    }

    public releaseRecoveryAdoptionClaim(): void {
        if (this.recoveryAdoptionState === 'claimed') this.recoveryAdoptionState = 'prepared';
    }

    public completeRecoveryAdoption(): boolean {
        if (this.recoveryAdoptionState !== 'claimed') return false;
        this.recoveryAdoptionState = 'adopted';
        return true;
    }

    public getRecoveryAdoptionState(): 'new' | 'prepared' | 'claimed' | 'adopted' {
        return this.recoveryAdoptionState;
    }

    public isRecoveryAwaitingUserResume(): boolean {
        return this.recoveryAdoptionState === 'adopted'
            && !this.recoveredOutputRuntimeReady
            && this.context.state !== 'closed';
    }

    private restoringAuthorizedInput = false;

    public async init(options?: { restoreAuthorizedInput: boolean } | (() => readonly AudioBuffer[])) {
        const prepareInitialLoops = typeof options === 'function' ? options : undefined;
        if (this.isAudioContextClosed()) {
            this.handleClosedAudioContext();
            throw new Error(CLOSED_AUDIO_CONTEXT_ERROR);
        }
        if (this.initialized) {
            if (prepareInitialLoops) throw new Error('Initial loops require a new Browser runtime.');
            await this.resumeFromUserActivation();
            return;
        }

        try {
            this.restoringAuthorizedInput = typeof options !== 'function' && !!options?.restoreAuthorizedInput;
            // On reload a suspended context may only resume after the saved input
            // is live. Manual startup still consumes the click synchronously.
            if (!this.restoringAuthorizedInput) await this.resumeFromUserActivation();
            // Resume within the trusted gesture before generating any preview PCM.
            const loops = prepareInitialLoops?.();
            if (loops && (this.wasmRack || loops.length !== this.tracks.length ||
                loops.some(loop => !loop.length || loop.sampleRate !== this.context.sampleRate ||
                    (loop.numberOfChannels !== 1 && loop.numberOfChannels !== 2)))) {
                throw new Error('Initial loops require five buffers matching the new Browser runtime.');
            }
            await this.initializeOutputRuntime(loops);
            if (loops && !this.wantsWasmTransport) {
                const loaded = TrackAudio.restoreProjectBuffersAtomically(this.tracks, loops, undefined, 'memory-boundary');
                if (!loaded.ok) throw new Error(loaded.reason);
            }

            if (this.deskGraph) await this.installDeskRouting(this.deskGraph);
            else if (this.selectedInputDeviceId || this.restoringAuthorizedInput) {
                try {
                    await this.setInputDevice(this.selectedInputDeviceId || '');
                } catch {
                    // A denied or unavailable microphone must not disable Browser output.
                }
            }

            if (!this.deskGraph && this.selectedOutputDeviceId) {
                await this.setOutputDevice(this.selectedOutputDeviceId);
            }

            this.initialized = true;
            // A disconnected desk must stay silent. Wait for a gesture or a
            // late saved route without starting a 15 s user-activation timeout.
            if (this.restoringAuthorizedInput && this.context.state !== 'running') await this.context.resume();
            this.lastError = '';
            this.emitLatencyInfo();
            this.emitStatus();
        } catch (error) {
            this.initialized = false;
            this.lastError = this.isAudioContextClosed()
                ? CLOSED_AUDIO_CONTEXT_ERROR
                : error instanceof Error ? error.message : String(error);
            this.emitStatus();
            if (this.isAudioContextClosed()) throw new Error(CLOSED_AUDIO_CONTEXT_ERROR);
            throw error;
        } finally {
            this.restoringAuthorizedInput = false;
        }
    }

    /**
     * Resume and initialize only the recovered output graph. Saved input
     * preference is deliberately not auto-connected; a later explicit UI
     * action requests microphone access.
     */
    public async initializeRecoveredOutputFromUserActivation(): Promise<void> {
        if (!this.isRecoveryAwaitingUserResume()) {
            throw new Error('Recovered Browser output is not waiting for its explicit user-activation resume.');
        }
        try {
            // Resume synchronously from this trusted click before any
            // worklet-module awaits can consume the browser activation. If a
            // previous attempt resumed successfully but module setup failed,
            // retry only the output setup; never fall through to init(), which
            // may reconnect the saved microphone preference.
            if (this.context.state !== 'running') await this.resumeFromUserActivation();
            await this.initializeOutputRuntime();
            if (this.deskGraph) await this.installDeskRouting(this.deskGraph);
            else if (this.selectedOutputDeviceId) {
                if (!('setSinkId' in this.context)) {
                    this.lastError = 'Recovered audio is using the browser default output because this browser cannot restore the saved output device.';
                } else {
                    try {
                        await this.setOutputDevice(this.selectedOutputDeviceId);
                    } catch (error) {
                        // A stale output-device ID must not strand the recovered
                        // project muted. Keep the setting visible as a warning,
                        // use the browser's current sink, and let the user pick
                        // another device from Audio Settings.
                        this.lastError = `Recovered audio is using the browser default output; the saved output device could not be selected: ${error instanceof Error ? error.message : String(error)}`;
                    }
                }
            }
            this.initialized = true;
            this.recoveredOutputRuntimeReady = true;
            this.emitLatencyInfo();
            this.emitStatus();
        } catch (error) {
            this.initialized = false;
            this.lastError = this.isAudioContextClosed()
                ? CLOSED_AUDIO_CONTEXT_ERROR
                : error instanceof Error ? error.message : String(error);
            this.emitStatus();
            throw error;
        }
    }

    private async initializeOutputRuntime(initialLoops?: readonly AudioBuffer[]): Promise<void> {
        if (this.wantsWasmTransport && !this.wasmMixers) await this.installWasmMixers();
        this.refreshPanelRoutes();
        if (this.wantsWasmTransport && !this.wasmRack) {
            // A fixed preview needs only its own phrase duration. The staging
            // processor holds frame zero until every PCM slice is committed.
            const capacity = initialLoops ? Math.ceil(Math.max(...initialLoops.map(loop => loop.length)) /
                this.context.sampleRate) : BROWSER_WASM_LOOP_CAPACITY_SECONDS;
            const rack = await BrowserWasmRack.create(this.context, capacity, true, !!initialLoops, this.rhythmPhaseEpochBuffer);
            try {
                if (initialLoops) {
                    const loaded = await rack.importProjectPcm(this.context, initialLoops, () => {
                        if (this.isAudioContextClosed()) throw new Error(CLOSED_AUDIO_CONTEXT_ERROR);
                    });
                    if (initialLoops.some((loop, i) => loaded[i]?.frames !== loop.length || loaded[i]?.state !== 2)) {
                        throw new Error('The C++ loop rack did not confirm all initial phrases.');
                    }
                }
                const applied = await configureBrowserRc505(rack, this.rc505Settings, this.recordPlaySettings, this.rc505Clock());
                this.inputFxChain.output.connect(rack.node, 0, 1);
                this.rhythmEngine.outputNode.connect(rack.node, 0, 2);
                this.currentInputStream?.connect(rack.node, 0, 0);
                for (const track of this.tracks) track.attachWasmTransport(rack);
                this.wasmRack = rack;
                this.adoptRc505Settings(applied);
                this.observeWasmRack(rack);
            } catch (error) {
                disconnectAudioNodeIfConnected(this.inputFxChain.output, rack.node);
                disconnectAudioNodeIfConnected(this.rhythmEngine.outputNode, rack.node);
                if (this.currentInputStream) disconnectAudioNodeIfConnected(this.currentInputStream, rack.node);
                rack.dispose();
                throw error;
            }
        }
        // These modules do not depend on one another. Loading them in series
        // made first activation pay every fetch/compile delay in turn (and
        // could spend up to 75s in their independent 15s deadlines). Start
        // them together, while retaining the required/optional distinctions
        // and the same fail-closed setup for the output path.
        const [looper, inputCapture, trackIo, blockMeter, trackFxRouter] = await Promise.allSettled([
            this.loadAudioWorkletModule('/worklets/looper-processor.js'),
            this.loadAudioWorkletModule('/worklets/browser-input-capture.js'),
            this.ensureTrackIoWorkletModule(),
            this.loadAudioWorkletModule('/worklets/browser-block-meter.js'),
            this.ensureTrackFxApplyRouter(),
        ]);
        if (looper.status === 'rejected') throw looper.reason;
        if (inputCapture.status === 'fulfilled') {
            this.inputCaptureUnavailableReason = '';
        } else {
            // Keep the established per-track recorder available if this
            // optional shared-tap worklet cannot load; TrackAudio reports
            // that it is using the higher-latency path.
            this.inputCaptureUnavailableReason = inputCapture.reason instanceof Error
                ? inputCapture.reason.message : String(inputCapture.reason);
        }
        if (trackIo.status === 'rejected') throw trackIo.reason;
        if (blockMeter.status === 'rejected') throw blockMeter.reason;
        if (trackFxRouter.status === 'rejected') {
            this.trackFxRouterUnavailableReason = trackFxRouter.reason instanceof Error
                ? trackFxRouter.reason.message : String(trackFxRouter.reason);
        }

        if (this.workletNode) return;
        const meterNode = new AudioWorkletNode(this.context, 'rc505-browser-block-meter', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [2],
            channelCount: 2,
            channelCountMode: 'explicit',
            channelInterpretation: 'speakers',
        });
        meterNode.port.onmessage = (event: MessageEvent) => {
            const message = event.data as { type?: string; frames?: number } | null;
            if (message?.type === 'render-quantum-shape' && Number.isInteger(message.frames)
                && (message.frames ?? 0) > 0 && message.frames !== this.selectedBufferFrames) {
                this.selectedBufferFrames = message.frames as number;
                this.emitLatencyInfo();
            }
        };
        try {
            this.masterGainNode.disconnect();
            this.masterGainNode.connect(meterNode);
            if (!this.deskGraph) meterNode.connect(this.context.destination);
            this.workletNode = meterNode;
        } catch (error) {
            meterNode.port.onmessage = null;
            meterNode.disconnect();
            this.masterGainNode.disconnect();
            this.masterGainNode.connect(this.context.destination);
            throw error;
        }
    }

    private async installWasmMixers(): Promise<void> {
        const { tracks, buses, master } = await createBrowserWasmMixers(this.context);
        const monitor = this.monitorGainNode!;
        const rhythm = this.rhythmEngine.outputNode;
        const program = this.mainGainNode;
        const output = this.masterGainNode;
        const mainGain = master.parameters.get('main');
        const monitorGain = master.parameters.get('monitor');
        const outputGain = master.parameters.get('output');
        try {
            if (!mainGain || !monitorGain || !outputGain) throw new Error('The Browser WASM master mixer controls are unavailable.');
            mainGain.value = program.gain.value;
            monitorGain.value = monitor.gain.value;
            outputGain.value = output.gain.value;
            for (const track of this.tracks) track.installWasmFader(tracks);
            buses.connect(this.sharedTrackFxInputBus, 0, 0);
            buses.connect(this.dryTrackFxMixBus, 1, 0);
            program.connect(master, 0, 0);
            rhythm.connect(master, 0, 1);
            monitor.connect(master, 0, 2);
            master.connect(output);
            program.disconnect(output);
            rhythm.disconnect(program);
            monitor.disconnect(output);
            for (const lane of [program, monitor, output]) {
                lane.gain.cancelScheduledValues(this.context.currentTime);
                lane.gain.value = 1;
            }
            monitorGain.setTargetAtTime(this.monitoringEnabled ? 1 : 0, this.context.currentTime, 0.01);
            this.wasmMixers = { tracks, buses, master, mainGain, monitorGain, outputGain };
        } catch (error) {
            for (const track of this.tracks) track.removeWasmFader();
            disconnectAudioNodeIfConnected(program, master);
            disconnectAudioNodeIfConnected(rhythm, master);
            disconnectAudioNodeIfConnected(monitor, master);
            program.connect(output);
            rhythm.connect(program);
            monitor.connect(output);
            for (const node of [tracks, buses, master]) disposeBrowserWasmMixer(node);
            throw error;
        }
        tracks.onprocessorerror = buses.onprocessorerror = master.onprocessorerror = () => {
            this.lastError = 'The Browser WASM mixer stopped unexpectedly.';
            this.emitStatus();
        };
    }

    private connectTrackFxRouterOutputs(router: AudioWorkletNode): void {
        const buses = this.wasmMixers?.buses;
        for (let track = 0; track < this.tracks.length; track++) {
            if (buses) {
                router.connect(buses, track * 2, track * 2);
                router.connect(buses, track * 2 + 1, track * 2 + 1);
            } else {
                router.connect(this.sharedTrackFxInputBus, track * 2, 0);
                router.connect(this.dryTrackFxMixBus, track * 2 + 1, 0);
            }
        }
    }

    private async ensureTrackFxApplyRouter(): Promise<void> {
        if (this.trackFxRouterNode) return;
        if (typeof AudioWorkletNode === 'undefined') throw new Error('AudioWorkletNode is unavailable for per-track shared Track FX routing.');
        await this.loadAudioWorkletModule('/worklets/browser-track-fx-router.js');
        const node = new AudioWorkletNode(this.context, 'rc505-track-fx-router', {
            numberOfInputs: 5,
            numberOfOutputs: 10,
            outputChannelCount: [2, 2, 2, 2, 2, 2, 2, 2, 2, 2],
            channelCount: 2,
            channelCountMode: 'explicit',
            channelInterpretation: 'speakers',
            processorOptions: { trackCount: 5, initialTrackFxApply: this.trackFxApplyApplied.slice() },
        });
        try {
            this.connectTrackFxRouterOutputs(node);
            for (const track of this.tracks) {
                track.installSharedTrackFxRouter(node);
            }
        } catch (error) {
            try { node.disconnect(); } catch { /* unpublished router */ }
            for (let index = 0; index < this.tracks.length; index += 1) {
                this.tracks[index]!.installSharedTrackFxRouting(
                    this.sharedTrackFxInputBus, this.dryTrackFxMixBus, this.trackFxApplyApplied[index]!,
                );
            }
            throw error;
        }
        node.port.onmessage = (event: MessageEvent) => this.handleTrackFxRouterMessage(event.data);
        node.onprocessorerror = () => {
            if (this.trackFxRouterNode !== node) return;
            this.trackFxRouterUnavailableReason = 'The Browser per-track Track FX router worklet stopped unexpectedly.';
            node.port.onmessage = null;
            try { node.disconnect(); } catch { /* processor failed */ }
            this.trackFxRouterNode = null;
            for (let index = 0; index < this.tracks.length; index += 1) {
                try {
                    this.tracks[index]!.installSharedTrackFxRouting(
                        this.sharedTrackFxInputBus, this.dryTrackFxMixBus, this.trackFxApplyApplied[index]!,
                    );
                } catch (error) {
                    this.trackFxApplyFaulted[index] = true;
                    this.trackFxApplyErrors[index] = error instanceof Error ? error.message : String(error);
                }
            }
            for (let index = 0; index < 5; index += 1) {
                this.trackFxApplyFaulted[index] = true;
                this.trackFxApplyErrors[index] ||= this.trackFxRouterUnavailableReason;
            }
            this.rejectAllTrackFxApplyWaiters(new Error(this.trackFxRouterUnavailableReason));
            this.emitStatus();
        };
        this.trackFxRouterNode = node;
        this.trackFxRouterUnavailableReason = '';
    }

    /** Resume the Browser output graph from an explicit user gesture. */
    public async resumeFromUserActivation(): Promise<void> {
        if (this.isAudioContextClosed()) {
            this.handleClosedAudioContext();
            throw new Error(CLOSED_AUDIO_CONTEXT_ERROR);
        }
        if (this.context.state === 'running') return;
        try {
            await resumeAudioContextWithTimeout(this.context);
            if (this.isAudioContextClosed()) throw new Error(CLOSED_AUDIO_CONTEXT_ERROR);
            this.emitStatus();
        } catch (error) {
            this.lastError = this.isAudioContextClosed()
                ? CLOSED_AUDIO_CONTEXT_ERROR
                : error instanceof Error ? error.message : String(error);
            this.emitStatus();
            if (this.isAudioContextClosed()) throw new Error(CLOSED_AUDIO_CONTEXT_ERROR);
            throw error;
        }
    }

    /** Load Browser overdub/loopback worklets without introducing a main-thread fallback. */
    public async ensureTrackIoWorkletModule(): Promise<void> {
        if (!this.context.audioWorklet || typeof AudioWorkletNode === 'undefined') {
            throw new Error('AudioWorklet is unavailable in this browser context');
        }
        await this.loadAudioWorkletModule('/worklets/browser-track-io.js');
    }

    /**
     * Put one selected clean-room DSP stage on the real Browser master-output
     * path. The stage is per-engine and replaces the previous DSP selection;
     * existing input/track FX graphs remain intact. The call returns false for
     * contexts that cannot provide AudioWorklet rather than silently using a
     * main-thread fallback.
     */
    public async setOutputDspFx(
        algorithm: BrowserFxAlgorithm,
        parameters: BrowserFxParameters = {},
        enabled = true,
    ): Promise<boolean> {
        if (!this.context.audioWorklet || typeof AudioWorkletNode === 'undefined') return false;

        const generation = ++this.fxWorkletGeneration;
        const { node, effectId } = await this.prepareOutputDspStage(algorithm, parameters, enabled);
        if (generation !== this.fxWorkletGeneration) {
            node.port.close?.();
            return false;
        }

        const output = this.sharedTrackFxJoinNode;
        const previous = this.outputDspFxNode;
        if (previous) {
            output.disconnect(previous);
            previous.disconnect();
            previous.port.close?.();
        } else {
            output.disconnect(this.mainGainNode);
        }
        output.connect(node);
        node.connect(this.mainGainNode);
        this.outputDspFxNode = node;
        this.outputDspWasmEffectId = effectId;
        this.outputDspAlgorithmValue = algorithm;
        this.outputDspParametersValue = { ...parameters };
        this.outputDspEnabledValue = enabled;
        node.onprocessorerror = () => {
            if (this.outputDspFxNode !== node) return;
            this.lastError = `Browser output DSP ${algorithm} processor failed after installation.`;
            this.emitStatus();
        };
        return true;
    }

    private async prepareOutputDspStage(algorithm: BrowserFxAlgorithm, parameters: BrowserFxParameters, enabled: boolean): Promise<{
        node: AudioWorkletNode; effectId: string | undefined;
    }> {
        const effectId = cppFxWorkletEffectId(algorithm);
        const wasm = effectId ? await loadCppFxWorklet(this.context) : null;
        if (!wasm) await this.ensureFxWorkletModule();

        const wireParameters = effectId ? cppFxParameters(effectId, parameters) : parameters;
        const node = new AudioWorkletNode(this.context, wasm ? 'rc505-cpp-wasm-fx' : 'rc505-fx-processor', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [2],
            channelCount: 2,
            channelCountMode: 'explicit',
            processorOptions: {
                algorithm,
                sampleRate: this.context.sampleRate,
                parameters: wireParameters,
                bypassed: !enabled,
                ...(wasm ? { module: wasm, effectId } : {}),
            },
        });

        // The muted readiness edge keeps the new processor out of the live mix.
        let readinessSink: GainNode | null = null;
        try {
            readinessSink = this.context.createGain();
            readinessSink.gain.value = 0;
            readinessSink.connect(this.context.destination);
            node.connect(readinessSink);
            await this.waitForOutputDspReady(node, algorithm, wireParameters);
        } catch (error) {
            node.port.close?.();
            throw error;
        } finally {
            try { if (readinessSink) disconnectAudioNodeIfConnected(node, readinessSink); } catch { /* unpublished node */ }
            try { readinessSink?.disconnect(); } catch { /* unpublished sink */ }
        }
        return { node, effectId };
    }

    private waitForOutputDspReady(
        node: AudioWorkletNode,
        algorithm: BrowserFxAlgorithm,
        parameters: BrowserFxParameters,
    ): Promise<void> {
        const timeoutMs = 12_000;
        return new Promise<void>((resolve, reject) => {
            const previousMessage = node.port.onmessage;
            const previousProcessorError = node.onprocessorerror;
            let settled = false;
            let timeout: ReturnType<typeof setTimeout>;
            const cleanup = () => {
                clearTimeout(timeout);
                node.port.onmessage = previousMessage;
                node.onprocessorerror = previousProcessorError;
            };
            const finish = (error?: Error) => {
                if (settled) return;
                settled = true;
                cleanup();
                if (error) reject(error);
                else resolve();
            };
            timeout = setTimeout(() => finish(new Error(`Browser output DSP ${algorithm} did not acknowledge configuration within ${timeoutMs} ms.`)), timeoutMs);
            node.port.onmessage = (event: MessageEvent<unknown>) => {
                const message = event.data as { type?: unknown; message?: unknown; parameterKeys?: unknown } | null;
                if (message?.type === 'error') {
                    finish(new Error(typeof message.message === 'string' ? message.message : `Browser output DSP ${algorithm} rejected its configuration.`));
                    return;
                }
                if (message?.type !== 'configure-ack') return;
                const expectedKeys = Object.keys(parameters).sort();
                const receivedKeys = Array.isArray(message.parameterKeys)
                    ? message.parameterKeys.filter((key): key is string => typeof key === 'string').sort()
                    : [];
                if (receivedKeys.length !== expectedKeys.length
                    || receivedKeys.some((key, index) => key !== expectedKeys[index])) {
                    finish(new Error(`Browser output DSP ${algorithm} acknowledged a different parameter set.`));
                    return;
                }
                finish();
            };
            node.onprocessorerror = () => finish(new Error(`Browser output DSP ${algorithm} processor failed before readiness.`));
            try { node.port.postMessage({ type: 'configure', parameters }); }
            catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
        });
    }

    /** Bypass/activate the current output DSP with a short click-free ramp. */
    public setOutputDspFxEnabled(enabled: boolean, rampFrames = this.selectedBufferFrames || 128): void {
        if (this.outputDspFxNode) this.outputDspEnabledValue = enabled;
        this.outputDspFxNode?.port.postMessage({
            type: 'set-bypass',
            value: !enabled,
            rampFrames: Math.max(0, Math.floor(rampFrames)),
        });
    }

    /** Smoothly update parameters on the currently selected output algorithm. */
    public configureOutputDspFx(parameters: BrowserFxParameters): void {
        if (!this.outputDspFxNode) return;
        this.outputDspParametersValue = { ...this.outputDspParametersValue, ...parameters };
        const effectId = this.outputDspWasmEffectId;
        this.outputDspFxNode.port.postMessage({ type: 'configure', parameters: effectId ? cppFxParameters(effectId, parameters) : parameters });
    }

    // ========================================
    // DEVICE ENUMERATION
    // ========================================

    /**
     * Get list of available audio input and output devices
     */
    public async getDevices(): Promise<{ inputs: MediaDeviceInfo[], outputs: MediaDeviceInfo[] }> {
        let permissionStream: MediaStream | null = null;
        try {
            // Request permissions first
            permissionStream = await getUserMediaWithTimeout(navigator.mediaDevices, { audio: true });

            const devices = await navigator.mediaDevices.enumerateDevices();

            const inputs = devices.filter(d => d.kind === 'audioinput');
            const outputs = devices.filter(d => d.kind === 'audiooutput');

            console.log(`Found ${inputs.length} input devices, ${outputs.length} output devices`);

            return { inputs, outputs };
        } catch (error) {
            console.error('Failed to enumerate devices:', error);
            return { inputs: [], outputs: [] };
        } finally {
            permissionStream?.getTracks().forEach(track => track.stop());
        }
    }

    // ========================================
    // INPUT DEVICE MANAGEMENT
    // ========================================

    /**
     * Set input device (microphone)
     * SAFETY: Automatically disconnects old stream to prevent feedback
     */
    public async setInputDevice(deviceId: string) {
        if (this.deskGraph) throw new Error('Select the input device on the wiring desk.');
        if (this.isAudioContextClosed()) {
            this.handleClosedAudioContext();
            throw new Error(CLOSED_AUDIO_CONTEXT_ERROR);
        }
        const requestGeneration = ++this.inputDeviceRequestGeneration;
        console.log(`\n?? Switching input device to: ${deviceId}`);
        this.inputState = 'requesting';
        this.inputError = '';
        this.emitStatus();

        try {
            const stream = await this.requestInputStream(deviceId);
            if (!this.isCurrentInputDeviceRequest(requestGeneration)) {
                this.stopInputMediaStream(stream);
                return;
            }
            const replaced = await this.replaceInputStream(stream, requestGeneration, deviceId || null);
            if (!replaced || !this.isCurrentInputDeviceRequest(requestGeneration)) return;
            this.inputState = 'ready';
            this.inputError = '';

            console.log('  ? New input device connected');
            console.log(`  ??  Monitoring: ${this.monitoringEnabled ? 'ENABLED' : 'DISABLED (SAFE)'}\n`);

        } catch (error) {
            if (!this.isCurrentInputDeviceRequest(requestGeneration)) return;
            if (deviceId && this.shouldFallbackToDefaultInput(error)) {
                console.warn('  Requested input device is unavailable or overconstrained. Falling back to the default microphone.');
                try {
                    const fallbackStream = await this.requestInputStream('');
                    if (!this.isCurrentInputDeviceRequest(requestGeneration)) {
                        this.stopInputMediaStream(fallbackStream);
                        return;
                    }
                    const replaced = await this.replaceInputStream(fallbackStream, requestGeneration, null);
                    if (!replaced || !this.isCurrentInputDeviceRequest(requestGeneration)) return;
                    this.inputState = 'ready';
                    this.inputError = '';
                    this.monitoringListeners.forEach(listener => listener(this.monitoringEnabled));
                    this.emitLatencyInfo();
                    this.emitStatus();
                    console.log('  ? Default input device connected');
                    return;
                } catch (fallbackError) {
                    if (!this.isCurrentInputDeviceRequest(requestGeneration)) return;
                    this.inputState = this.hasLiveInputStream() ? 'ready' : 'error';
                    this.inputError = fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
                    this.emitStatus();
                    console.error('Failed to set default input device after fallback:', fallbackError);
                    throw fallbackError;
                }
            }
            if (!this.isCurrentInputDeviceRequest(requestGeneration)) return;
            this.inputState = this.hasLiveInputStream() ? 'ready' : 'error';
            this.inputError = error instanceof Error ? error.message : String(error);
            this.emitStatus();
            console.error('Failed to set input device:', error);
            throw error;
        }

        if (!this.isCurrentInputDeviceRequest(requestGeneration)) return;
        this.monitoringListeners.forEach(listener => listener(this.monitoringEnabled));
        this.emitLatencyInfo();
        this.emitStatus();
    }

    // ========================================
    // OUTPUT DEVICE MANAGEMENT
    // ========================================

    /**
     * Set output device (speakers/headphones)
     */
    public async setOutputDevice(deviceId: string) {
        if (this.deskGraph) throw new Error('Select the output device on the wiring desk.');
        console.log(`\n?? Switching output device to: ${deviceId}`);

        try {
            // Use setSinkId if available (Chrome/Edge)
            if ('setSinkId' in this.context) {
                await (this.context as any).setSinkId(deviceId);
                this.selectedOutputDeviceId = deviceId;
                this.saveDevicePreferences();
                console.log('  ? Output device changed\n');
            } else {
                console.warn('  ??  setSinkId not supported in this browser\n');
            }
        } catch (error) {
            console.error('Failed to set output device:', error);
            throw error;
        }

        this.emitLatencyInfo();
    }

    // ========================================
    // FX CONTROL INTERFACE
    // ========================================

    // ========================================
    // DYNAMIC FX ROUTING (Phase 5b)
    // ========================================

    // FX Instances for Input and Track (4 slots each: A, B, C, D)
    private inputFxInstances: (FXBase | null)[] = [null, null, null, null];
    private trackFxInstances: (FXBase | null)[] = [null, null, null, null];
    private officialFxParameterOverrides = new WeakMap<FXBase, Record<string, number>>();
    private inputFxTypes: (string | null)[] = [null, null, null, null];
    private trackFxTypes: (string | null)[] = [null, null, null, null];
    private inputFxActive: boolean[] = [false, false, false, false];
    /** Track-bank transport FX use TrackAudio readers; their shared postmix worklets stay bypassed. */
    private trackFxActive: boolean[] = [false, false, false, false];

    /** Targeted methods never dispatch to the compatible legacy shared postmix bank. */
    public setTrackFxType(trackId: number, slotIndex: number, type: string): boolean {
        const bank = this.getPerTrackFxChain(trackId);
        if (!bank) return false;
        const selected = this.selectedTrackMidiTarget;
        if (selected?.trackId === trackId && selected.slotIndex === slotIndex) {
            const currentType = bank.getStatus(trackId).slots[slotIndex]?.type ?? '';
            if (currentType.toUpperCase() !== type.trim().toUpperCase()) this.disconnectMidiInput();
        }
        return bank.setType(slotIndex, type);
    }

    public setTrackFxParameter(trackId: number, slotIndex: number, value: number): boolean {
        return this.getPerTrackFxChain(trackId)?.setParameter(slotIndex, value) ?? false;
    }

    public setTrackFxNamedParameters(trackId: number, slotIndex: number, parameters: Record<string, number>): boolean {
        return this.getPerTrackFxChain(trackId)?.setNamedParameters(slotIndex, parameters) ?? false;
    }

    public setTrackFxActive(trackId: number, slotIndex: number, active: boolean): boolean {
        if (active === false && this.selectedTrackMidiTarget?.trackId === trackId
            && this.selectedTrackMidiTarget.slotIndex === slotIndex) this.disconnectMidiInput();
        return this.getPerTrackFxChain(trackId)?.setActive(slotIndex, active) ?? false;
    }

    public getTrackFxStatus(trackId?: number): BrowserTrackFxStatus[] {
        if (trackId !== undefined) {
            const bank = this.getPerTrackFxChain(trackId);
            return bank ? [bank.getStatus(trackId)] : [];
        }
        return (this.perTrackFxChains ?? []).map((bank, index) => bank.getStatus(index + 1));
    }

    public getSharedFxSnapshot(location: 'input' | 'track'): readonly (BrowserRecoveryFxSlot & {
        readonly applied?: ReturnType<BrowserWorkletFX['getAppliedParameterSnapshot']>;
        readonly requestedRevision?: number;
    })[] {
        // Render receipts belong to the current worklet only, never to a saved patch.
        const instances = location === 'input' ? this.inputFxInstances : this.trackFxInstances;
        return Object.freeze(this.getSharedFxRecoverySnapshot(location).map((slot, index) => {
            const fx = instances[index];
            if (!(fx instanceof BrowserWorkletFX) || fx.sourceAwareLoopTransport) return slot;
            return Object.freeze({ ...slot, applied: fx.getAppliedParameterSnapshot(), requestedRevision: fx.requestedRevision });
        }));
    }

    private getSharedFxRecoverySnapshot(location: 'input' | 'track'): readonly BrowserRecoveryFxSlot[] {
        const instances = location === 'input' ? this.inputFxInstances : this.trackFxInstances;
        const types = location === 'input' ? this.inputFxTypes : this.trackFxTypes;
        const active = location === 'input' ? this.inputFxActive : this.trackFxActive;
        return Object.freeze(instances.map((effect, index) => {
            const parameters = effect?.getParameterSnapshot?.();
            const effectState = effect as (FXBase & { processorReady?: boolean; error?: string }) | null;
            const error = effectState?.error || null;
            return Object.freeze({
                slot: ['A', 'B', 'C', 'D'][index] as BrowserRecoveryFxSlot['slot'],
                type: types[index] ?? null,
                requestedType: null,
                active: Boolean(active[index]),
                requestedActive: null,
                state: !effect ? 'empty' as const : error ? 'error' as const
                    : effectState?.processorReady === false ? 'loading' as const : 'ready' as const,
                amount: (location === 'input' ? this.inputFxAmounts : this.trackFxAmounts)?.[index] ?? null,
                parameters: copyRecoveryFxParameters(parameters),
                parametersCaptured: Boolean(parameters),
                error,
            });
        }));
    }

    /**
     * Captures the complete reconstructable Browser configuration without stopping audio, copying
     * PCM, or changing ownership. It is a preparation contract only; it cannot transfer DSP history
     * or authorize a microphone reconnect.
     */
    public getRecoverySnapshot(): BrowserRecoverySnapshot {
        if (this.context.state !== 'closed') {
            throw new Error('Browser recovery snapshots are available only after the old AudioContext has closed.');
        }
        if (this.tracks.length !== 5 || this.perTrackFxChains.length !== 5) {
            throw new Error('Browser recovery snapshot requires the complete five-track A–D graph.');
        }
        const transport = Transport.getInstance();
        const transportRevision = transport.projectMutationRevision;
        if (transportRevision >= Number.MAX_SAFE_INTEGER) {
            throw new Error('Browser recovery snapshot is unavailable because the transport revision is exhausted.');
        }
        if (this.tracks.some((track) => track.historyBusy)) {
            throw new Error('Finish recording, overdubbing, clearing, or history work on every track before capturing Browser recovery.');
        }
        const historyBudget = Object.freeze({
            retainedBytes: this.tracks[0]!.historyTotalRetainedBytes,
            limitBytes: this.tracks[0]!.historyBudgetBytes,
        });
        const outputGainValue = this.masterOutputGain.value;
        const mainGainValue = this.mainMixGain.value;
        const trackMixGainValue = this.trackMixNode.gain.value;
        const inputGainValue = this.inputGainValue ?? 1;
        const loopGainValue = this.sharedTrackFxJoinNode?.gain?.value ?? 1;
        if (!Number.isFinite(this.context.sampleRate) || this.context.sampleRate <= 0
            || !Number.isFinite(inputGainValue) || !Number.isFinite(loopGainValue)
            || !Number.isFinite(outputGainValue) || !Number.isFinite(mainGainValue) || !Number.isFinite(trackMixGainValue)) {
            throw new Error('Browser recovery snapshot was not captured because the audio graph contains invalid rate or gain values.');
        }
        if (this.tracks.some((track) => track.historyTotalRetainedBytes !== historyBudget.retainedBytes
            || track.historyBudgetBytes !== historyBudget.limitBytes)) {
            throw new Error('Browser recovery snapshot was not captured because the five tracks do not share one consistent PCM history budget.');
        }
        const projectRevisions = this.tracks.map(track => track.projectRevision);
        const tracks = Object.freeze(this.tracks.map((track) => track.getRecoverySnapshot()));
        const wasmTracks = this.wasmRack?.captureClosedTracks();
        const trackFxApply = wasmTracks ? this.getTrackFxApply() : null;
        if (trackFxApply?.some(gate => gate.pending || gate.controlFaulted)) {
            throw new Error('Recovery needs confirmed Track FX routing on all five tracks.');
        }
        const trackFx = Object.freeze(this.perTrackFxChains.map((bank) => bank.getRecoverySnapshot()));
        const transportSnapshot = Object.freeze({
            bpm: transport.bpm,
            timeSignature: Object.freeze([...transport.timeSignature] as [number, number]),
            state: transport.state,
            masterTrackId: transport.masterTrackId,
            masterLoopLengthSamples: transport.masterLoopLengthSamples,
            measureLength: transport.measureLength,
            projectMutationRevision: transportRevision,
        });
        const rhythm = this.rhythmEngine.getRecoverySnapshot();
        const sourceOverrides = Object.freeze(Array.from(this.trackLoopTransportOverrides.entries())
            .map(([trackId, config]) => Object.freeze({ trackId, config: Object.freeze({ ...config }) })));
        const selectedTarget = this.selectedTrackMidiTarget
            ? Object.freeze({
                path: 'track', slot: ['A', 'B', 'C', 'D'][this.selectedTrackMidiTarget.slotIndex] ?? 'A',
                effectId: this.selectedTrackMidiTarget.effectId, trackId: this.selectedTrackMidiTarget.trackId,
            })
            : this.selectedHrmAutoMidiTarget
                ? Object.freeze({ path: this.selectedHrmAutoMidiTarget.path, slot: this.selectedHrmAutoMidiTarget.slot, effectId: 'hrm_auto_m', trackId: null })
                : null;
        const snapshot: BrowserRecoverySnapshot = Object.freeze({
            schemaVersion: 4,
            source: Object.freeze({
                contextState: this.context.state,
                sampleRate: this.context.sampleRate,
                inputDevicePreference: this.selectedInputDeviceId,
                outputDevicePreference: this.selectedOutputDeviceId,
                lastObservedRenderBlockFrames: this.selectedBufferFrames,
            }),
            transport: transportSnapshot,
            rhythm,
            tracks,
            ...(wasmTracks && trackFxApply ? { wasm: Object.freeze({
                tracks: wasmTracks,
                rc505Settings: packRc505Settings(this.rc505Settings),
                allocatedLoopBytes: this.context.sampleRate * BROWSER_WASM_LOOP_CAPACITY_SECONDS * 5 * 8,
                trackFxApply: Object.freeze(trackFxApply.map(gate => gate.applied)),
                recordPlay: Object.freeze({ ...this.recordPlaySettings }),
                autoRec: Object.freeze({ ...this.browserAutoRecSettings }),
                bounce: Object.freeze(normalizeBrowserBounceSettings(this.browserBounceSettings)),
            }) } : {}),
            pcmHistoryBudget: Object.freeze({
                retainedBytes: historyBudget.retainedBytes,
                limitBytes: historyBudget.limitBytes,
            }),
            fx: Object.freeze({
                input: this.getSharedFxRecoverySnapshot('input'),
                sharedTrack: this.getSharedFxRecoverySnapshot('track'),
                privateTracks: Object.freeze(trackFx),
                sourceOverrides,
                outputDsp: Object.freeze({
                    algorithm: this.outputDspAlgorithmValue,
                    parameters: copyRecoveryFxParameters(this.outputDspParametersValue),
                    enabled: this.outputDspEnabledValue,
                }),
            }),
            midi: Object.freeze({ sourceInputState: this.midiInputState, target: selectedTarget }),
            monitoringWasEnabled: this.monitoringEnabled,
            outputGainValue,
            mainGainValue,
            trackMixGainValue,
            loopGainValue,
            inputGainValue,
            recoveryPolicy: Object.freeze({
                playback: 'start-stopped',
                monitoring: 'start-muted',
                input: 'explicit-user-reconnect',
                midi: 'target-restored-disconnected',
                dynamicDspState: 'not-captured',
                effectTails: 'discarded',
            }),
        });
        if (transport.projectMutationRevision !== transportRevision
            || this.tracks.some((track, index) => track.historyBusy
                || track.projectRevision !== projectRevisions[index]
                || track.state !== tracks[index]!.state)) {
            throw new Error('Browser recovery snapshot was canceled because audio or project transport changed during capture.');
        }
        return snapshot;
    }

    private getPerTrackFxChain(trackId: number): BrowserTrackFxChain | undefined {
        if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5) return undefined;
        return this.perTrackFxChains?.[trackId - 1];
    }
    /** Only the explicitly connected HRM AUTO slot receives melodic MIDI events. */
    private selectedHrmAutoMidiTarget: {
        path: BrowserMidiInputTarget['path'];
        slot: BrowserMidiInputTarget['slot'];
        effect: BrowserHrmAutoFX;
    } | null = null;
    private selectedTrackMidiTarget: { trackId: number; slotIndex: number; effectId: 'osc_voc_m' | 'hrm_auto_m' } | null = null;
    private midiRoutingMode: 'none' | 'legacy-broadcast' | 'hrm-auto' | 'private-track-osc-voc' | 'private-track-hrm-auto' = 'legacy-broadcast';

    /**
     * Set FX Type for a specific slot
     * @param location 'input' or 'track'
     * @param slotIndex 0-3 (A-D)
     * @param type 'FILTER' | 'DELAY' | 'REVERB' | 'SLICER'
     */
    public setFxType(location: 'input' | 'track', slotIndex: number, type: string) {
        if (location === 'input') for (const bank of this.deskInserts ?? []) bank.setFxType(location, slotIndex, type);
        if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex > 3 || typeof type !== 'string') return;
        this.trackFxActive ??= [false, false, false, false];
        this.inputFxAmounts ??= [null, null, null, null]; this.trackFxAmounts ??= [null, null, null, null];

        // Reject stale/manual calls too: Browser Track-only beat FX never enter Input.
        const normalizedType = type.trim().toUpperCase();
        if (location === 'input' && (normalizedType === 'BEAT REPEAT' || normalizedType === 'BEAT SCATTER'
            || normalizedType === 'BEAT SHIFT' || normalizedType === 'VINYL FLICK')) {
            console.warn(`${normalizedType} is available only in the Browser Track FX bank.`);
            return;
        }

        const fxTypes = location === 'input' ? this.inputFxTypes : this.trackFxTypes;
        const fxInstances = location === 'input' ? this.inputFxInstances : this.trackFxInstances;

        // The FX panel uses an empty choice (or NONE) to remove a slot. Tear
        // down a source-aware reader first so its transport can return cleanly
        // to the ordinary TrackAudio source route.
        if (normalizedType === '' || normalizedType === 'NONE') {
            const previousFx = fxInstances[slotIndex];
            if (previousFx instanceof BrowserHrmAutoFX && previousFx === this.selectedHrmAutoMidiTarget?.effect) {
                this.disconnectMidiInput();
            }
            if (previousFx instanceof BrowserWorkletFX && previousFx.algorithm === 'osc-voc') previousFx.clearMidiNotes(this.nextMidiFrame());
            previousFx?.dispose();
            fxInstances[slotIndex] = null;
            (location === 'input' ? this.inputFxAmounts : this.trackFxAmounts)[slotIndex] = null;
            fxTypes[slotIndex] = null;
            if (location === 'track') {
                this.trackFxActive[slotIndex] = false;
                this.syncAllTrackLoopTransportFx();
                this.rebuildOutputChain();
            } else {
                this.inputFxActive[slotIndex] = false;
                this.rebuildInputChain();
            }
            return;
        }

        if (fxTypes[slotIndex] === type) {
            return;
        }

        const newFx = this.createFxInstance(type);
        if (!newFx) {
            console.warn(`Unknown FX type: ${type}`);
            return;
        }
        (location === 'input' ? this.inputFxAmounts : this.trackFxAmounts)[slotIndex] = null;

        const previousFx = (location === 'input' ? this.inputFxInstances : this.trackFxInstances)[slotIndex];
        if (previousFx instanceof BrowserHrmAutoFX && previousFx === this.selectedHrmAutoMidiTarget?.effect) {
            this.disconnectMidiInput();
        }
        if (previousFx instanceof BrowserWorkletFX && previousFx.algorithm === 'osc-voc') previousFx.clearMidiNotes(this.nextMidiFrame());

        // Update Chain
        if (location === 'input') {
            this.inputFxInstances[slotIndex]?.dispose();
            this.inputFxInstances[slotIndex] = newFx;
            this.inputFxTypes[slotIndex] = type;
            this.inputFxActive[slotIndex] = false;
            this.rebuildInputChain();

        } else {
            this.trackFxInstances[slotIndex]?.dispose();
            this.trackFxInstances[slotIndex] = newFx;
            this.trackFxTypes[slotIndex] = type;
            this.trackFxActive[slotIndex] = false;
            if (this.isLoopTransportFxName(normalizedType)) {
                // Source-aware transport must never also process the shared
                // TrackMix postmix stream.
                newFx.setBypass(true);
            }
            this.syncAllTrackLoopTransportFx();
            this.rebuildOutputChain();
        }

        console.log(`FX Set: ${location.toUpperCase()} [${['A', 'B', 'C', 'D'][slotIndex]}] -> ${type}`);
    }

    /** Query source-aware Track transport support and conflicts for every loop. */
    public getTrackTransportStatus(): BrowserTrackTransportStatus[] {
        const configuredEffects = [0, 1, 2, 3].flatMap((slotIndex) => {
            const type = this.trackFxTypes[slotIndex]?.trim().toUpperCase() ?? '';
            const fx = this.trackFxInstances[slotIndex];
            if (!this.trackFxActive?.[slotIndex] || !(fx instanceof BrowserWorkletFX)
                || !this.isLoopTransportFxName(type) || this.getTrackTransportPlacementReason(slotIndex)) return [];
            return [{ slot: ['A', 'B', 'C', 'D'][slotIndex] as 'A' | 'B' | 'C' | 'D', type }];
        });
        const unsupportedEffects = [0, 1, 2, 3].flatMap((slotIndex) => {
            const type = this.trackFxTypes[slotIndex]?.trim().toUpperCase() ?? '';
            const fx = this.trackFxInstances[slotIndex];
            const reason = this.getTrackTransportPlacementReason(slotIndex);
            if (!this.trackFxActive?.[slotIndex] || !(fx instanceof BrowserWorkletFX)
                || !this.isLoopTransportFxName(type) || !reason) return [];
            return [{ slot: ['A', 'B', 'C', 'D'][slotIndex] as 'A' | 'B' | 'C' | 'D', type, reason }];
        });
        return (this.tracks ?? []).map((track, trackIndex) => {
            const trackId = track.track.id;
            const override = this.trackLoopTransportOverrides?.get(trackId);
            const configured = override
                ? (override.mode === 'beatShift'
                    ? [{ slot: 'A' as const, type: 'BEAT SHIFT' as const }]
                    : override.mode === 'vinylFlick' ? [{ slot: 'A' as const, type: 'VINYL FLICK' as const }] : [])
                : configuredEffects.map((effect) => ({ ...effect }));
            return {
                trackIndex,
                trackId,
                routeMode: 'experimental-source-pre-track-mix-shared-postmix' as const,
                perTrackFxChainAvailable: Boolean(this.perTrackFxChains?.[trackIndex]),
                active: track.loopTransportActive,
                configuredEffects: configured,
                unsupportedEffects: override ? [] : unsupportedEffects.map((effect) => ({ ...effect })),
                unavailableReason: track.loopTransportUnavailableReason ?? (configured.length > 0 && track.state === TrackState.OVERDUBBING
                    ? 'Source-aware loop transport is unavailable during overdub; canonical write alignment is retained' : null),
            };
        });
    }

    private isLoopTransportFxName(type: string | null): type is BrowserLoopTransportFxName {
        const normalized = type?.trim().toUpperCase();
        return normalized === 'BEAT SHIFT' || normalized === 'VINYL FLICK';
    }

    /** Source readers run before TrackMix, so no active earlier A–D stage may be skipped. */
    private getTrackTransportPlacementReason(slotIndex: number): string | null {
        for (let previousIndex = 0; previousIndex < slotIndex; previousIndex += 1) {
            if (!this.trackFxActive?.[previousIndex] || !this.trackFxTypes[previousIndex]) continue;
            const currentSlot = ['A', 'B', 'C', 'D'][slotIndex];
            const previousSlot = ['A', 'B', 'C', 'D'][previousIndex];
            return `Track FX ${currentSlot} source-aware transport is unsupported because active slot ${previousSlot} must run before it`;
        }
        return null;
    }

    /** Keep each TrackAudio's source-aware A–D snapshot aligned with its Track-bank slot. */
    private syncTrackLoopTransportFx(slotIndex: number): void {
        const type = this.trackFxTypes[slotIndex]?.trim().toUpperCase() ?? '';
        const fx = this.trackFxInstances[slotIndex];
        const enabled = Boolean(this.trackFxActive?.[slotIndex]
            && fx instanceof BrowserWorkletFX
            && this.isLoopTransportFxName(type)
            && !this.getTrackTransportPlacementReason(slotIndex));
        const canonicalType: BrowserLoopTransportFxName | null = enabled && this.isLoopTransportFxName(type) ? type : null;
        let parameters: Record<string, number> = {};
        if (enabled && fx instanceof BrowserWorkletFX) {
            parameters = Object.fromEntries(
                Object.entries(fx.getParameterSnapshot()).filter((entry): entry is [string, number] =>
                    typeof entry[1] === 'number' && Number.isFinite(entry[1])
                    && !(canonicalType === 'BEAT SHIFT' && entry[0] === 'bpm')),
            );
        }
        if (enabled && fx instanceof BrowserWorkletFX) parameters = { ...translateBrowserOfficialSourceParameters(fx.algorithm, parameters) };
        for (const track of this.tracks ?? []) {
            // Once a user has selected the dedicated per-loop source stage,
            // legacy shared-bank synchronization must not overwrite it.
            if (this.trackLoopTransportOverrides?.has(track.track.id)) continue;
            track.configureLoopTransportFx(slotIndex, canonicalType, parameters);
        }
    }

    /**
     * Configure a separate source-readhead stage for one stored loop. This is
     * before that track's A–D inserts and is not an ordered A–D effect slot.
     * Browser and Native use one source-stage VINYL contract: speed selects
     * motor target independently, while mix linearly blends canonical and
     * transported loop playback. This does not make the source stage an A–D
     * insert or imply sound-quality acceptance.
     */
    public setLoopTransport(trackId: number, config: NativeLoopTransportConfig): boolean {
        if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5 || !isNativeLoopTransportConfig(config)) return false;
        const track = this.tracks?.[trackId - 1];
        if (!track) return false;
        this.trackLoopTransportOverrides ??= new Map<number, NativeLoopTransportConfig>();
        if (track.state === TrackState.OVERDUBBING) {
            this.lastError = 'Browser source transport cannot change during overdub; canonical loop-frame writes are in progress.';
            this.emitStatus();
            return false;
        }

        const previous = this.trackLoopTransportOverrides.get(trackId);
        this.trackLoopTransportOverrides.set(trackId, { ...config });
        let accepted = true;
        if (config.mode === 'beatShift') {
            accepted = track.configureLoopTransportFx(0, 'BEAT SHIFT', {
                    offset: config.beatOffsetBeats,
                    crossfade: config.crossfadeMs,
                });
        } else if (config.mode === 'vinylFlick') {
            accepted = track.configureLoopTransportFx(0, 'VINYL FLICK', {
                    speed: config.vinylSpeedPercent,
                    mixPercent: config.vinylMixPercent,
                    'return-time': config.motorReturnSeconds,
                    brake: config.brakePercent,
                });
        }
        if (!accepted) {
            if (previous) this.trackLoopTransportOverrides.set(trackId, previous);
            else this.trackLoopTransportOverrides.delete(trackId);
            this.lastError = 'Browser rejected the source-stage change; the previous per-loop route is retained.';
            this.emitStatus();
            return false;
        }
        for (let slotIndex = 1; slotIndex < 4; slotIndex += 1) track.configureLoopTransportFx(slotIndex, null);
        if (config.mode === 'off') track.configureLoopTransportFx(0, null);
        this.lastError = '';
        this.emitStatus();
        return true;
    }

    /** Restore the legacy shared source-reader route for a previously overridden Browser loop. */
    public clearLoopTransportOverride(trackId: number): boolean {
        if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5 || !this.tracks?.[trackId - 1]) return false;
        if (this.tracks[trackId - 1]!.state === TrackState.OVERDUBBING) {
            this.lastError = 'Browser source transport cannot change during overdub; canonical loop-frame writes are in progress.';
            this.emitStatus();
            return false;
        }
        this.trackLoopTransportOverrides?.delete(trackId);
        for (let slotIndex = 0; slotIndex < 4; slotIndex += 1) this.syncTrackLoopTransportFx(slotIndex);
        this.lastError = '';
        this.emitStatus();
        return true;
    }

    private syncAllTrackLoopTransportFx(): void {
        for (let slotIndex = 0; slotIndex < 4; slotIndex += 1) this.syncTrackLoopTransportFx(slotIndex);
    }

    private createFxInstance(type: string): FXBase | null {
        const context = this.context;
        // Selector strings retain their user-facing experimental suffix, but
        // the adapter choice is keyed by the stable clean-room catalog ID.
        const catalogId = fxCatalogIdForDisplayLabel(type);

        if (catalogId === 'auto-riff') {
            if (!context.audioWorklet || typeof AudioWorkletNode === 'undefined') {
                this.lastError = 'AudioWorklet is unavailable; AUTO RIFF remains bypassed.';
                this.emitStatus();
                return null;
            }
            const effect = new BrowserAutoRiffFX(
                context,
                () => this.ensureFxWorkletModule(),
                (error) => {
                    this.lastError = `Browser DSP AUTO RIFF failed: ${error.message}`;
                    this.emitStatus();
                },
            );
            effect.setParam('bpm', Transport.getInstance().bpm);
            effect.setParam('quarterNotesPerMeasure', Transport.getInstance().quarterNotesPerMeasure);
            return effect;
        }
        if (catalogId === 'hrm-auto-m') {
            if (!context.audioWorklet || typeof AudioWorkletNode === 'undefined') {
                this.lastError = 'AudioWorklet is unavailable; HRM AUTO (M) remains bypassed.';
                this.emitStatus();
                return null;
            }
            return new BrowserHrmAutoFX(context, () => this.ensureFxWorkletModule(), (error) => {
                this.lastError = `Browser HRM AUTO (M) failed: ${error.message}`;
                this.emitStatus();
            });
        }
        if (catalogId === 'robot') {
            if (!context.audioWorklet || typeof AudioWorkletNode === 'undefined') {
                this.lastError = 'AudioWorklet is unavailable; ROBOT remains bypassed.';
                this.emitStatus();
                return null;
            }
            return new BrowserRobotFX(context, () => this.ensureFxWorkletModule(), (error) => {
                this.lastError = `Browser ROBOT failed: ${error.message}`;
                this.emitStatus();
            });
        }

        switch (type) {
            case 'DSP LPF':
            case 'DSP BPF':
            case 'DSP HPF':
            case 'FLANGER':
            case 'RING.MOD':
            case 'DELAY':
            case 'MOD DELAY':
            case 'PANNING DELAY':
            case 'CHORUS':
            case 'PHASER':
            case 'TREMOLO':
            case 'AUTO PAN':
            case 'DIST':
            case 'PREAMP':
            case 'SYNTH':
            case 'G2B':
            case 'VOCODER':
            case 'ELECTRIC':
            case 'DYNAMICS':
            case 'SUSTAINER':
            case 'FDN8 REVERB':
            case 'GATE REVERB':
            case 'STEREO ENHANCE':
            case 'BEAT REPEAT':
            case 'BEAT SCATTER':
            case 'ROLL':
            case 'FREEZE':
            case 'BEAT SHIFT':
            case 'REVERSE DELAY':
            case 'REVERSE REVERB':
            case 'REVERSE REVERB (EXPERIMENTAL)':
            case 'WARP':
            case 'WARP (EXPERIMENTAL)':
            case 'PATTERN SLICER':
            case 'STEP SLICER':
            case 'LO-FI':
            case 'EQ':
            case 'MANUAL PAN':
            case 'TAPE ECHO':
            case 'TWIST':
            case 'GRANULAR DELAY':
            case 'RADIO':
            case 'VIBRATO':
            case 'SLOW GEAR':
            case 'ISOLATOR':
            case 'VINYL FLICK':
            case 'OSC VOC (M)':
            case 'OSC BOT': {
                if (!context.audioWorklet || typeof AudioWorkletNode === 'undefined') {
                    this.lastError = `AudioWorklet is unavailable; ${type} remains bypassed.`;
                    this.emitStatus();
                    return null;
                }
                const name = (type === 'REVERSE REVERB (EXPERIMENTAL)' || type === 'WARP (EXPERIMENTAL)' ? type.replace(' (EXPERIMENTAL)', '') : type) as BrowserWorkletFxName;
                return new BrowserWorkletFX(
                    context,
                    name,
                    () => this.ensureFxWorkletModule(),
                    (error) => {
                        this.lastError = `Browser DSP ${name} failed: ${error.message}`;
                        this.emitStatus();
                    },
                    { ...(name === 'BEAT REPEAT' || name === 'BEAT SCATTER' || name === 'ROLL' || name === 'BEAT SHIFT' || name === 'ISOLATOR' || name === 'REVERSE DELAY' || name === 'REVERSE REVERB' || name === 'PATTERN SLICER' || name === 'STEP SLICER' || name === 'OSC BOT' || name === 'WARP' ? { bpm: Transport.getInstance().bpm } : name === 'OSC VOC (M)' ? { oscVocWaveform: 0, oscVocMidiChannel: 1, oscVocOctave: 0, oscVocBands: 16, mix: 0.7 } : name === 'VOCODER' ? { vocoderBands: 16, vocoderCarrier: 1, mix: 0.7 } : name === 'ELECTRIC' ? { electricCharacter: 0, electricPitchSnapPercent: 50, electricToneHz: 5000, mix: 0.7 } : {}), ...(BROWSER_OFFICIAL_STREAM_KEYS[BROWSER_WORKLET_FX_TYPES[name]] ? { bpm: Transport.getInstance().bpm, quarterNotesPerMeasure: Transport.getInstance().quarterNotesPerMeasure } : {}) },
                    {
                        sourceAwareLoopTransport: name === 'BEAT SHIFT' || name === 'VINYL FLICK',
                        sourceRackProcessesAudio: this.wantsWasmTransport,
                        legacyVocoderMixPercent: name === 'VOCODER',
                        getVocoderCarrierSource: (trackId) => this.tracks?.[trackId - 1]?.playbackSourceOutput ?? null,
                    },
                );
            }
            case 'TRANSPOSE': {
                if (!context.audioWorklet || typeof AudioWorkletNode === 'undefined') {
                    this.lastError = 'AudioWorklet is unavailable; TRANSPOSE remains bypassed.';
                    this.emitStatus();
                    return null;
                }
                return new BrowserTransposeFX(context, (error) => {
                    this.lastError = error.message;
                    this.emitStatus();
                });
            }
            case 'PITCH BEND': {
                if (!context.audioWorklet || typeof AudioWorkletNode === 'undefined') {
                    this.lastError = 'AudioWorklet is unavailable; PITCH BEND remains bypassed.';
                    this.emitStatus();
                    return null;
                }
                return new BrowserPitchBendFX(context, (error) => {
                    this.lastError = error.message;
                    this.emitStatus();
                });
            }
            case 'HRM MANUAL': {
                if (!context.audioWorklet || typeof AudioWorkletNode === 'undefined') {
                    this.lastError = 'AudioWorklet is unavailable; HRM MANUAL remains bypassed.';
                    this.emitStatus();
                    return null;
                }
                return new BrowserManualHarmonistFX(context, (error) => {
                    this.lastError = error.message;
                    this.emitStatus();
                });
            }
            case 'OCTAVE': {
                if (!context.audioWorklet || typeof AudioWorkletNode === 'undefined') {
                    this.lastError = 'AudioWorklet is unavailable; OCTAVE remains bypassed.';
                    this.emitStatus();
                    return null;
                }
                return new BrowserOctaveFX(context, (error) => {
                    this.lastError = error.message;
                    this.emitStatus();
                });
            }
            case 'FILTER':
                return new FilterFX(context);
            case 'REVERB':
                return new ReverbFX(context);
            case 'SLICER':
                return new SlicerFX(context);
            default:
                return null;
        }
    }

    private ensureFxWorkletModule(): Promise<void> {
        if (!this.context.audioWorklet) {
            return Promise.reject(new Error('AudioWorklet is unavailable in this browser context.'));
        }
        if (!this.fxWorkletModuleReady) {
            this.fxWorkletModuleReady = addAudioWorkletModuleWithTimeout(
                this.context.audioWorklet,
                '/worklets/fx-processor.js',
            );
        }
        return this.fxWorkletModuleReady.catch((error: unknown) => {
            this.fxWorkletModuleReady = null;
            throw error;
        });
    }

    private loadAudioWorkletModule(moduleUrl: string): Promise<void> {
        if (!this.context.audioWorklet) {
            return Promise.reject(new Error('AudioWorklet is unavailable in this browser context.'));
        }
        const promises = this.workletModulePromises ?? (this.workletModulePromises = new Map());
        const existing = promises.get(moduleUrl);
        if (existing) return existing;

        let loading: Promise<void>;
        loading = addAudioWorkletModuleWithTimeout(this.context.audioWorklet, moduleUrl).catch((error: unknown) => {
            if (promises.get(moduleUrl) === loading) promises.delete(moduleUrl);
            throw error;
        });
        promises.set(moduleUrl, loading);
        return loading;
    }

    /** Request Web MIDI permission only after a user-triggered explicit call. */
    public connectMidiInput(target?: BrowserMidiInputTarget): Promise<MidiInputState> {
        if (!target) {
            this.releaseAndClearMidiTarget();
            this.midiRoutingMode = 'legacy-broadcast';
            return this.midiInput.connect();
        }
        if (!this.isValidMidiTarget(target)) {
            this.releaseAndClearMidiTarget();
            this.midiRoutingMode = 'none';
            this.lastError = 'The selected MIDI FX target is invalid.';
            this.emitStatus();
            return Promise.resolve('error');
        }
        if (target.effectId === 'osc_voc_m' && (target.trackId ?? 0) > 0) {
            const bank = target.path === 'track' && target.trackId !== undefined
                ? this.getPerTrackFxChain(target.trackId)
                : undefined;
            const slotIndex = this.slotIndex(target.slot);
            if (!bank || !bank.canReceiveMidiNotes(slotIndex)) {
                this.releaseAndClearMidiTarget();
                this.midiRoutingMode = 'none';
                this.lastError = `Selected Track ${target.trackId} OSC VOC (M) slot ${target.slot} is unavailable or not ready.`;
                this.emitStatus();
                return Promise.resolve('error');
            }
            this.releaseAndClearMidiTarget();
            this.selectedTrackMidiTarget = { trackId: target.trackId!, slotIndex, effectId: 'osc_voc_m' };
            this.midiRoutingMode = 'private-track-osc-voc';
            return this.midiInput.connect();
        }
        if (target.effectId === 'hrm_auto_m' && (target.trackId ?? 0) > 0) {
            const bank = target.path === 'track' && target.trackId !== undefined
                ? this.getPerTrackFxChain(target.trackId)
                : undefined;
            const slotIndex = this.slotIndex(target.slot);
            if (!bank || !bank.canReceiveMidiNotes(slotIndex, 'hrm_auto_m')) {
                this.releaseAndClearMidiTarget();
                this.midiRoutingMode = 'none';
                this.lastError = `Selected Track ${target.trackId} HRM AUTO (M) slot ${target.slot} is unavailable or not ready.`;
                this.emitStatus();
                return Promise.resolve('error');
            }
            this.releaseAndClearMidiTarget();
            this.selectedTrackMidiTarget = { trackId: target.trackId!, slotIndex, effectId: 'hrm_auto_m' };
            this.midiRoutingMode = 'private-track-hrm-auto';
            return this.midiInput.connect();
        }
        if (target.effectId !== 'hrm_auto_m') {
            this.releaseAndClearMidiTarget();
            this.midiRoutingMode = 'legacy-broadcast';
            return this.midiInput.connect();
        }
        const slotIndex = this.slotIndex(target.slot);
        const instances = target.path === 'input' ? this.inputFxInstances : this.trackFxInstances;
        const fx = instances[slotIndex];
        if (!(fx instanceof BrowserHrmAutoFX)) {
            this.releaseAndClearMidiTarget();
            this.midiRoutingMode = 'none';
            this.lastError = `Selected HRM AUTO (M) slot ${target.path.toUpperCase()} ${target.slot} is unavailable.`;
            this.emitStatus();
            return Promise.resolve('error');
        }
        this.releaseAndClearMidiTarget();
        this.selectHrmAutoMidiTarget(target, fx);
        this.midiRoutingMode = 'hrm-auto';
        return this.midiInput.connect();
    }

    public disconnectMidiInput(): void {
        this.midiInput.disconnect();
        this.clearMidiTargetState();
    }

    public getMidiInputState(): MidiInputState {
        return this.midiInputState;
    }

    public onMidiInputStateChange(listener: (state: MidiInputState) => void): () => void {
        this.midiInputListeners.add(listener);
        try { listener(this.midiInputState); }
        catch (error) {
            this.midiInputListeners.delete(listener);
            throw error;
        }
        return () => this.midiInputListeners.delete(listener);
    }

    /** The wiring desk has already filtered port, channel and note ownership. */
    public dispatchDeskMidiNote(event: MidiNoteEvent): void {
        if (!this.context) return;
        for (const bank of this.deskInserts ?? []) bank.dispatchDeskMidiNote(event);
        const frame = this.nextMidiFrame();
        const packet = { ...event, frame, velocity: Math.round(event.velocity * 127) };
        for (const fx of [...this.inputFxInstances, ...this.trackFxInstances]) {
            if (fx instanceof BrowserHrmAutoFX) fx.sendMidiNote({ ...event, frame });
            else if (fx instanceof BrowserWorkletFX && fx.algorithm === 'osc-voc') {
                fx.sendMidiNote(packet);
            }
        }
        for (const chain of this.perTrackFxChains ?? []) {
            for (let slot = 0; slot < 4; slot++) chain?.sendMidiNote(slot, packet);
        }
    }

    private handleMidiNote(event: MidiNoteEvent): void {
        const performanceNow = typeof performance !== 'undefined' && Number.isFinite(performance.now())
            ? performance.now()
            : event.timeStampMs;
        const remainingTimestampSeconds = Math.max(0, (event.timeStampMs - performanceNow) / 1000);
        // Web MIDI delivery and MessagePort transfer are asynchronous. Keep a
        // small bounded lead so an on-time device timestamp is not already
        // behind the AudioWorklet's current sample frame when it arrives.
        const targetTime = this.context.currentTime + remainingTimestampSeconds + 0.02;
        const frame = Math.ceil(targetTime * this.context.sampleRate);
        const selectedAuto = this.midiRoutingMode === 'hrm-auto' ? this.selectedHrmAutoMidiTarget?.effect : undefined;
        if (selectedAuto) {
            const accepted = selectedAuto.sendMidiNote({
                ...event,
                velocity: event.velocity,
                frame,
            });
            if (!accepted) {
                this.lastError = selectedAuto.error || 'HRM AUTO (M) rejected a Web MIDI note event.';
                this.emitStatus();
            }
        }
        if ((this.midiRoutingMode === 'private-track-osc-voc' || this.midiRoutingMode === 'private-track-hrm-auto') && this.selectedTrackMidiTarget) {
            const { trackId, slotIndex, effectId } = this.selectedTrackMidiTarget;
            const accepted = this.getPerTrackFxChain(trackId)?.sendMidiNote(slotIndex, {
                channel: event.channel,
                note: event.note,
                velocity: Math.round(event.velocity * 127),
                noteOn: event.noteOn,
                frame,
                timeStampMs: event.timeStampMs,
            });
            if (!accepted) {
                this.lastError = `Track ${trackId} ${effectId === 'hrm_auto_m' ? 'HRM AUTO' : 'OSC VOC'} rejected a Web MIDI note event.`;
                this.emitStatus();
            }
        } else if (this.midiRoutingMode === 'legacy-broadcast' || this.midiRoutingMode === undefined) {
            for (const fx of [...this.inputFxInstances, ...this.trackFxInstances]) {
                if (!(fx instanceof BrowserWorkletFX) || fx.algorithm !== 'osc-voc') continue;
                const accepted = fx.sendMidiNote({
                    channel: event.channel,
                    note: event.note,
                    velocity: Math.round(event.velocity * 127),
                    noteOn: event.noteOn,
                    frame,
                });
                if (!accepted) this.lastError = fx.error || 'OSC VOC rejected a Web MIDI note event.';
            }
        }
    }

    private selectHrmAutoMidiTarget(target: BrowserMidiInputTarget, effect: BrowserHrmAutoFX): void {
        if (this.selectedHrmAutoMidiTarget?.effect === effect) return;
        this.clearHrmAutoMidiTarget();
        this.selectedHrmAutoMidiTarget = { path: target.path, slot: target.slot, effect };
    }

    private clearHrmAutoMidiTarget(): void {
        this.selectedHrmAutoMidiTarget?.effect.clearMidiState();
        this.selectedHrmAutoMidiTarget = null;
    }

    private releaseAndClearMidiTarget(): void {
        if (typeof this.midiInput?.releaseHeldNotes === 'function') this.midiInput.releaseHeldNotes();
        this.clearMidiTargetState();
    }

    private clearMidiTargetState(): void {
        this.clearHrmAutoMidiTarget();
        const target = this.selectedTrackMidiTarget;
        if (target) this.getPerTrackFxChain(target.trackId)?.clearMidiNotes(target.slotIndex, this.nextMidiFrame());
        if (this.midiRoutingMode === 'legacy-broadcast') {
            const frame = this.nextMidiFrame();
            for (const fx of [...this.inputFxInstances, ...this.trackFxInstances]) {
                if (fx instanceof BrowserWorkletFX && fx.algorithm === 'osc-voc') fx.clearMidiNotes(frame);
            }
        }
        this.selectedTrackMidiTarget = null;
        this.midiRoutingMode = 'none';
    }

    private nextMidiFrame(): number {
        return Math.ceil((this.context.currentTime * this.context.sampleRate) + (this.context.sampleRate * 0.02));
    }

    private isValidMidiTarget(target: BrowserMidiInputTarget): boolean {
        if ((target.path !== 'input' && target.path !== 'track') || !['A', 'B', 'C', 'D'].includes(target.slot)) return false;
        if (target.effectId !== undefined && target.effectId !== 'osc_voc_m' && target.effectId !== 'hrm_auto_m') return false;
        if (target.trackId === undefined || target.trackId === 0) return true;
        if (!Number.isInteger(target.trackId) || target.trackId < 1 || target.trackId > 5 || target.path !== 'track') return false;
        return target.effectId === 'osc_voc_m' || target.effectId === 'hrm_auto_m';
    }

    private slotIndex(slot: BrowserMidiInputTarget['slot']): number {
        return slot === 'A' ? 0 : slot === 'B' ? 1 : slot === 'C' ? 2 : 3;
    }

    /** Rebuild only the internal edges. Each slot may previously have fed
     * the tail or a different successor. Leaving either route in place would
     * sum parallel copies of the phrase when later slots are populated. */
    private wireSharedFxChain({ input, output }: FXChain, slots: readonly (FXBase | null)[]) {
        input.disconnect();
        for (const fx of slots) fx?.output.disconnect();

        let current: AudioNode = input;
        for (const fx of slots) {
            if (!fx) continue;
            current.connect(fx.input);
            current = fx.output;
        }
        current.connect(output);
    }

    private rebuildInputChain() {
        this.wireSharedFxChain(this.inputFxChain, this.inputFxInstances);
    }

    private rebuildOutputChain() {
        this.wireSharedFxChain(this.outputFxChain, this.trackFxInstances);
    }

    /**
     * Set FX Parameter
     * @param location 'input' | 'track'
     * @param slotIndex 0-3
     * @param value 0-100
     */
    public setFxParam(location: 'input' | 'track', slotIndex: number, value: number) {
        if (location === 'input') for (const bank of this.deskInserts ?? []) bank.setFxParam(location, slotIndex, value);
        this.inputFxAmounts ??= [null, null, null, null]; this.trackFxAmounts ??= [null, null, null, null];
        // SAFETY CHECK: Ensure value is a finite number
        if (typeof value !== 'number' || isNaN(value) || !isFinite(value)) {
            console.error(`FX Error: Invalid param value received for slot ${slotIndex}:`, value);
            return;
        }

        const instances = location === 'input' ? this.inputFxInstances : this.trackFxInstances;
        const fx = instances[slotIndex];
        if (fx) {
            (location === 'input' ? this.inputFxAmounts : this.trackFxAmounts)[slotIndex] = value;
            // Map 0-100 to 0-1 or appropriate range
            // Most FX expect 0-1 for "amount" or "mix"
            // Let's assume a generic 'amount' parameter for now, 
            // or map based on FX type if we had access to it.
            // FXBase interface has setParam(key, val).

            // For now, we control the main parameter (e.g. Filter Frequency, Reverb Mix)
            // We need to know WHAT parameter to control.
            // Simplified: "amount" controls the most significant param.

            // We can check the name or just pass 'amount' and let FX handle it?
            // FXBase doesn't have a standardized 'amount'.
            // Let's try to be smart.

            if (fx instanceof FilterFX) {
                fx.setParam('frequency', value); // 0-100 -> mapped inside
            } else if (fx instanceof ReverbFX) {
                fx.setParam('mix', value / 100);
            } else if (fx instanceof DelayFX) {
                fx.setParam('mix', value / 100);
            } else if (fx instanceof SlicerFX) {
                fx.setParam('rate', value);
            } else if (fx instanceof PhaserFX) {
                fx.setParam('rate', value);
            } else if (fx instanceof BrowserWorkletFX) {
                fx.setAmount(value / 100);
            } else if (fx instanceof BrowserTransposeFX) {
                fx.setParam('shift', (value / 100 * 48) - 24);
            } else if (fx instanceof BrowserManualHarmonistFX) {
                fx.setParam('mix_percent', value);
            } else if (fx instanceof BrowserHrmAutoFX) {
                fx.setParam('mix', value);
            } else if (fx instanceof BrowserRobotFX) {
                fx.setParam('robot.mix', value);
            } else if (fx instanceof BrowserOctaveFX) {
                fx.setParam('mix_percent', value);
            } else if (fx instanceof BrowserVocoderFX) {
                fx.setParam('mix', value);
            } else if (fx instanceof BrowserPitchBendFX) {
                fx.setParam('range', (value / 100) * 24);
            }
            for (const [key, authored] of Object.entries(fx.getParameterSnapshot?.() ?? this.officialFxParameterOverrides?.get(fx) ?? {})) {
                if (key.startsWith('official_') && typeof authored === 'number') fx.setParam(key, authored);
            }
            if (location === 'track' && fx instanceof BrowserWorkletFX && this.isLoopTransportFxName(this.trackFxTypes[slotIndex] ?? null)) {
                this.syncTrackLoopTransportFx(slotIndex);
            }
        }
    }

    /** Set authored named controls on one existing Browser catalog slot. */
    public setFxNamedParameters(location: 'input' | 'track', slotIndex: number, parameters: Record<string, number>) {
        if (location === 'input') for (const bank of this.deskInserts ?? []) bank.setFxNamedParameters(location, slotIndex, parameters);
        if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex > 3 || !parameters || typeof parameters !== 'object') return;
        const instances = location === 'input' ? this.inputFxInstances : this.trackFxInstances;
        const fx = instances[slotIndex];
        if (!fx) return;
        const entries = Object.entries(parameters).sort(([a], [b]) => Number(b === 'official_variant') - Number(a === 'official_variant'));
        const overrides = this.officialFxParameterOverrides ??= new WeakMap<FXBase, Record<string, number>>();
        let authored = overrides.get(fx) ?? {};
        const type = (location === 'input' ? this.inputFxTypes : this.trackFxTypes)?.[slotIndex] ?? '';
        if (entries.some(([key]) => key.startsWith('official_')) && !isOfficialFxSlotAllowed(type, location, slotIndex)) return;
        const source = resolveOfficialEffect(type, { ...authored, ...parameters });
        const algorithm = 'algorithm' in fx ? String(fx.algorithm) : '';
        const admitted = BROWSER_OFFICIAL_PARAMETER_KEYS[algorithm] ?? [];
        const invalid = entries.find(([key, value]) => key.startsWith('official_') && (
            !admitted.includes(key) || (algorithm === 'vocoder' && key === 'official_carrier' && (value < 6 || value > 10 || !Number.isInteger(value))) || (key === 'official_variant' ? value !== 1 && value !== 2
                : key === 'official_step_index' ? !Number.isInteger(value) || value < 1 || value > 16 : !(() => { const parameter = findOfficialRuntimeParameter(source, key); return parameter && isOfficialRuntimeValueValid(parameter, value); })())));
        if (invalid) {
            this.lastError = `Unsupported official ${type} parameter: ${invalid[0]}. Slot bypassed.`;
            fx.setBypass(true);
            if (location === 'track' && this.isLoopTransportFxName(type)) {
                this.trackFxActive[slotIndex] = false;
                this.syncTrackLoopTransportFx(slotIndex);
            }
            this.emitStatus();
            return;
        }
        for (const [key, value] of entries) {
            if (key.startsWith('official_')) authored = mergeOfficialParameterEdit(authored, key, value);
        }
        overrides.set(fx, authored);
        for (const [key, value] of entries) {
            if (typeof key !== 'string' || key.length === 0) continue;
            // TRANSPOSE itself rejects invalid values by switching to a clean
            // bypass; do not silently keep a previously active pitch target.
            if (fx instanceof BrowserTransposeFX) fx.setParam(key, value);
            else if (fx instanceof BrowserManualHarmonistFX) fx.setParam(key, value);
            else if (fx instanceof BrowserHrmAutoFX) fx.setParam(key, value);
            else if (fx instanceof BrowserRobotFX) fx.setParam(key, value);
            else if (fx instanceof BrowserOctaveFX) fx.setParam(key, value);
            else if (fx instanceof BrowserVocoderFX) fx.setParam(key, value);
            else if (fx instanceof BrowserPitchBendFX) fx.setParam(key, value);
            else if (Number.isFinite(value)) fx.setParam(key, value);
        }
        for (const [key, value] of Object.entries(fx.getParameterSnapshot?.() ?? authored)) {
            if (key.startsWith('official_') && typeof value === 'number') fx.setParam(key, value);
        }
        if (location === 'track' && fx instanceof BrowserWorkletFX && this.isLoopTransportFxName(this.trackFxTypes[slotIndex] ?? null)) {
            this.syncTrackLoopTransportFx(slotIndex);
        }
    }

    /** Set one zero-based STEP SLICER amplitude target without exposing the rest of the Browser FX internals. */
    public setStepSlicerStep(location: 'input' | 'track', slotIndex: number, stepIndex: number, amplitudePercent: number) {
        if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex > 3) return;
        if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex > 15 || !Number.isFinite(amplitudePercent)) return;
        const instances = location === 'input' ? this.inputFxInstances : this.trackFxInstances;
        const effect = instances[slotIndex];
        if (!(effect instanceof BrowserWorkletFX) || effect.algorithm !== 'step-slicer') return;
        const level = Math.max(0, Math.min(100, Math.round(amplitudePercent)));
        const key = `step_${String(stepIndex + 1).padStart(2, '0')}`;
        effect.setParam(key, level);
        if (location === 'input') for (const bank of this.deskInserts ?? []) bank.setStepSlicerStep(location, slotIndex, stepIndex, level);
    }

    /** Set a bounded musical/global STEP SLICER control on one Browser bank slot. */
    public setStepSlicerControl(
        location: 'input' | 'track',
        slotIndex: number,
        control: BrowserStepSlicerControl,
        value: number,
    ) {
        if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex > 3 || !Number.isFinite(value)) return;
        const instances = location === 'input' ? this.inputFxInstances : this.trackFxInstances;
        const effect = instances[slotIndex];
        if (!(effect instanceof BrowserWorkletFX) || effect.algorithm !== 'step-slicer') return;

        let bounded = value;
        if (control === 'step_count') {
            bounded = [4, 8, 16].reduce((closest, candidate) =>
                Math.abs(candidate - value) < Math.abs(closest - value) ? candidate : closest, 4);
        } else if (control === 'rate_beats') {
            bounded = [0.25, 0.5, 1, 2, 4].reduce((closest, candidate) =>
                Math.abs(candidate - value) < Math.abs(closest - value) ? candidate : closest, 0.25);
        } else if (control === 'pan_depth_percent') {
            bounded = Math.round(Math.max(0, Math.min(100, value)));
        } else {
            bounded = Math.round(Math.max(20, Math.min(20000, value)));
        }
        effect.setParam(control, bounded);
        if (location === 'input') for (const bank of this.deskInserts ?? []) bank.setStepSlicerControl(location, slotIndex, control, bounded);
    }

    /**
     * Set FX Active/Bypass
     */
    public setFxActive(location: 'input' | 'track', slotIndex: number, active: boolean) {
        if (location === 'input') for (const bank of this.deskInserts ?? []) bank.setFxActive(location, slotIndex, active);
        if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex > 3) return;
        const instances = location === 'input' ? this.inputFxInstances : this.trackFxInstances;
        const fx = instances[slotIndex];
        if (fx) {
            if (location === 'track') {
                this.trackFxActive ??= [false, false, false, false];
                const type = this.trackFxTypes[slotIndex];
                const sourceAware = this.isLoopTransportFxName(type ?? null);
                this.trackFxActive[slotIndex] = Boolean(active);
                // Active is represented by TrackAudio's source route for these
                // two effects, so the shared postmix adapter must remain dry.
                fx.setBypass(sourceAware ? true : !active);
                this.syncAllTrackLoopTransportFx();
            } else {
                this.inputFxActive[slotIndex] = Boolean(active);
                fx.setBypass(!active);
            }
        }
    }

    // ========================================
    // MONITORING CONTROL (CRITICAL SAFETY)
    // ========================================

    /**
     * Enable/disable software monitoring
     * WARNING: Only use with headphones to prevent feedback!
     */
    public setMonitoring(enabled: boolean) {
        this.monitoringEnabled = enabled;
        this.deskRouter?.refreshLevels();

        if (this.monitorGainNode) {
            // Smooth transition to prevent clicks
            this.monitorMixGain.setTargetAtTime(
                enabled ? 1.0 : 0.0,
                this.context.currentTime,
                0.01
            );
        }

        console.log(`\n?? Software Monitoring: ${enabled ? 'ENABLED ??' : 'DISABLED (SAFE)'}`);
        if (enabled) {
            console.log('  ??  WARNING: Use headphones only! Speakers will cause feedback!\n');
        } else {
            console.log('  ? Safe mode - no direct monitoring\n');
        }

        this.monitoringListeners.forEach(listener => listener(this.monitoringEnabled));
        this.emitStatus();
    }

    public onMonitoringChange(listener: (enabled: boolean) => void) {
        this.monitoringListeners.add(listener);
        try { listener(this.monitoringEnabled); }
        catch (error) {
            this.monitoringListeners.delete(listener);
            throw error;
        }
        return () => {
            this.monitoringListeners.delete(listener);
        };
    }

    public getLatencyInfo(): BrowserAudioLatencyInfo {
        const audioContext = this.context as AudioContext & { outputLatency?: number };
        const baseLatencyMs = Number.isFinite(this.context.baseLatency)
            ? this.context.baseLatency * 1000
            : null;
        const outputLatencyMs = Number.isFinite(audioContext.outputLatency)
            ? (audioContext.outputLatency ?? 0) * 1000
            : null;
        const estimatedMonitoringLatencyMs = baseLatencyMs !== null
            ? baseLatencyMs + (outputLatencyMs ?? baseLatencyMs)
            : outputLatencyMs;

        return {
            sampleRate: this.context.sampleRate,
            baseLatencyMs,
            outputLatencyMs,
            estimatedMonitoringLatencyMs,
            roundTripLatencyMs: this.roundTripLatency > 0 ? this.roundTripLatency * 1000 : null,
        };
    }

    public onLatencyInfoChange(listener: (info: BrowserAudioLatencyInfo) => void) {
        this.latencyListeners.add(listener);
        try { listener(this.getLatencyInfo()); }
        catch (error) {
            this.latencyListeners.delete(listener);
            throw error;
        }
        return () => {
            this.latencyListeners.delete(listener);
        };
    }

    private hasLiveInputStream(): boolean {
        const audioTracks = this.currentMediaStream?.getAudioTracks() ?? [];
        return this.currentInputStream !== null && audioTracks.length > 0
            && audioTracks.some((track) => track.readyState !== 'ended');
    }

    public getUiStatus(): BrowserAudioUiStatus {
        const contextState = this.context.state;
        const closed = this.isAudioContextClosed();
        const recoveryAwaitingUserResume = this.isRecoveryAwaitingUserResume();
        const ready = this.initialized && contextState === 'running';
        const liveInput = !closed && this.hasLiveInputStream();
        const captureReady = liveInput && this.inputCaptureReady
            && this.inputCaptureReadyGeneration === this.inputCaptureGeneration;
        const captureWarming = liveInput && !captureReady && !this.inputCaptureUnavailableReason
            && (this.inputState === 'requesting' || this.inputCaptureNode !== null);
        return {
            mode: 'browser',
            bridgeAvailable: true,
            engineRunning: ready,
            ready,
            message: ready ? 'BROWSER AUDIO READY'
                : recoveryAwaitingUserResume ? 'LOOPS RECOVERED · CLICK TO FINISH OUTPUT SETUP; INPUT REMAINS DISCONNECTED'
                : closed ? 'BROWSER AUDIO CONTEXT CLOSED · EXPORT LOOPS BEFORE RELOADING'
                    : this.initialized && (contextState === 'suspended' || contextState === 'interrupted')
                        ? `BROWSER AUDIO ${contextState.toUpperCase()} · CLICK RETRY AUDIO`
                        : 'BROWSER AUDIO NOT INITIALIZED',
            lastError: closed ? (this.lastError || CLOSED_AUDIO_CONTEXT_ERROR) : this.lastError,
            inputReady: liveInput,
            inputCaptureReady: captureReady,
            inputCaptureWarming: captureWarming,
            inputCaptureWarmupReason: captureWarming ? this.inputCaptureWarmupReason : '',
            inputCaptureUnavailableReason: this.inputCaptureUnavailableReason,
            inputState: closed && this.selectedInputDeviceId ? 'error' : this.inputState,
            inputError: closed && this.selectedInputDeviceId ? (this.inputError || 'The Browser AudioContext closed; reconnect input after audio recovery.') : this.inputError,
            lastInputCaptureError: this.lastInputCaptureError,
            recoveryAwaitingUserResume,
        };
    }

    public onStatusChange(listener: (status: BrowserAudioUiStatus) => void) {
        this.statusListeners.add(listener);
        try { listener(this.getUiStatus()); }
        catch (error) {
            this.statusListeners.delete(listener);
            throw error;
        }
        return () => {
            this.statusListeners.delete(listener);
        };
    }

    public isNativeReady() {
        return this.getUiStatus().ready;
    }

    public isBridgeAvailable() {
        return true;
    }

    public supportsFx() {
        return true;
    }

    public supportsRhythm() {
        return true;
    }

    public supportsReverse() {
        return true;
    }

    public isTrackAvailable(trackId: number) {
        return trackId >= 1 && trackId <= this.tracks.length;
    }

    /** Export only the documented v1 project subset: PCM, BPM, transport timing, and project name. */
    public createRc505MemoryRuntime(): Rc505MemoryRuntime { return createBrowserRc505MemoryRuntime(this); }

    public captureMemoryConfiguration(): BrowserMemoryConfiguration {
        return {
            version: 1,
            ...(this.wasmRack ? { rc505Settings: packRc505Settings(this.rc505Settings) } : {}),
            tracks: this.tracks.map((track) => {
                const { settings, pitch, isReverse, sourceTransport } = track.getRecoverySnapshot();
                return { settings, pitch, isReverse, sourceTransport };
            }),
            fx: {
                input: this.getSharedFxRecoverySnapshot('input'), sharedTrack: this.getSharedFxRecoverySnapshot('track'),
                privateTracks: this.perTrackFxChains.map((bank) => bank.getRecoverySnapshot()),
                sourceOverrides: Array.from(this.trackLoopTransportOverrides, ([trackId, config]) => ({ trackId, config: { ...config } })),
                outputDsp: { algorithm: this.outputDspAlgorithmValue, parameters: copyRecoveryFxParameters(this.outputDspParametersValue), enabled: this.outputDspEnabledValue },
            },
            rhythm: this.rhythmEngine.getRecoverySnapshot(),
            trackFxApply: this.getTrackFxApply().map((gate) => gate.applied),
            outputGain: this.masterOutputGain.value, mainGain: this.mainMixGain.value, trackMixGain: this.trackMixNode.gain.value,
            recordPlay: { ...this.recordPlaySettings },
            autoRec: { ...this.browserAutoRecSettings },
            bounce: this.getBrowserBounceSettings() as BrowserBounceSettings,
        };
    }

    /** Verify a replacement capture/router pair on muted paths, then publish its edges synchronously. */
    private async prepareMemoryGatePair(values: readonly boolean[], preparedInputOutput: AudioNode): Promise<{
        assertReady(): void; commit(): void; rollback(): void; adopt(): void; dispose(): void;
    } | null> {
        if (values.length !== 5 || values.some((value) => typeof value !== 'boolean')) throw new Error('Memory must contain five boolean Track FX gates.');
        if (!this.currentInputStream && values.every((value, index) => value === this.trackFxApplyApplied[index])) return null;
        if (this.context.state !== 'running') throw new Error('Resume Browser audio before preparing a different Memory gate configuration.');
        if (typeof AudioWorkletNode === 'undefined') throw new Error('AudioWorklet is required to prepare Memory gate routing.');
        await this.loadAudioWorkletModule('/worklets/browser-track-fx-router.js');
        await this.loadAudioWorkletModule('/worklets/browser-input-capture.js');
        const revisions = this.trackFxApplyRequestedRevision.map((value) => value + 1);
        if (revisions.some((value) => !Number.isSafeInteger(value))) throw new Error('Memory gate revision exhausted.');
        const generation = this.inputCaptureGeneration + 1;
        if (!Number.isSafeInteger(generation)) throw new Error('Memory input generation exhausted.');
        const source = this.currentInputStream;
        const oldCapture = this.inputCaptureNode, oldRouter = this.trackFxRouterNode, oldMute = this.inputCaptureMuteGainNode;
        const oldRaw = this.inputCaptureRawSource;
        const mute = this.context.createGain(); mute.gain.value = 0;
        let router: AudioWorkletNode | null = null, capture: AudioWorkletNode | null = null;
        let candidateBounceSources: Array<GainNode | null> = [null, null, null, null, null];
        let adopted = false, wired = false;
        let captureReady = false;
        let processorFailure: Error | null = null;
        const acked = new Set<string>();
        const teardown = () => {
            if (capture) {
                try { preparedInputOutput.disconnect(capture); } catch { /* unpublished edge */ }
                try { this.inputFxChain.output.disconnect(capture); } catch { /* unpublished edge */ }
                try { source?.disconnect(capture); } catch { /* unpublished edge */ }
                try { this.rhythmEngine.outputNode.disconnect(capture); } catch { /* unpublished edge */ }
                this.disconnectBouncePlaybackSources(capture, candidateBounceSources);
                capture.port.onmessage = null; capture.onprocessorerror = null;
                try { capture.disconnect(); capture.port.close(); } catch { /* unpublished node */ }
            }
            if (router) { router.port.onmessage = null; router.onprocessorerror = null; try { router.disconnect(); router.port.close(); } catch { /* unpublished node */ } }
            mute.disconnect();
        };
        try {
            router = new AudioWorkletNode(this.context, 'rc505-track-fx-router', {
                numberOfInputs: 5, numberOfOutputs: 10, outputChannelCount: Array(10).fill(2), channelCount: 2, channelCountMode: 'explicit',
                processorOptions: { trackCount: 5, initialTrackFxApply: values.slice() },
            });
            capture = new AudioWorkletNode(this.context, 'rc505-input-capture', {
                numberOfInputs: this.deskRouter ? 18 : 8, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers',
                processorOptions: { deskRouting: !!this.deskRouter, trackCount: 5, chunkSize: 16384, chunkPoolSize: 3, preRollFrames: 8192, maxRecordingBytes: 384 * 1024 * 1024,
                    sampleRate: this.context.sampleRate, initialTrackFxApply: values.slice(), rhythmPhaseEpochBuffer: this.rhythmPhaseEpochBuffer },
            });
            router.connect(mute); capture.connect(mute); mute.connect(this.context.destination);
            // The candidate tap only observes the already-authorized source. Its output is always silent.
            if (source) source.connect(capture, 0, 0);
            preparedInputOutput.connect(capture, 0, 1);
            this.rhythmEngine.outputNode.connect(capture, 0, 7);
            candidateBounceSources = this.connectBouncePlaybackSources(capture);
            const applyFrame = Math.ceil(this.context.currentTime * this.context.sampleRate) + Math.max(4096, this.selectedBufferFrames * 8);
            await new Promise<void>((resolve, reject) => {
                const timeout = setTimeout(() => finish(new Error('Memory replacement capture/router did not jointly acknowledge all five gates.')), 3000);
                let settled = false;
                const finish = (error?: Error) => {
                    if (settled) return; settled = true; clearTimeout(timeout);
                    if (error) reject(error); else resolve();
                };
                const receive = (route: 'input' | 'track', data: any) => {
                    if (data?.type === 'INPUT_CAPTURE_READY') {
                        captureReady = data.inputGeneration === generation && data.sampleRate === this.context.sampleRate
                            && Number.isSafeInteger(data.preRollValidFrames) && Number.isSafeInteger(data.requiredPreRollFrames)
                            && data.requiredPreRollFrames >= MINIMUM_EXACT_CAPTURE_PREROLL_FRAMES
                            && data.preRollValidFrames >= data.requiredPreRollFrames && data.preRollValidFrames <= data.preRollCapacityFrames
                            && data.latestAvailableFrame - data.oldestAvailableFrame === data.preRollValidFrames;
                    }
                    if (data?.type === 'INPUT_CAPTURE_NOT_READY') captureReady = false;
                    if (data?.type !== 'TRACK_FX_APPLY_ACK') return;
                    const index = data.trackIndex;
                    if (!Number.isInteger(index) || index < 0 || index > 4 || data.route !== route || data.revision !== revisions[index]
                        || data.enabled !== values[index] || data.requestedFrame !== applyFrame || data.appliedFrame !== applyFrame || data.ok !== true) {
                        finish(new Error('Memory replacement gate acknowledgement disagreed with its prepared render frame.')); return;
                    }
                    acked.add(`${route}:${index}`);
                    if (acked.size === 10) finish();
                };
                router!.port.onmessage = (event) => receive('track', event.data);
                capture!.port.onmessage = (event) => receive('input', event.data);
                router!.onprocessorerror = capture!.onprocessorerror = () => {
                    processorFailure = new Error('Memory replacement gate processor failed before publication.'); finish(processorFailure);
                };
                if (source) capture!.port.postMessage({ type: 'INPUT_READY', ready: true, generation, sampleRate: this.context.sampleRate });
                for (let index = 0; index < 5; index++) {
                    const message = { type: 'SET_TRACK_FX_APPLY', trackIndex: index, enabled: values[index], revision: revisions[index], applyFrame };
                    router!.port.postMessage(message); capture!.port.postMessage(message);
                }
            });
            const nextRouter = router, nextCapture = capture;
            const trackEdges = this.tracks.map((track) => track.prepareMemoryTrackFxRouter(oldRouter, nextRouter));
            // Preconnect silent selector outputs: no track feeds the candidate until the fence.
            this.connectTrackFxRouterOutputs(nextRouter);
            return {
                assertReady: () => { if (processorFailure) throw processorFailure; },
                commit: () => {
                    if (processorFailure) throw processorFailure;
                    if (source !== this.currentInputStream || oldCapture !== this.inputCaptureNode || oldRouter !== this.trackFxRouterNode) throw new Error('Input routing changed during Memory preparation.');
                    try {
                        for (const edge of trackEdges) edge.commit();
                        preparedInputOutput.disconnect(nextCapture);
                        this.inputFxChain.output.connect(nextCapture, 0, 1);
                        if (oldCapture) {
                            this.rhythmEngine.outputNode.disconnect(oldCapture);
                            this.inputFxChain.output.disconnect(oldCapture);
                            if (oldRaw) oldRaw.disconnect(oldCapture);
                            this.disconnectBouncePlaybackSources(oldCapture, this.inputCaptureBounceSources);
                        }
                        wired = true;
                    } catch (error) {
                        trackEdges.forEach((edge) => edge.rollback());
                        try { this.inputFxChain.output.disconnect(nextCapture); } catch { /* candidate edge not installed */ }
                        preparedInputOutput.connect(nextCapture, 0, 1);
                        if (oldCapture) { this.rhythmEngine.outputNode.connect(oldCapture, 0, 7); this.inputFxChain.output.connect(oldCapture, 0, 1); oldRaw?.connect(oldCapture, 0, 0); this.inputCaptureBounceSources.forEach((source, index) => source?.connect(oldCapture, 0, index + 2)); }
                        throw error;
                    }
                },
                rollback: () => {
                    if (!wired) return;
                    trackEdges.forEach((edge) => edge.rollback());
                    this.inputFxChain.output.disconnect(nextCapture); preparedInputOutput.connect(nextCapture, 0, 1);
                    if (oldCapture) { this.rhythmEngine.outputNode.connect(oldCapture, 0, 7); this.inputFxChain.output.connect(oldCapture, 0, 1); oldRaw?.connect(oldCapture, 0, 0); this.inputCaptureBounceSources.forEach((source, index) => source?.connect(oldCapture, 0, index + 2)); }
                    wired = false;
                },
                adopt: () => {
                    adopted = true;
                    this.trackFxRouterNode = nextRouter; this.inputCaptureNode = nextCapture; this.inputCaptureMuteGainNode = mute;
                    this.inputCaptureBounceSources = candidateBounceSources;
                    this.inputCaptureRawSource = source; this.inputCaptureGeneration = generation;
                    this.inputCaptureReady = captureReady; this.inputCaptureReadyGeneration = captureReady ? generation : 0;
                    this.inputCaptureUnavailableReason = ''; this.trackFxRouterUnavailableReason = '';
                    nextRouter.port.onmessage = (event) => this.handleTrackFxRouterMessage(event.data);
                    nextCapture.port.onmessage = (event) => this.handleInputCaptureMessage(event.data);
                    nextRouter.onprocessorerror = () => { this.trackFxRouterUnavailableReason = 'Memory Track FX router processor failed.'; this.emitStatus(); };
                    nextCapture.onprocessorerror = () => { this.inputCaptureReady = false; this.inputCaptureUnavailableReason = 'Memory capture processor failed.'; this.emitStatus(); };
                    for (let index = 0; index < 5; index++) {
                        if (this.trackFxApplyApplied[index] !== values[index]) this.trackFxApplySemanticRevision[index]! += 1;
                        this.trackFxApplyApplied[index] = this.trackFxApplyRequested[index] = this.trackFxApplyInputValue[index] = this.trackFxApplyTrackValue[index] = values[index]!;
                        this.trackFxApplyRequestedRevision[index] = this.trackFxApplyInputRevision[index] = this.trackFxApplyTrackRevision[index] = revisions[index]!;
                        this.trackFxApplyFaulted[index] = false; this.trackFxApplyErrors[index] = '';
                    }
                    try { nextRouter.disconnect(mute); } catch { /* keep silent tap sink */ }
                    for (const edge of trackEdges) { try { edge.retire(); } catch { /* old fallback detached */ } }
                    try { oldRouter?.disconnect(); oldRouter?.port.close(); oldCapture?.disconnect(); oldCapture?.port.close(); oldMute?.disconnect(); } catch { /* old nodes detached */ }
                },
                dispose: () => { if (!adopted) teardown(); },
            };
        } catch (error) { teardown(); throw error; }
    }

    /** Build all seven FX banks off graph. Publication briefly pauses Browser monitoring. */
    public async prepareMemoryConfiguration(saved: BrowserMemoryConfiguration, project: ProjectArchive, archiveBytes: number,
        assertCurrent: () => void): Promise<{ commit(): Promise<void>; dispose(): Promise<void> }> {
        assertCurrent();
        if (saved.trackFxApply.some((value) => typeof value !== 'boolean')) throw new Error('Memory gate value is invalid.');
        if (!Number.isFinite(saved.outputGain) || saved.outputGain < 0 || saved.outputGain > 2
            || !Number.isFinite(saved.mainGain) || saved.mainGain < 0 || saved.mainGain > 2
            || !Number.isFinite(saved.trackMixGain) || saved.trackMixGain < 0 || saved.trackMixGain > 2) throw new Error('Memory mixer gain is invalid.');
        if (!saved.recordPlay || Object.keys(saved.recordPlay).length !== 2 || !['REC->PLAY', 'REC->DUB'].includes(saved.recordPlay.recAction)
            || !['MEASURE', 'OFF'].includes(saved.recordPlay.quantize)) throw new Error('Memory lacks supported record/play settings.');
        assertRecordPlaySettings(saved.recordPlay);
        const preparedAutoRec = saved.autoRec ?? { ...DEFAULT_BROWSER_AUTO_REC };
        assertBrowserAutoRecSettings(preparedAutoRec);
        const preparedBounce = normalizeBrowserBounceSettings(saved.bounce);
        if (!Number.isFinite(saved.rhythm.volumePercent) || saved.rhythm.volumePercent < 0 || saved.rhythm.volumePercent > 100
            || saved.rhythm.wasRunning !== false) throw new Error('Memory Rhythm must have a valid volume and stopped capture state.');
        const settings = this.tracks.map((track, index) => track.prepareMemorySettings(saved.tracks[index]!));
        if (saved.rc505Settings !== undefined && !this.wantsWasmTransport) {
            throw new Error('This Memory needs the Browser WASM track scheduler.');
        }
        const token = this.captureProjectRestoreToken();
        const pcm = this.wantsWasmTransport
            ? await this.prepareWasmProjectArchive(project, archiveBytes, token, saved.trackFxApply, assertCurrent, saved)
            : this.prepareProjectArchive(project, archiveBytes, token, 'memory-boundary');
        // A prototype host reuses adapter factories, but owns every mutable bank and anchor.
        // It never creates another engine/context or subscribes to transport/device input.
        const stage = Object.create(this) as BrowserAudioEngine;
        let committed = false;
        stage.tracks = [];
        stage.deskInserts = new Set(); stage.deskRouter = null;
        stage.inputFxInstances = [null, null, null, null]; stage.trackFxInstances = [null, null, null, null];
        stage.inputFxTypes = [null, null, null, null]; stage.trackFxTypes = [null, null, null, null];
        stage.inputFxActive = [false, false, false, false]; stage.trackFxActive = [false, false, false, false];
        stage.inputFxAmounts = [null, null, null, null]; stage.trackFxAmounts = [null, null, null, null];
        stage.inputFxChain = new FXChain(this.context); stage.outputFxChain = new FXChain(this.context);
        stage.currentMediaSource = null; stage.currentInputStream = null; stage.inputCaptureNode = null;
        stage.statusListeners = new Set(); stage.officialFxParameterOverrides = new WeakMap();
        stage.emitStatus = () => { if (committed) { this.lastError = stage.lastError; this.emitStatus(); } };
        stage.trackLoopTransportOverrides = new Map();
        stage.selectedHrmAutoMidiTarget = null; stage.selectedTrackMidiTarget = null;
        stage.perTrackFxChains = Array.from({ length: 5 }, () => new BrowserTrackFxChain(this.context,
            () => this.ensureFxWorkletModule(), () => { if (committed) this.emitStatus(); }, () => committed ? Transport.getInstance().bpm : project.bpm,
            () => committed ? Transport.getInstance().quarterNotesPerMeasure : project.transport.timeSignatureNumerator * 4 / project.transport.timeSignatureDenominator,
            (trackId) => this.tracks[trackId - 1]?.playbackSourceOutput ?? null));
        let candidateOutput: AudioWorkletNode | null = null;
        let candidateOutputWasmEffectId: string | undefined;
        let gates: Awaited<ReturnType<BrowserAudioEngine['prepareMemoryGatePair']>> = null;
        let outputFailure: Error | null = null;
        const preparedOutputParameters = { ...saved.fx.outputDsp.parameters } as BrowserFxParameters;
        const preparedOverrides = new Map(saved.fx.sourceOverrides.map(({ trackId, config }) => [trackId, { ...config }]));
        let disposed = false;
        let preparedSource: GainNode | null = null;
        const disposeStage = () => {
            try { preparedSource?.disconnect(stage.inputFxChain.input); } catch { /* unpublished source edge */ }
            for (const bank of stage.perTrackFxChains) bank.dispose();
            for (const fx of [...stage.inputFxInstances, ...stage.trackFxInstances]) fx?.dispose();
            stage.inputFxChain.dispose(); stage.outputFxChain.dispose();
            candidateOutput?.disconnect(); candidateOutput?.port.close(); candidateOutput = null;
            gates?.dispose();
        };
        try {
            const configure = (location: 'input' | 'track', slots: readonly BrowserRecoveryFxSlot[]) => {
                if (!Array.isArray(slots) || slots.length !== 4) throw new Error('Memory FX bank must have four slots.');
                slots.forEach((slot, index) => {
                    if (slot.state === 'loading' || slot.state === 'error' || slot.requestedType || slot.requestedActive !== null) throw new Error('Memory contains an unacknowledged FX request.');
                    if (!slot.type) return;
                    stage.setFxType(location, index, slot.type);
                    if ((location === 'input' ? stage.inputFxTypes : stage.trackFxTypes)[index] !== slot.type) throw new Error(`Memory ${location} FX type rejected.`);
                    const parameters = Object.fromEntries(Object.entries(slot.parameters).filter(([key]) => key !== 'bypassed'));
                    if (Object.values(parameters).some((value) => typeof value !== 'number' || !Number.isFinite(value))) throw new Error('Memory FX has unsupported scalar controls.');
                    if (slot.amount !== null) stage.setFxParam(location, index, slot.amount);
                    stage.setFxNamedParameters(location, index, parameters as Record<string, number>);
                    stage.setFxActive(location, index, slot.active);
                });
            };
            configure('input', saved.fx.input); configure('track', saved.fx.sharedTrack);
            stage.rebuildInputChain(); stage.rebuildOutputChain();
            if (saved.fx.privateTracks.length !== 5) throw new Error('Memory needs five private FX banks.');
            saved.fx.privateTracks.forEach((slots, trackIndex) => {
                if (slots.length !== 4) throw new Error('Memory private FX bank must have four slots.');
                slots.forEach((slot, index) => {
                    if (slot.state === 'loading' || slot.state === 'error' || slot.requestedType || slot.requestedActive !== null) throw new Error(`Memory private FX ${trackIndex + 1}/${index} is not acknowledged (${slot.state}, ${slot.requestedType}, ${slot.requestedActive}, ${slot.error}).`);
                    if (!slot.type) return;
                    const bank = stage.perTrackFxChains[trackIndex]!;
                    if (!bank.setType(index, slot.type)) throw new Error('Memory private FX type rejected.');
                    if (slot.amount !== null && !bank.setParameter(index, slot.amount)) throw new Error('Memory private FX amount rejected.');
                    if (Object.values(slot.parameters).some((value) => typeof value !== 'number')) throw new Error('Memory private FX controls must be numeric.');
                    if (Object.keys(slot.parameters).length && !bank.setNamedParameters(index, slot.parameters as Record<string, number>)) throw new Error('Memory private FX parameters rejected.');
                    if (!bank.setActive(index, slot.active)) throw new Error('Memory private FX active state rejected.');
                });
            });
            const rhythm = new RhythmEngine(this.context);
            try {
                if (!rhythm.setSettings(saved.rhythm as Parameters<RhythmEngine['setSettings']>[0])) throw new Error('Memory Rhythm settings rejected.');
            } finally { rhythm.outputNode.disconnect(); }
            stage.syncFxClock(project.bpm, project.transport.timeSignatureNumerator * 4 / project.transport.timeSignatureDenominator);
            await stage.waitForRecoveryFxReady({ fx: saved.fx } as BrowserRecoverySnapshot, true);
            if (saved.fx.outputDsp.algorithm !== null) {
                const output = await this.prepareOutputDspStage(saved.fx.outputDsp.algorithm as BrowserFxAlgorithm,
                    preparedOutputParameters, saved.fx.outputDsp.enabled);
                candidateOutput = output.node;
                candidateOutputWasmEffectId = output.effectId;
                candidateOutput.onprocessorerror = () => { outputFailure = new Error('Prepared Memory output DSP failed.'); };
            }
            for (const { trackId, config } of saved.fx.sourceOverrides) if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5 || !isNativeLoopTransportConfig(config)) throw new Error('Memory loop source override is invalid.');
            preparedSource = this.currentInputStream;
            preparedSource?.connect(stage.inputFxChain.input);
            gates = await this.prepareMemoryGatePair(saved.trackFxApply, stage.inputFxChain.output);
            assertCurrent();
        } catch (error) { pcm.dispose(); disposeStage(); throw error; }
        return {
            commit: async () => {
                if (disposed || committed) throw new Error('Memory candidate is no longer prepared.');
                if (outputFailure) throw outputFailure;
                await stage.waitForRecoveryFxReady({ fx: saved.fx } as BrowserRecoverySnapshot, true);
                assertCurrent();
                gates?.assertReady();
                const wasRunning = this.context.state === 'running';
                if (wasRunning) await this.context.suspend();
                try {
                    assertCurrent();
                    gates?.assertReady();
                    if (outputFailure) throw outputFailure;
                    const old = this.captureMemoryConfiguration();
                    const oldTransport = this.captureProjectRestoreToken().transport;
                    const oldBanks = this.perTrackFxChains;
                    const swapped: number[] = [];
                    const oldInput = this.inputFxInstances, oldTrack = this.trackFxInstances;
                    const oldOutput = this.outputDspFxNode;
                    const outputSource = this.sharedTrackFxJoinNode;
                    const detachShared = (location: 'input' | 'track', effects: Array<FXBase | null>) => {
                        const head = location === 'input' ? this.inputFxChain.input : this.outputFxChain.input;
                        head.disconnect();
                        for (const effect of effects) effect?.output.disconnect();
                    };
                    const connectShared = (location: 'input' | 'track', effects: Array<FXBase | null>) => {
                        let node: AudioNode = location === 'input' ? this.inputFxChain.input : this.outputFxChain.input;
                        for (const fx of effects) if (fx) { node.connect(fx.input); node = fx.output; }
                        node.connect(location === 'input' ? this.inputFxChain.output : this.outputFxChain.output);
                    };
                    try {
                        // Only reversible graph/AudioParam edits occur before PCM publication.
                        gates?.commit();
                        for (let index = 0; index < 5; index++) {
                            const previous = oldBanks[index]!, next = stage.perTrackFxChains[index]!;
                            this.tracks[index]!.replaceTrackFxInsert(previous.input, previous.output, next.input, next.output); swapped.push(index);
                        }
                        detachShared('input', oldInput); detachShared('track', oldTrack);
                        stage.inputFxChain.input.disconnect(); stage.outputFxChain.input.disconnect();
                        try { preparedSource?.disconnect(stage.inputFxChain.input); } catch { /* staged source already detached */ }
                        for (const fx of [...stage.inputFxInstances, ...stage.trackFxInstances]) fx?.output.disconnect();
                        connectShared('input', stage.inputFxInstances); connectShared('track', stage.trackFxInstances);
                        outputSource.disconnect(oldOutput ?? this.mainGainNode);
                        if (candidateOutput) { outputSource.connect(candidateOutput); candidateOutput.connect(this.mainGainNode); }
                        else outputSource.connect(this.mainGainNode);
                        settings.forEach((setting) => setting.commit());
                        this.rhythmEngine.setSettings(saved.rhythm as Parameters<RhythmEngine['setSettings']>[0]); this.rhythmEngine.setVolume(saved.rhythm.volumePercent);
                        this.masterOutputGain.value = saved.outputGain; this.mainMixGain.value = saved.mainGain; this.trackMixNode.gain.value = saved.trackMixGain; this.dryTrackMixGainNode.gain.value = saved.trackMixGain;
                        this.recordPlaySettings = { ...saved.recordPlay };
                        this.browserAutoRecSettings = { ...preparedAutoRec };
                        this.browserBounceSettings = normalizeBrowserBounceSettings(preparedBounce);
                        // No await occurs between the graph edits and all-five PCM publication.
                        pcm.commit();
                    } catch (error) {
                        gates?.rollback();
                        for (const index of swapped.reverse()) {
                            const previous = oldBanks[index]!, next = stage.perTrackFxChains[index]!;
                            this.tracks[index]!.replaceTrackFxInsert(next.input, next.output, previous.input, previous.output);
                        }
                        detachShared('input', stage.inputFxInstances); detachShared('track', stage.trackFxInstances);
                        connectShared('input', oldInput); connectShared('track', oldTrack);
                        outputSource.disconnect(); outputSource.connect(oldOutput ?? this.mainGainNode);
                        settings.forEach((setting) => setting.rollback());
                        this.rhythmEngine.setSettings(old.rhythm as Parameters<RhythmEngine['setSettings']>[0]); this.rhythmEngine.setVolume(old.rhythm.volumePercent);
                        this.masterOutputGain.value = old.outputGain; this.mainMixGain.value = old.mainGain; this.trackMixNode.gain.value = old.trackMixGain; this.dryTrackMixGainNode.gain.value = old.trackMixGain;
                        this.recordPlaySettings = { ...old.recordPlay };
                        this.browserAutoRecSettings = { ...(old.autoRec ?? DEFAULT_BROWSER_AUTO_REC) };
                        this.browserBounceSettings = normalizeBrowserBounceSettings(old.bounce);
                        const transport = Transport.getInstance();
                        // The signature setter stores before notifying. A throwing observer must not
                        // interrupt restoration of the remaining transport fields.
                        try { transport.timeSignature = [oldTransport.timeSignatureNumerator, oldTransport.timeSignatureDenominator]; } catch { /* observer failure; value is restored */ }
                        transport.masterTrackId = oldTransport.masterTrackId; transport.masterLoopLengthSamples = oldTransport.masterLoopLengthSamples;
                        transport.measureLength = oldTransport.measureLengthSeconds; transport.bpm = oldTransport.bpm;
                        // Restore this engine's clock consumers directly; external observers are
                        // intentionally not re-entered while recovering a rejected publication.
                        this.handleTransportBpmChange();
                        throw error;
                    }
                    this.inputFxInstances = stage.inputFxInstances; this.trackFxInstances = stage.trackFxInstances;
                    this.inputFxTypes = stage.inputFxTypes; this.trackFxTypes = stage.trackFxTypes;
                    this.inputFxActive = stage.inputFxActive; this.trackFxActive = stage.trackFxActive;
                    this.inputFxAmounts = stage.inputFxAmounts; this.trackFxAmounts = stage.trackFxAmounts;
                    this.officialFxParameterOverrides = stage.officialFxParameterOverrides;
                    this.perTrackFxChains = stage.perTrackFxChains; this.outputDspFxNode = candidateOutput;
                    this.outputDspWasmEffectId = candidateOutputWasmEffectId;
                    if (candidateOutput) candidateOutput.onprocessorerror = () => { this.lastError = 'Memory output DSP processor failed.'; this.emitStatus(); };
                    this.outputDspAlgorithmValue = saved.fx.outputDsp.algorithm as BrowserFxAlgorithm | null;
                    this.outputDspParametersValue = preparedOutputParameters; this.outputDspEnabledValue = saved.fx.outputDsp.enabled;
                    this.trackLoopTransportOverrides = preparedOverrides;
                    // PCM publication resets its direction; semantic Memory owns the saved direction.
                    this.tracks.forEach((track, index) => { track.isReverse = saved.tracks[index]!.isReverse; });
                    committed = true;
                    gates?.adopt();
                    this.deskRouter?.setCapture(this.inputCaptureNode);
                    for (const bank of this.deskInserts ?? []) this.syncDeskInsert(bank);
                    // Resume the restored project with input monitoring muted.
                    // Keep the incumbent monitoring unchanged if publication fails.
                    if (this.monitoringEnabled) {
                        this.monitorMixGain.setValueAtTime(0, this.context.currentTime);
                        this.monitoringEnabled = false;
                        this.deskRouter?.refreshLevels();
                        for (const listener of this.monitoringListeners) {
                            try { listener(false); } catch (error) { console.error('Memory monitoring observer failed:', error); }
                        }
                    }
                    // Disposing detached nodes is best effort and cannot turn a published Memory into a failed load.
                    for (const bank of oldBanks) { try { bank.dispose(); } catch { /* detached */ } }
                    for (const fx of [...oldInput, ...oldTrack]) { try { fx?.dispose(); } catch { /* detached */ } }
                    try { oldOutput?.disconnect(); oldOutput?.port.close(); } catch { /* detached */ }
                } finally {
                    if (wasRunning && this.context.state === 'suspended') {
                        try { await this.context.resume(); } catch { this.lastError = 'Memory published; Browser audio remains suspended. Resume audio to continue monitoring.'; }
                    }
                }
            },
            dispose: async () => { if (disposed) return; disposed = true; pcm.dispose(); if (!committed) disposeStage(); else { stage.inputFxChain.dispose(); stage.outputFxChain.dispose(); } },
        };
    }

    public async exportProjectArchive(name: string): Promise<Uint8Array> {
        if (this.tracks.length !== 5) throw new Error('Project memory export requires all five Browser tracks');
        const revisions = this.tracks.map((track) => track.projectRevision);
        const transport = Transport.getInstance();
        const transportSnapshot = {
            bpm: transport.bpm,
            masterTrackId: transport.masterTrackId,
            measureLengthSeconds: transport.measureLength,
            masterLoopLengthSamples: transport.masterLoopLengthSamples,
            timeSignatureNumerator: transport.timeSignature[0],
            timeSignatureDenominator: transport.timeSignature[1],
        };
        const rackTracks = this.wasmRack ? await this.wasmRack.inspectProject() : null;
        const legacySnapshots = rackTracks ? null : this.tracks.map(track => track.getProjectPcmSnapshot());
        const pcmSamples = rackTracks
            ? rackTracks.reduce((sum, track) => sum + track.frames * 2, 0)
            : legacySnapshots!.reduce((sum, snapshot) => sum + (snapshot ? snapshot.frameCount * snapshot.channels : 0), 0);
        const pcmBytes = pcmSamples * Float32Array.BYTES_PER_ELEMENT;
        if (!Number.isSafeInteger(pcmBytes) || pcmBytes > PROJECT_ARCHIVE_LIMITS.maxPayloadBytes) {
            throw new Error(`Project PCM exceeds the ${Math.floor(PROJECT_ARCHIVE_LIMITS.maxPayloadBytes / (1024 * 1024))} MiB archive payload limit`);
        }
        const snapshots: (ProjectTrackPcmSnapshot | null)[] = rackTracks
            ? (await this.wasmRack!.readProjectPcm(rackTracks)).map((channelData, index) => channelData ? {
                revision: rackTracks[index]!.revision,
                sampleRate: this.context.sampleRate,
                frameCount: channelData[0].length,
                channels: 2,
                originalRecordingBpm: this.tracks[index]!.originalRecordingBpm,
                channelData,
            } : null)
            : legacySnapshots!;
        if (transportSnapshot.masterTrackId !== null) {
            const master = snapshots[transportSnapshot.masterTrackId - 1];
            if (!master || master.frameCount !== transportSnapshot.masterLoopLengthSamples) {
                throw new Error('Project export canceled because master-loop length does not match the referenced track PCM');
            }
        } else if (transportSnapshot.masterLoopLengthSamples !== 0 || transportSnapshot.measureLengthSeconds !== 0) {
            throw new Error('Project export canceled because unmastered transport metadata contains loop timing');
        }
        const projectTransport = {
            masterTrackId: transportSnapshot.masterTrackId,
            // setBpm() can leave the live measure cache stale; archive the consistent
            // value derived from its saved BPM/signature and restore that exact timing.
            measureLengthSeconds: transportSnapshot.masterTrackId === null ? 0 : transport.getMeasureDuration(),
            masterLoopLengthSamples: transportSnapshot.masterLoopLengthSamples,
            timeSignatureNumerator: transportSnapshot.timeSignatureNumerator,
            timeSignatureDenominator: transportSnapshot.timeSignatureDenominator,
        };
        const tracks = snapshots.map((snapshot) => snapshot ? {
            sampleRate: snapshot.sampleRate,
            frameCount: snapshot.frameCount,
            channels: snapshot.channels,
            originalTempoBpm: snapshot.originalRecordingBpm,
            channelData: snapshot.channelData,
        } : null) as unknown as ProjectArchiveTrackList;
        const archiveVersion = snapshots.some((snapshot) => snapshot?.originalRecordingBpm !== null && snapshot !== null) ? 2 : 1;
        const input: ProjectArchiveInput = {
            name,
            bpm: transportSnapshot.bpm,
            transport: projectTransport,
            tracks,
        };
        // The codec writes PCM into its final archive before awaiting digest work.
        // Any edit during the async digest phase aborts the save rather than storing
        // a mixed-generation project.
        // Preserve known source BPM in v2. When every track is unknown, keep
        // emitting the v1-compatible archive so older Native hosts can import it.
        const archive = await encodeProjectArchive(input, { version: archiveVersion });
        const rackChanged = rackTracks && (await this.wasmRack!.inspectProject()).some((track, index) =>
            track.revision !== rackTracks[index]!.revision || track.frames !== rackTracks[index]!.frames);
        const currentTransport = Transport.getInstance();
        if (rackChanged || this.tracks.some((track, index) => track.projectRevision !== revisions[index] || track.historyBusy)
            || currentTransport.bpm !== transportSnapshot.bpm
            || currentTransport.masterTrackId !== transportSnapshot.masterTrackId
            || currentTransport.measureLength !== transportSnapshot.measureLengthSeconds
            || currentTransport.masterLoopLengthSamples !== transportSnapshot.masterLoopLengthSamples
            || currentTransport.timeSignature[0] !== transportSnapshot.timeSignatureNumerator
            || currentTransport.timeSignature[1] !== transportSnapshot.timeSignatureDenominator) {
            throw new Error('Project memory export canceled because a track changed while the archive was being prepared');
        }
        return archive;
    }

    /** Capture the state a delayed ProjectMemory load is allowed to replace. */
    public captureProjectRestoreToken(): BrowserProjectRestoreToken {
        const transport = Transport.getInstance();
        return Object.freeze({
            tracks: Object.freeze(this.tracks.map((track) => Object.freeze({
                revision: track.projectRevision,
                historyBusy: track.historyBusy,
                canUndo: track.canUndo,
                canRedo: track.canRedo,
                retainedHistoryBytes: track.historyRetainedBytes,
                unavailableReason: track.historyUnavailableReason,
            }))),
            transport: Object.freeze({
                bpm: transport.bpm,
                state: transport.state,
                masterTrackId: transport.masterTrackId,
                measureLengthSeconds: transport.measureLength,
                masterLoopLengthSamples: transport.masterLoopLengthSamples,
                timeSignatureNumerator: transport.timeSignature[0],
                timeSignatureDenominator: transport.timeSignature[1],
            }),
        });
    }

    private matchesProjectRestoreToken(token: BrowserProjectRestoreToken): boolean {
        if (token.tracks.length !== this.tracks.length) return false;
        const tracksMatch = this.tracks.every((track, index) => {
            const expected = token.tracks[index];
            return expected !== undefined
                && track.projectRevision === expected.revision
                && track.historyBusy === expected.historyBusy
                && track.canUndo === expected.canUndo
                && track.canRedo === expected.canRedo
                && track.historyRetainedBytes === expected.retainedHistoryBytes
                && track.historyUnavailableReason === expected.unavailableReason;
        });
        const transport = Transport.getInstance();
        return tracksMatch
            && transport.bpm === token.transport.bpm
            && transport.state === token.transport.state
            && transport.masterTrackId === token.transport.masterTrackId
            && transport.measureLength === token.transport.measureLengthSeconds
            && transport.masterLoopLengthSamples === token.transport.masterLoopLengthSamples
            && transport.timeSignature[0] === token.transport.timeSignatureNumerator
            && transport.timeSignature[1] === token.transport.timeSignatureDenominator;
    }

    /** Prepare the five tracks off the live graph, then publish the result together. */
    public restoreProjectArchive(project: ProjectArchive, archiveBytes: number, operationToken: BrowserProjectRestoreToken,
        assertCurrent: () => void = () => {}): void | Promise<void> {
        if (this.wantsWasmTransport) {
            return this.restoreWasmProjectArchive(project, archiveBytes, operationToken, assertCurrent);
        }
        const prepared = this.prepareProjectArchive(project, archiveBytes, operationToken);
        try { prepared.commit(); } finally { prepared.dispose(); }
    }

    private validateProjectArchive(project: ProjectArchive, archiveBytes: number, operationToken: BrowserProjectRestoreToken): number {
        if (this.tracks.length !== 5 || project.tracks.length !== 5) throw new Error('Project memory import requires exactly five Browser tracks');
        if (!Number.isSafeInteger(archiveBytes) || archiveBytes < 1 || archiveBytes > PROJECT_ARCHIVE_LIMITS.maxArchiveBytes) {
            throw new Error('Project archive size is outside the supported import limit');
        }
        if (operationToken.tracks.some((track) => track.historyBusy) || !this.matchesProjectRestoreToken(operationToken)) {
            throw new Error('Project load canceled because a track, PCM history, or transport changed while the archive was being read; retry after edits finish');
        }
        const transportState = project.transport;
        if (!Number.isFinite(project.bpm) || project.bpm < 40 || project.bpm > 300
            || !Number.isFinite(transportState.measureLengthSeconds) || transportState.measureLengthSeconds < 0
            || !Number.isSafeInteger(transportState.masterLoopLengthSamples) || transportState.masterLoopLengthSamples < 0
            || !Number.isInteger(transportState.timeSignatureNumerator) || transportState.timeSignatureNumerator < 1 || transportState.timeSignatureNumerator > 32
            || !Number.isInteger(transportState.timeSignatureDenominator) || ![1, 2, 4, 8, 16, 32].includes(transportState.timeSignatureDenominator)) {
            throw new Error('Project transport metadata is invalid');
        }
        if (this.tracks.some((track) => track.historyBusy)) {
            throw new Error('Stop recording and overdubbing on every track before loading project memory');
        }
        const masterId = transportState.masterTrackId;
        if (masterId !== null && (!Number.isInteger(masterId) || masterId < 1 || masterId > 5 || !project.tracks[masterId - 1])) {
            throw new Error('Project master track does not refer to a non-empty loop');
        }
        if (masterId === null && (transportState.masterLoopLengthSamples !== 0 || transportState.measureLengthSeconds !== 0)) {
            throw new Error('Project has transport timing metadata without a master track');
        }

        let incomingPcmBytes = 0;
        for (const track of project.tracks) {
            if (!track) continue;
            if (track.channels !== 1 && track.channels !== 2 || !Number.isSafeInteger(track.frameCount) || track.frameCount < 1
                || !Number.isFinite(track.sampleRate) || track.sampleRate < 8_000 || track.sampleRate > 384_000
                || track.pcm.length !== track.frameCount * track.channels) {
                throw new Error('Project contains an invalid loop length, sample rate, or channel count');
            }
            incomingPcmBytes += track.pcm.byteLength;
            for (const sample of track.pcm) {
                if (!Number.isFinite(sample)) throw new Error('Project contains a non-finite PCM sample');
            }
        }
        if (masterId !== null) {
            const masterTrack = project.tracks[masterId - 1]!;
            if (transportState.masterLoopLengthSamples !== masterTrack.frameCount) {
                throw new Error('Project master-loop sample length does not match the referenced track PCM');
            }
            const quarterNotesPerMeasure = transportState.timeSignatureNumerator * 4 / transportState.timeSignatureDenominator;
            const expectedMeasureLength = quarterNotesPerMeasure * 60 / project.bpm;
            if (Math.abs(transportState.measureLengthSeconds - expectedMeasureLength) > Math.max(1e-9, expectedMeasureLength * 1e-9)) {
                throw new Error('Project master measure timing is inconsistent with its BPM and time signature');
            }
        }
        if (!Number.isSafeInteger(incomingPcmBytes) || incomingPcmBytes > PROJECT_ARCHIVE_LIMITS.maxPayloadBytes) {
            throw new Error('Project PCM exceeds the supported aggregate payload limit');
        }
        return incomingPcmBytes;
    }

    private async restoreWasmProjectArchive(project: ProjectArchive, archiveBytes: number, token: BrowserProjectRestoreToken,
        assertCurrent: () => void): Promise<void> {
        const prepared = await this.prepareWasmProjectArchive(project, archiveBytes, token, [...this.trackFxApplyApplied], assertCurrent);
        try {
            assertCurrent();
            prepared.commit();
        } finally {
            prepared.dispose();
        }
    }

    private observeWasmRack(rack: BrowserWasmRack): void {
        rack.onState(({ tracks }) => {
            if (this.wasmRack !== rack) return;
            tracks.forEach((status, index) => this.tracks[index]!.adoptWasmTransportState(status));
        });
    }

    private async prepareWasmProjectArchive(project: ProjectArchive, archiveBytes: number,
        token: BrowserProjectRestoreToken, gates: readonly boolean[], assertCurrent: () => void,
        memory?: BrowserMemoryConfiguration): Promise<{
        commit(): void; dispose(): void;
    }> {
        const live = this.wasmRack;
        if (!live || this.context.state !== 'running') throw new Error('Start Browser WASM audio before loading a project.');
        const memoryTracks = memory?.tracks;
        const previousSettings = this.rc505Settings;
        const preparedSettings = memory ? browserMemoryRc505Settings(memory) : previousSettings;
        const previousRecordPlay = this.recordPlaySettings;
        if (token.transport.state !== TransportState.STOPPED || this.rhythmEngine.isRunning) {
            throw new Error('Stop all loop tracks and rhythm before loading a WASM project.');
        }
        this.validateProjectArchive(project, archiveBytes, token);
        const capacity = this.context.sampleRate * BROWSER_WASM_LOOP_CAPACITY_SECONDS;
        if (project.tracks.some(track => track && wasmProjectFrames(track, this.context.sampleRate) > capacity)) {
            throw new Error('A project track exceeds the Browser WASM limit of 300 seconds.');
        }
        const transport = Transport.getInstance();
        const clockRevision = transport.projectMutationRevision;
        const stateBefore = await live.inspectProject();
        if (stateBefore.some(track => track.state !== 0 && track.state !== 2)) throw new Error('Stop all loop tracks before loading a WASM project.');
        const assertUnchanged = () => {
            if (this.wasmRack !== live || !live.isSettled || this.context.state === 'closed'
                || this.rc505Settings !== previousSettings || (!memory && previousRecordPlay !== this.recordPlaySettings)
                || this.hasPendingRc505Settings()
                || transport.projectMutationRevision !== clockRevision || !this.matchesProjectRestoreToken(token)
                || this.tracks.some(track => track.state !== TrackState.EMPTY && track.state !== TrackState.STOPPED)) {
                throw new Error('Browser tracks or transport changed while preparing the WASM project.');
            }
        };
        const fence = () => { assertCurrent(); assertUnchanged(); };
        fence();
        const candidate = await BrowserWasmRack.create(this.context, BROWSER_WASM_LOOP_CAPACITY_SECONDS, true, true, this.rhythmPhaseEpochBuffer);
        let committed = false;
        let disposed = false;
        try {
            await Promise.all(gates.map((enabled, track) => candidate.command({ type: 'stageInputFx', track, enabled })));
            await Promise.all(this.tracks.map(async (controller, track) => {
                const saved = memoryTracks?.[track];
                const config = saved?.settings ?? controller.track;
                await candidate.command({
                    type: 'trackConfig', track, oneShot: config.oneShot === 'ON', reverse: saved?.isReverse ?? controller.isReverse,
                    dubMode: ['OVERDUB', 'REPLACE1', 'REPLACE2'].indexOf(config.dubMode),
                });
                const source = wasmSourceSettings((saved ?? controller.getRecoverySnapshot()).sourceTransport, project.bpm);
                if (source.mode !== 0) await candidate.command({ type: 'sourceConfig', track, ...source });
            }));
            await Promise.all(stateBefore.map(({ pitch }, track) => {
                const saved = memoryTracks?.[track]?.pitch;
                if (saved?.mode === 'off' || (!saved && pitch.mode === 0)) return;
                if (saved?.mode === 'LIVE_POLY' && saved.livePoly.playbackRate !== 1) {
                    throw new Error(`Track ${track + 1} Memory needs a LIVE_POLY playback rate unavailable in the C++ engine.`);
                }
                const controls = saved ? {
                    mode: saved.mode === 'LIVE_MONO' ? 1 as const : 2 as const,
                    semitones: saved.mode === 'LIVE_MONO' ? saved.liveMono.semitones : saved.livePoly.semitones,
                    minimumFrequencyHz: saved.liveMono.minimumFrequencyHz,
                    maximumFrequencyHz: saved.liveMono.maximumFrequencyHz,
                    tonalityLimitHz: Math.min(saved.livePoly.tonalityLimitHz, this.context.sampleRate / 2),
                } : {
                    mode: pitch.mode, semitones: pitch.semitones,
                    minimumFrequencyHz: pitch.minimumFrequencyHz, maximumFrequencyHz: pitch.maximumFrequencyHz,
                    tonalityLimitHz: pitch.tonalityLimitHz,
                };
                return candidate.command({ type: 'pitchConfig', track, ...controls });
            }));
            fence();
            const tracks = await candidate.importProjectPcm(this.context, project.tracks, fence);
            const applied = await configureBrowserRc505(candidate, preparedSettings, memory?.recordPlay ?? this.recordPlaySettings,
                { ...this.rc505Clock(), bpm: project.bpm,
                    beatsPerBar: project.transport.timeSignatureNumerator * 4 / project.transport.timeSignatureDenominator },
                project.tracks.map(track => track?.originalTempoBpm ?? 0));
            const finalLive = await live.inspectProject();
            if (finalLive.some((track, index) => track.revision !== stateBefore[index]?.revision)) {
                throw new Error('The active WASM transport changed while preparing the project.');
            }
            fence();
            return {
                commit: () => {
                    if (committed || disposed || !candidate.isSettled) throw new Error('The WASM project candidate is unavailable.');
                    assertUnchanged();
                    const input = this.currentInputStream;
                    const processed = this.inputFxChain.output;
                    const saved = project.transport;
                    const previous = token.transport;
                    this.publishingWasmProject = true;
                    try {
                        input?.connect(candidate.node, 0, 0);
                        processed.connect(candidate.node, 0, 1);
                        this.rhythmEngine.outputNode.connect(candidate.node, 0, 2);
                        this.tracks.forEach((track, index) => candidate.node.connect(track.playbackSourceOutput, index, 0));
                        transport.clearMasterPhaseOrigin();
                        transport.timeSignature = [saved.timeSignatureNumerator, saved.timeSignatureDenominator];
                        transport.masterTrackId = saved.masterTrackId;
                        transport.measureLength = saved.measureLengthSeconds;
                        transport.masterLoopLengthSamples = saved.masterTrackId === null ? 0 : tracks[saved.masterTrackId - 1]!.frames;
                        transport.setBpm(project.bpm);
                    } catch (error) {
                        try { transport.timeSignature = [previous.timeSignatureNumerator, previous.timeSignatureDenominator]; } catch { /* observers may throw after storing */ }
                        transport.masterTrackId = previous.masterTrackId;
                        transport.measureLength = previous.measureLengthSeconds;
                        transport.masterLoopLengthSamples = previous.masterLoopLengthSamples;
                        transport.bpm = previous.bpm;
                        if (input) disconnectAudioNodeIfConnected(input, candidate.node);
                        disconnectAudioNodeIfConnected(processed, candidate.node);
                        disconnectAudioNodeIfConnected(this.rhythmEngine.outputNode, candidate.node);
                        throw error;
                    } finally {
                        this.publishingWasmProject = false;
                    }
                    // The replacement is stopped. Switch the owners without
                    // scheduling any transport against one rack while rendering another.
                    this.wasmRack = candidate;
                    this.tracks.forEach((track, index) => track.adoptImportedWasmTrack(candidate, tracks[index]!,
                        project.tracks[index]?.originalTempoBpm ?? null));
                    this.adoptRc505Settings(applied);
                    this.observeWasmRack(candidate);
                    committed = true;
                    if (input) disconnectAudioNodeIfConnected(input, live.node);
                    disconnectAudioNodeIfConnected(processed, live.node);
                    disconnectAudioNodeIfConnected(this.rhythmEngine.outputNode, live.node);
                    live.dispose();
                },
                dispose: () => {
                    if (disposed) return;
                    disposed = true;
                    if (!committed) candidate.dispose();
                },
            };
        } catch (error) {
            candidate.dispose();
            throw error;
        }
    }

    /** Allocate and validate the complete legacy Browser candidate without publishing PCM. */
    public prepareProjectArchive(project: ProjectArchive, archiveBytes: number, operationToken: BrowserProjectRestoreToken, historyPolicy: 'retain-undo' | 'memory-boundary' = 'retain-undo'): {
        commit(): void; dispose(): void;
    } {
        const incomingPcmBytes = this.validateProjectArchive(project, archiveBytes, operationToken);
        const transport = Transport.getInstance();
        const transportState = project.transport;
        const masterId = transportState.masterTrackId;
        const currentPcmBytes = this.tracks.reduce((sum, track) => {
            const snapshot = track.getProjectPcmSnapshot();
            return sum + (snapshot ? snapshot.frameCount * snapshot.channels * Float32Array.BYTES_PER_ELEMENT : 0);
        }, 0);
        const retainedHistoryBytes = this.tracks.reduce((sum, track) => sum + track.historyRetainedBytes, 0);
        // Conservative all-at-once peak estimate: existing loops/history, archive bytes,
        // decoded PCM, and five candidate AudioBuffers. This is an admission guard, not
        // a claim about opaque browser/engine memory beyond these PCM allocations.
        const estimatedPeakBytes = currentPcmBytes + retainedHistoryBytes + archiveBytes + incomingPcmBytes + incomingPcmBytes;
        const MAX_PROJECT_TRANSACTION_PCM_BYTES = 4 * 1024 * 1024 * 1024;
        if (!Number.isSafeInteger(estimatedPeakBytes) || estimatedPeakBytes > MAX_PROJECT_TRANSACTION_PCM_BYTES) {
            throw new Error('Load canceled: the current loops plus archive and five prepared loops exceed the 4 GiB project-operation PCM estimate');
        }

        const revisions = operationToken.tracks.map((track) => track.revision);
        const importedOriginalRecordingBpms = project.tracks.map((track) => track?.originalTempoBpm ?? null);
        const replacements = project.tracks.map((track) => {
            if (!track) return null;
            const buffer = this.context.createBuffer(track.channels, track.frameCount, track.sampleRate);
            for (let frame = 0; frame < track.frameCount; frame += 1) {
                for (let channel = 0; channel < track.channels; channel += 1) {
                    buffer.getChannelData(channel)[frame] = track.pcm[frame * track.channels + channel]!;
                }
            }
            return buffer;
        });
        if (this.tracks.some((track, index) => track.projectRevision !== revisions[index] || track.historyBusy)) {
            throw new Error('Load canceled because a track changed while new AudioBuffers were being prepared');
        }
        let state: 'prepared' | 'committed' | 'disposed' = 'prepared';
        return {
            commit: () => {
                if (state !== 'prepared') throw new Error('Project candidate is no longer prepared');
                if (!this.matchesProjectRestoreToken(operationToken)) {
                    throw new Error('Project changed after candidate preparation');
                }
        // Semantic Memory has no fallible transport callbacks after PCM publication.
        // Legacy ProjectMemory keeps its existing retain-undo ordering.
        const restoreBeforeTransport = historyPolicy === 'retain-undo'
            ? TrackAudio.restoreProjectBuffersAtomically(this.tracks, replacements, revisions, historyPolicy, importedOriginalRecordingBpms) : null;
        if (restoreBeforeTransport && !restoreBeforeTransport.ok) throw new Error(restoreBeforeTransport.reason ?? 'Project memory restore was rejected');
        transport.stop();
        transport.resetMasterTrack();
        transport.timeSignature = [transportState.timeSignatureNumerator, transportState.timeSignatureDenominator];
        transport.masterTrackId = masterId;
        transport.measureLength = transportState.measureLengthSeconds;
        transport.masterLoopLengthSamples = transportState.masterLoopLengthSamples;
        transport.setBpm(project.bpm);
        if (historyPolicy === 'memory-boundary') {
            const restore = TrackAudio.restoreProjectBuffersAtomically(this.tracks, replacements, revisions, historyPolicy, importedOriginalRecordingBpms);
            if (!restore.ok) throw new Error(restore.reason ?? 'Memory PCM publication was rejected');
        }
                state = 'committed';
            },
            dispose: () => {
                if (state === 'prepared') state = 'disposed';
                replacements.length = 0;
            },
        };
    }

    // ========================================
    // DEVICE PREFERENCES (LOCALSTORAGE)
    // ========================================

    private saveDevicePreferences() {
        try {
            localStorage.setItem('audioInputDeviceId', this.selectedInputDeviceId || '');
            localStorage.setItem('audioOutputDeviceId', this.selectedOutputDeviceId || '');
            console.log('  ?? Device preferences saved');
        } catch (error) {
            console.warn('Failed to save device preferences:', error);
        }
    }

    private loadDevicePreferences() {
        try {
            this.selectedInputDeviceId = localStorage.getItem('audioInputDeviceId') || null;
            this.selectedOutputDeviceId = localStorage.getItem('audioOutputDeviceId') || null;

            if (this.selectedInputDeviceId || this.selectedOutputDeviceId) {
                console.log('?? Loaded saved device preferences');
            }
        } catch (error) {
            console.warn('Failed to load device preferences:', error);
        }
    }

    // ========================================
    // TEST AUDIO
    // ========================================

    /**
     * Play a short test tone to verify output device
     */
    public playTestTone() {
        const osc = this.context.createOscillator();
        const gain = this.context.createGain();

        osc.connect(gain);
        gain.connect(this.deskRouter ? this.masterGainNode : this.context.destination);

        osc.frequency.value = 440; // A4
        gain.gain.value = 0.3;

        const now = this.context.currentTime;
        osc.start(now);
        osc.stop(now + 0.2); // 200ms beep

        console.log('?? Test tone played (440Hz, 200ms)');
    }

    // ========================================
    // LEGACY METHODS (UPDATED FOR SAFETY)
    // ========================================

    /**
     * Get input stream for recording
     * SAFETY: Returns the managed input stream
     */
    public async getInputStream(): Promise<MediaStreamAudioSourceNode> {
        if (this.isAudioContextClosed()) {
            this.handleClosedAudioContext();
            throw new Error(CLOSED_AUDIO_CONTEXT_ERROR);
        }
        if (this.deskGraph) {
            const source = this.deskRouter?.currentInput?.source;
            if (!source) throw new Error('No live audio input device is connected.');
            return source;
        }
        if (this.currentInputStream && !this.hasLiveInputStream() && this.currentMediaStream) {
            this.handleInputTrackEnded(this.currentMediaStream, this.currentInputStream, this.currentInputRequestGeneration);
        }
        if (!this.currentInputStream) {
            // Initialize default input if not set
            await this.setInputDevice(this.selectedInputDeviceId || '');
        }
        if (!this.currentInputStream || !this.hasLiveInputStream()) {
            throw new Error('No live audio input device is connected.');
        }
        if (!this.currentMediaSource) throw new Error('Input source is unavailable.');
        return this.currentMediaSource;
    }

    public async getProcessedInputNode(trackIndex?: number): Promise<AudioNode> {
        await this.getInputStream();
        return trackIndex !== undefined && this.deskRouter
            ? this.deskRouter.processedForTrack(trackIndex) : this.inputFxChain.output;
    }

    // ========================================
    // LOOPBACK LATENCY TEST
    // ========================================

    private async getTestStream(): Promise<MediaStream> {
        try {
            return await this.requestInputStream(this.selectedInputDeviceId || '');
        } catch (error) {
            if (this.selectedInputDeviceId && this.shouldFallbackToDefaultInput(error)) {
                return this.requestInputStream('');
            }
            throw error;
        }
    }

    public async runLoopbackTest(): Promise<number> {
        if (this.isAudioContextClosed()) {
            this.handleClosedAudioContext();
            throw new Error(CLOSED_AUDIO_CONTEXT_ERROR);
        }
        console.log('Starting Loopback Latency Test...');

        try {
            await this.ensureTrackIoWorkletModule();
        } catch (error) {
            this.lastError = `Loopback capture requires AudioWorklet: ${error instanceof Error ? error.message : String(error)}`;
            this.emitStatus();
            throw new Error(`${this.lastError}. Track playback remains available.`);
        }

        const desk = this.deskRouter;
        let stream: MediaStream | undefined;
        try {
            if (this.deskGraph) await this.getInputStream();
            else stream = await this.getTestStream();
        } catch (e) {
            console.error('Failed to get test stream', e);
            throw new Error('Could not access microphone. Check permissions.');
        }

        const captureResult: { buffer: Float32Array | null; error: string | null } = { buffer: null, error: null };
        const source = desk?.raw ?? this.context.createMediaStreamSource(stream!);
        const recorder = new AudioWorkletNode(this.context, 'rc505-loopback-capture', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            channelCount: 1,
            channelCountMode: 'explicit',
            processorOptions: { captureFrames: this.context.sampleRate },
        });
        recorder.port.onmessage = (event: MessageEvent) => {
            const message = event.data as { type?: string; framesCaptured?: number; samples?: Float32Array } | null;
            if (
                message?.type === 'LOOPBACK_CAPTURE' &&
                message.samples instanceof Float32Array &&
                Number.isInteger(message.framesCaptured) &&
                (message.framesCaptured ?? 0) > 0
            ) {
                captureResult.buffer = message.samples;
            }
        };
        recorder.onprocessorerror = () => {
            captureResult.error = 'The loopback AudioWorklet stopped unexpectedly.';
        };

        const mute = this.context.createGain();
        mute.gain.value = 0;
        const osc = this.context.createOscillator();
        const oscGain = this.context.createGain();
        const signalDelay = 0.1;

        try {
            source.connect(recorder);
            recorder.connect(mute);
            mute.connect(this.context.destination);

            osc.frequency.value = 1000;
            oscGain.gain.value = 0.8;
            osc.connect(oscGain);
            oscGain.connect(desk ? this.masterGainNode : this.context.destination);

            const now = this.context.currentTime;
            osc.start(now + signalDelay);
            osc.stop(now + signalDelay + 0.05);

            // One second of mono capture is returned as a single bounded transfer.
            // Waiting through the same observation window preserves the old test timing.
            await new Promise(resolve => setTimeout(resolve, 1200));
        } finally {
            recorder.port.onmessage = null;
            osc.disconnect();
            oscGain.disconnect();
            disconnectAudioNodeIfConnected(source, recorder);
            recorder.disconnect();
            mute.disconnect();
            stream?.getTracks().forEach(t => t.stop());
        }

        const recordingBuffer = captureResult.buffer as Float32Array | null;
        if (captureResult.error) {
            this.lastError = captureResult.error;
            this.emitStatus();
            throw new Error(captureResult.error);
        }
        if (!recordingBuffer) {
            this.lastError = 'AudioWorklet loopback capture did not return a complete sample buffer.';
            this.emitStatus();
            throw new Error(this.lastError);
        }

        let peakIndex = -1;
        const threshold = 0.05;
        for (let i = 0; i < recordingBuffer.length; i++) {
            const sample = recordingBuffer[i];
            if (sample !== undefined && Math.abs(sample) > threshold) {
                peakIndex = i;
                break;
            }
        }

        if (peakIndex === -1) {
            throw new Error('Signal not detected. Increase volume/check loopback.');
        }

        const latencyMs = ((peakIndex / this.context.sampleRate) - signalDelay) * 1000;
        console.log(`Latency Test: Peak at ${(peakIndex / this.context.sampleRate).toFixed(4)}s, Delay ${signalDelay}s, Result ${latencyMs.toFixed(2)}ms`);

        this.lastError = '';
        this.emitStatus();
        return Math.max(0, latencyMs);
    }

    public setLatency(latencyMs: number) {
        this.roundTripLatency = latencyMs / 1000;
        console.log(`Latency compensation set to: ${this.roundTripLatency.toFixed(4)}s`);
        this.emitLatencyInfo();
    }

    // ========================================
    // TRACK EDITING (Phase 7)
    // ========================================

    public checkAndResetMaster(clearedTrackId: number) {
        const transport = Transport.getInstance();
        if (transport.masterTrackId !== clearedTrackId) return;

        transport.resetMasterTrack();
        const sampleRate = this.context.sampleRate;
        const measureFrames = transport.getMeasureDuration() * sampleRate;
        const candidates = this.tracks.filter(track => {
            const audio = track.committedLoopClock;
            if (track.track.id === clearedTrackId || track.track.loopSyncSw !== 'ON'
                || (track.state !== TrackState.PLAYING && track.state !== TrackState.STOPPED)
                || !audio || audio.sampleRate !== sampleRate) return false;
            const barCount = Math.round(audio.frames / measureFrames);
            return barCount >= 1 && Math.abs(audio.frames - barCount * measureFrames) <= 1;
        });
        const replacement = candidates.find(track => track.state === TrackState.PLAYING) ?? candidates[0];
        const replacementClock = replacement?.committedLoopClock;
        if (replacement && replacementClock) {
            transport.setMasterTrack(replacement.track.id, replacementClock.frames / sampleRate, sampleRate, replacementClock.frames, true);
            replacement.publishMasterPhase();
        }
    }

    public clearTrack(trackIndex: number) {
        if (this.tracks[trackIndex]) {
            return this.tracks[trackIndex].clear();
        }
    }

    public getMarkState(trackId: number): TrackMarkState {
        if (!Number.isInteger(trackId) || trackId < 1 || trackId > this.tracks.length) {
            return unsupportedTrackMarkState('Browser track ID must be an integer between 1 and 5.');
        }
        return this.tracks[trackId - 1]!.getMarkState();
    }

    public async setMark(trackId: number): Promise<TrackMarkActionResult> {
        if (!Number.isInteger(trackId) || trackId < 1 || trackId > this.tracks.length) {
            const state = unsupportedTrackMarkState('Browser track ID must be an integer between 1 and 5.');
            return { ok: false, unsupported: true, reason: state.unavailableReason, state };
        }
        return this.tracks[trackId - 1]!.setMark();
    }

    public async clearMark(trackId: number): Promise<TrackMarkActionResult> {
        if (!Number.isInteger(trackId) || trackId < 1 || trackId > this.tracks.length) {
            const state = unsupportedTrackMarkState('Browser track ID must be an integer between 1 and 5.');
            return { ok: false, unsupported: true, reason: state.unavailableReason, state };
        }
        return this.tracks[trackId - 1]!.clearMark();
    }

    public async backToMark(_trackId: number): Promise<TrackMarkActionResult> {
        const state = unsupportedTrackMarkState('MARK BACK is unsupported because its recording-state transition is ambiguous.');
        return { ok: false, unsupported: true, reason: state.unavailableReason, state };
    }

    public stopAllTracks(forceImmediate = false, all = true) {
        if (this.wasmRack) return this.sendWasmTransportBatch('stop', forceImmediate, all);
        this.tracks.forEach(track => {
            if (track.state !== TrackState.EMPTY) {
                track.triggerStop();
            }
        });
    }

    public playAllTracks(forceImmediate = false, all = true) {
        if (this.wasmRack) return this.sendWasmTransportBatch('play', forceImmediate, all);
        this.tracks.forEach(track => {
            if (track.state === TrackState.STOPPED) {
                track.play();
            }
        });
    }

    private sendWasmTransportBatch(action: 'play' | 'stop', forceImmediate: boolean, all: boolean): void {
        const mask = all ? (action === 'play' ? this.rc505Settings.allStart : this.rc505Settings.allStop) : 31;
        // Only the render thread knows whether a previously submitted PLAY,
        // one-shot or pending stop has completed by the time this batch arrives.
        const tracks = this.tracks.flatMap((track, index) => {
            if (!(mask & (1 << index))) return [];
            if (action === 'stop') track.cancelWasmCaptureIntent();
            return [index];
        });
        if (!tracks.length) return;
        const rack = this.wasmRack!;
        void rack.command({ type: 'transportBatch', action, tracks, forceImmediate, all }).catch(error => {
            if (this.wasmRack !== rack) return;
            this.lastError = error instanceof Error ? error.message : String(error);
            this.emitStatus();
        });
    }

    public toggleReverse(trackIndex: number) {
        if (this.tracks[trackIndex]) {
            this.tracks[trackIndex].toggleReverse();
        }
    }

    private createInputConstraints(deviceId: string): MediaStreamConstraints {
        return {
            audio: {
                deviceId: deviceId ? { exact: deviceId } : undefined,
                echoCancellation: false,
                autoGainControl: false,
                noiseSuppression: false
            }
        };
    }

    private async requestInputStream(deviceId: string): Promise<MediaStream> {
        return getUserMediaWithTimeout(navigator.mediaDevices, this.createInputConstraints(deviceId));
    }

    private isCurrentInputDeviceRequest(generation: number): boolean {
        return generation === this.inputDeviceRequestGeneration;
    }

    private stopInputMediaStream(stream: MediaStream): void {
        stream.getTracks().forEach((track) => {
            if (track.readyState !== 'ended') track.stop();
        });
    }

    private detachInputTrackEndedHandlers(stream?: MediaStream): void {
        const tracks = stream ? new Set(stream.getTracks()) : null;
        const keep: typeof this.inputTrackEndedHandlers = [];
        for (const entry of this.inputTrackEndedHandlers) {
            if (!tracks || tracks.has(entry.track)) entry.track.removeEventListener('ended', entry.listener);
            else keep.push(entry);
        }
        this.inputTrackEndedHandlers = keep;
    }

    private attachInputTrackEndedHandlers(
        stream: MediaStream,
        source: GainNode,
        requestGeneration: number,
    ): void {
        this.detachInputTrackEndedHandlers();
        const audioTracks = stream.getAudioTracks();
        for (const track of audioTracks) {
            const listener: EventListener = () => this.handleInputTrackEnded(stream, source, requestGeneration);
            track.addEventListener('ended', listener, { once: true });
            this.inputTrackEndedHandlers.push({ track, listener });
        }
        // Some browsers/devices can return a stream whose track has already
        // ended. Do not treat a source node backed by that stream as ready.
        if (audioTracks.length === 0 || audioTracks.some((track) => track.readyState === 'ended')) {
            this.handleInputTrackEnded(stream, source, requestGeneration);
        }
    }

    private handleInputTrackEnded(
        stream: MediaStream,
        source: GainNode,
        requestGeneration: number,
    ): void {
        if (this.currentMediaStream !== stream || this.currentInputStream !== source
            || this.currentInputRequestGeneration !== requestGeneration) return;

        this.detachInputTrackEndedHandlers(stream);
        this.wasmRack?.invalidateInputGrid();
        try { source.disconnect(); } catch { /* the source may already be disconnected */ }
        this.panelInput?.release(false);
        this.panelInput = null;
        this.currentInputStream = null;
        this.currentMediaSource?.disconnect();
        this.currentMediaSource = null;
        this.currentMediaStream = null;
        this.stopInputMediaStream(stream);

        const reason = 'The selected input device ended or disconnected.';
        this.inputCaptureUnavailableReason = reason;
        this.disposeInputCaptureTap('input-device-ended');
        for (const track of this.tracks) track.handleInputUnavailable(reason);

        // Do not overwrite the status of a newer device request that is still
        // pending. Its success or failure will publish the final state.
        const newerInputRequestPending = this.inputState === 'requesting'
            && this.inputDeviceRequestGeneration !== requestGeneration;
        if (!newerInputRequestPending) {
            this.inputState = 'error';
            this.inputError = reason;
        }
        this.monitoringListeners.forEach((listener) => listener(this.monitoringEnabled));
        this.emitLatencyInfo();
        this.emitStatus();
    }

    private async replaceInputStream(
        stream: MediaStream,
        requestGeneration: number,
        selectedDeviceId: string | null,
    ): Promise<boolean> {
        if (!this.isCurrentInputDeviceRequest(requestGeneration)) {
            this.stopInputMediaStream(stream);
            return false;
        }
        if (stream.getAudioTracks().length === 0
            || stream.getAudioTracks().some((track) => track.readyState === 'ended')) {
            this.stopInputMediaStream(stream);
            throw new Error('The selected input device returned no live audio track.');
        }
        try {
            this.postInputCaptureReady(false);
        } catch (error) {
            this.inputCaptureUnavailableReason = error instanceof Error ? error.message : String(error);
            this.disposeInputCaptureTap('input-generation-reset-failed');
        }
        let nextInput: GainNode | null = null;
        let nextSource: MediaStreamAudioSourceNode | null = null;
        try {
            nextSource = this.context.createMediaStreamSource(stream);
            nextInput = this.context.createGain();
            nextInput.gain.value = this.selectedInputDeviceId === selectedDeviceId ? this.inputGainValue ?? 1 : 1;
            nextSource.connect(nextInput);
            nextInput.connect(this.inputFxChain.input);
            if (this.wasmRack) nextInput.connect(this.wasmRack.node, 0, 0);
        } catch (error) {
            nextSource?.disconnect();
            nextInput?.disconnect();
            this.stopInputMediaStream(stream);
            if (this.isCurrentInputDeviceRequest(requestGeneration) && this.currentInputStream) {
                const incumbent = this.currentInputStream;
                if (incumbent) {
                    try { await this.activateInputCaptureTap(requestGeneration, incumbent); }
                    catch { /* keep the incumbent input usable */ }
                }
            }
            throw error;
        }

        // The permission prompt can resolve out of order. Check once more at
        // the synchronous graph-switch boundary so a stale stream is never
        // installed after a newer user request has begun.
        if (!this.isCurrentInputDeviceRequest(requestGeneration)) {
            nextSource.disconnect();
            nextInput.disconnect();
            this.stopInputMediaStream(stream);
            return false;
        }

        if (this.currentInputStream) {
            this.wasmRack?.invalidateInputGrid();
            this.panelInput?.release(false);
            this.panelInput = null;
            this.currentMediaSource?.disconnect();
            this.currentInputStream.disconnect();
            console.log('  ? Disconnected old input node');
        }

        if (this.currentMediaStream) {
            this.detachInputTrackEndedHandlers(this.currentMediaStream);
            this.stopInputMediaStream(this.currentMediaStream);
            console.log('  ? Stopped old input stream');
        }

        this.inputGainValue = nextInput.gain.value;
        this.currentMediaSource = nextSource;
        this.currentInputStream = nextInput;
        this.currentMediaStream = stream;
        this.refreshPanelRoutes();
        this.currentInputRequestGeneration = requestGeneration;
        this.selectedInputDeviceId = selectedDeviceId;
        this.saveDevicePreferences();
        this.attachInputTrackEndedHandlers(stream, nextInput, requestGeneration);
        if (this.currentInputStream !== nextInput || this.currentMediaStream !== stream) return false;

        try {
            await this.activateInputCaptureTap(requestGeneration, nextInput);
            if (!this.isCurrentInputDeviceRequest(requestGeneration)
                || this.currentInputStream !== nextInput || this.currentMediaStream !== stream) return false;
            this.inputCaptureUnavailableReason = '';
        } catch (error) {
            const candidateIsCurrent = this.isCurrentInputDeviceRequest(requestGeneration)
                && this.currentInputStream === nextInput && this.currentMediaStream === stream;
            if (candidateIsCurrent) {
                this.inputCaptureReady = false;
                this.inputCaptureUnavailableReason = error instanceof Error ? error.message : String(error);
                console.warn('Shared input capture tap is unavailable; the legacy per-track recorder remains available.', error);
            }
        }
        return this.currentInputStream === nextInput && this.currentMediaStream === stream;
    }

    private async activateInputCaptureTap(
        requestGeneration: number,
        expectedSource: GainNode,
    ): Promise<void> {
        if (!this.isCurrentInputDeviceRequest(requestGeneration)
            || this.currentInputStream !== expectedSource || !this.hasLiveInputStream()) {
            throw new Error('Input device request was superseded before shared capture warm-up.');
        }
        if (this.restoringAuthorizedInput && this.context.state !== 'running') await this.context.resume();
        if (!this.context.audioWorklet || typeof AudioWorkletNode === 'undefined') {
            throw new Error('AudioWorklet is unavailable for shared input capture.');
        }
        await this.loadAudioWorkletModule('/worklets/browser-input-capture.js');
        if (!this.isCurrentInputDeviceRequest(requestGeneration)
            || this.currentInputStream !== expectedSource || !this.hasLiveInputStream()) {
            throw new Error('Input device request was superseded before shared capture initialization.');
        }

        if (!this.inputCaptureNode) {
            const node = new AudioWorkletNode(this.context, 'rc505-input-capture', {
                // Input 7 is a silent dependency edge from Rhythm. It forces
                // Rhythm's phase epoch update to run before capture on each
                // render quantum, without adding Rhythm samples to any lane.
                // 8-17 accept an optional raw/processed pair per track from the desk.
                numberOfInputs: this.deskRouter ? 18 : 8,
                numberOfOutputs: 1,
                outputChannelCount: [2],
                channelCount: 2,
                channelCountMode: 'explicit',
                channelInterpretation: 'speakers',
                processorOptions: {
                    deskRouting: !!this.deskRouter,
                    trackCount: 5,
                    chunkSize: 16_384,
                    chunkPoolSize: 3,
                    preRollFrames: 8_192,
                    maxRecordingBytes: 384 * 1024 * 1024,
                    sampleRate: this.context.sampleRate,
                    initialTrackFxApply: this.trackFxApplyApplied.slice(),
                    rhythmPhaseEpochBuffer: this.rhythmPhaseEpochBuffer,
                },
            });
            const mute = this.context.createGain();
            mute.gain.value = 0;
            try {
                // Inputs 0/1 carry raw and Input FX lanes; inputs 2..6 carry
                // playback-only source lanes for the per-target Bounce mask.
                this.inputFxChain.output.connect(node, 0, 1);
                this.rhythmEngine.outputNode.connect(node, 0, 7);
                this.inputCaptureBounceSources = this.connectBouncePlaybackSources(node);
                node.connect(mute);
                mute.connect(this.context.destination);
            } catch (error) {
                try { disconnectAudioNodeIfConnected(this.inputFxChain.output, node); } catch { /* failed graph setup */ }
                try { disconnectAudioNodeIfConnected(this.rhythmEngine.outputNode, node); } catch { /* failed graph setup */ }
                this.disconnectBouncePlaybackSources(node, this.inputCaptureBounceSources);
                this.inputCaptureBounceSources = [null, null, null, null, null];
                node.disconnect();
                mute.disconnect();
                throw error;
            }
            node.port.onmessage = (event: MessageEvent) => this.handleInputCaptureMessage(event.data);
            node.onprocessorerror = () => {
                this.inputCaptureReady = false;
                this.inputCaptureReadyGeneration = 0;
                this.inputCaptureReadyEpoch = null;
                this.inputCaptureWarmupReason = '';
                this.inputCaptureUnavailableReason = 'The shared input capture AudioWorklet stopped unexpectedly.';
                this.rejectInputCaptureReadyWaiters(new Error(this.inputCaptureUnavailableReason));
                this.rejectInputCaptureRewarmWaiters(new Error(this.inputCaptureUnavailableReason));
                for (const [trackIndex, record] of this.inputCaptureSessions) {
                    const message = {
                        type: 'CAPTURE_ERROR', trackIndex, sessionId: record.session.sessionId,
                        inputGeneration: record.session.inputGeneration, reason: 'capture-processor-error',
                    };
                    this.recordInputCaptureError(message);
                    record.listener(message);
                }
                this.emitStatus();
            };
            this.inputCaptureNode = node;
            this.inputCaptureMuteGainNode = mute;
        }

        this.deskRouter?.setCapture(this.inputCaptureNode);
        if (this.inputCaptureRawSource !== expectedSource) {
            if (this.inputCaptureRawSource) {
                try { disconnectAudioNodeIfConnected(this.inputCaptureRawSource, this.inputCaptureNode); }
                catch { /* the source may have been disconnected while switching devices */ }
            }
            expectedSource.connect(this.inputCaptureNode, 0, 0);
            this.inputCaptureRawSource = expectedSource;
        }

        const ready = this.postInputCaptureReady(true);
        if (!ready) throw new Error('Shared input capture worklet is unavailable.');
        const generation = this.inputCaptureGeneration;
        try {
            await withBrowserAudioTimeout(
                () => ready,
                'Browser shared input capture warm-up',
                3_000,
            );
            if (!this.isCurrentInputDeviceRequest(requestGeneration)
                || this.currentInputStream !== expectedSource || !this.hasLiveInputStream()) {
                throw new Error('Input device request was superseded during shared capture warm-up.');
            }
        } catch (error) {
            const waiter = this.inputCaptureReadyWaiters.get(generation);
            if (waiter) {
                this.inputCaptureReadyWaiters.delete(generation);
                waiter.reject(error instanceof Error ? error : new Error(String(error)));
            }
            throw error;
        }
        this.inputCaptureUnavailableReason = '';
    }

    private postInputCaptureReady(ready: boolean): Promise<void> | null {
        const node = this.inputCaptureNode;
        if (!node) {
            this.inputCaptureReady = false;
            this.inputCaptureReadyEpoch = null;
            return null;
        }
        const generation = ++this.inputCaptureGeneration;
        this.rejectInputCaptureSlotWaiters(new Error('The input generation changed while waiting to reuse the shared capture pool.'));
        this.inputCaptureReady = false;
        this.inputCaptureReadyGeneration = 0;
        this.inputCaptureReadyEpoch = null;
        this.inputCaptureWarmupReason = ready ? 'Warming the shared capture pre-roll before recording is enabled.' : '';
        if (ready) this.inputCaptureUnavailableReason = '';
        this.rejectInputCaptureReadyWaiters(new Error('Input capture generation changed.'));
        this.rejectInputCaptureRewarmWaiters(new Error('Input capture generation changed.'));
        let readyPromise: Promise<void> | null = null;
        if (ready) {
            readyPromise = new Promise<void>((resolve, reject) => {
                this.inputCaptureReadyWaiters.set(generation, { resolve, reject });
            });
        }
        try {
            node.port.postMessage({
                type: 'INPUT_READY', ready, generation,
                sampleRate: this.context.sampleRate,
            });
        } catch (error) {
            this.rejectInputCaptureReadyWaiters(error instanceof Error ? error : new Error(String(error)));
            throw error;
        }
        this.emitStatus();
        return readyPromise;
    }

    private rejectInputCaptureReadyWaiters(error: Error): void {
        for (const [generation, waiter] of this.inputCaptureReadyWaiters) {
            this.inputCaptureReadyWaiters.delete(generation);
            waiter.reject(error);
        }
    }

    private rejectInputCaptureRewarmWaiters(error: Error): void {
        for (const waiter of this.inputCaptureRewarmWaiters) waiter.reject(error);
        this.inputCaptureRewarmWaiters.clear();
    }

    private handleInputCaptureMessage(message: any): void {
        if (!message || typeof message !== 'object') return;
        if (message.type === 'CAPTURE_READINESS_STATE') {
            if (message.inputGeneration !== this.inputCaptureGeneration
                || !Number.isSafeInteger(message.captureReadyEpoch)
                || message.captureReadyEpoch < (this.inputCaptureReadyEpoch ?? -1)) return;
            this.inputCaptureReadyEpoch = message.captureReadyEpoch;
            const ready = message.ready === true
                && Number.isSafeInteger(message.preRollValidFrames)
                && Number.isSafeInteger(message.requiredPreRollFrames)
                && message.preRollValidFrames >= message.requiredPreRollFrames
                && message.preRollValidFrames >= MINIMUM_EXACT_CAPTURE_PREROLL_FRAMES
                && Number.isSafeInteger(message.oldestAvailableFrame)
                && Number.isSafeInteger(message.latestAvailableFrame)
                && message.latestAvailableFrame - message.oldestAvailableFrame === message.preRollValidFrames;
            this.inputCaptureReady = ready;
            this.inputCaptureReadyGeneration = ready ? message.inputGeneration : 0;
            if (ready) {
                this.inputCaptureWarmupReason = '';
                this.inputCaptureUnavailableReason = '';
                for (const waiter of this.inputCaptureRewarmWaiters) waiter.resolve();
                this.inputCaptureRewarmWaiters.clear();
            } else {
                this.inputCaptureWarmupReason = 'Shared capture is warming a fresh pre-roll range.';
            }
            this.emitStatus();
            return;
        }
        if (message.type === 'TRACK_FX_APPLY_ACK') {
            this.handleTrackFxApplyAcknowledgement(message);
            return;
        }
        if (message.type === 'INPUT_CAPTURE_NOT_READY') {
            if (message.inputGeneration !== this.inputCaptureGeneration
                || message.sampleRate !== this.context.sampleRate) return;
            if (!Number.isSafeInteger(message.captureReadyEpoch)
                || message.captureReadyEpoch < (this.inputCaptureReadyEpoch ?? -1)) return;
            this.inputCaptureReady = false;
            this.inputCaptureReadyGeneration = 0;
            this.inputCaptureReadyEpoch = message.captureReadyEpoch;
            this.inputCaptureWarmupReason = typeof message.reason === 'string'
                ? `Shared capture is rewarming after ${message.reason}.`
                : 'Shared capture is rewarming after an input timeline reset.';
            this.emitStatus();
            return;
        }
        if (message.type === 'INPUT_CAPTURE_READY') {
            if (message.inputGeneration !== this.inputCaptureGeneration
                || message.sampleRate !== this.context.sampleRate) return;
            if (!Number.isSafeInteger(message.captureReadyEpoch)
                || message.captureReadyEpoch < (this.inputCaptureReadyEpoch ?? -1)) return;
            const validRange = Number.isSafeInteger(message.oldestAvailableFrame)
                && message.oldestAvailableFrame >= 0
                && Number.isSafeInteger(message.latestAvailableFrame)
                && message.latestAvailableFrame >= message.oldestAvailableFrame
                && Number.isSafeInteger(message.preRollValidFrames)
                && Number.isSafeInteger(message.preRollCapacityFrames)
                && Number.isSafeInteger(message.requiredPreRollFrames)
                && message.requiredPreRollFrames >= MINIMUM_EXACT_CAPTURE_PREROLL_FRAMES
                && message.requiredPreRollFrames <= message.preRollCapacityFrames
                && message.preRollValidFrames >= message.requiredPreRollFrames
                && message.preRollValidFrames <= message.preRollCapacityFrames
                && message.latestAvailableFrame - message.oldestAvailableFrame === message.preRollValidFrames;
            if (!validRange) {
                this.inputCaptureUnavailableReason = 'The shared capture worklet reported an invalid pre-roll readiness range.';
                this.inputCaptureReady = false;
                this.inputCaptureReadyGeneration = 0;
                this.rejectInputCaptureReadyWaiters(new Error(this.inputCaptureUnavailableReason));
                this.rejectInputCaptureRewarmWaiters(new Error(this.inputCaptureUnavailableReason));
                this.emitStatus();
                return;
            }
            this.inputCaptureReady = true;
            this.inputCaptureReadyGeneration = message.inputGeneration;
            this.inputCaptureReadyEpoch = message.captureReadyEpoch;
            this.inputCaptureWarmupReason = '';
            this.inputCaptureUnavailableReason = '';
            const waiter = this.inputCaptureReadyWaiters.get(message.inputGeneration);
            if (waiter) {
                this.inputCaptureReadyWaiters.delete(message.inputGeneration);
                waiter.resolve();
            }
            for (const rewarmWaiter of this.inputCaptureRewarmWaiters) rewarmWaiter.resolve();
            this.inputCaptureRewarmWaiters.clear();
            this.emitStatus();
            return;
        }
        const trackIndex = message.trackIndex;
        const record = Number.isInteger(trackIndex) ? this.inputCaptureSessions.get(trackIndex) : undefined;
        if (message.type === 'CAPTURE_POOL_RELEASED') {
            if (record?.retiring && record.session.sessionId === message.sessionId
                && record.session.inputGeneration === message.inputGeneration) {
                this.inputCaptureSessions.delete(trackIndex);
                const waiters = this.inputCaptureSlotWaiters.get(trackIndex);
                if (waiters) {
                    this.inputCaptureSlotWaiters.delete(trackIndex);
                    for (const waiter of waiters) {
                        clearTimeout(waiter.timeout);
                        if (waiter.inputGeneration === message.inputGeneration
                            && waiter.inputGeneration === this.inputCaptureGeneration) waiter.resolve();
                        else waiter.reject(new Error('The input device changed while the shared capture pool was being reclaimed.'));
                    }
                }
            }
            return;
        }
        if (!record || record.session.sessionId !== message.sessionId
            || record.session.inputGeneration !== message.inputGeneration) {
            if (message.type === 'RECORD_CHUNK') this.recycleUnclaimedInputCaptureChunk(message);
            return;
        }
        // A rejected START_CAPTURE never acquired the worklet slot, so its
        // CAPTURE_ERROR is terminal for this request but has no pool lease to
        // retire or acknowledge.
        if (message.type === 'CAPTURE_ERROR' && message.startRejected === true) {
            this.recordInputCaptureError(message);
            record.listener(message);
            this.emitStatus();
            return;
        }
        if (record.retiring) {
            if (message.type === 'RECORD_CHUNK') this.recycleUnclaimedInputCaptureChunk(message);
            return;
        }
        if (message.type === 'CAPTURE_ERROR' || message.type === 'RECORD_ABORTED') record.retiring = true;
        if (message.type === 'CAPTURE_ERROR') this.recordInputCaptureError(message);
        record.listener(message);
        if (message.type === 'CAPTURE_ERROR') this.emitStatus();
    }

    private recordInputCaptureError(message: Record<string, any>): void {
        const finiteInteger = (value: unknown): number | null => Number.isSafeInteger(value) ? value as number : null;
        const finiteNumber = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null;
        const context = this.context;
        const sampleRate = context.sampleRate;
        const currentTimeSeconds = Number.isFinite(context.currentTime) ? context.currentTime : 0;
        const callbackFrameStart = finiteInteger(message.callbackFrameStart);
        const previousCallbackEndFrame = finiteInteger(message.previousCallbackEndFrame);
        const audioTracks = this.currentMediaStream?.getAudioTracks() ?? [];
        this.lastInputCaptureError = {
            capturedAtEpochMs: Date.now(),
            reason: typeof message.reason === 'string' ? message.reason : 'unknown error',
            trackIndex: finiteInteger(message.trackIndex),
            sessionId: finiteInteger(message.sessionId),
            inputGeneration: finiteInteger(message.inputGeneration),
            worklet: {
                requestedStartFrame: finiteInteger(message.requestedStartFrame),
                stopFrame: finiteInteger(message.stopFrame),
                startReceivedFrame: finiteInteger(message.startReceivedFrame),
                oldestAvailableFrame: finiteInteger(message.oldestAvailableFrame),
                latestAvailableFrame: finiteInteger(message.latestAvailableFrame),
                callbackFrameStart,
                callbackFrameCount: finiteInteger(message.callbackFrameCount),
                previousCallbackEndFrame,
                callbackGapFrames: callbackFrameStart !== null && previousCallbackEndFrame !== null
                    && previousCallbackEndFrame >= 0
                    ? callbackFrameStart - previousCallbackEndFrame : null,
                preRollEndAtCallbackStart: finiteInteger(message.preRollEndAtCallbackStart),
                preRollCapacityFrames: finiteInteger(message.preRollCapacityFrames),
                preRollValidFrames: finiteInteger(message.preRollValidFrames),
                inputReady: typeof message.inputReady === 'boolean' ? message.inputReady : null,
                currentInputGeneration: finiteInteger(message.currentInputGeneration),
                captureReadyEpoch: finiteInteger(message.captureReadyEpoch),
                rhythmPhaseInvalidationReasonCode: finiteInteger(message.rhythmPhaseInvalidationReasonCode),
                rhythmPhaseInvalidationFrame: finiteInteger(message.rhythmPhaseInvalidationFrame),
                sampleRate: finiteInteger(message.sampleRate),
            },
            audioContext: {
                state: String(context.state),
                sampleRate,
                currentTimeSeconds,
                currentFrameEstimate: Math.round(currentTimeSeconds * sampleRate),
                baseLatencySeconds: finiteNumber(context.baseLatency),
                outputLatencySeconds: finiteNumber(context.outputLatency),
                visibilityState: typeof document !== 'undefined' ? String(document.visibilityState) : null,
            },
            input: {
                state: this.inputState,
                generation: this.inputCaptureGeneration,
                deviceSelected: this.selectedInputDeviceId !== null,
                captureReady: this.inputCaptureReady,
                captureReadyGeneration: this.inputCaptureReadyGeneration,
                captureReadyEpoch: this.inputCaptureReadyEpoch,
                tracks: audioTracks.map((track) => ({
                    kind: track.kind,
                    readyState: track.readyState,
                    muted: track.muted,
                    enabled: track.enabled,
                })),
            },
        };
    }

    private recycleUnclaimedInputCaptureChunk(message: any): void {
        const node = this.inputCaptureNode;
        const channels = message.channels;
        if (!node || !Number.isInteger(message.trackIndex) || !Number.isSafeInteger(message.sessionId)
            || !Number.isInteger(message.chunkIndex) || !Array.isArray(channels)
            || channels.length < 1 || channels.length > 2
            || channels.some((channel: unknown) => !(channel instanceof Float32Array) || channel.length !== 16_384)) return;
        const recycle = this.inputCaptureRecycleMessage;
        recycle.trackIndex = message.trackIndex;
        recycle.sessionId = message.sessionId;
        recycle.inputGeneration = message.inputGeneration;
        recycle.chunkIndex = message.chunkIndex;
        recycle.channels = channels;
        const transfers = this.inputCaptureRecycleTransfers;
        transfers.length = channels.length;
        for (let index = 0; index < channels.length; index += 1) transfers[index] = channels[index]!.buffer;
        node.port.postMessage(recycle, transfers);
    }

    public recycleInputCaptureChunk(
        session: InputCaptureSession,
        chunkIndex: number,
        channels: Float32Array[],
    ): boolean {
        const record = this.inputCaptureSessions.get(session.trackIndex);
        if (!record || record.session.sessionId !== session.sessionId
            || record.session.inputGeneration !== session.inputGeneration
            || record.session.node !== session.node || !Number.isInteger(chunkIndex)
            || chunkIndex < 0 || chunkIndex >= 3 || !Array.isArray(channels)
            || channels.length < 1 || channels.length > 2
            || channels.some((channel) => !(channel instanceof Float32Array) || channel.length !== 16_384)) return false;
        const recycle = this.inputCaptureRecycleMessage;
        recycle.trackIndex = session.trackIndex;
        recycle.sessionId = session.sessionId;
        recycle.inputGeneration = session.inputGeneration;
        recycle.chunkIndex = chunkIndex;
        recycle.channels = channels;
        const transfers = this.inputCaptureRecycleTransfers;
        transfers.length = channels.length;
        for (let index = 0; index < channels.length; index += 1) transfers[index] = channels[index]!.buffer;
        try {
            session.node.port.postMessage(recycle, transfers);
            return true;
        } catch (error) {
            this.inputCaptureUnavailableReason = error instanceof Error ? error.message : String(error);
            return false;
        }
    }

    /** Current render-confirmed shared Track FX state for one or all loops. */
    public getTrackFxApply(trackId?: number): TrackFxApplyStatus[] {
        if (trackId !== undefined && (!Number.isInteger(trackId) || trackId < 1 || trackId > 5)) return [];
        const trackIds = trackId === undefined ? [1, 2, 3, 4, 5] : [trackId];
        return trackIds.map((id) => {
            const index = id - 1;
            const inputRevision = this.trackFxApplyInputRevision[index]!;
            const trackRevision = this.trackFxApplyTrackRevision[index]!;
            const appliedRevision = Math.min(inputRevision, trackRevision);
            const requestedRevision = this.trackFxApplyRequestedRevision[index]!;
            const faulted = this.trackFxApplyFaulted[index]!;
            const available = this.context.state === 'running' && this.trackFxRouterNode !== null
                && this.inputCaptureNode !== null && this.inputCaptureReady
                && this.inputCaptureReadyGeneration === this.inputCaptureGeneration
                && this.hasLiveInputStream() && Boolean(this.tracks[index]);
            const track = this.tracks[index];
            const meter = track?.getPostFaderPreSharedTrackFxMeter() ?? { peak: 0, rms: 0 };
            return {
                trackId: id,
                available,
                requested: this.trackFxApplyRequested[index]!,
                applied: this.trackFxApplyApplied[index]!,
                requestedRevision,
                appliedRevision,
                semanticRevision: this.trackFxApplySemanticRevision[index]!,
                inputAppliedRevision: inputRevision,
                trackAppliedRevision: trackRevision,
                pending: !faulted && appliedRevision < requestedRevision,
                controlFaulted: faulted,
                peak: meter.peak,
                rms: meter.rms,
                error: !available ? (this.trackFxRouterUnavailableReason || this.inputCaptureUnavailableReason
                    || 'Browser per-track Track FX switching requires a running renderer and a ready raw/processed capture tap.')
                    : this.trackFxApplyErrors[index]!,
            };
        });
    }

    /**
     * Request a dual-path route change. The capture and playback worklets are
     * sent one shared future sample frame; the Promise resolves only after both
     * render threads acknowledge that exact frame.
     */
    public setTrackFxApply(trackId: number, enabled: boolean): Promise<TrackFxApplyStatus> {
        if (!Number.isInteger(trackId) || trackId < 1 || trackId > 5) {
            return Promise.reject(new RangeError('Browser Track FX apply requires a track ID between 1 and 5.'));
        }
        if (typeof enabled !== 'boolean') return Promise.reject(new TypeError('Browser Track FX apply must be a boolean.'));
        const previous = this.trackFxApplyQueues.get(trackId) ?? Promise.resolve();
        const operation = previous.then(
            () => this.applyTrackFxApply(trackId, enabled),
            () => this.applyTrackFxApply(trackId, enabled),
        );
        this.trackFxApplyQueues.set(trackId, operation);
        const clearQueue = () => {
            if (this.trackFxApplyQueues.get(trackId) === operation) this.trackFxApplyQueues.delete(trackId);
        };
        void operation.then(clearQueue, clearQueue);
        return operation;
    }

    private async applyTrackFxApply(trackId: number, enabled: boolean): Promise<TrackFxApplyStatus> {
        const current = this.getTrackFxApply(trackId)[0];
        if (!current?.available) throw new Error(current?.error || 'Browser per-track shared Track FX routing is unavailable.');
        if (current.applied === enabled && current.requested === enabled && !current.pending && !current.controlFaulted) return current;
        const trackIndex = trackId - 1;
        const revision = this.trackFxApplyRequestedRevision[trackIndex]! + 1;
        if (!Number.isSafeInteger(revision) || revision <= 0) throw new Error('Browser Track FX apply revision reached its supported limit.');
        const startFrame = this.getInputCaptureRequestFrame();
        const capture = this.inputCaptureNode;
        const router = this.trackFxRouterNode;
        if (startFrame === null || !capture || !router) throw new Error('Browser capture or playback renderer became unavailable before the route request.');
        const quantum = Math.max(128, this.selectedBufferFrames || 128);
        const applyFrame = startFrame + (quantum * 4);
        if (!Number.isSafeInteger(applyFrame)) throw new Error('Browser Track FX apply frame exceeds the supported AudioContext timeline.');
        const key = `${trackId}:${revision}`;
        const acknowledgement = new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(() => {
                this.trackFxApplyWaiters.delete(key);
                this.trackFxApplyFaulted[trackIndex] = true;
                this.trackFxApplyErrors[trackIndex] = 'Browser render callback did not acknowledge both Track FX routes before timeout.';
                const readback = this.getTrackFxApply(trackId)[0]; // one status readback; never resend the request
                const error = new Error(`Browser Track ${trackId} Track FX apply outcome is unknown; check status before retrying.`) as Error & { reconciledStatus?: TrackFxApplyStatus };
                error.reconciledStatus = readback;
                reject(error);
                this.emitStatus();
            }, 1_500);
            this.trackFxApplyWaiters.set(key, {
                resolve, reject, timeout, enabled, applyFrame, inputAck: false, trackAck: false,
            });
        });
        this.trackFxApplyRequested[trackIndex] = enabled;
        this.trackFxApplyRequestedRevision[trackIndex] = revision;
        this.trackFxApplyFaulted[trackIndex] = false;
        this.trackFxApplyErrors[trackIndex] = '';
        try {
            const request = { type: 'SET_TRACK_FX_APPLY', trackIndex, enabled, revision, applyFrame };
            router.port.postMessage(request);
            const rack = this.wasmRack;
            if (rack) {
                const response = { ...request, type: 'TRACK_FX_APPLY_ACK', route: 'input', requestedFrame: applyFrame };
                void rack.command({ type: 'scheduleInputFx', track: trackIndex, enabled, sampleFrame: applyFrame }).then(
                    receipt => this.handleTrackFxApplyAcknowledgement({ ...response, ok: this.wasmRack === rack,
                        appliedFrame: receipt.appliedFrame }),
                    error => this.handleTrackFxApplyAcknowledgement({ ...response, ok: false, appliedFrame: -1,
                        reason: error instanceof Error ? error.message : String(error) }),
                );
            } else {
                capture.port.postMessage(request);
            }
        } catch (error) {
            const waiter = this.trackFxApplyWaiters.get(key);
            if (waiter) {
                clearTimeout(waiter.timeout);
                waiter.reject(error instanceof Error ? error : new Error(String(error)));
                void acknowledgement.catch(() => undefined);
            }
            this.trackFxApplyWaiters.delete(key);
            this.trackFxApplyFaulted[trackIndex] = true;
            this.trackFxApplyErrors[trackIndex] = error instanceof Error ? error.message : String(error);
            throw new Error(`Browser Track ${trackId} could not queue both render routes: ${this.trackFxApplyErrors[trackIndex]}`);
        }
        this.emitStatus();
        await acknowledgement;
        const status = this.getTrackFxApply(trackId)[0]!;
        if (status.applied !== enabled || status.pending || status.controlFaulted) {
            throw new Error(`Browser Track ${trackId} callback acknowledgement did not confirm both requested FX routes.`);
        }
        return status;
    }

    private handleTrackFxApplyAcknowledgement(message: any): void {
        if (!message || message.type !== 'TRACK_FX_APPLY_ACK' || !Number.isInteger(message.trackIndex)
            || message.trackIndex < 0 || message.trackIndex >= 5 || !Number.isSafeInteger(message.revision)
            || message.revision <= 0 || typeof message.enabled !== 'boolean'
            || message.revision !== this.trackFxApplyRequestedRevision[message.trackIndex]) return;
        const index = message.trackIndex as number;
        const trackId = index + 1;
        const key = `${trackId}:${message.revision}`;
        const waiter = this.trackFxApplyWaiters.get(key);
        if (waiter && (message.enabled !== waiter.enabled || message.requestedFrame !== waiter.applyFrame)) {
            message.ok = false;
            message.reason = 'track-fx-apply-ack-mismatch';
        }
        if (message.ok === true && Number.isSafeInteger(message.appliedFrame)
            && message.appliedFrame === message.requestedFrame) {
            if (message.route === 'input') {
                this.trackFxApplyInputRevision[index] = message.revision;
                this.trackFxApplyInputValue[index] = message.enabled === true;
            } else if (message.route === 'track') {
                this.trackFxApplyTrackRevision[index] = message.revision;
                this.trackFxApplyTrackValue[index] = message.enabled === true;
            } else return;
            if (waiter) {
                if (message.route === 'input') waiter.inputAck = true;
                else waiter.trackAck = true;
            }
            if (this.trackFxApplyInputRevision[index] === this.trackFxApplyTrackRevision[index]
                && this.trackFxApplyInputValue[index] === this.trackFxApplyTrackValue[index]) {
                const wasEnabled = this.trackFxApplyApplied[index]!;
                this.trackFxApplyApplied[index] = this.trackFxApplyInputValue[index]!;
                if (wasEnabled !== this.trackFxApplyApplied[index]) {
                    this.trackFxApplySemanticRevision[index] = this.trackFxApplySemanticRevision[index]! + 1;
                }
                this.trackFxApplyFaulted[index] = false;
                this.trackFxApplyErrors[index] = '';
            }
            if (waiter?.inputAck && waiter.trackAck) {
                clearTimeout(waiter.timeout);
                this.trackFxApplyWaiters.delete(key);
                waiter.resolve();
            }
        } else if (message.ok === false) {
            this.trackFxApplyFaulted[index] = true;
            this.trackFxApplyErrors[index] = typeof message.reason === 'string'
                ? message.reason : 'Browser render worklet rejected the Track FX route.';
            if (waiter) {
                clearTimeout(waiter.timeout);
                this.trackFxApplyWaiters.delete(key);
                waiter.reject(new Error(`Browser Track ${trackId} ${message.route || 'audio'} route was not applied: ${this.trackFxApplyErrors[index]}`));
            }
        }
        this.emitStatus();
    }

    private handleTrackFxRouterMessage(message: any): void {
        this.handleTrackFxApplyAcknowledgement(message);
    }

    private rejectAllTrackFxApplyWaiters(error: Error): void {
        for (const [key, waiter] of this.trackFxApplyWaiters) {
            clearTimeout(waiter.timeout);
            this.trackFxApplyWaiters.delete(key);
            waiter.reject(error);
        }
    }

    public getInputCaptureRequestFrame(): number | null {
        if (!this.inputCaptureReady || this.inputCaptureReadyEpoch === null
            || !this.hasLiveInputStream()) return null;
        return Math.ceil(this.context.currentTime * this.context.sampleRate);
    }

    /** Wait for the worklet to rebuild a contiguous pre-roll range after a timeline reset. */
    public async waitForInputCaptureReady(): Promise<void> {
        if (!this.inputCaptureNode || !this.hasLiveInputStream()) {
            throw new Error('Shared input capture is unavailable while the input stream is reconnecting.');
        }
        let waiter: { resolve: () => void; reject: (error: Error) => void } | null = null;
        const ready = new Promise<void>((resolve, reject) => {
            waiter = { resolve, reject };
            this.inputCaptureRewarmWaiters.add(waiter);
        });
        try {
            // Confirm state in the worklet's message order. A READY event can
            // resolve an older promise immediately before a queued timeline
            // invalidation reaches the main thread.
            this.inputCaptureNode.port.postMessage({
                type: 'CHECK_CAPTURE_READINESS', inputGeneration: this.inputCaptureGeneration,
            });
            await withBrowserAudioTimeout(() => ready, 'Browser shared input capture rewarm', 3_000);
            if (!this.inputCaptureReady || this.inputCaptureReadyEpoch === null
                || this.inputCaptureReadyGeneration !== this.inputCaptureGeneration || !this.hasLiveInputStream()) {
                throw new Error('Shared input capture readiness changed before recording could start.');
            }
        } finally {
            if (waiter) this.inputCaptureRewarmWaiters.delete(waiter);
        }
    }

    private connectBouncePlaybackSources(node: AudioWorkletNode): Array<GainNode | null> {
        return this.tracks.map((track, index) => {
            const source = track.playbackSourceOutput;
            source.connect(node, 0, index + 2);
            return source;
        });
    }

    private disconnectBouncePlaybackSources(node: AudioWorkletNode, sources: readonly (GainNode | null)[]): void {
        for (const source of sources) if (source) {
            try { disconnectAudioNodeIfConnected(source, node); } catch { /* candidate or context already detached */ }
        }
    }

    public createBrowserBounceSourceMix(destinationTrackIndex: number, sourceMask: number): { node: GainNode; dispose(): void } | null {
        if (!Number.isInteger(destinationTrackIndex) || destinationTrackIndex < 0 || destinationTrackIndex >= 5
            || !Number.isSafeInteger(sourceMask) || sourceMask < 0 || sourceMask > 31
            || (sourceMask & (1 << destinationTrackIndex)) !== 0) return null;
        if (sourceMask === 0) return null;
        const mix = this.context.createGain();
        mix.gain.value = 1;
        const connected: GainNode[] = [];
        try {
            for (let sourceIndex = 0; sourceIndex < 5; sourceIndex += 1) {
                if (!(sourceMask & (1 << sourceIndex))) continue;
                // Use the documented playback-only tap. Roland's Bounce article
                // does not specify where source Track FX sit in the copied path;
                // this Browser implementation therefore copies pre-Track-FX PCM.
                const source = this.tracks[sourceIndex]?.playbackSourceOutput;
                if (!source) throw new Error(`Bounce source track ${sourceIndex + 1} is unavailable.`);
                source.connect(mix);
                connected.push(source);
            }
        } catch (error) {
            for (const source of connected) { try { disconnectAudioNodeIfConnected(source, mix); } catch { /* rollback */ } }
            mix.disconnect();
            throw error;
        }
        let disposed = false;
        return { node: mix, dispose: () => {
            if (disposed) return;
            disposed = true;
            for (const source of connected) { try { disconnectAudioNodeIfConnected(source, mix); } catch { /* context may be closed */ } }
            mix.disconnect();
        } };
    }

    public beginInputCaptureSession(
        trackIndex: number,
        startFrame: number,
        listener: (message: unknown) => void,
        maxRecordingFrames?: number,
        autoRecThreshold?: number,
        bounceSourceMask?: number,
        rhythmPhaseEpoch?: number,
    ): InputCaptureSession | null {
        const node = this.inputCaptureNode;
        if (!node || !this.inputCaptureReady || this.inputCaptureReadyGeneration !== this.inputCaptureGeneration
            || this.inputCaptureReadyEpoch === null
            || !this.hasLiveInputStream() || !Number.isInteger(trackIndex) || trackIndex < 0 || trackIndex >= 5
            || !Number.isSafeInteger(startFrame) || startFrame < 0 || this.inputCaptureSessions.has(trackIndex)
            || (maxRecordingFrames !== undefined && (!Number.isSafeInteger(maxRecordingFrames)
                || maxRecordingFrames < 0 || maxRecordingFrames > 1_000_000))) return null;
        if (bounceSourceMask !== undefined && (!Number.isSafeInteger(bounceSourceMask) || bounceSourceMask < 0 || bounceSourceMask > 31
            || (bounceSourceMask & (1 << trackIndex)) !== 0)) return null;
        if (!Number.isSafeInteger(this.nextInputCaptureSessionId) || this.nextInputCaptureSessionId <= 0) return null;
        let effectiveStartFrame = startFrame;
        const session: InputCaptureSession = {
            node,
            trackIndex,
            sessionId: this.nextInputCaptureSessionId++,
            inputGeneration: this.inputCaptureGeneration,
            get startFrame() { return effectiveStartFrame; },
            ...(maxRecordingFrames !== undefined ? { maxRecordingFrames } : {}),
            ...(rhythmPhaseEpoch !== undefined ? { rhythmPhaseEpoch } : {}),
        };
        this.inputCaptureSessions.set(trackIndex, { session, listener: (message: any) => {
            if (autoRecThreshold !== undefined && message.type === 'RECORD_CONFIGURED'
                && Number.isSafeInteger(message.requestedStartFrame) && message.requestedStartFrame >= startFrame) effectiveStartFrame = message.requestedStartFrame;
            listener(message);
        }, retiring: false });
        try {
            node.port.postMessage({
                type: 'START_CAPTURE', trackIndex, sessionId: session.sessionId,
                ...(autoRecThreshold !== undefined ? { autoRecThreshold } : {}),
                ...(bounceSourceMask !== undefined ? { bounceSourceMask } : {}),
                inputGeneration: session.inputGeneration, captureReadyEpoch: this.inputCaptureReadyEpoch, startFrame,
                ...(maxRecordingFrames !== undefined ? { maxRecordingFrames } : {}),
                ...(rhythmPhaseEpoch !== undefined ? { rhythmPhaseEpoch } : {}),
                maxRecordingBytes: 384 * 1024 * 1024,
            });
            return session;
        } catch (error) {
            this.inputCaptureSessions.delete(trackIndex);
            this.inputCaptureUnavailableReason = error instanceof Error ? error.message : String(error);
            return null;
        }
    }

    public stopInputCaptureSession(session: InputCaptureSession, stopFrame: number, rhythmPhaseEpoch?: number): boolean {
        const record = this.inputCaptureSessions.get(session.trackIndex);
        if (!record || record.session.sessionId !== session.sessionId || record.session.node !== session.node
            || !Number.isSafeInteger(stopFrame) || stopFrame < session.startFrame) return false;
        try {
            session.node.port.postMessage({
                type: 'STOP_CAPTURE', trackIndex: session.trackIndex,
                sessionId: session.sessionId, inputGeneration: session.inputGeneration,
                stopFrame,
                ...(rhythmPhaseEpoch !== undefined ? { rhythmPhaseEpoch } : {}),
            });
            return true;
        } catch {
            return false;
        }
    }

    public abortInputCaptureSession(session: InputCaptureSession): void {
        const record = this.inputCaptureSessions.get(session.trackIndex);
        if (!record || record.session.sessionId !== session.sessionId || record.session.node !== session.node) return;
        record.retiring = true;
        try {
            session.node.port.postMessage({
                type: 'ABORT_CAPTURE', trackIndex: session.trackIndex,
                sessionId: session.sessionId, inputGeneration: session.inputGeneration,
            });
        } catch { /* the context may already be closed */ }
    }

    public releaseInputCaptureSession(session: InputCaptureSession): void {
        const record = this.inputCaptureSessions.get(session.trackIndex);
        if (record?.session.sessionId === session.sessionId && record.session.node === session.node && !record.retiring) {
            this.inputCaptureSessions.delete(session.trackIndex);
        }
    }

    public waitForInputCaptureSlot(trackIndex: number): Promise<void> {
        const record = this.inputCaptureSessions.get(trackIndex);
        if (!record?.retiring) return Promise.resolve();
        return new Promise((resolve, reject) => {
            let waiters = this.inputCaptureSlotWaiters.get(trackIndex);
            if (!waiters) this.inputCaptureSlotWaiters.set(trackIndex, waiters = new Set());
            const waiter = {
                inputGeneration: this.inputCaptureGeneration,
                resolve: () => { waiters?.delete(waiter); resolve(); },
                reject: (error: Error) => { waiters?.delete(waiter); reject(error); },
                timeout: setTimeout(() => {
                    waiters?.delete(waiter);
                    if (waiters?.size === 0) this.inputCaptureSlotWaiters.delete(trackIndex);
                    reject(new Error('The shared input-capture pool was not reclaimed before the bounded slot wait expired.'));
                }, 2_000),
            };
            waiters.add(waiter);
        });
    }

    private rejectInputCaptureSlotWaiters(error: Error): void {
        for (const waiters of this.inputCaptureSlotWaiters.values()) {
            for (const waiter of waiters) { clearTimeout(waiter.timeout); waiter.reject(error); }
        }
        this.inputCaptureSlotWaiters.clear();
    }

    private disposeInputCaptureTap(reason: string): void {
        this.deskRouter?.setCapture(null);
        for (const waiter of this.inputCaptureReadyWaiters.values()) waiter.reject(new Error(reason));
        this.inputCaptureReadyWaiters.clear();
        this.rejectAllTrackFxApplyWaiters(new Error(reason));
        this.inputCaptureReady = false;
        this.inputCaptureReadyGeneration = 0;
        this.inputCaptureReadyEpoch = null;
        this.inputCaptureWarmupReason = '';
        this.rejectInputCaptureRewarmWaiters(new Error(reason));
        for (const [trackIndex, record] of this.inputCaptureSessions) {
            const message = {
                type: 'CAPTURE_ERROR', trackIndex, sessionId: record.session.sessionId,
                inputGeneration: record.session.inputGeneration, reason,
            };
            this.recordInputCaptureError(message);
            record.listener(message);
        }
        this.rejectInputCaptureSlotWaiters(new Error(reason));
        this.inputCaptureSessions.clear();
        const node = this.inputCaptureNode;
        if (node) {
            node.port.onmessage = null;
            node.onprocessorerror = null;
            try { disconnectAudioNodeIfConnected(this.inputFxChain.output, node); } catch { /* context closing */ }
            try { disconnectAudioNodeIfConnected(this.rhythmEngine.outputNode, node); } catch { /* context closing */ }
            if (this.inputCaptureRawSource) {
                try { disconnectAudioNodeIfConnected(this.inputCaptureRawSource, node); } catch { /* context closing */ }
            }
            this.disconnectBouncePlaybackSources(node, this.inputCaptureBounceSources);
            try { node.disconnect(); } catch { /* already disconnected */ }
            try { node.port.close?.(); } catch { /* already closed */ }
        }
        try { this.inputCaptureMuteGainNode?.disconnect(); } catch { /* already disconnected */ }
        this.inputCaptureNode = null;
        this.inputCaptureRawSource = null;
        this.inputCaptureBounceSources = [null, null, null, null, null];
        this.inputCaptureMuteGainNode = null;
    }

    private shouldFallbackToDefaultInput(error: unknown): boolean {
        if (!(error instanceof DOMException)) return false;
        return error.name === 'OverconstrainedError' || error.name === 'NotFoundError' || error.name === 'NotReadableError';
    }

    private emitLatencyInfo() {
        const info = this.getLatencyInfo();
        this.latencyListeners.forEach(listener => listener(info));
    }

    private emitStatus() {
        const status = this.getUiStatus();
        this.statusListeners.forEach(listener => listener(status));
    }

    /** A closed AudioContext cannot be resumed; keep PCM/history available for export. */
    private handleClosedAudioContext(): void {
        if (this.closedAudioContextHandled) return;
        this.closedAudioContextHandled = true;
        this.rc505Midi?.dispose();
        void this.deskRouter?.dispose();
        this.deskRouter = null;
        const reason = 'The Browser AudioContext closed. Any active recording or overdub was canceled; existing loop PCM and history were preserved.';
        this.initialized = false;
        this.lastError = CLOSED_AUDIO_CONTEXT_ERROR;

        // Invalidate an outstanding getUserMedia request before stopping the
        // current stream, so a late permission result is immediately stopped.
        const generation = ++this.inputDeviceRequestGeneration;
        this.currentInputRequestGeneration = generation;
        this.detachInputTrackEndedHandlers();
        const source = this.currentInputStream;
        const stream = this.currentMediaStream;
        this.wasmRack?.invalidateInputGrid();
        this.panelInput?.release(false);
        this.panelMaster?.release(false);
        this.panelInput = this.panelMaster = null;
        this.currentInputStream = null;
        this.currentMediaSource?.disconnect();
        this.currentMediaSource = null;
        this.currentMediaStream = null;
        source?.disconnect();
        if (stream) this.stopInputMediaStream(stream);
        this.inputState = this.selectedInputDeviceId ? 'error' : 'not-requested';
        this.inputError = this.selectedInputDeviceId ? reason : '';

        this.disposeInputCaptureTap('audio-context-closed');
        for (const track of this.tracks) track.handleInputUnavailable(reason);
        this.monitoringListeners.forEach((listener) => listener(false));
        this.emitLatencyInfo();
        this.emitStatus();
    }

    private isAudioContextClosed(): boolean {
        // OfflineAudioContext is used by deterministic worklet tests and becomes
        // closed after rendering; it is not the live Browser graph this status
        // describes.
        return typeof AudioContext !== 'undefined'
            && this.context instanceof AudioContext
            && this.context.state === 'closed';
    }
}
