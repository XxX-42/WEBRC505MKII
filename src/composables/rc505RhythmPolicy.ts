import { onScopeDispose, shallowRef, watch, type Ref } from 'vue';
import type { AudioEngine } from '../audio/AudioEngine';
import type { RhythmPlaybackSettings } from '../audio/RhythmEngine';

// Parameter Guide eng04 p7. Local performance policy only; no changes to
// the audio archive or an attached device's own Memory.
export const startTriggers = ['LOOP START', 'REC END', 'BEFORE LOOP'] as const;
export const stopTriggers = ['OFF', 'LOOP STOP', 'REC END'] as const;
export const variationChanges = ['MEASURE', 'LOOP END'] as const;
type Variation = RhythmPlaybackSettings['variation'];
type Section = RhythmPlaybackSettings['section'];
export interface RhythmPolicy {
  start: number; stop: number; introRec: boolean; introPlay: boolean;
  ending: boolean; fill: boolean; change: number;
}
export const defaultRhythmPolicy: RhythmPolicy = {
  start: 0, stop: 1, introRec: false, introPlay: false, ending: false, fill: false, change: 0,
};
const storageKey = (id: string) => 'webrc505_rhythm_policy_v1:' + id;
const policies = shallowRef<Record<string, RhythmPolicy>>({});
const previewPolicy = shallowRef<RhythmPolicy>();
export const clearRhythmPreview = () => { previewPolicy.value = undefined; };
export function readRhythmPolicy(id: string, preview = false): RhythmPolicy {
  if (preview && previewPolicy.value) return previewPolicy.value;
  if (policies.value[id]) return policies.value[id]!;
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(id)) ?? 'null') as RhythmPolicy | null;
    if (saved && Number.isInteger(saved.start) && startTriggers[saved.start]
      && Number.isInteger(saved.stop) && stopTriggers[saved.stop]
      && Number.isInteger(saved.change) && variationChanges[saved.change]
      && [saved.introRec, saved.introPlay, saved.ending, saved.fill].every(v => typeof v === 'boolean')) return saved;
  } catch { /* No usable local preference. */ }
  return defaultRhythmPolicy;
}
export function changeRhythmPolicy(id: string, preview: boolean, patch: Partial<RhythmPolicy>): void {
  const next = { ...readRhythmPolicy(id, preview), ...patch };
  if (preview) { previewPolicy.value = next; return; }
  policies.value = { ...policies.value, [id]: next };
  try { localStorage.setItem(storageKey(id), JSON.stringify(next)); } catch { /* Session only. */ }
}

interface LoopState { active: boolean; recording: boolean; playing: boolean }
export function loopState(states: string[]): LoopState {
  const recording = states.some(s => s === 'RECORDING' || s === 'REC_FINISHING');
  const playing = states.some(s => s === 'PLAYING' || s === 'OVERDUBBING');
  return { active: recording || playing, recording, playing };
}
export function rhythmEdge(prev: LoopState, next: LoopState, policy: RhythmPolicy, armed: boolean, running: boolean) {
  const recorded = prev.recording && !next.recording;
  if (running && ((policy.stop === 1 && prev.active && !next.active) || (policy.stop === 2 && recorded))) return 'stop';
  if (!running && armed && (policy.start === 1 ? recorded && next.playing : !prev.active && next.active))
    return next.recording && !prev.playing ? 'record' : 'play';
  return null;
}

interface RhythmicControls {
  engine: AudioEngine;
  id: () => string;
  available: () => boolean;
  armed: Ref<boolean>;
  pending: () => boolean;
  toggle: () => Promise<boolean>;
  select: (settings: Partial<RhythmPlaybackSettings>) => Promise<boolean>;
}
let panel: ReturnType<typeof createPanel> | undefined;
export function consumeBeforeLoop() { return panel?.beforeLoop() ?? false; }
export function requestRhythmVariation(variation: Variation) { return panel?.variation(variation) ?? false; }

