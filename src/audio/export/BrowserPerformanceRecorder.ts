const WORKLET_PATH = '/worklets/browser-performance-recorder.js';
const PROCESSOR_NAME = 'rc505-browser-performance-recorder';
const CAPTURE_SECONDS = 90;
const PCM_LIMIT_BYTES = 90 * 1024 * 1024;
const STEREO_FRAME_BYTES = 2 * Float32Array.BYTES_PER_ELEMENT;
const MINIMUM_SECONDS = 60;
const ACK_TIMEOUT_MS = 5_000;
const ENCODE_TIMEOUT_MS = 30_000;

type RecordingState = 'idle' | 'starting' | 'recording' | 'stopping' | 'ready' | 'exporting' | 'error';

export interface BrowserPerformanceRecorderStatus {
  readonly state: RecordingState;
  readonly message: string;
  readonly frames: number;
  readonly sampleRate: number;
  readonly durationSeconds: number;
  readonly maxSeconds: number;
  readonly canStart: boolean;
  readonly canStop: boolean;
  readonly canExport: boolean;
  readonly hasUnsavedTake: boolean;
}

export function unavailablePerformanceRecorderStatus(message: string): BrowserPerformanceRecorderStatus {
  return {
    state: 'idle', message, frames: 0, sampleRate: 0, durationSeconds: 0, maxSeconds: 0,
    canStart: false, canStop: false, canExport: false, hasUnsavedTake: false,
  };
}

export interface PerformanceWavRequest {
  readonly pcm: SharedArrayBuffer;
  readonly capacity: number;
  readonly frames: number;
  readonly sampleRate: number;
}

export type PerformanceWavResponse = { blob: Blob } | { error: string };

interface ActiveCapture extends Omit<PerformanceWavRequest, 'frames'> {
  readonly node: AudioWorkletNode;
  readonly silentOutput: GainNode;
  readonly control: Int32Array<SharedArrayBuffer>;
  ack: { resolve(): void; reject(error: Error): void; timer: number } | null;
}

/**
 * Records software Master PCM at the audio clock. The extra graph leg outputs
 * silence and leaves Master -> meter -> destination connected. The context and
 * hardware stream stay under the existing Browser engine's ownership.
 */
export class BrowserPerformanceRecorder {
  private state: RecordingState = 'idle';
  private message = '';
  private active: ActiveCapture | null = null;
  private take: (PerformanceWavRequest & { exported: boolean }) | null = null;
  private generation = 0;
  private disposed = false;
  private cancelExport: (() => void) | null = null;
  private readonly capacity: number;
  private readonly context: AudioContext;
  private readonly masterOutput: AudioNode;
  private readonly loadWorkletModule: (url: string) => Promise<void>;
  private readonly onStatusChange: () => void;

  constructor(
    context: AudioContext,
    masterOutput: AudioNode,
    loadWorkletModule: (url: string) => Promise<void>,
    onStatusChange: () => void = () => {},
  ) {
    this.context = context;
    this.masterOutput = masterOutput;
    this.loadWorkletModule = loadWorkletModule;
    this.onStatusChange = onStatusChange;
    this.capacity = Math.min(context.sampleRate * CAPTURE_SECONDS, Math.floor(PCM_LIMIT_BYTES / STEREO_FRAME_BYTES));
    context.addEventListener('statechange', this.handleContextChange);
    window.addEventListener('pagehide', this.handlePageHide);
  }

  getStatus(): BrowserPerformanceRecorderStatus {
    const frames = this.active ? Atomics.load(this.active.control, 1) : this.take?.frames ?? 0;
    const sampleRate = this.active?.sampleRate ?? this.take?.sampleRate ?? this.context.sampleRate;
    const unavailable = this.startUnavailableReason();
    const canStart = !this.disposed && !unavailable
      && (this.state === 'idle' || this.state === 'ready' || this.state === 'error');
    return {
      state: this.state,
      message: this.message || unavailable,
      frames,
      sampleRate,
      durationSeconds: frames / sampleRate,
      maxSeconds: this.capacity / this.context.sampleRate,
      canStart,
      canStop: this.state === 'starting' || this.state === 'recording',
      canExport: !this.disposed && this.take !== null && (this.state === 'ready' || this.state === 'error'),
      hasUnsavedTake: !this.disposed && (this.state === 'starting' || this.active !== null || this.take?.exported === false),
    };
  }

