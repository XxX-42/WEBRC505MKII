import { shallowRef } from 'vue';
import type { RoutingGraph } from '../audio/DeskRouting';
import { isDeskMixerChannel, mixerChannels, parsePreferenceValues, preferenceGroups, outputIds,
  type OutputId, type OutputSetting, type PedalId, type PanelKey, type PanelFunction,
  type DeskMixerChannel, type MixerSetting, type PreferenceGroup, type PreferenceScope,
  type PreferenceValues } from '../ui/rc505/Rc505Preferences';
import { memoryPreferenceValues } from './rc505MemoryWiring';

type Mode = keyof typeof memoryPreferenceValues;
type Preferences = Partial<Record<PreferenceGroup, PreferenceScope>>;
const key = 'webrc505.system.preferences.v1';
function readSystem(): { groups: Preferences; levels: PreferenceValues } {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(key) ?? '{}');
    const groups: Preferences = {};
    for (const group of preferenceGroups) if (raw.groups?.[group] === 'MEMORY') groups[group] = 'MEMORY';
    return { groups, levels: parsePreferenceValues(raw.levels) };
  } catch { return { groups: {}, levels: {} }; }
}

const system = shallowRef(readSystem());
function saveSystem(next: typeof system.value): boolean {
  try { globalThis.localStorage?.setItem(key, JSON.stringify(next)); }
  catch { return false; }
  system.value = next;
  return true;
}

export function readPreference(group: PreferenceGroup): PreferenceScope {
  return system.value.groups[group] ?? 'SYSTEM';
}
export function setPreference(group: PreferenceGroup, scope: PreferenceScope): boolean {
  return saveSystem({ ...system.value, groups: { ...system.value.groups, [group]: scope } });
}
function values(mode: Mode, group: PreferenceGroup) {
  return readPreference(group) === 'SYSTEM' ? system.value.levels : memoryPreferenceValues[mode].value;
}
function changeValues(mode: Mode, group: PreferenceGroup, patch: PreferenceValues) {
  const levels = parsePreferenceValues({ ...values(mode, group), ...patch });
  if (readPreference(group) === 'SYSTEM') return saveSystem({ ...system.value, levels });
  memoryPreferenceValues[mode].value = levels;
  return true;
}
export function readPedal(mode: Mode, id: PedalId) {
  return values(mode, id).pedals?.[id] ?? 'OFF';
}
export function setPedal(mode: Mode, id: PedalId, target: string) {
  return changeValues(mode, id, { pedals: { ...values(mode, id).pedals, [id]: target } });
}
function panelGroup(key: PanelKey) {
  return key.startsWith('PLAY-') ? 'MODE PLAY' : 'MODE UNDO';
}
export function readPanel(mode: Mode, key: PanelKey) {
  return values(mode, panelGroup(key)).panel?.[key] ?? 'DEFAULT';
}
export function setPanel(mode: Mode, key: PanelKey, fn: PanelFunction) {
  const group = panelGroup(key);
  return changeValues(mode, group, { panel: { ...values(mode, group).panel, [key]: fn } });
}
export function readOutput(mode: Mode, id: OutputId) {
  const route = values(mode, id).outputs?.[id];
  return { tracks: route?.tracks ?? [1,2,3,4,5], thru: route?.thru ?? true,
    rhythm: values(mode, 'RHYTHM').outputs?.[id]?.rhythm ?? true };
}
export function setOutput(mode: Mode, id: OutputId, patch: Pick<OutputSetting, 'tracks'|'thru'> | Pick<OutputSetting, 'rhythm'>) {
  const group = 'rhythm' in patch ? 'RHYTHM' : id;
  const outputs = values(mode, group).outputs;
  return changeValues(mode, group, { outputs: { ...outputs, [id]: { ...outputs?.[id], ...patch } } });
}
/** A jack can narrow an existing route. It can never enable a route explicitly
 * disabled in the software patch or change the actual device/channel. */
export function applyDeskPreferences(mode: Mode, graph: RoutingGraph): RoutingGraph {
  return { audioRoutes: graph.audioRoutes.map(route => {
    if (route.direction !== 'output' || !route.rearPortId) return route;
    const id = outputIds.find(output => output === channelFor(route.rearPortId!));
    if (!id) return route;
    const { tracks, thru, rhythm } = readOutput(mode, id);
    return { ...route, ...(!thru && { thru: false }), ...(!rhythm && { rhythm: false }),
      ...(tracks.length < 5 && { tracks: tracks.filter(n => !route.tracks || route.tracks.includes(n)) }) };
  }) };
}
export function readDeskMixer(mode: Mode, channel: DeskMixerChannel): MixerSetting {
  const source = values(mode, mixerChannels[channel]);
  return source[channel] ?? { level: 100, muted: false };
}
export function updateDeskMixer(mode: Mode, channel: DeskMixerChannel, change: Partial<MixerSetting>) {
  const next = { ...readDeskMixer(mode, channel), ...change };
  if (!Number.isFinite(next.level)) return false;
  next.level = Math.min(200, Math.max(0, Math.round(next.level)));
  return changeValues(mode, mixerChannels[channel], { [channel]: next });
}

function channelFor(portId: string) {
  return portId.replace(/-[lr]$/, '').replace(/-/g, '').toUpperCase();
}
export function deskMixerGain(mode: Mode, portId: string): number {
  const channel = channelFor(portId);
  if (!isDeskMixerChannel(channel)) return 1;
  const value = readDeskMixer(mode, channel);
  return value.muted ? 0 : value.level / 100;
}
// Meter changes are ephemeral, never part of the slot's dirty signature.
export const deskPortPeaks = shallowRef<Record<string, number>>({});
export function deskMixerPeak(channel: DeskMixerChannel): number | undefined {
  const peaks = Object.entries(deskPortPeaks.value)
    .filter(([id, peak]) => channelFor(id) === channel && Number.isFinite(peak)).map(([, peak]) => peak);
  return peaks.length ? Math.max(0, Math.min(1, Math.max(...peaks))) : undefined;
}
