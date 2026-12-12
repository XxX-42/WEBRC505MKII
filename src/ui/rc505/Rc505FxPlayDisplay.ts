import { resolveOfficialEffect } from '../../audio/fx/official/parameters';
import type { NativeFxReadback } from './Rc505FxReadback';

export interface FxPlaySlot {
  slot: string;
  type: string;
  displayType: string;
  labelSource: 'official-example' | 'engineering';
  confirmed: boolean;
  active: 'ON' | 'OFF' | 'UNKNOWN';
  state: string;
  reason: string;
}

// Owner's Manual p8 supplies these example spellings. Other display labels are
// engineering choices, not a claimed reconstruction of the hardware's font/table.
const officialExamples: Record<string, string> = {
  LPF: 'LPF', G2B: 'G2B', 'PATTERN SLICER': 'PTN\nSL', DELAY: 'DLY',
  'BEAT SCATTER': 'BT\nSCT', FLANGER: 'FLN\nGER', TRANSPOSE: 'TR\nNS', 'GRANULAR DELAY': 'GRN\nDLY',
};
// Each Play column has 30 pixels for up to two lines of three wide glyphs.
// Keep the family and variant distinguishable even when a name does not fit.
const engineeringLabels: Record<string, string> = {
  BPF: 'BPF', HPF: 'HPF', PHASER: 'PHA\nSER', SYNTH: 'SYN\nTH', 'LO-FI': 'LO\nFI',
  RADIO: 'RAD\nIO', 'RING.MOD': 'RNG\nMOD', SUSTAINER: 'SUS', 'AUTO RIFF': 'AUT\nRIF',
  'SLOW GEAR': 'SLW\nGR', 'PITCH BEND': 'PIT\nBND', ROBOT: 'ROB\nOT', ELECTRIC: 'ELC',
  'HRM MANUAL': 'HRM\nMAN', 'HRM AUTO (M)': 'HRM\nAUT', VOCODER: 'VOC',
  'OSC VOC (M)': 'OSC\nVOC', 'OSC BOT': 'OSC\nBOT', PREAMP: 'PRE\nAMP', DIST: 'DST',
  DYNAMICS: 'DYN', EQ: 'EQ', ISOLATOR: 'ISO', OCTAVE: 'OCT', 'AUTO PAN': 'AUT\nPAN',
  'MANUAL PAN': 'MAN\nPAN', 'STEREO ENHANCE': 'ST\nENH', TREMOLO: 'TRM', VIBRATO: 'VIB',
  'STEP SLICER': 'STP\nSL', 'PANNING DELAY': 'PAN\nDLY', 'REVERSE DELAY': 'REV\nDLY',
  'MOD DELAY': 'MOD\nDLY', 'TAPE ECHO1': 'TAP\nEC1', 'TAPE ECHO2': 'TAP\nEC2',
  WARP: 'WRP', TWIST: 'TWT', ROLL1: 'ROL\nL1', ROLL2: 'ROL\nL2', FREEZE: 'FRZ',
  CHORUS: 'CHO\nRUS', REVERB: 'REV', 'GATE REVERB': 'GAT\nREV', 'REVERSE REVERB': 'REV\nRVB',
  'BEAT REPEAT': 'BT\nRPT', 'BEAT SHIFT': 'BT\nSHF', 'VINYL FLICK': 'VNL\nFLK',
  // Older projects may not have a numbered variant.
  'TAPE ECHO': 'TAP\nECH', ROLL: 'ROL\nL', FILTER: 'FLT', SLICER: 'SLC', EMPTY: 'EMPTY',
};

export function fxPlayTypeName(raw: string, variant?: unknown): string {
  const name = raw.trim().toUpperCase().replace(/_/g, ' ').replace(/\s+/g, ' ');
  const effect = resolveOfficialEffect(name, variant === 1 || variant === 2 ? { official_variant: variant } : {});
  // Older snapshots may have hyphenated names such as BEAT-SCATTER.
  return effect?.name ?? resolveOfficialEffect(name.replace(/-/g, ' '))?.name ?? name;
}

function createSlot(slot: string, raw: string, active: FxPlaySlot['active'], state: string, reason = '', variant?: unknown): FxPlaySlot {
  const type = fxPlayTypeName(raw, variant);
  const example = officialExamples[type];
  const label = example ?? engineeringLabels[type] ?? type.slice(0, 6).match(/.{1,3}/g)?.join('\n');
  return {
    slot, type, displayType: active === 'UNKNOWN' ? '--' : label || '--',
    labelSource: example ? 'official-example' : 'engineering',
    confirmed: active !== 'UNKNOWN', active, state, reason,
  };
}

export function unavailableFxPlaySlot(slot: string, state: string, reason: string): FxPlaySlot {
  return createSlot(slot, '--', 'UNKNOWN', state, reason);
}

export function previewFxPlaySlot(slot: string, type: string, active: boolean, variant?: number): FxPlaySlot {
  const empty = !type || type === 'NONE';
  return { ...createSlot(slot, empty ? 'EMPTY' : type, !empty && active ? 'ON' : 'OFF', 'PREVIEW', '', variant),
    confirmed: false };
}

export function nativeFxPlaySlot(slot: string, readback: NativeFxReadback, variant?: number): FxPlaySlot {
  return readback.disabled || readback.activeLabel === '—'
    ? unavailableFxPlaySlot(slot, readback.state, readback.reason)
    : createSlot(slot, readback.type, readback.activeLabel, readback.state, '', variant);
}

export function browserFxPlaySlot(slot: string, runtime: {
  type: string | null; active: boolean; state: string; error: string | null;
  parameters?: Readonly<Record<string, unknown>>;
} | null | undefined): FxPlaySlot {
  if (!runtime) return unavailableFxPlaySlot(slot, 'UNAVAILABLE', 'Browser FX runtime status is unavailable.');
  if (runtime.error || !['ready', 'empty'].includes(runtime.state)) {
    return unavailableFxPlaySlot(slot, runtime.error ? 'ERROR' : runtime.state.toUpperCase(),
      runtime.error || `Browser FX is ${runtime.state}; its applied state is not confirmed.`);
  }
  if (runtime.state === 'ready' && !runtime.type) {
    return unavailableFxPlaySlot(slot, 'UNKNOWN', 'The running Browser FX type is unavailable.');
  }
  return createSlot(slot, runtime.state === 'empty' ? 'EMPTY' : runtime.type!,
    runtime.state === 'empty' || !runtime.active ? 'OFF' : 'ON', runtime.state.toUpperCase(), '', runtime.parameters?.official_variant);
}