  async start(): Promise<void> {
    const unavailable = this.startUnavailableReason();
    if (this.disposed || unavailable || !this.getStatus().canStart) {
      throw new Error(unavailable || 'Performance recorder is busy or closed.');
    }
    const generation = ++this.generation;
    this.setStatus('starting');
    try {
      await this.loadWorkletModule(WORKLET_PATH);
      if (generation !== this.generation) throw new Error('Performance recorder start was canceled.');
      if (this.context.state !== 'running') throw new Error('Browser audio stopped during recorder setup.');

      // Keep the previous take until the replacement has committed frames. At
      // most two 90 MiB PCM regions can coexist during capture. During export
      // one PCM region and at most two PCM16 file copies fit within 180 MiB
      // of sample/file payload, excluding bounded headers and runtime overhead.
      const pcm = new SharedArrayBuffer(this.capacity * STEREO_FRAME_BYTES);
      const control = new Int32Array(new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT));
      const node = new AudioWorkletNode(this.context, PROCESSOR_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 2,
        channelCountMode: 'explicit',
        channelInterpretation: 'speakers',
        processorOptions: { pcm, control: control.buffer, capacity: this.capacity },
      });
      const silentOutput = this.context.createGain();
      silentOutput.gain.value = 0;
      const capture: ActiveCapture = { pcm, control, node, silentOutput, capacity: this.capacity, sampleRate: this.context.sampleRate, ack: null };
      this.active = capture;
      node.port.onmessage = (event: MessageEvent<unknown>) => this.onCaptureMessage(capture, event.data);
      node.onprocessorerror = () => this.finish(capture, 'Performance worklet failed. Saved all confirmed frames.', true);
      node.connect(silentOutput);
      silentOutput.connect(this.context.destination);
      this.masterOutput.connect(node);
      await this.awaitAck(capture, 'The audio thread did not start the performance recording.');
    } catch (error) {
      if (generation === this.generation && this.state === 'starting') {
        const message = error instanceof Error ? error.message : 'Performance recording failed to start.';
        if (this.active) this.finish(this.active, message, true);
        else this.setStatus('error', message);
      }
      throw error;
    }
  }

  async stop(): Promise<void> {
    if (this.state === 'starting') {
      this.interrupt('Performance recording start canceled.');
      return;
    }
    const capture = this.active;
    if (!capture || this.state !== 'recording') throw new Error('No performance recording is running.');
    const acknowledgment = this.awaitAck(capture, 'Performance stop could not be confirmed. Saved all confirmed frames.');
    Atomics.store(capture.control, 0, 1);
    this.setStatus('stopping');
    await acknowledgment;
  }

  async exportWav(): Promise<Blob> {
    const take = this.take;
    if (!take || !this.getStatus().canExport) throw new Error('Finish a performance recording before exporting WAV.');
    this.setStatus('exporting');
    try {
      const blob = await this.encode(take);
      take.exported = true;
      this.setStatus('ready', 'Performance WAV exported.');
      return blob;
    } catch (error) {
      this.setStatus('ready', error instanceof Error ? error.message : 'Performance export failed. The take was kept.');
      throw error;
    }
  }

  /** A replacement AudioContext can export the confirmed take at its original rate. */
  adoptTakeFrom(previous: BrowserPerformanceRecorder): void {
    if (previous === this || this.disposed || this.state !== 'idle' || this.take) return;
    previous.interrupt('Browser output was replaced. Saved all confirmed performance frames.');
    this.take = previous.take;
    previous.release(false);
    if (this.take) this.setStatus('ready', previous.message);
  }

  /** Marks the captured prefix as complete when the graph can no longer render. */
  interrupt(message: string): void {
    if (this.active) this.finish(this.active, message, true);
    else if (this.state === 'starting') {
      this.generation++;
      this.setStatus(this.take ? 'ready' : 'error', message);
    }
  }

  dispose(): void {
    this.release(true);
  }

  private release(cancelExport: boolean): void {
    if (this.disposed) return;
    this.disposed = true;
    this.interrupt('Performance recording ended because the output was released.');
    if (cancelExport) this.cancelExport?.();
    this.take = null;
    this.context.removeEventListener('statechange', this.handleContextChange);
    window.removeEventListener('pagehide', this.handlePageHide);
  }

  private startUnavailableReason(): string {
    if (this.context.state !== 'running') return 'Start Browser audio before recording the Master output.';
    if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined'
      || typeof AudioWorkletNode === 'undefined' || typeof Worker === 'undefined') {
      return 'Performance capture needs an isolated Browser audio page with AudioWorklet and Worker support.';
    }
    if (!Number.isSafeInteger(this.capacity) || this.capacity / this.context.sampleRate < MINIMUM_SECONDS) {
      return 'This sample rate exceeds the performance recorder memory limit.';
    }
    return '';
  }

  private handleContextChange = (): void => {
    if (this.context.state !== 'running') {
      this.interrupt('Browser output stopped during performance recording. Saved all confirmed frames.');
    }
  };

  private handlePageHide = (): void => {
    this.interrupt('Performance recording stopped when the page was left. Saved all confirmed frames.');
  };

  private setStatus(state: RecordingState, message = ''): void {
    this.state = state;
    this.message = message;
    if (!this.disposed) this.onStatusChange();
  }

  private onCaptureMessage(capture: ActiveCapture, message: unknown): void {
    if (this.active !== capture) return;
    if (message === 'started' && this.state === 'starting' && Atomics.load(capture.control, 1) > 0) {
      this.settleAck(capture);
      this.setStatus('recording');
    } else if (message === 'stopped') {
      this.finish(capture, 'Performance ready to export.');
    } else if (message === 'limit') {
      this.finish(capture, 'Performance capture limit reached. The complete take is ready to export.');
    }
  }

  private awaitAck(capture: ActiveCapture, timeoutMessage: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => this.finish(capture, timeoutMessage, true), ACK_TIMEOUT_MS);
      capture.ack = { resolve, reject, timer };
    });
  }

  private settleAck(capture: ActiveCapture, message?: string): void {
    const ack = capture.ack;
    if (!ack) return;
    capture.ack = null;
    window.clearTimeout(ack.timer);
    if (message) ack.reject(new Error(message));
    else ack.resolve();
  }

  private finish(capture: ActiveCapture, message: string, interrupted = false): void {
    if (this.active !== capture) return;
    this.active = null;
    this.generation++;
    Atomics.store(capture.control, 0, 1);
    const frames = Atomics.load(capture.control, 1);
    const validTake = Number.isInteger(frames) && frames > 0 && frames <= capture.capacity;
    if (validTake) {
      const { pcm, capacity, sampleRate } = capture;
      this.take = { pcm, capacity, sampleRate, frames, exported: false };
    }
    capture.node.port.onmessage = null;
    capture.node.onprocessorerror = null;
    capture.node.port.close();
    try { this.masterOutput.disconnect(capture.node); } catch { /* The context may already be closed. */ }
    capture.node.disconnect();
    capture.silentOutput.disconnect();
    const detail = validTake ? message : 'No new performance audio was captured. ' + message;
    this.settleAck(capture, interrupted || !validTake ? detail : undefined);
    this.setStatus(this.take ? 'ready' : 'error', detail);
  }

  private encode(take: PerformanceWavRequest): Promise<Blob> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./performance-wav.worker.ts', import.meta.url), { type: 'module' });
      const timer = window.setTimeout(() => fail('Performance WAV encoding timed out. The take was kept.'), ENCODE_TIMEOUT_MS);
      const release = () => {
        window.clearTimeout(timer);
        worker.terminate();
        this.cancelExport = null;
      };
      const fail = (message: string) => {
        release();
        reject(new Error(message));
      };
      this.cancelExport = () => fail('Performance export was canceled.');
      worker.onmessage = (event: MessageEvent<PerformanceWavResponse>) => {
        const result = event.data;
        if ('error' in result) fail(result.error);
        else if (result.blob instanceof Blob && result.blob.size > 44) {
          release();
          resolve(result.blob);
        } else fail('Performance WAV encoding returned an empty file. The take was kept.');
      };
      worker.onerror = () => fail('Performance WAV worker failed. The take was kept.');
      worker.onmessageerror = () => fail('Performance WAV worker returned an invalid result.');
      try { worker.postMessage(take); }
      catch (error) { fail(error instanceof Error ? error.message : 'Unable to send the performance to the WAV worker.'); }
    });
  }
}
