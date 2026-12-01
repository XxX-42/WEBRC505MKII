import { readonly, ref } from 'vue';

export interface ClassicRhythmPreviewOptions {
  getBpm: () => number;
  getVolume: () => number;
  getTimeSignature: () => readonly [number, number];
}

/** Output-only click track used before the main Browser audio runtime starts. */
export function useClassicRhythmPreview(options: ClassicRhythmPreviewOptions) {
  const isPlaying = ref(false);
  const error = ref('');
  let context: AudioContext | null = null;
  let timer: number | null = null;
  let generation = 0;
  let nextBeatTime = 0;
  let beatInMeasure = 0;

  function beatDurationSeconds(): number {
    const selectedBpm = options.getBpm();
    const bpm = Number.isFinite(selectedBpm) ? Math.max(40, Math.min(300, selectedBpm)) : 120;
    const [, denominator] = options.getTimeSignature();
    return 60 / bpm * 4 / (denominator > 0 ? denominator : 4);
  }

  function beatsPerMeasure(): number {
    const [numerator] = options.getTimeSignature();
    return Number.isInteger(numerator) && numerator > 0 ? numerator : 4;
  }

  function scheduleClick(at: number): void {
    if (!context) return;
    const volume = Math.max(0, Math.min(100, options.getVolume())) / 100;
    if (volume > 0) {
      const oscillator = context.createOscillator();
      const envelope = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(beatInMeasure === 0 ? 1320 : 880, at);
      envelope.gain.setValueAtTime(0.0001, at);
      envelope.gain.exponentialRampToValueAtTime(0.18 * volume, at + 0.002);
      envelope.gain.exponentialRampToValueAtTime(0.0001, at + 0.045);
      oscillator.connect(envelope);
      envelope.connect(context.destination);
      oscillator.onended = () => {
        oscillator.disconnect();
        envelope.disconnect();
      };
      oscillator.start(at);
      oscillator.stop(at + 0.05);
    }
    beatInMeasure = (beatInMeasure + 1) % beatsPerMeasure();
  }

  function scheduleAhead(): void {
    if (!context || context.state !== 'running') return;
    const now = context.currentTime;
    if (nextBeatTime < now - 0.1) nextBeatTime = now + 0.02;
    const horizon = now + 0.12;
    let scheduled = 0;
    while (nextBeatTime < horizon && scheduled < 8) {
      scheduleClick(nextBeatTime);
      nextBeatTime += beatDurationSeconds();
      scheduled += 1;
    }
  }

  async function toggle(): Promise<void> {
    if (context) {
      stop();
      return;
    }
    const request = ++generation;
    error.value = '';
    try {
      const AudioContextConstructor = window.AudioContext;
      if (!AudioContextConstructor) throw new Error('Browser audio output is unavailable.');
      context = new AudioContextConstructor();
      await context.resume();
      if (request !== generation) return;
      if (context.state !== 'running') throw new Error('Browser audio output did not resume.');
      beatInMeasure = 0;
      nextBeatTime = context.currentTime + 0.03;
      scheduleAhead();
      timer = window.setInterval(scheduleAhead, 25);
      isPlaying.value = true;
    } catch (cause) {
      if (request !== generation) return;
      stop();
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
  }

  function stop(): void {
    generation += 1;
    if (timer !== null) window.clearInterval(timer);
    timer = null;
    isPlaying.value = false;
    error.value = '';
    const oldContext = context;
    context = null;
    if (oldContext && oldContext.state !== 'closed') void oldContext.close().catch(() => undefined);
  }

  return { isPlaying: readonly(isPlaying), error: readonly(error), toggle, stop };
}
