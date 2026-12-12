import type { ProjectArchive } from '../projectArchive';
import type { BrowserRecoveryTrack } from '../BrowserRecoverySnapshot';

const snapshotFrames = 4096;
const recoveryDescriptorWords = 13;
let compiledRackModule: Promise<WebAssembly.Module> | undefined;

function loadSharedRackModule(): Promise<WebAssembly.Module> {
  compiledRackModule ??= (async () => {
    const response = await fetch(`${import.meta.env.BASE_URL}worklets/rc505-browser-rack.wasm`);
    if (!response.ok) throw new Error(`C++ loop rack download failed: HTTP ${response.status}`);
    return WebAssembly.compile(await response.arrayBuffer());
  })().catch(error => {
    compiledRackModule = undefined;
    throw error;
  });
  return compiledRackModule;
}

export interface WasmPlaybackPitchSettings {
  mode: 0 | 1 | 2; // Off, LIVE_MONO, LIVE_POLY
  semitones: number;
  minimumFrequencyHz: number;
  maximumFrequencyHz: number;
  tonalityLimitHz: number;
}

export interface WasmSourceSettings {
  mode: 0 | 1 | 2;
  bpm: number;
  beats: number;
  crossfade: number;
  speed: number;
  mix: number;
  motorReturn: number;
  brake: number;
}

export function wasmSourceSettings(slots: BrowserRecoveryTrack['sourceTransport'], bpm: number): WasmSourceSettings {
  // The shared source stage may run only before the first active A–D insert.
  // An explicit per-track override also occupies exactly one source stage.
  const source = slots.find(slot => slot !== null);
  return {
    mode: source?.type === 'BEAT SHIFT' ? 1 : source?.type === 'VINYL FLICK' ? 2 : 0,
    bpm: source?.type === 'BEAT SHIFT' ? Math.min(300, Math.max(20, source.bpm ?? bpm)) : 120,
    beats: source?.beatShiftOffsetBeats ?? 0,
    crossfade: source?.beatShiftCrossfadeMs ?? 5,
    speed: source?.vinylFlickSpeed ?? 0,
    mix: (source?.vinylFlickMix ?? 1) * 100,
    motorReturn: source?.vinylFlickReturnTimeSeconds ?? 1,
    brake: source?.vinylFlickBrakePercent ?? 0,
  };
}

export interface BrowserWasmTrackState {
  /** Matches C++ LooperState in looper_core.hpp. */
  state: 0 | 1 | 2 | 3 | 4;
  frames: number;
  revision: number;
  playhead: number;
  pending: number;
  pendingFrame: number;
  /** 0 = no pending stop, 1 = fading out, 2 = waiting for loop end. */
  stopPending: 0 | 1 | 2;
  originalBpm: number;
  /** Positive only for a newly measured, unconstrained first take. */
  estimatedBpm: number;
  tempoRatio: number;
  tempoPending: boolean;
  operationId: number;
  operationStatus: 'idle' | 'scheduled' | 'applied' | 'cancelled' | 'rejected';
  appliedFrame: number;
  autoFinishFrame: number;
  autoRecArmed: boolean;
  recordingStart: number;
  recordingEnd: number;
  recordingAligned: boolean;
  gridLost: boolean;
  peak: number;
  rms: number;
  canUndo: boolean;
  canRedo: boolean;
  historyBusy: boolean;
  hasMark: boolean;
  canSetMark: boolean;
  committedOverdub: boolean;
  historyBytes: number;
  markBytes: number;
  markGeneration: number;
  totalHistoryBytes: number;
  sourceMode: WasmSourceSettings['mode'];
  sourceStatus: number;
  pitch: WasmPlaybackPitchSettings & { status: 0 | 1 | 2 | 3 | 4; latency: number };
}

/** Views into a closed rack retained until its replacement has been verified. */
export interface WasmClosedTrack {
  readonly state: BrowserWasmTrackState;
  readonly pcm: Float32Array<SharedArrayBuffer>;
  readonly undoPcm: Float32Array<SharedArrayBuffer>;
  readonly markPcm: Float32Array<SharedArrayBuffer>;
  readonly undoCapacityFrames: number;
  readonly undoFirstFrame: number;
  readonly historyFlags: number;
  readonly markGeneration: number;
}