// The engine still owns the sample clock. Observe a real phase change or
// read-head wrap, not a fixed BPM timeout. Dispatch latency depends on host
// telemetry and ACK delivery; these are not sample-scheduled hardware events.
function createPanel({ engine, id, available, armed, pending, toggle, select }: RhythmicControls) {
  const policy = () => readRhythmPolicy(id());
  let boundaryTimer: ReturnType<typeof setInterval> | undefined;
  function observeBoundary() {
    if (boundaryTimer !== undefined) return;
    boundaryTimer = setInterval(() => {
      if (oneShot || change) tick();
      else releaseTimer();
    }, 30);
  }
  function releaseTimer() {
    clearInterval(boundaryTimer);
    boundaryTimer = undefined;
  }
  let previous = loopState(engine.tracks.map(t => t.state));
  let oneShot: { original: Section; section: Section; boundary: number | null } | null = null;
  let change: { target: Variation; position: number | null; track: number; boundary: number | null } | null = null;
  let generation = 0;
  let busy = false;
  const phase = () => {
    const r = engine.rhythmEngine;
    if ('measureOrdinal' in r) return r.measureOrdinal;
    const phase = r.measurePhaseSnapshot;
    const clock = engine.getMidiAudioClockAnchor?.();
    if (!phase || !clock || !phase.available) return null;
    const length = phase.stepsPerBar * 15 / phase.bpm;
    return Math.floor((clock.audioTimeSeconds - phase.originFrame / phase.sampleRate) / length);
  };
  const control = async (action: () => Promise<boolean>) => {
    if (busy || pending() || !available()) return false;
    busy = true;
    const token = generation;
    try { return await action(); } finally { if (token === generation) busy = false; }
  };
  const section = async (next: Section, start: boolean) => {
    const original = oneShot?.original ?? engine.rhythmEngine.selectedSection ?? 'main';
    const token = generation;
    if (!await select({ section: next }) || token !== generation || !available()) return false;
    if (start && !await toggle()) {
      if (token === generation && available()) await select({ section: original });
      return false;
    }
    if (token !== generation || !available()) return false;
    oneShot = { original, section: next, boundary: phase() };
    observeBoundary();
    return true;
  };
  function start(recording: boolean) {
    armed.value = false;
    const intro = recording ? policy().introRec : policy().introPlay;
    void control(() => intro ? section('intro', true) : toggle());
  }
  function stop() {
    change = null;
    void control(async () => {
      if (policy().ending && oneShot?.section !== 'ending') return section('ending', false);
      const original = oneShot?.original;
      const token = generation;
      if (!await toggle()) return false;
      oneShot = null;
      return !original || token !== generation || !available() || await select({ section: original });
    });
  }
  function tick() {
    if (!available() || busy || pending() || !engine.rhythmEngine) return;
    const current = loopState(engine.tracks.map(t => t.state));
    const edge = previous.active !== current.active || previous.recording !== current.recording
      ? rhythmEdge(previous, current, policy(), armed.value, engine.rhythmEngine.isRunning) : null;
    previous = current;
    if (edge === 'stop') return stop();
    if (edge) return start(edge === 'record');
    if (!oneShot && !change) return;
    if (!engine.rhythmEngine.isRunning) { change = null; oneShot = null; return; }
    if (oneShot) {
      const now = phase();
      if (oneShot.boundary === null) oneShot.boundary = now;
      if (now === null || now === oneShot.boundary) return;
      if (oneShot.section === 'ending') return stop();
      const original = oneShot.original;
      oneShot = null;
      const variation = change && !change.track ? change.target : undefined;
      if (variation) change = null;
      void control(() => select(variation ? { section: original, variation } : { section: original }));
      return;
    }
    if (!change) return;
    const position = change.track ? engine.getTrackPlaybackProgress?.(change.track) ?? null : null;
    const boundary = phase();
    const wrapped = change.position !== null && position !== null && position < change.position;
    const due = position !== null ? wrapped : boundary !== null && change.boundary !== null && boundary !== change.boundary;
    change.position = position;
    if (change.boundary === null) change.boundary = boundary;
    if (due) {
      const target = change.target;
      change = null;
      void control(() => select({ variation: target }));
    }
  }
  function reset() {
    releaseTimer();
    generation++;
    busy = false; armed.value = false; oneShot = null; change = null;
    previous = loopState(engine.tracks.map(t => t.state));
  }
  return {
    reset, tick,
    press() {
      if (busy || pending() || !available()) return;
      if (engine.rhythmEngine.isRunning) return stop();
      const current = loopState(engine.tracks.map(t => t.state));
      if (!current.active && !armed.value) { armed.value = true; previous = current; return; }
      start(false);
    },
    beforeLoop() {
      if (!armed.value || policy().start !== 2 || !available() || engine.rhythmEngine.isRunning) return false;
      start(false);
      return true;
    },
    variation(target: Variation) {
      if (!available() || !engine.rhythmEngine.isRunning) return false;
      const track = policy().change ? engine.tracks.findIndex(t => t.state === 'PLAYING' || t.state === 'OVERDUBBING') + 1 : 0;
      const position = track ? engine.getTrackPlaybackProgress?.(track) ?? null : null;
      const boundary = phase();
      if (position === null && boundary === null) return false;
      change = { target, position, track, boundary };
      observeBoundary();
      if (policy().fill && !oneShot) void control(() => section('fill', false));
      return true;
    },
  };
}
export function useRhythmAutomation(options: RhythmicControls) {
  const current = createPanel(options);
  panel = current;
  watch([options.id, options.available], () => {
    current.reset();
    clearRhythmPreview();
  }, { flush: 'sync' });
  onScopeDispose(() => {
    current.reset(); clearRhythmPreview();
    if (panel === current) panel = undefined;
  });
  return current;
}
