import type { BrowserFxParameters } from '../fx/dsp/BrowserFxDspCore';
import { SIGNALSMITH_LIVE_FX_MAX_WASM_BYTES, SIGNALSMITH_WASM_PAGE_BYTES, signalsmithLiveWasmLedger } from '../pitch/signalsmithWasmBudget';

const effectIds: Readonly<Record<string, string>> = {
  lpf: 'filter.lpf',
  bpf: 'filter.bpf',
  hpf: 'filter.hpf',
  radio: 'radio',
  dynamics: 'dynamics',
  sustainer: 'sustainer',
  'slow-gear': 'slow_gear',
  distortion: 'dist',
  preamp: 'preamp',
  'lo-fi': 'lo_fi',
  delay: 'fractional_delay',
  'panning-delay': 'panning_delay',
  'mod-delay': 'mod_delay',
  'tape-echo': 'tape_echo',
  'reverse-delay': 'reverse_delay',
  'reverse-reverb': 'reverse_reverb',
  'gate-reverb': 'gate_reverb',
  eq: 'eq',
  reverb: 'reverb',
  flanger: 'flanger',
  phaser: 'phaser',
  chorus: 'chorus',
  tremolo: 'tremolo',
  'auto-pan': 'auto_pan',
  'manual-pan': 'manual_pan',
  'stereo-enhance': 'stereo_enhance',
  'ring-mod': 'ring_mod',
  vibrato: 'vibrato',
  'beat-repeat': 'beat_repeat',
  'beat-scatter': 'beat_scatter',
  roll: 'roll',
  freeze: 'freeze',
  'pattern-slicer': 'pattern_slicer',
  'step-slicer': 'step_slicer',
  isolator: 'isolator',
  twist: 'twist',
  'granular-delay': 'granular_delay',
  warp: 'warp',
  synth: 'synth',
  g2b: 'g2b',
  electric: 'electric',
  'osc-bot': 'osc_bot',
  vocoder: 'vocoder',
  'osc-voc': 'osc_voc_m',
};

