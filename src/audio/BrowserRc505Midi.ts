import { Transport } from '../core/Transport';
import { MidiClockEstimator } from './MidiClockEstimator';
import { midiSyncConfig, type MidiSyncConfig, type MidiSyncService, type MidiSyncState } from './MidiSync';

export interface BrowserRc505MidiEngine {
  readonly context: AudioContext;
  readonly rhythmEngine: { readonly isRunning: boolean; start(): void; stop(): void };
  getRc505MidiClock(): { bpm: number; beat: number; frame: number; running: boolean };
  setRc505ExternalClock(active: boolean, originFrame?: number): void;
  playAllTracks(forceImmediate?: boolean, all?: boolean): void;
  stopAllTracks(forceImmediate?: boolean, all?: boolean): void;
}

const CLOCK = 0xf8;
const START = 0xfa;
const STOP = 0xfc;
const PPQN = 24;
// Project policy, not a firmware claim. Queue at most 15 ms even if the tab
// stalls. Some Web MIDI implementations cannot cancel already queued bytes.
const HORIZON_MS = 15;
const HOLD_MS = 500;
const SLEW_INTERVAL_MS = 50;

function ports(map?: MIDIInputMap | MIDIOutputMap) {
  return Array.from<MIDIPort>(map?.values() ?? []).filter(port => port.state === 'connected')
    .map(({ id, name }) => ({ id, name: name || id }));
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

// Map a render frame to the performance time at which the output is audible.
function outputTime(context: AudioContext, frame: number, now: number) {
  const stamp = context.getOutputTimestamp?.();
  const seconds = frame / context.sampleRate;
  if (stamp && Number.isFinite(stamp.contextTime) && Number.isFinite(stamp.performanceTime)
    && stamp.performanceTime! > 0 && Math.abs(now - stamp.performanceTime!) < 1000) {
    return stamp.performanceTime! + (seconds - stamp.contextTime!) * 1000;
  }
  return now + (seconds - context.currentTime + (context.baseLatency || 0) + (context.outputLatency || 0)) * 1000;
}

/** Engine-owned, opt-in MIDI routing. Closing the settings view does not tear it down. */
export class BrowserRc505Midi implements MidiSyncService {
  private readonly engine: BrowserRc505MidiEngine;
  private readonly estimator = new MidiClockEstimator();
  private readonly counts = { pulsesIn: 0, pulsesOut: 0, startsIn: 0, stopsIn: 0, startsOut: 0, stopsOut: 0 };
  private config: MidiSyncConfig = { receive: false, send: false, inputId: '', outputId: '', startMode: 'off' };
  private access?: MIDIAccess;
  private pending?: Promise<void>;
  private attempted = false;
  private disposed = false;
  private generation = 0;
  private error: string | null = null;
  private input?: MIDIInput;
  private output?: MIDIOutput;
  private release?: () => void;
  private timer?: ReturnType<typeof setInterval>;
  private clock: MidiSyncState['clock'] = 'off';
  private bpm: number | null = null;
  private lastPulse = -Infinity;
  private lastUpdate = -Infinity;
  private lastCommand = 0;
  private lastCommandMs = -Infinity;
  private lastTickMs = -Infinity;
  private playing = false;
  private startFrame?: number;

  constructor(engine: BrowserRc505MidiEngine) {
    this.engine = engine;
  }

  async read(): Promise<MidiSyncState> {
    if (!this.attempted) await this.requestAccess();
    else await this.pending;
    return this.snapshot();
  }

  requestAccess(): Promise<void> {
    if (this.disposed || this.access) return Promise.resolve();
    if (this.pending) return this.pending;
    this.attempted = true;
    this.pending = this.openAccess().finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async openAccess() {
    try {
      if (typeof navigator === 'undefined' || !navigator.requestMIDIAccess) throw new Error('Web MIDI unavailable');
      const access = await navigator.requestMIDIAccess({ sysex: false });
      if (this.disposed) return;
      this.access = access;
      this.error = null;
      access.addEventListener('statechange', this.onPortsChanged);
      globalThis.addEventListener?.('pagehide', this.onHide);
    } catch (error) {
      this.error = errorText(error);
    }
  }

  private snapshot(): MidiSyncState {
    return {
      ...this.config, ...this.counts, inputs: ports(this.access?.inputs), outputs: ports(this.access?.outputs),
      error: this.error, receiving: !!this.input, transmitting: !!this.output && this.engine.context.state === 'running',
      clock: this.clock, bpm: this.bpm,
    };
  }

  async configure(config: MidiSyncConfig): Promise<MidiSyncState> {
    const generation = ++this.generation;
    if (!this.access) await this.requestAccess();
    if (this.disposed || !this.access || generation !== this.generation) return this.snapshot();
    this.error = null;
    if (!config.receive || this.config.inputId !== config.inputId) this.resetClock();
    if (this.config.startMode !== config.startMode) this.lastCommand = 0;
    this.config = midiSyncConfig(config);
    const input = this.access.inputs.get(config.inputId);
    const output = this.access.outputs.get(config.outputId);
    if (config.receive && this.clock === 'off') this.clock = 'waiting';
    this.attachInput(config.receive && input?.state === 'connected' ? input : undefined);
    const loop = config.receive && config.send && (config.inputId === config.outputId ||
      (input?.name && input.name === output?.name && input.manufacturer === output.manufacturer));
    if (!config.send || loop || this.output !== output || output?.state !== 'connected') this.stopOutput();
    if (config.receive && !this.input) this.error = 'Select a connected MIDI input';
    if (loop) this.error = 'Choose different MIDI devices to prevent feedback';
    else if (config.send && output?.state !== 'connected') this.error = 'Select a connected MIDI output';
    else if (config.send && output && !this.output) await this.claimOutput(output, generation);
    this.updateTimer();
    return this.snapshot();
  }

  private attachInput(input?: MIDIInput) {
    if (this.input === input) return;
    this.input?.removeEventListener('midimessage', this.onMessage);
    this.input = input;
    input?.addEventListener('midimessage', this.onMessage);
  }

  private readonly onPortsChanged = () => {
    if (!this.access) return;
    if (this.config.receive) {
      const input = this.access.inputs.get(this.config.inputId);
      if (input?.state !== 'connected') {
        this.attachInput();
        this.hold();
      } else {
        this.attachInput(input);
        if (this.output && input.name && input.name === this.output.name && input.manufacturer === this.output.manufacturer) {
          this.stopOutput();
          this.error = 'Choose different MIDI devices to prevent feedback';
        }
      }
    }
    if (this.output && (this.output.state !== 'connected' || this.access.outputs.get(this.output.id) !== this.output)) {
      this.stopOutput();
      this.error = 'MIDI output disconnected. Re-enable sending to reconnect.';
    }
    this.updateTimer();
  };

  private claimOutput(output: MIDIOutput, generation: number) {
    return new Promise<void>(resolve => {
      const failed = (error: unknown) => {
        if (generation === this.generation) this.error = errorText(error);
        resolve();
      };
      if (!navigator.locks) return failed('Web Locks unavailable. MIDI sending disabled to prevent duplicate clocks.');
      // Keep an exclusive, same-origin per-port lock for the entire output lifetime.
      void navigator.locks.request('rc505-midi:' + output.id, { ifAvailable: true }, async lock => {
        if (generation !== this.generation) return resolve();
        if (!lock) return failed('MIDI output in use by another tab');
        await output.open();
        if (generation !== this.generation || output.state !== 'connected') {
          resolve();
          await output.close();
          return;
        }
        this.output = output;
        const held = new Promise<void>(release => { this.release = release; });
        this.pump();
        resolve();
        await held;
        await output.close();
      }).catch(failed);
    });
  }

  private stopOutput() {
    this.clearQueue();
    this.output = undefined;
    this.release?.();
    this.release = undefined;
    this.playing = false;
  }

  private clearQueue() {
    if (this.output && (this.playing || Number.isFinite(this.lastTickMs))) {
      try { (this.output as MIDIOutput & { clear?(): void }).clear?.(); }
      catch (error) { this.error = errorText(error); }
    }
    this.lastTickMs = -Infinity;
  }

  private updateTimer() {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = this.output || this.input ? setInterval(this.pump, this.output ? 5 : 50) : undefined;
  }

  private readonly pump = () => {
    const now = performance.now();
    if (now - this.lastPulse > HOLD_MS) this.hold();
    const output = this.output;
    if (!output) return;
    const context = this.engine.context;
    if (context.state !== 'running') {
      this.clearQueue();
      return;
    }
    try {
      const { bpm, beat, frame, running } = this.engine.getRc505MidiClock();
      if (!Number.isFinite(beat) || !Number.isFinite(frame) || !(bpm >= 40 && bpm <= 300)) return;
      const at = outputTime(context, frame, now);
      const period = 60_000 / (PPQN * bpm);
      // Snap to an upcoming music-clock edge instead of iterating missed ticks.
      const first = Math.max(now, this.lastTickMs + period * 0.6);
      const tick = beat * PPQN;
      let due = at + (Math.ceil(tick + (first - at) / period) - tick) * period;
      if (running !== this.playing) {
        const when = Math.max(now, Math.min(now + HORIZON_MS, at));
        output.send([running ? START : STOP], when);
        if (running) this.counts.startsOut++;
        else this.counts.stopsOut++;
        this.playing = running;
      }
      for (let i = 0; i < 2 && due <= now + HORIZON_MS; i++, due += period) {
        if (due < now - 0.001) continue;
        output.send([CLOCK], Math.max(due, now));
        this.lastTickMs = due;
        this.counts.pulsesOut++;
      }
    } catch (error) {
      this.error = errorText(error);
      this.stopOutput();
      this.updateTimer();
    }
  };

  private readonly onMessage = (event: MIDIMessageEvent) => {
    if (!this.input || event.currentTarget !== this.input || !this.config.receive) return;
    const status = event.data?.[0];
    const time = event.timeStamp;
    if (status === CLOCK) {
      if (!Number.isFinite(time) || time <= this.lastPulse || performance.now() - time > HOLD_MS) return;
      this.counts.pulsesIn++;
      this.follow(time);
      return;
    }
    if (status !== START && status !== STOP) return;
    if (status === START) this.counts.startsIn++;
    else this.counts.stopsIn++;
    const mode = this.config.startMode;
    if (mode === 'off' || (this.lastCommand === status && time - this.lastCommandMs < 100)) return;
    this.lastCommand = status;
    this.lastCommandMs = time;
    const rhythm = this.engine.rhythmEngine;
    if (status === START) {
      const context = this.engine.context;
      const now = performance.now();
      const frame = context.currentTime * context.sampleRate;
      this.startFrame = Math.max(0, Math.round(frame + (time - outputTime(context, frame, now)) * context.sampleRate / 1000));
      if (this.bpm !== null) this.engine.setRc505ExternalClock(true, this.startFrame);
      if (!rhythm.isRunning) rhythm.start();
      if (mode === 'all') this.engine.playAllTracks(false, true);
    } else {
      if (mode === 'all') this.engine.stopAllTracks(false, true);
      if (rhythm.isRunning) rhythm.stop();
    }
  };

  private follow(time: number) {
    if (time - this.lastPulse > HOLD_MS) this.hold();
    this.lastPulse = time;
    if (this.clock === 'hold') this.clock = 'relocking';
    const estimate = this.estimator.push(time, this.config.inputId);
    if (!estimate.controlReady || !estimate.bpm || time - this.lastUpdate < SLEW_INTERVAL_MS) return;
    const target = Math.min(300, Math.max(40, estimate.bpm));
    const { beat, bpm, frame } = this.engine.getRc505MidiClock();
    const at = outputTime(this.engine.context, frame, performance.now());
    const tick = (beat + (time - at) * bpm / 60_000) * PPQN;
    // F8 alone identifies a pulse grid, never a downbeat or loop length.
    // Slew towards the nearest pulse without moving any track's read cursor.
    const phase = Math.round(tick) - tick;
    const correction = Math.abs(phase) > 0.05 ? phase * 0.02 : 0;
    const transport = Transport.getInstance();
    const current = transport.bpm;
    const recovering = this.bpm !== null;
    const next = recovering ? Math.max(current * 0.98, Math.min(current * 1.02, target * (1 + correction))) : target;
    this.bpm = target;
    this.lastUpdate = time;
    this.clock = Math.abs(next - target) > target * 0.011 ? 'relocking' : 'locked';
    const rounded = Math.round(next * 100) / 100;
    if (Math.abs(rounded - current) >= 0.05) transport.setBpm(rounded);
    this.engine.setRc505ExternalClock(true, this.startFrame);
  }

  private hold() {
    if (this.clock === 'hold' || this.bpm === null) return;
    this.clock = 'hold';
    this.estimator.reset();
    // Leave the shared engine's clock and queued events running through loss.
    const transport = Transport.getInstance();
    const stable = Math.round(this.bpm * 100) / 100;
    if (Math.abs(transport.bpm - stable) <= stable * 0.011 && transport.bpm !== stable) transport.setBpm(stable);
  }

  private resetClock() {
    if (this.bpm !== null) this.engine.setRc505ExternalClock(false);
    this.estimator.reset();
    this.clock = 'off';
    this.bpm = null;
    this.startFrame = undefined;
    this.lastPulse = this.lastUpdate = -Infinity;
    this.lastCommand = 0;
  }

  private readonly onHide = () => this.disconnect();

  disconnect() {
    ++this.generation;
    this.attachInput();
    this.stopOutput();
    this.resetClock();
    this.config = { ...this.config, send: false, receive: false };
    this.updateTimer();
  }

  dispose() {
    this.disposed = true;
    this.disconnect();
    this.access?.removeEventListener('statechange', this.onPortsChanged);
    globalThis.removeEventListener?.('pagehide', this.onHide);
    this.access = undefined;
  }
}
