import { onScopeDispose, ref, shallowReactive, watch } from 'vue';
import type { AudioEngine } from '../audio/AudioEngine';
import { Transport } from '../core/Transport';
import { defaultRc505Settings, type Rc505Settings, type Rc505TrackSettings } from '../audio/rc505Settings';
import type { DeviceScreenField } from './useDeviceScreenEditor';

const notes = ['1/16', '1/8', '1/4', '1/2'];
const fades = [
  ...notes.map((label, i) => ({ label, value: i - 5 })),
  ...Array.from({ length: 64 }, (_, i) => ({ label: `${i + 1}MEAS`, value: i + 1 })),
];
const measureSteps = [0, -1, -5, -4, -3, -2]; // AUTO, FREE, then notes, followed by whole bars
const measureLabels = ['AUTO', 'FREE', ...notes];
const inputMix = { key: 'mix', label: 'INPUT MIX', mask: 63 };
const rhythm = { key: 'rhythm', label: 'RHYTHM', mask: 64 };
const previewSources = [
  { key: 'mic1', label: 'MIC 1', mask: 1 }, { key: 'mic2', label: 'MIC 2', mask: 2 },
  { key: 'inst1-l', label: 'INST1 L', mask: 4 }, { key: 'inst1-r', label: 'INST1 R', mask: 8 },
  { key: 'inst2', label: 'INST2', mask: 48 }, rhythm,
];

type Patch = { value: number; apply: (settings: Rc505Settings) => void };
type GlobalKey = Exclude<keyof Rc505Settings, 'tracks'>;
type Binding = {
  key: string;
  value: number;
  reason?: string;
  set: (s: Rc505Settings, n: number) => void;
};