const filterKeys: Readonly<Record<string, string>> = { cutoffHz: 'cutoff_hz', q: 'q' };
const stepSlicerLevels = Object.fromEntries(Array.from({ length: 16 }, (_, index) => {
  const step = String(index + 1).padStart(2, '0');
  return [`stepSlicerStep${step}`, `step_${step}`];
}));
const effectKeys: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  radio: { radioBand: 'band', radioDrive: 'drive', radioNoise: 'noise', mix: 'mix' },
  dynamics: { thresholdDb: 'threshold_db', ratio: 'ratio', kneeDb: 'knee_db', attackMs: 'attack_ms', releaseMs: 'release_ms', outputDb: 'output_gain_db', mix: 'output_mix' },
  sustainer: { thresholdDb: 'threshold_db', ratio: 'ratio', releaseMs: 'release_ms', outputDb: 'output_db', mix: 'output_mix' },
  slow_gear: { slowGearAttackMs: 'attack_ms', slowGearSensitivityPercent: 'sensitivity_percent', mix: 'mix_percent' },
  dist: { driveDb: 'drive_db', outputDb: 'output_gain_db', mix: 'mix_percent' },
  preamp: {
    preampModel: 'model', preampGainPercent: 'gain', preampBassDb: 'bass', preampMiddleDb: 'middle',
    preampTrebleDb: 'treble', preampLevelDb: 'level',
  },
  lo_fi: { loFiBitDepth: 'bit_depth', loFiSampleRateHz: 'sample_rate_hz', loFiFilterHz: 'filter_hz', mix: 'mix_percent' },
  fractional_delay: { delayTimeMs: 'delay_ms', delayFeedback: 'feedback', delayToneHz: 'feedback_tone_hz', outputDb: 'output_gain_db', mix: 'wet_mix' },
  panning_delay: { panningDelayTimeMs: 'time_ms', panningDelayFeedback: 'feedback_percent', panningDelayPan: 'pan_percent', mix: 'mix_percent' },
  mod_delay: {
    modDelayTimeMs: 'delay_ms', modDelayRateHz: 'rate_hz', modDelayDepthMs: 'depth_ms',
    modDelayFeedbackPercent: 'feedback', mix: 'wet_mix',
  },
  tape_echo: {
    tapeEchoTimeMs: 'time_ms', tapeEchoFeedback: 'feedback_percent', tapeEchoWow: 'wow_flutter_percent',
    tapeEchoSaturation: 'saturation_percent', tapeEchoToneHz: 'tone_hz', mix: 'mix_percent',
  },
  reverse_delay: {
    reverseDelaySegmentBeats: 'segment_beats', reverseDelayFeedback: 'feedback_percent',
    reverseDelayCrossfadeMs: 'crossfade_ms', mix: 'mix_percent',
  },
  reverse_reverb: {
    reverseReverbSegmentBeats: 'segment_beats', reverseReverbFeedbackPercent: 'feedback_percent',
    reverseReverbCrossfadeMs: 'crossfade_ms', reverseReverbDampingCutoffHz: 'damping_cutoff_hz', mix: 'mix_percent',
  },
  gate_reverb: {
    decaySeconds: 'decay_seconds', dampingHz: 'damping_cutoff_hz', gateThresholdDb: 'threshold_db',
    gateHoldMs: 'hold_ms', gateReleaseMs: 'release_ms', mix: 'wet_mix',
  },
  eq: {
    eqLowFrequencyHz: 'low_frequency_hz', eqLowGainDb: 'low_gain_db',
    eqMid1FrequencyHz: 'mid1_frequency_hz', eqMid1Q: 'mid1_q', eqMid1GainDb: 'mid1_gain_db',
    eqMid2FrequencyHz: 'mid2_frequency_hz', eqMid2Q: 'mid2_q', eqMid2GainDb: 'mid2_gain_db',
    eqHighFrequencyHz: 'high_frequency_hz', eqHighGainDb: 'high_gain_db', mix: 'output_mix',
  },
  reverb: { decaySeconds: 'decay_seconds', dampingHz: 'damping_cutoff_hz', mix: 'wet_mix' },
  flanger: { flangerDelayMs: 'delay_ms', flangerRateHz: 'rate_hz', flangerDepth: 'depth', flangerFeedback: 'feedback', mix: 'wet_mix' },
  phaser: { phaserRateHz: 'rate_hz', phaserDepth: 'depth', phaserFeedback: 'feedback', phaserStages: 'stages', mix: 'wet_mix' },
  chorus: {
    chorusDelayMs: 'delay_ms', chorusRateHz: 'rate_hz', chorusDepthMs: 'depth_ms', chorusVoices: 'voices',
    chorusFeedback: 'feedback', chorusToneHz: 'feedback_tone_hz', mix: 'wet_mix',
  },
  tremolo: { tremoloRateHz: 'rate_hz', tremoloDepth: 'depth', mix: 'wet_mix' },
  auto_pan: { autoPanRateHz: 'rate_hz', autoPanDepth: 'depth', mix: 'wet_mix' },
  manual_pan: { manualPanPosition: 'position', mix: 'output_mix' },
  stereo_enhance: {
    stereoWidth: 'width', stereoLowMonoCutoffHz: 'low_mono_cutoff_hz', stereoDecorrelation: 'decorrelation', mix: 'wet_mix',
  },
  ring_mod: { ringModHz: 'carrier_hz', ringModDepth: 'depth', ringModWaveform: 'waveform', mix: 'wet_mix' },
  vibrato: { vibratoRateHz: 'rate_hz', vibratoDepthPercent: 'depth', vibratoDelayMs: 'delay_ms', mix: 'mix_percent' },
  beat_repeat: { division: 'division', decay: 'decay', direction: 'direction', mix: 'mix_percent' },
  beat_scatter: {
    beatScatterSliceBeats: 'slice_beats', beatScatterScatterPercent: 'scatter_percent',
    beatScatterPitchSemitones: 'pitch_semitones', beatScatterRepeats: 'repeats', mix: 'mix_percent',
  },
  roll: {
    rollSliceBeats: 'slice_beats', rollDecayPercent: 'decay_percent', rollPitchSemitones: 'pitch_semitones',
    rollDirection: 'direction', mix: 'mix_percent',
  },
  freeze: {
    freezeCaptureLengthMs: 'capture_ms', freezePitchSemitones: 'pitch_semitones',
    freezeEnabled: 'freeze', freezeMode: 'mode', mix: 'mix_percent',
  },
  pattern_slicer: {
    patternSlicerPattern: 'pattern', patternSlicerRateBeats: 'rate',
    patternSlicerDepthPercent: 'depth', patternSlicerEdgeMs: 'edge_ms',
  },
  step_slicer: {
    stepSlicerStepCount: 'step_count', stepSlicerRateBeats: 'rate_beats',
    stepSlicerDepthPercent: 'depth_percent', stepSlicerPanDepthPercent: 'pan_depth_percent',
    stepSlicerFilterHz: 'filter_hz', ...stepSlicerLevels,
  },
  isolator: {
    bpm: 'gate_bpm', isolatorLowGainDb: 'low_gain_db', isolatorMidGainDb: 'mid_gain_db',
    isolatorHighGainDb: 'high_gain_db', isolatorGateRateBeats: 'gate_division_beats',
    isolatorGateDepthPercent: 'gate_depth_percent',
  },
  twist: { twistAmount: 'amount_percent', twistTrajectory: 'trajectory', mix: 'mix_percent' },
  granular_delay: {
    granularGrainSizeMs: 'grain_size_ms', granularDensityHz: 'density_hz', granularPitchSemitones: 'pitch_semitones',
    granularPositionJitterPercent: 'position_jitter_percent', granularFeedbackPercent: 'feedback_percent', mix: 'mix_percent',
  },
  warp: {
    warpCaptureBeats: 'capture_beats', warpSmearPercent: 'smear_percent', warpPitchSemitones: 'pitch_semitones',
    warpFeedbackPercent: 'feedback_percent', warpFreezeEnabled: 'freeze', mix: 'mix_percent',
  },
  synth: {
    synthSensitivity: 'sensitivity', synthWaveform: 'waveform', synthOctave: 'octave',
    synthToneHz: 'tone', synthMixPercent: 'mix',
  },
  g2b: { g2bTrackingPercent: 'tracking_percent', g2bBlendPercent: 'blend_percent', g2bBodyHz: 'body_hz' },
  electric: { electricCharacter: 'character', electricPitchSnapPercent: 'pitch-snap', electricToneHz: 'tone', mix: 'mix' },
  osc_bot: { oscBotWaveform: 'waveform', oscBotPattern: 'pattern', oscBotToneHz: 'tone', bpm: 'tempo', mix: 'mix' },
  vocoder: { vocoderBands: 'bands', vocoderCarrier: 'carrier', mix: 'mix_percent' },
  osc_voc_m: { oscVocWaveform: 'waveform', oscVocMidiChannel: 'midi-channel', oscVocOctave: 'octave', oscVocBands: 'bands', mix: 'mix' },
};
const browserFxDefaults: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  dist: { drive_db: 18 },
  fractional_delay: { delay_ms: 500, feedback: 0.3, feedback_tone_hz: 8000, wet_mix: 0.25 },
  gate_reverb: {
    decay_seconds: 2, damping_cutoff_hz: 9000, wet_mix: 0.3, hysteresis_db: 3.0103,
    hold_ms: 250, release_ms: 150,
  },
  flanger: { wet_mix: 1 },
  phaser: { feedback: 0.2 },
  chorus: { delay_ms: 15, voices: 2, feedback_tone_hz: 8000, wet_mix: 0.4 },
  isolator: { high_crossover_hz: 2500, gate_attack_ms: 2, gate_release_ms: 2, gate_depth_percent: 0 },
};
const legacyDistortionModes = { overdrive: 0, 'hard-clip': 1, fuzz: 2 };
const modulationWaveforms = { sine: 0, triangle: 1, square: 2 };
const beatDivisions = [0.25, 0.5, 1, 2, 4];
const beatDivisionControls = new Set(['segment_beats', 'slice_beats', 'division', 'rate', 'rate_beats', 'gate_division_beats', 'capture_beats']);
const percentageControls = new Set(['reverseDelayFeedback', 'manualPanPosition', 'stereoWidth', 'stereoDecorrelation']);

