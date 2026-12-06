import type { AudioEngine } from '../../audio/AudioEngine';
import { nativeAudioLoadBoundary } from '../../audio/nativeAudioLoadBoundary';
import { resolveNativeFxReadback } from './Rc505FxReadback';

type NativeLoadReader = Pick<AudioEngine, 'getMode' | 'getUiStatus' | 'getLatencyInfo' | 'isTrackAvailable' | 'getTrackPlaybackProgress'
  | 'getNativeTrackState' | 'getNativeCatalogFxSlotStatus' | 'getNativePitchStatus'>;

export interface NativeLoadScreen {
  status: string;
  rate: string;
  block: string;
  deadline: string;
  configuration: string;
  detail: string;
}

// Device-free Release measurements in docs/performance/20261201-roi-native/large-classic-matrix.json.
const benchmarkReference = [
  'Software reference at 48 kHz: 1024 frames (21.333 ms) had 0 misses in two runs of 3000 callbacks. At 256 and 512 frames at least one run missed its deadline.',
  'Five stereo tracks playing, all shared gates on, no private FX, Pitch off. Input A–D: LPF, Manual Pan, Dynamics, Radio. Track A–D: Chorus, Reverb, Tape Echo, Stereo Enhance. All eight used default parameters.',
  'Rhythm on: 120 BPM, kit 1, pattern 1, variation A, main, swing 50, 1/16, volume 50.',
].join('\n');

const unavailable = (detail: string): NativeLoadScreen => ({
  status: 'UNAVAILABLE', rate: '—', block: '—', deadline: '—', configuration: '—', detail: detail + '\n' + benchmarkReference,
});

function collectEffects(engine: NativeLoadReader, path: 'input' | 'track', targets: readonly number[]): string[] | null {
  const types: string[] = [];
  for (const track of targets) {
    for (let slot = 0; slot < 4; slot++) {
      const readback = resolveNativeFxReadback(engine.getNativeCatalogFxSlotStatus(path, slot, track));
      if (readback.state !== 'ACK') return null;
      if (readback.activeLabel === 'ON') types.push(readback.type.toLowerCase());
    }
  }
  return types;
}

/** Compares the running host's confirmed configuration with the measured software profiles. */
export function readNativeLoadScreen(engine: NativeLoadReader): NativeLoadScreen {
  if (engine.getMode() !== 'native') return unavailable('Select Native audio to inspect its running configuration.');
  try {
    const status = engine.getUiStatus();
    if (!status.ready || !status.engineRunning || !status.bridgeAvailable) {
      return unavailable(status.lastError || status.message || 'Waiting for a running Native audio host.');
    }
    const timing = engine.getLatencyInfo();
    if (timing.mode !== 'native' || !timing.engineRunning || !timing.bridgeAvailable) {
      return unavailable('Native callback timing is unavailable.');
    }
    const rate = Number.isFinite(timing.sampleRate) && timing.sampleRate > 0 ? timing.sampleRate : null;
    const block = Number.isInteger(timing.bufferFrames) && timing.bufferFrames > 0 ? timing.bufferFrames : null;
    const trackIds = [1, 2, 3, 4, 5].filter(id => engine.isTrackAvailable(id));
    // The general-purpose track state accessor supplies Empty for a missing track.
    // The progress accessor requires that same track's actual host telemetry row.
    const states = trackIds.map(id => engine.getTrackPlaybackProgress(id) === null ? null : engine.getNativeTrackState(id));
    const active = states.length && states.every(state => state != null)
      ? states.filter(state => state === 'Recording' || state === 'Playing' || state === 'Overdubbing').length : null;
    const inputs = collectEffects(engine, 'input', [0]);
    const shared = collectEffects(engine, 'track', [0]);
    const sharedFx = inputs && shared ? [...inputs, ...shared] : null;
    const privateFx = collectEffects(engine, 'track', trackIds);
    const pitch = engine.getNativePitchStatus();
    const mode = !pitch || !pitch.pitchCorrectionImplemented || !pitch.pitchCorrectionAvailable ? null
      : !pitch.enabled && !pitch.active ? 'OFF'
      : !pitch.active || !pitch.enabled || pitch.fallbackReason !== 'none' ? null
      : pitch.mode === 'liveMonoKeepPitch' ? 'LIVE_MONO' : pitch.mode === 'livePolyPhaseVocoder' ? 'LIVE_POLY' : null;
    // The current bridge acknowledges BPM on the callback but publishes other rhythm
    // settings on enqueue. No full callback-confirmed classicBenchmarkReadback exists.
    const profile = nativeAudioLoadBoundary({ sampleRate: rate, bufferFrames: block, activeTrackCount: active,
      sharedFxTypes: sharedFx, privateFxTypes: privateFx, pitchMode: mode });
    const missing = [
      [rate === null || block === null, 'timing'], [active === null, 'track state'],
      [!sharedFx, 'shared FX'], [!privateFx, 'private FX'], [mode === null, 'pitch'],
    ].filter(([absent]) => absent).map(([, label]) => label).join(', ');
    const largeBlockComparison = rate === 48_000 && (block === 256 || block === 512 || block === 1024)
      && states.length === 5 && states.every(state => state === 'Playing')
      && mode === 'OFF' && sharedFx?.length === 8 && privateFx?.length === 0;
    const statusLabel = profile.status === 'HEAVY_FX_RISK' ? 'HEAVY FX RISK'
      : profile.status === 'MEASURED_PROFILE_MISSED' ? 'DEADLINE RISK'
      : largeBlockComparison ? 'LIVE UNVERIFIED · REF 48k/1024' : 'UNMEASURED';
    const liveDetail = missing ? `Missing confirmed readback: ${missing}.`
      : profile.status === 'HEAVY_FX_RISK' ? 'Heavy FX exceeded the callback deadline in the software benchmark.'
      : profile.status === 'MEASURED_PROFILE_MISSED' ? 'A comparable software profile missed its callback deadline.'
      : largeBlockComparison ? 'Live profile unverified. The bridge does not report callback confirmation for all rhythm settings.'
      : 'This configuration is outside the measured software profiles.';
    return {
      status: missing ? 'UNKNOWN' : statusLabel,
      rate: rate === null ? '—' : `${rate} Hz`,
      block: block === null ? '—' : `${block} fr`,
      deadline: profile.callbackBudgetMs === null ? '—' : `${profile.callbackBudgetMs.toFixed(3)} ms`,
      configuration: `${active ?? '?'} TRK · ${sharedFx?.length ?? '?'} SHARED · ${privateFx?.length ?? '?'} PRIVATE · ${mode ?? '?'}`,
      detail: liveDetail + '\n' + benchmarkReference,
    };
  } catch (error) {
    return unavailable(error instanceof Error ? error.message : 'Native readback is unavailable.');
  }
}