export function useRc505SettingFields(engine: AudioEngine, preview: () => boolean, trackId: () => number,
                                      session: () => string, memoryBusy: () => boolean) {
  const demo = ref(defaultRc505Settings());
  const targets = shallowReactive(new Map<string, Patch>());
  let batch: Promise<void> | undefined;
  let generation = 0;
  const reset = () => { generation++; targets.clear(); batch = undefined; };
  watch([session, memoryBusy, preview], reset, { flush: 'sync' });
  watch(preview, () => { demo.value = defaultRc505Settings(); }, { flush: 'sync' });
  onScopeDispose(reset);

  // Both backends take complete snapshots. Merge edits from different knobs into
  // the latest acknowledgement, preserving other tracks even during a slow drag.
  async function drain(token: number, identity: string): Promise<void> {
    try {
      while (token === generation && targets.size) {
        if (identity !== session() || memoryBusy() || preview()) throw new Error('Audio session changed.');
        const current = engine.getRc505Settings();
        if (!current) throw new Error('RC-505 settings readback unavailable.');
        const next = { ...current, tracks: current.tracks.map(track => ({ ...track })) };
        const sent = [...targets];
        for (const [, patch] of sent) patch.apply(next);
        if (!await engine.setRc505Settings(next)) throw new Error('RC-505 settings rejected. Check the audio engine.');
        if (token !== generation) return;
        for (const [key, patch] of sent) if (targets.get(key) === patch) targets.delete(key);
      }
    } finally {
      if (token === generation) { targets.clear(); batch = undefined; }
    }
  }

  function bindings() {
    const offline = preview();
    const identity = session();
    const token = generation;
    const id = trackId();
    const confirmed = offline ? demo.value : engine.getRc505Settings?.();
    const current = confirmed ?? defaultRc505Settings();
    const track = current.tracks[id - 1]!;
    const unavailable = !confirmed ? 'Start the Browser WASM engine or connect a Native host with RC-505 settings.' : '';
    const trackBusy = (i: number) => {
      const audio = engine.tracks[i];
      return !offline && audio && (('historyBusy' in audio && audio.historyBusy)
        || ('pendingFrame' in audio && audio.pendingFrame > 0)
        || ('wasmOperation' in audio && audio.wasmOperation?.operationStatus === 'scheduled')
        || ('autoRecArmed' in audio && audio.autoRecArmed)
        || ['RECORDING', 'OVERDUBBING', 'REC_STANDBY', 'REC_FINISHING'].includes(audio.state));
    };
    const busy = 'Finish recording or cancel the pending transition before changing loop timing.';
    const tr = (name: keyof Rc505TrackSettings, reason = '', mask = 0): Binding => ({
      key: `${id}:${name}:${mask}`, value: track[name], reason,
      set: (s, n) => {
        const target = s.tracks[id - 1]!;
        target[name] = mask ? (n ? target[name] | mask : target[name] & ~mask) : n;
      },
    });
    const global = (name: GlobalKey, reason = '', mask = 0): Binding => ({
      key: `${name}:${mask}`, value: current[name], reason,
      set: (s, n) => { s[name] = mask ? (n ? s[name] | mask : s[name] & ~mask) : n; },
    });
    function field(binding: Binding, definition: DeviceScreenField, encode: (v: number) => number = v => v): DeviceScreenField {
      const reason = unavailable || binding.reason;
      const encoderValue = targets.get(binding.key)?.value;
      const label = definition.options?.find(o => o.value === (encoderValue ?? definition.value))?.label;
      return {
        ...definition, encoderValue, disabled: !!reason, reason, previewEditable: offline,
        shortValue: unavailable ? '--' : label === 'IMMEDIATE' ? 'IMME-\nDIATE' : undefined,
        setValue: value => {
          if (reason || token !== generation || identity !== session() || id !== trackId() || memoryBusy()) return false;
          if (!Number.isInteger(value) || value < (definition.min ?? 0) || value > (definition.max ?? 100)
            || (definition.options && !definition.options.some(o => o.value === value))) return false;
          const apply = (s: Rc505Settings) => binding.set(s, encode(value));
          if (offline) { apply(demo.value); return; }
          targets.set(binding.key, { value, apply });
          batch ??= Promise.resolve().then(() => drain(token, identity));
          return batch;
        },
      };
    }
    const choice = (key: string, label: string, b: Binding, labels: readonly string[]) =>
      field(b, { key, label, kind: 'enum', value: b.value, min: 0, max: labels.length - 1,
        options: labels.map((label, value) => ({ label, value })) });
    const toggle = (key: string, label: string, b: Binding, mask = 1) =>
      field(b, { key, label, kind: 'boolean', value: b.value & mask ? 100 : 0, min: 0, max: 100, step: 100,
        options: [{ label: 'OFF', value: 0 }, { label: 'ON', value: 100 }] }, n => n >= 50 ? 1 : 0);

    function trackPages() {
      const timing = trackBusy(id - 1) ? busy : '';
      const sync = timing || (!track.loopSync ? 'Turn on LOOP SYNC SW for this track.' : '');
      const capacity = !offline && engine.getRc505MaxRecordSeconds?.();
      const maxBars = capacity ? Math.max(0, Math.min(25362, Math.floor(capacity / Transport.getInstance().getMeasureDuration()))) : 25362;
      const measure = track.measure > 0 ? track.measure : measureSteps.indexOf(track.measure) - 5;
      const sources = offline ? previewSources : [inputMix, rhythm];
      return {
        transport: [
          choice('track-start-mode', 'START MODE', tr('startMode'), ['IMMEDIATE', 'FADE']),
          choice('track-stop-mode', 'STOP MODE', tr('stopMode'), ['IMMEDIATE', 'FADE', 'LOOP']),
        ],
        loop: [
          choice('track-play-mode', 'PLAY MODE', tr('playMode', timing), ['MULTI', 'SINGLE']),
          field(tr('measure', sync), { key: 'track-measure', label: 'MEASURE', kind: 'number', value: measure,
            min: -5, max: maxBars, step: 1, format: v => measureLabels[v + 5] ?? String(v) },
            n => measureSteps[n + 5] ?? n),
          toggle('track-loop-sync', 'LOOP SYNC SW', tr('loopSync', timing)),
          choice('track-loop-sync-mode', 'LOOP SYNC MODE', tr('loopMode', sync), ['IMMEDIATE', 'MEASURE', 'LOOP LENGTH']),
        ],
        tempo: [
          toggle('track-tempo-sync', 'TEMPO SYNC SW', tr('tempoSync')),
          choice('track-tempo-sync-mode', 'MODE', tr('tempoMode', track.tempoSync ? '' : 'Turn on TEMPO SYNC SW for this track.'), ['PITCH', 'XFADE']),
          choice('track-tempo-sync-speed', 'SPEED', tr('speed'), ['HALF', 'NORMAL', 'DOUBLE']),
        ],
        inputs: sources.map(({ key, label, mask }) => toggle('track-input-' + key, label, tr('inputMask', '', mask), mask)),
      };
    }
    function playPages(currentTrack: DeviceScreenField): DeviceScreenField[][] {
      const fade = (key: 'fadeIn' | 'fadeOut', name: string) => field(global(key), {
        key: 'play-fade-' + name, label: 'FADE TIME ' + name.toUpperCase(), kind: 'enum',
        value: current[key], options: fades, min: -5, max: 64,
      });
      return [
        [choice('play-track-change', 'S.TRK CHANGE', global('singleChange'), ['IMMEDIATE', 'LOOP END', 'MEASURE']),
          currentTrack, fade('fadeIn', 'in'), fade('fadeOut', 'out')],
        (['allStart', 'allStop'] as const).flatMap((name, group) => Array.from({ length: 5 }, (_, i) =>
          toggle(`play-all-${group ? 'stop' : 'start'}-${i + 1}`, `ALL ${group ? 'STOP' : 'START'} TRK ${i + 1}`,
            global(name, '', 1 << i), 1 << i))),
        [field(global('loopLength', engine.tracks.some((_, i) => trackBusy(i)) ? busy : ''), {
          key: 'play-loop-length', label: 'LOOP LENGTH', kind: 'number', value: current.loopLength,
          min: 0, max: 25362, step: 1, format: v => v === 0 ? 'AUTO' : String(v),
        }),
          choice('play-speed-change', 'SPEED CHANGE', global('speedChange'), ['IMMEDIATE', 'LOOP END']),
          choice('play-sync-adjust', 'SYNC ADJUST', global('syncAdjust', current.speedChange ? 'Set SPEED CHANGE to IMMEDIATE.' : ''), ['MEASURE', 'BEAT'])],
      ];
    }
    return { trackPages, playPages, available: !!confirmed };
  }
  return bindings;
}