export function usesBrowserWasmEngine(path: 'dsp' | 'transport'): boolean {
  if (typeof location === 'undefined') return false;
  const params = new URLSearchParams(location.search);
  const setting = params.get(path);
  // The desk can supply five independent capture pairs. The WASM transport
  // currently has a single pair. Keep the FX DSP and explicit engine choices.
  if (path === 'transport' && setting === null && params.get('wiring') === '1' && params.get('ui') !== 'replica') return false;
  return setting === null ? import.meta.env.VITE_BROWSER_WASM_DEFAULT === '1' : setting === 'wasm';
}

export function cppFxWorkletEffectId(algorithm: string): string | undefined {
  if (!usesBrowserWasmEngine('dsp')) return undefined;
  return effectIds[algorithm];
}

let compiledModule: Promise<WebAssembly.Module> | undefined;
const registeredContexts = new WeakMap<AudioContext, Promise<void>>();

export function loadCppDspModule(): Promise<WebAssembly.Module> {
  const base = import.meta.env.BASE_URL;
  compiledModule ??= (async () => {
    const response = await fetch(`${base}worklets/rc505-browser-dsp.wasm`);
    if (!response.ok) throw new Error(`C++ FX WASM download failed: HTTP ${response.status}`);
    return WebAssembly.compile(await response.arrayBuffer());
  })().catch(error => {
    compiledModule = undefined;
    throw error;
  });
  return compiledModule;
}