export interface WasmRackRecoveryOptions {
  readonly tracks: readonly WasmClosedTrack[];
  readonly controls: ReadonlyArray<{
    readonly oneShot: boolean; readonly reverse: boolean; readonly dubMode: number; readonly applyFx: boolean;
    readonly source: WasmSourceSettings;
  }>;
}

export type WasmHistoryAction = 'clear' | 'undo' | 'redo' | 'markSet' | 'markClear';

export type WasmRecordingGrid =
  | { kind: 'rhythm'; epoch: number; originFrame: number; numerator: number; bpm: number }
  | { kind: 'master'; track: number; measures: number };

export type BrowserWasmCommand =
  | { type: 'rc505Settings'; values: readonly number[]; bpm: number; beatsPerBar?: number;
      quantize?: boolean; recToDub?: boolean;
      originalBpms?: readonly number[]; rhythmOrigin?: number; externalClock?: boolean }
  | { type: 'transport'; track: number; action: 'record' | 'stop' | 'play' | 'overdub' | 'clear' | 'finish';
      sampleFrame?: number; overdub?: boolean; bounceMask?: number; forceImmediate?: boolean }
  | { type: 'transportBatch'; tracks: number[]; action: 'stop' | 'play'; forceImmediate?: boolean; all?: boolean }
  | { type: 'history'; track: number; action: WasmHistoryAction }
  | { type: 'autoRecord'; track: number; threshold: number; bounceMask?: number }
  | { type: 'quantized'; track: number; action: 'record' | 'finish'; overdub: boolean; grid: WasmRecordingGrid; bounceMask?: number }
  | { type: 'trackConfig'; track: number; oneShot: boolean; reverse: boolean; dubMode: number }
  | ({ type: 'pitchConfig'; track: number; disableMode?: 1 | 2 } & WasmPlaybackPitchSettings)
  | ({ type: 'sourceConfig'; track: number } & WasmSourceSettings)
  | { type: 'stageInputFx'; track: number; enabled: boolean }
  | { type: 'scheduleInputFx'; track: number; enabled: boolean; sampleFrame: number }
  | { type: 'inspect' }
  | { type: 'snapshot'; track: number; revision: number; firstFrame: number; frames: number; scratch: ArrayBuffer }
  | { type: 'importSlice'; track: number; firstFrame: number; frames: number; scratch: ArrayBuffer }
  | { type: 'finishImport' }
  | { type: 'monitor'; enabled: boolean }
  | { type: 'mix'; track: number; gain: number; pan: number; applyShared: boolean }
  | { type: 'master'; gain: number }
  | { type: 'rhythm'; bpm: number; pattern: number; kit: number; level: number; enabled: boolean }
  | { type: 'effect'; bank: number; slot: number; effectId: string; bypassed: boolean }
  | { type: 'parameter'; bank: number; slot: number; key: string; value: number }
  | { type: 'bypass'; bank: number; slot: number; bypassed: boolean };

interface RackReceipt {
  frame: number;
  beat: number;
  bpm: number;
  tracks: BrowserWasmTrackState[];
  operationId?: number;
  rc505Settings?: number[];
  pcm?: ArrayBuffer;
  appliedFrame?: number;
}

type WorkletMessage =
  | ({ type: 'state' } & RackReceipt)
  | ({ type: 'ready'; backend: 'cpp-wasm'; recovery: {
    memory: { readonly buffer: ArrayBufferLike }; pointer: number; fence: SharedArrayBuffer;
  } } & Omit<RackReceipt, 'frame'>)
  | ({ type: 'ack'; id: number; ok: boolean; error?: string } & RackReceipt);

export class BrowserWasmRack {
  public readonly node: AudioWorkletNode;
  private sequence = 0;
  private readonly pending = new Map<number, {
    resolve: (state: RackReceipt) => void;
    reject: (error: Error) => void;
  }>();
  private state: RackReceipt = { frame: 0, beat: 0, bpm: 120, tracks: [] };
  private error: Error | null = null;
  private readonly stateListeners = new Set<(state: RackReceipt) => void>();
  private readonly gridEpochs: Int32Array;
  private recovery: Extract<WorkletMessage, { type: 'ready' }>['recovery'] | null = null;

  private constructor(node: AudioWorkletNode, gridEpochs: Int32Array) {
    this.node = node;
    this.gridEpochs = gridEpochs;
  }

