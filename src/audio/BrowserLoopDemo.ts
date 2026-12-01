import { Transport } from '../core/Transport';
import { BrowserAudioEngine } from './BrowserAudioEngine';
import { TrackAudio } from './TrackAudio';
import { inspectBrowserAudioCapabilities } from './browserAudioCapabilities';

function tone(frequency: number, seconds: number): number {
  return Math.sin(2 * Math.PI * frequency * seconds);
}

const beatsPerPhrase = 8;
const secondsPerBeat = 0.5;
const bassNotes = [55, 55, 65.406, 49, 55, 55, 73.416, 49];
const leadNotes = [220, 261.625, 329.628, 293.665, 220, 329.628, 391.995, 293.665];
const stereoBalance = [-0.08, -0.22, -0.36, 0.38, 0.24];

function envelope(elapsed: number, attack: number, decay: number): number {
  return Math.min(1, elapsed / attack) * Math.exp(-elapsed / decay);
}

function demoSample(track: number, time: number, noise: number): number {
  const beat = Math.floor(time / secondsPerBeat);
  const elapsed = time - beat * secondsPerBeat;
  const eighth = elapsed % (secondsPerBeat / 2);
  switch (track) {
    case 0: return 0.23 * tone(48 + 42 * Math.exp(-elapsed * 35), elapsed) * envelope(elapsed, 0.002, 0.087);
    case 1: return 0.15 * tone(bassNotes[beat]!, elapsed) * envelope(elapsed, 0.012, 0.16);
    case 2: return 0.08 * tone(leadNotes[beat]! * 2, eighth) * envelope(eighth, 0.003, 0.047);
    case 3: return 0.055 * (tone(leadNotes[beat]!, elapsed) + 0.4 * tone(leadNotes[beat]! * 2, elapsed)) * envelope(elapsed, 0.02, 0.25);
    default: return 0.07 * noise * envelope(eighth, 0.001, 0.022);
  }
}

/** Author five short stereo phrases in memory. Each phrase wraps cleanly to silence at the edge. */
function createDemoLoops(context: AudioContext): AudioBuffer[] {
  const seconds = beatsPerPhrase * secondsPerBeat;
  const frames = Math.round(context.sampleRate * seconds);
  return stereoBalance.map((pan, track) => {
    const buffer = context.createBuffer(2, frames, context.sampleRate);
    const left = buffer.getChannelData(0);
    const right = buffer.getChannelData(1);
    let seed = 7 + track;
    for (let frame = 0; frame < frames; frame += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const time = frame / context.sampleRate;
      const loopFade = Math.min(1, (frames - 1 - frame) / (context.sampleRate * 0.012));
      const sample = demoSample(track, time, seed / 0x80000000 - 1) * loopFade;
      left[frame] = sample * (1 - pan);
      right[frame] = sample * (1 + pan);
    }
    return buffer;
  });
}

/** Owns one temporary Browser runtime. It never publishes a project or attaches an input device. */
export class BrowserLoopDemo {
  private graph: { context: AudioContext; engine: BrowserAudioEngine | null } | null = null;

  async start(): Promise<boolean> {
    if (this.graph) return false;
    const { outputIssue } = inspectBrowserAudioCapabilities();
    if (outputIssue) throw new Error(outputIssue.message);
    const context = new AudioContext({ latencyHint: 'interactive' });
    const graph = { context, engine: null as BrowserAudioEngine | null };
    this.graph = graph;
    try {
      const engine = new BrowserAudioEngine({
        context,
        loadDevicePreferences: false,
        deferTransportBpmChangeSubscription: true,
        trackTransport: Transport.createIsolated(),
        historyBudgetBytes: 0,
      });
      graph.engine = engine;
      // init() resumes the private output in the trusted click handler. With no
      // device preferences loaded it cannot reconnect a saved input.
      await engine.init();
      if (this.graph !== graph) return false;

      // Use the production Master insert and wait for its Worklet configuration ACK.
      const fxReady = await engine.setOutputDspFx('stereo-enhance', { stereoWidth: 1.25 });
      if (this.graph !== graph) return false;
      if (!fxReady) throw new Error('The demo FX processor did not become ready.');

      const loops = createDemoLoops(context);
      const loaded = TrackAudio.restoreProjectBuffersAtomically(engine.tracks, loops, undefined, 'memory-boundary');
      if (!loaded.ok) throw new Error(loaded.reason);
      // Headroom is local to the demo. Project mixer settings stay untouched.
      for (const channel of [1, 2, 3, 4, 5] as const) engine.setMixerLevel(channel, 100);
      engine.masterGainNode.gain.setValueAtTime(0.65, context.currentTime);
      await Promise.all(engine.tracks.map(track => track.play()));
      return this.graph === graph;
    } catch (error) {
      if (this.graph !== graph) return false;
      await this.stop();
      throw error;
    }
  }

  async stop(): Promise<void> {
    const graph = this.graph;
    if (!graph) return;
    this.graph = null;
    if (graph.context.state !== 'closed') await graph.context.close();
    graph.engine?.retireAfterRecoveryAdoption();
  }
}