export async function loadCppFxWorklet(context: AudioContext): Promise<WebAssembly.Module> {
  let worklet = registeredContexts.get(context);
  if (!worklet) {
    worklet = context.audioWorklet.addModule(`${import.meta.env.BASE_URL}worklets/rc505-cpp-wasm-fx.js`).catch(error => {
      registeredContexts.delete(context);
      throw error;
    });
    registeredContexts.set(context, worklet);
  }
  const [module] = await Promise.all([loadCppDspModule(), worklet]);
  return module;
}

export interface CppPitchFxWorklet {
  node: AudioWorkletNode;
  ready: Promise<number>;
  dispose(): void;
}

export function createCppPitchFxWorklet(
  context: AudioContext,
  module: WebAssembly.Module,
  effectId: 'auto_riff' | 'hrm_auto_m' | 'robot',
  voices: 1 | 2,
  parameters: Readonly<Record<string, number | undefined>>,
  bypassed: boolean,
  onError: (message: string) => void,
  onMessage?: (message: unknown) => void,
): CppPitchFxWorklet {
  // Integrated AUTO RIFF adds its source history and analyzer to the pitch
  // window. At high sample rates it can grow beyond the single standalone
  // shifter ceiling. HRM AUTO shares one heap across two pitch voices.
  const highRateSingleVoicePages = effectId === 'robot' ? 32 : 24;
  const capacity = voices === 1 && context.sampleRate > 96_000
    ? highRateSingleVoicePages * SIGNALSMITH_WASM_PAGE_BYTES : voices * SIGNALSMITH_LIVE_FX_MAX_WASM_BYTES;
  const lease = signalsmithLiveWasmLedger(context).reserve('LIVE_FX', capacity);
  let node: AudioWorkletNode;
  try {
    node = new AudioWorkletNode(context, 'rc505-cpp-wasm-fx', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit',
      processorOptions: { module, effectId, parameters, bypassed },
    });
  } catch (error) {
    lease.release();
    throw error;
  }

  let rejectReady!: (error: Error) => void;
  let initialized = false;
  let disposed = false;
  let startupDeadline: ReturnType<typeof setTimeout>;
  let disposalDeadline: ReturnType<typeof setTimeout> | undefined;
  const ready = new Promise<number>((resolve, reject) => {
    rejectReady = reject;
    startupDeadline = setTimeout(() => reject(new Error('C++ pitch FX did not report readiness.')), 10_000);
    const fail = (message: string) => {
      clearTimeout(startupDeadline);
      if (initialized) onError(message);
      else reject(new Error(message));
    };
    node.onprocessorerror = () => { if (!disposed) fail('C++ pitch FX AudioWorklet failed.'); };
    node.port.onmessage = ({ data }) => {
      if (data?.type === 'disposed') {
        clearTimeout(disposalDeadline);
        clearTimeout(startupDeadline);
        lease.release();
        node.port.onmessage = null;
        return;
      }
      if (disposed) return;
      if (data?.type === 'ready') {
        clearTimeout(startupDeadline);
        try {
          if (!Number.isInteger(data.latencySamples) || data.latencySamples <= 0) {
            throw new Error('C++ pitch FX returned an invalid latency.');
          }
          lease.confirm(data.heapBytes);
          initialized = true;
          resolve(data.latencySamples);
        } catch (error) {
          reject(error);
        }
      } else if (data?.type === 'error') {
        fail(String(data.message));
      } else onMessage?.(data);
    };
  });
  return {
    node, ready,
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(startupDeadline);
      rejectReady(new Error('C++ pitch FX was disposed.'));
      if (context.state === 'closed') {
        lease.release();
        return;
      }
      disposalDeadline = setTimeout(() => lease.markReleaseUnconfirmed('C++ pitch FX disposal was not acknowledged.'), 10_000);
      try {
        node.port.postMessage({ type: 'dispose' });
      } catch (error) {
        clearTimeout(disposalDeadline);
        lease.markReleaseUnconfirmed(String(error));
      }
    },
  };
}

