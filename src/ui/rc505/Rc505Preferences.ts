import { midiTargets, targetMode } from '../../audio/deskMidi';

// RC-505mkII Parameter Guide pp. 9, 11, 23. The selectors are SYSTEM
// settings. Changing one never overwrites the inactive value bank.
export const preferenceGroups = [
  'MIC', 'INST1', 'INST2', 'MAIN', 'SUB1', 'SUB2', 'PHONES', 'RHYTHM', 'MFX',
  'MODE PLAY', 'MODE UNDO', 'CTL1', 'CTL2', 'CTL3', 'CTL4', 'EXP1', 'EXP2',
] as const;
export type PreferenceGroup = typeof preferenceGroups[number];
export type PreferenceScope = 'SYSTEM' | 'MEMORY';

export const mixerChannels = {
  MIC1: 'MIC', MIC2: 'MIC', INST1: 'INST1', INST2: 'INST2',
  MAIN: 'MAIN', SUB1: 'SUB1', SUB2: 'SUB2', PHONES: 'PHONES',
} as const satisfies Record<string, PreferenceGroup>;
export type DeskMixerChannel = keyof typeof mixerChannels;
export type MixerSetting = { level: number; muted: boolean };
export const pedalIds = ['CTL1', 'CTL2', 'CTL3', 'CTL4', 'EXP1', 'EXP2'] as const;
export type PedalId = typeof pedalIds[number];
export function pedalTargets(id: PedalId) {
  return ['OFF', ...midiTargets.filter(target => (targetMode(target) === 'continuous') === id.startsWith('EXP'))];
}
export const outputIds = ['MAIN', 'SUB1', 'SUB2', 'PHONES'] as const;
export type OutputId = typeof outputIds[number];
export type OutputSetting = { tracks?: number[]; thru?: boolean; rhythm?: boolean };
export const panelFunctions = ['DEFAULT', 'OFF', 'TRK EDIT', 'TRK FX', 'UNDO/REDO', 'MARK SET', 'MARK CLEAR'] as const;
export type PanelFunction = typeof panelFunctions[number];
export type PanelKey = `${'PLAY'|'UNDO'}-${'FX'|'TRACK'}-${number}`;
export type PreferenceValues = Partial<Record<DeskMixerChannel, MixerSetting>> & {
  pedals?: Partial<Record<PedalId, string>>;
  panel?: Partial<Record<PanelKey, PanelFunction>>;
  outputs?: Partial<Record<OutputId, OutputSetting>>;
};
export function isDeskMixerChannel(channel: string): channel is DeskMixerChannel {
  return Object.prototype.hasOwnProperty.call(mixerChannels, channel);
}
export function parsePreferenceValues(raw: unknown): PreferenceValues {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid Memory mixer values.');
  const result: PreferenceValues = {};
  for (const [channel, row] of Object.entries(raw)) {
    if (['pedals', 'panel', 'outputs'].includes(channel)) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Invalid Memory settings.');
      for (const [id, value] of Object.entries(row)) {
        if (channel === 'pedals') {
          const pedal = pedalIds.find(p => p === id);
          if (!pedal || typeof value !== 'string' || !pedalTargets(pedal).includes(value)) throw new Error('Invalid pedal mapping.');
          (result.pedals ??= {})[pedal] = value;
        } else if (channel === 'panel') {
          const fn = panelFunctions.find(f => f === value);
          if (!fn || !/^(PLAY|UNDO)-(TRACK|FX)-[1-5]$/.test(id)) throw new Error('Invalid panel mapping.');
          (result.panel ??= {})[id as PanelKey] = fn;
        } else {
          const output = outputIds.find(p => p === id);
          if (!output || !value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid output setting.');
          const { tracks, thru, rhythm } = value as OutputSetting;
          if ((tracks !== undefined && (!Array.isArray(tracks) || new Set(tracks).size !== tracks.length ||
              tracks.some(n => !Number.isInteger(n) || n < 1 || n > 5))) ||
              [thru, rhythm].some(flag => flag !== undefined && typeof flag !== 'boolean')) throw new Error('Invalid output route.');
          (result.outputs ??= {})[output] = { ...(tracks && { tracks: [...tracks] }),
            ...(thru !== undefined && { thru }), ...(rhythm !== undefined && { rhythm }) };
        }
      }
      continue;
    }
    if (!isDeskMixerChannel(channel) || !row || typeof row.muted !== 'boolean' ||
        !Number.isInteger(row.level) || row.level < 0 || row.level > 200) throw new Error('Invalid Memory mixer channel.');
    result[channel] = { level: row.level, muted: row.muted };
  }
  return result;
}
