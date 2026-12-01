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

const unavailable = (detail: string): NativeLoadScreen => ({
  status: 'UNAVAILABLE', rate: '—', block: '—', deadline: '—', configuration: '—', detail,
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
    const profile = nativeAudioLoadBoundary({ sampleRate: rate, bufferFrames: block, activeTrackCount: active,
      sharedFxTypes: sharedFx, privateFxTypes: privateFx, pitchMode: mode });
    const missing = [
      [rate === null || block === null, 'timing'], [active === null, 'track state'],
      [!sharedFx, 'shared FX'], [!privateFx, 'private FX'], [mode === null, 'pitch'],
    ].filter(([absent]) => absent).map(([, label]) => label).join(', ');
    const statusLabel = profile.status === 'HEAVY_FX_RISK' ? 'HEAVY FX RISK'
      : profile.status === 'MEASURED_PROFILE_MISSED' ? 'DEADLINE RISK' : 'UNMEASURED';
    return {
      status: missing ? 'UNKNOWN' : statusLabel,
      rate: rate === null ? '—' : `${rate} Hz`,
      block: block === null ? '—' : `${block} fr`,
      deadline: profile.callbackBudgetMs === null ? '—' : `${profile.callbackBudgetMs.toFixed(3)} ms`,
      configuration: `${active ?? '?'} TRK · ${sharedFx?.length ?? '?'} SHARED · ${privateFx?.length ?? '?'} PRIVATE · ${mode ?? '?'}`,
      detail: missing ? `Missing confirmed readback: ${missing}.`
        : profile.status === 'HEAVY_FX_RISK' ? 'Heavy FX exceeded the callback deadline in the software benchmark.'
        : profile.status === 'MEASURED_PROFILE_MISSED' ? 'A comparable software profile missed its callback deadline.'
        : 'This configuration is outside the measured software profiles.',
    };
  } catch (error) {
    return unavailable(error instanceof Error ? error.message : 'Native readback is unavailable.');
  }
}