export function cppFxParameters(effectId: string, parameters: BrowserFxParameters): Record<string, number> {
  const aliases = effectKeys[effectId] ?? filterKeys;
  const mapped: Record<string, number> = { ...browserFxDefaults[effectId] };
  for (const [key, value] of Object.entries(parameters)) {
    if (typeof value === 'number' && aliases[key]) {
      const nativeKey = aliases[key];
      if (beatDivisionControls.has(nativeKey)) {
        // Old Browser projects could store a value between two divisions.
        mapped[nativeKey] = beatDivisions.reduce((nearest, beats) =>
          Math.abs(beats - value) < Math.abs(nearest - value) ? beats : nearest);
      } else if (effectId === 'phaser' && key === 'phaserStages' && Number.isFinite(value)) {
        // Preserve the legacy JS reader's <6 threshold for intermediate stored
        // values. An explicit 12-stage C++ preset is already valid.
        mapped[nativeKey] = value === 12 ? 12 : value < 6 ? 4 : 8;
      } else if (nativeKey === 'step_count') {
        const rounded = Math.round(value);
        mapped[nativeKey] = rounded <= 2 ? 4 << Math.max(0, rounded) : rounded < 6 ? 4 : rounded < 12 ? 8 : 16;
      } else if (nativeKey === 'freeze') {
        mapped[nativeKey] = value >= 0.5 ? 1 : 0;
      } else if (percentageControls.has(key) ||
          (key === 'mix' && (nativeKey === 'mix_percent' || ['radio', 'stereo_enhance', 'electric', 'osc_bot', 'osc_voc_m'].includes(effectId)))) {
        mapped[nativeKey] = value * 100;
      } else if (key === 'preampModel') {
        mapped[nativeKey] = Math.min(4, Math.max(0, Math.round(value)));
      } else {
        mapped[nativeKey] = key === 'modDelayFeedbackPercent' ? value / 100 : value;
      }
    }
  }
  if (effectId === 'dynamics' && parameters.dynamicsDetector !== undefined) mapped.detector = parameters.dynamicsDetector === 'rms' ? 1 : 0;
  if (effectId === 'dist' && parameters.distortionMode !== undefined) mapped.legacy_mode = legacyDistortionModes[parameters.distortionMode];
  if (effectId === 'tremolo' && parameters.tremoloWaveform !== undefined) mapped.waveform = modulationWaveforms[parameters.tremoloWaveform];
  if (effectId === 'auto_pan' && parameters.autoPanWaveform !== undefined) mapped.waveform = modulationWaveforms[parameters.autoPanWaveform];
  if (effectId === 'reverse_reverb') {
    const decay = parameters.reverseReverbDecaySeconds ?? parameters.decaySeconds;
    if (typeof decay === 'number' && Number.isFinite(decay)) mapped.decay_seconds = Math.min(10, Math.max(0.1, decay));
  }
  // The official programs use their own level/position controls. A retained
  // legacy wet/dry setting must not mask those edits.
  if (Object.keys(parameters).some(key => key.startsWith('official_'))) {
    if (effectId === 'sustainer' || effectId === 'manual_pan') mapped.output_mix = 1;
    if (effectId === 'stereo_enhance') mapped.wet_mix = 100;
    if (effectId === 'twist' || effectId === 'warp') delete mapped.mix_percent;
    if (effectId === 'synth' || effectId === 'osc_bot') {
      delete mapped.tone;
      delete mapped.mix;
    }
    if (effectId === 'g2b') delete mapped.blend_percent;
    if (effectId === 'osc_voc_m') {
      delete mapped.waveform;
      delete mapped.octave;
      delete mapped.mix;
    }
    if (effectId === 'electric') {
      // Native legacy setters leave the official pitch mode. Keep the saved
      // legacy settings in the patch and only send the controls of its active mode.
      delete mapped.character;
      delete mapped['pitch-snap'];
      delete mapped.tone;
      delete mapped.mix;
    }
    if (effectId === 'vocoder') {
      // Official CARRIER selects the playback track. The legacy carrier and
      // mix are used only by the self-contained Browser preset.
      delete mapped.carrier;
      delete mapped.mix_percent;
    }
  }
  // Tape Echo and Roll variants select which official controls are valid.
  // Apply the variant first, including when restoring older projects.
  if (parameters.official_variant !== undefined) mapped.official_variant = parameters.official_variant;
  for (const [key, value] of Object.entries(parameters)) {
    if (key === 'official_step_index') continue; // LCD cursor, never a DSP parameter.
    if (typeof value === 'number' && (key.startsWith('official_') || key === 'bpm' || key === 'quarterNotesPerMeasure')) mapped[key] = value;
  }
  return mapped;
}

export function cppFxTempoParameters(effectId: string, bpm: number): Record<string, number> {
  const legacyTempo = effectKeys[effectId]?.bpm;
  return legacyTempo ? { [legacyTempo]: bpm, bpm } : { bpm };
}