  static async create(context: AudioContext, capacitySeconds: number, split = false, staging = false,
    rhythmPhaseEpochBuffer?: SharedArrayBuffer, recover?: WasmRackRecoveryOptions): Promise<BrowserWasmRack> {
    if (!Number.isInteger(capacitySeconds) || capacitySeconds <= 0 || capacitySeconds > 300) {
      throw new RangeError('Set a Browser WASM loop capacity from 1 to 300 seconds per track.');
    }
    const [module] = await Promise.all([
      loadSharedRackModule(),
      context.audioWorklet.addModule(`${import.meta.env.BASE_URL}worklets/rc505-cpp-wasm-rack.js`),
    ]);
    const gridEpochBuffer = new SharedArrayBuffer(6 * Int32Array.BYTES_PER_ELEMENT);
    const node = new AudioWorkletNode(context, 'rc505-cpp-wasm-rack', {
      numberOfInputs: split ? 3 : 1, numberOfOutputs: split ? 5 : 1, channelCount: 2, channelCountMode: 'explicit',
      outputChannelCount: split ? [2, 2, 2, 2, 2] : [2],
      processorOptions: { module, capacitySeconds, split, staging, rhythmPhaseEpochBuffer, gridEpochBuffer, recover },
    });
    const rack = new BrowserWasmRack(node, new Int32Array(gridEpochBuffer));
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        rack.fail(new Error('Browser WASM rack did not acknowledge initialization.'));
        reject(rack.error);
      }, 3000);
      node.port.onmessage = ({ data }: MessageEvent<WorkletMessage | { type: 'failed'; error: string }>) => {
        if (data.type === 'failed') {
          window.clearTimeout(timeout);
          rack.fail(new Error(data.error));
          reject(rack.error);
          return;
        }
        rack.accept(data);
        if (data.type !== 'ready') return;
        window.clearTimeout(timeout);
        resolve();
      };
      node.onprocessorerror = () => {
        window.clearTimeout(timeout);
        rack.fail(new Error('Browser WASM audio processor failed.'));
        reject(rack.error);
      };
    });
    return rack;
  }

  public onState(listener: (state: RackReceipt) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.state);
    return () => this.stateListeners.delete(listener);
  }

  public get isSettled(): boolean { return this.pending.size === 0 && this.error === null; }

  public getTrack(trackIndex: number): BrowserWasmTrackState | undefined { return this.state.tracks[trackIndex]; }

  public getClock(): { frame: number; beat: number; bpm: number } {
    const { frame, beat, bpm } = this.state;
    return { frame, beat, bpm };
  }

  public invalidateGrid(trackIndex?: number): void { Atomics.add(this.gridEpochs, trackIndex === undefined ? 0 : trackIndex + 1, 1); }

  public invalidateInputGrid(): void {
    for (let track = 0; track < 5; track++) this.invalidateGrid(track);
  }

  public command(command: BrowserWasmCommand): Promise<RackReceipt> {
    if (this.error) return Promise.reject(this.error);
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      // At 32 PCM frames per rendered frame, a full 300-second snapshot
      // can take up to 9.375 seconds of rendering.
      const waitMs = command.type === 'history' ? 12_000 : 1500;
      const timeout = window.setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Browser WASM command outcome is unknown. Check the next state before retrying.'));
      }, waitMs);
      this.pending.set(id, {
        resolve: receipt => { window.clearTimeout(timeout); resolve(receipt); },
        reject: error => { window.clearTimeout(timeout); reject(error); },
      });
      const payload = { ...command, id };
      if (command.type === 'snapshot' || command.type === 'importSlice') this.node.port.postMessage(payload, [command.scratch]);
      else if (command.type === 'quantized' || command.type === 'autoRecord') this.node.port.postMessage({ ...payload,
        trackEpoch: Atomics.load(this.gridEpochs, command.track + 1), masterEpoch: Atomics.load(this.gridEpochs, 0) });
      else this.node.port.postMessage(payload);
    });
  }

  public async inspectProject(): Promise<BrowserWasmTrackState[]> {
    if (this.node.context.state === 'closed') {
      this.captureClosedTracks();
      return this.state.tracks;
    }
    const { tracks } = await this.command({ type: 'inspect' });
    if (tracks.some(track => track.historyBusy)) {
      throw new Error('Wait for PCM history to finish before exporting project memory.');
    }
    if (tracks.some(track => track.state === 1 || track.state === 4 || track.pending !== -1)) {
      throw new Error('Finish recording or overdubbing before exporting project memory.');
    }
    return tracks;
  }

  public async readProjectPcm(tracks: BrowserWasmTrackState[]): Promise<(readonly [Float32Array, Float32Array] | null)[]> {
    const snapshots: (readonly [Float32Array, Float32Array] | null)[] = [];
    for (const [track, state] of tracks.entries()) {
      snapshots.push(state.frames === 0 ? null : await this.readTrackPcm(track, state));
    }
    return snapshots;
  }

  public async readTrackPcm(track: number, state: BrowserWasmTrackState): Promise<readonly [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>]> {
    const { frames, revision } = state;
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);
    if (this.node.context.state === 'closed') {
      const interleaved = this.readClosedTrack(track, state).pcm;
      for (let frame = 0; frame < frames; ++frame) {
        left[frame] = interleaved[frame * 2]!;
        right[frame] = interleaved[frame * 2 + 1]!;
      }
      return [left, right];
    }
    let scratch = new ArrayBuffer(snapshotFrames * 2 * Float32Array.BYTES_PER_ELEMENT);
    for (let firstFrame = 0; firstFrame < frames; firstFrame += snapshotFrames) {
      const count = Math.min(snapshotFrames, frames - firstFrame);
      const receipt = await this.command({ type: 'snapshot', track, revision, firstFrame, frames: count, scratch });
      if (!receipt.pcm) throw new Error('Browser WASM snapshot returned no audio.');
      scratch = receipt.pcm;
      const interleaved = new Float32Array(scratch);
      for (let frame = 0; frame < count; ++frame) {
        left[firstFrame + frame] = interleaved[frame * 2]!;
        right[firstFrame + frame] = interleaved[frame * 2 + 1]!;
      }
    }
    return [left, right];
  }

  public captureClosedTracks(): readonly WasmClosedTrack[] {
    if (this.state.tracks.length !== 5) throw new Error('The closed C++ rack does not contain five initialized tracks.');
    return Object.freeze(this.state.tracks.map((track, index) => this.readClosedTrack(index, track)));
  }

  private readClosedTrack(track: number, expected: BrowserWasmTrackState): WasmClosedTrack {
    if (this.node.context.state !== 'closed' || !this.recovery) {
      throw new Error('The C++ loop PCM is available for direct recovery only after its context closes.');
    }
    const { memory, pointer, fence } = this.recovery;
    if (Atomics.load(new Int32Array(fence), 0) !== 0) {
      throw new Error('The audio context closed during a C++ loop update.');
    }
    const buffer = memory.buffer;
    if (!(buffer instanceof SharedArrayBuffer)) throw new Error('The closed C++ loop memory is unavailable.');
    const descriptor = new Uint32Array(buffer, pointer, 1 + 5 * recoveryDescriptorWords);
    const offset = 1 + track * recoveryDescriptorWords;
    const pcmPointer = descriptor[offset + 3]!;
    const frames = descriptor[offset + 1]!;
    const undoPointer = descriptor[offset + 5]!;
    const undoCapacityFrames = descriptor[offset + 6]!;
    const undoFrames = descriptor[offset + 7]!;
    const markPointer = descriptor[offset + 10]!;
    const markFrames = descriptor[offset + 11]!;
    const validPcm = (address: number, count: number) => count === 0 ||
      (address > 0 && address % Float32Array.BYTES_PER_ELEMENT === 0 && address + count * 8 <= buffer.byteLength);
    if (descriptor[0] !== 2 || descriptor[offset + 4] !== 0 ||
        descriptor[offset] === 1 || descriptor[offset] === 4 ||
        descriptor[offset + 2] !== expected.revision || frames !== expected.frames ||
        undoCapacityFrames * 8 !== expected.historyBytes || markFrames * 8 !== expected.markBytes ||
        descriptor[offset + 12] !== expected.markGeneration || undoFrames > undoCapacityFrames ||
        !validPcm(pcmPointer, frames) || !validPcm(undoPointer, undoFrames) || !validPcm(markPointer, markFrames)) {
      throw new Error(`Track ${track + 1} closed with an unfinished or unacknowledged C++ loop update.`);
    }
    return Object.freeze({
      state: expected,
      pcm: new Float32Array(buffer, pcmPointer, frames * 2),
      undoPcm: new Float32Array(buffer, undoPointer, undoFrames * 2),
      markPcm: new Float32Array(buffer, markPointer, markFrames * 2),
      undoCapacityFrames,
      undoFirstFrame: descriptor[offset + 8]!,
      historyFlags: descriptor[offset + 9]!,
      markGeneration: descriptor[offset + 12]!,
    });
  }

  public async importProjectPcm(context: BaseAudioContext, projectTracks: ProjectArchive['tracks'] | readonly AudioBuffer[],
    assertCurrent: () => void): Promise<BrowserWasmTrackState[]> {
    let scratch = new ArrayBuffer(snapshotFrames * 2 * Float32Array.BYTES_PER_ELEMENT);
    for (const [index, track] of projectTracks.entries()) {
      if (!track) continue;
      const converted = !('pcm' in track) ? track :
        track.sampleRate === context.sampleRate ? null : await resampleProjectTrack(track, context.sampleRate);
      const frames = converted?.length ?? ('pcm' in track ? track.frameCount : track.length);
      const left = converted?.getChannelData(0);
      const right = converted?.getChannelData(converted.numberOfChannels - 1);
      for (let firstFrame = 0; firstFrame < frames; firstFrame += snapshotFrames) {
        assertCurrent();
        const count = Math.min(snapshotFrames, frames - firstFrame);
        const data = new Float32Array(scratch);
        for (let i = 0; i < count; i++) {
          const frame = firstFrame + i;
          if (left && right) {
            data[i * 2] = left[frame]!;
            data[i * 2 + 1] = right[frame]!;
          } else if ('pcm' in track) {
            data[i * 2] = track.pcm[frame * track.channels]!;
            data[i * 2 + 1] = track.pcm[(frame + 1) * track.channels - 1]!;
          }
        }
        const receipt = await this.command({ type: 'importSlice', track: index, firstFrame, frames: count, scratch });
        if (!receipt.pcm) throw new Error('Browser WASM did not acknowledge the project audio transfer.');
        scratch = receipt.pcm;
      }
    }
    assertCurrent();
    return (await this.command({ type: 'finishImport' })).tracks;
  }

  public dispose(): void {
    this.recovery = null;
    if (this.error) return;
    this.node.port.postMessage({ type: 'dispose' });
    this.fail(new Error('Browser WASM audio processor was closed.'));
  }

  private accept(message: WorkletMessage): void {
    if (this.error) return;
    if (message.type === 'ready') this.recovery = message.recovery;
    this.state = { frame: message.type === 'ready' ? 0 : message.frame, beat: message.beat, bpm: message.bpm, tracks: message.tracks };
    if (message.type === 'ack') {
      const request = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.ok) request?.resolve({ ...this.state, pcm: message.pcm, appliedFrame: message.appliedFrame,
        operationId: message.id, rc505Settings: message.rc505Settings });
      else request?.reject(new Error(message.error ?? 'Browser WASM rejected the audio command.'));
    }
    for (const listener of this.stateListeners) listener(this.state);
  }

  private fail(error: Error): void {
    this.error = error;
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
    this.stateListeners.clear();
    this.node.port.close();
    this.node.disconnect();
  }
}

export function wasmProjectFrames(track: NonNullable<ProjectArchive['tracks'][number]>, rate: number): number {
  return Math.max(1, Math.round(track.frameCount * rate / track.sampleRate));
}

async function resampleProjectTrack(track: NonNullable<ProjectArchive['tracks'][number]>, rate: number): Promise<AudioBuffer> {
  const context = new OfflineAudioContext(track.channels, wasmProjectFrames(track, rate), rate);
  const source = context.createBufferSource();
  const input = context.createBuffer(track.channels, track.frameCount, track.sampleRate);
  for (let channel = 0; channel < track.channels; channel++) {
    const samples = input.getChannelData(channel);
    for (let frame = 0; frame < track.frameCount; frame++) samples[frame] = track.pcm[frame * track.channels + channel]!;
  }
  source.buffer = input;
  source.loop = true;
  source.connect(context.destination);
  source.start();
  return context.startRendering();
}
