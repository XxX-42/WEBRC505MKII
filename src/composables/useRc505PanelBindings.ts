import { shallowRef } from 'vue';
import type { FxPresetRuntime } from '../ui/rc505/Rc505FxBankStore';

// Parameter Guide pp.14–16, 23–28. Only expose actions with a real dispatch path.
export type BindingRuntime = FxPresetRuntime | 'preview';
export type PanelLayer = 'play' | 'undo';
export type PanelKey = 'track' | 'fx';
const ids = [1, 2, 3, 4, 5];
export const panelSources = [...ids.map(id => 'TRACK' + id), ...ids.map(id => 'FX' + id)];
export const panelActions = ['OFF', 'TRACK EDIT', 'TRACK FX', 'MARK SET', 'MARK CLEAR', 'UNDO/REDO'] as const;
export const assignmentSources = ['PLY', 'UND'].flatMap(mode =>
  panelSources.map(label => label.replace('TRACK', 'TR').replace(/(TR|FX)(\d)/, 'TRK$2 $1') + ' (' + mode + ')'));
export const assignmentTargets = ['CUR.TRK NUM', 'PANEL MODE', 'TRK1 LEVEL', 'TRK2 LEVEL', 'TRK3 LEVEL', 'TRK4 LEVEL', 'TRK5 LEVEL'] as const;
export function targetRange(target: typeof assignmentTargets[number]) {
  if (target === 'CUR.TRK NUM') return { min: 1, max: 5 };
  return { min: 0, max: target === 'PANEL MODE' ? 1 : 200 };
}
export const panelScopes = ['SYSTEM', 'MEMORY'] as const;
export const sourceModes = ['MOMENT', 'TOGGLE'] as const;
type Scope = typeof panelScopes[number];
type Mapping = { action: typeof panelActions[number]; track: number };
type Assignment = {
  enabled: boolean; source: number; mode: typeof sourceModes[number];
  target: typeof assignmentTargets[number]; min: number; max: number;
};
type Layout = Record<PanelLayer, Mapping[]>;
type PanelMemory = Layout & { version: 1; assignments: Assignment[] };
type SystemPanel = Layout & { scope: Record<PanelLayer, Scope> };
const storageKey = 'webrc505_panel_bindings_v1';
export function panelSource(key: PanelKey, id: number) { return (key === 'fx' ? 5 : 0) + id - 1; }
export function defaultPanelLayout(): Layout {
  return {
    play: panelSources.map((_, i) => ({ action: i < 5 ? 'TRACK EDIT' : 'TRACK FX', track: i % 5 + 1 })),
    undo: panelSources.map((_, i) => ({ action: i < 5 ? 'MARK SET' : 'MARK CLEAR', track: i % 5 + 1 })),
  };
}
function validLayout(value: Layout): boolean {
  return (['play', 'undo'] as const).every(layer => Array.isArray(value?.[layer]) && value[layer].length === 10 &&
    value[layer].every(item => panelActions.includes(item?.action) && ids.includes(item.track)));
}
function validAssignment(item: Assignment): boolean {
  const { min, max } = targetRange(item?.target);
  const valid = (value: number) => Number.isInteger(value) && value >= min && value <= max;
  return typeof item?.enabled === 'boolean' && sourceModes.includes(item.mode) &&
    Number.isInteger(item.source) && !!assignmentSources[item.source] &&
    assignmentTargets.includes(item.target) && valid(item.min) && valid(item.max);
}
export function readPanelMemory(raw?: unknown): PanelMemory {
  if (raw === undefined) return { ...defaultPanelLayout(), version: 1,
    assignments: Array.from({ length: 16 }, () => ({
      enabled: false, source: 0, mode: 'MOMENT', target: 'CUR.TRK NUM', min: 1, max: 5,
    })) };
  const value = raw as PanelMemory;
  if (value?.version !== 1 || !validLayout(value) || !Array.isArray(value.assignments) ||
      value.assignments.length !== 16 || !value.assignments.every(validAssignment)) throw new Error('Invalid Memory panel assignments.');
  return structuredClone(value);
}
function readSystem(): SystemPanel {
  try {
    const cfg: SystemPanel = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (validLayout(cfg) && panelScopes.includes(cfg.scope?.play) && panelScopes.includes(cfg.scope?.undo)) return cfg;
  } catch { /* Storage may be unavailable. */ }
  return { ...defaultPanelLayout(), scope: { play: 'SYSTEM', undo: 'SYSTEM' } };
}
const system = shallowRef(readSystem());
const previewSystem = shallowRef<SystemPanel>();
const memories = { native: shallowRef(readPanelMemory()), browser: shallowRef(readPanelMemory()), preview: shallowRef(readPanelMemory()) };
const toggles = new WeakSet<Assignment>();
const revisions = { native: 0, browser: 0, preview: 0 };
export function panelRevision(runtime: BindingRuntime) { return revisions[runtime]; }
function settings(runtime: BindingRuntime) { return runtime === 'preview' ? previewSystem.value ?? system.value : system.value; }
function updateSystem(runtime: BindingRuntime, config: SystemPanel) {
  if (runtime === 'preview') previewSystem.value = config;
  else {
    localStorage.setItem(storageKey, JSON.stringify(config));
    system.value = config;
  }
}
export function resetPanelPreview() {
  previewSystem.value = undefined;
  memories.preview.value = readPanelMemory();
}
export function panelMemory(runtime: BindingRuntime) { return memories[runtime].value; }
export function adoptPanelMemory(runtime: BindingRuntime, config: PanelMemory) {
  revisions[runtime]++;
  memories[runtime].value = config;
}
export function panelScope(runtime: BindingRuntime, layer: PanelLayer) { return settings(runtime).scope[layer]; }
export function setPanelScope(runtime: BindingRuntime, layer: PanelLayer, value: Scope) {
  const cfg = settings(runtime);
  if (panelScopes.includes(value)) updateSystem(runtime, { ...cfg, scope: { ...cfg.scope, [layer]: value } });
}
export function panelMapping(runtime: BindingRuntime, layer: PanelLayer, index: number) {
  return (panelScope(runtime, layer) === 'MEMORY' ? panelMemory(runtime) : settings(runtime))[layer][index]!;
}
export function editMapping(runtime: BindingRuntime, layer: PanelLayer, index: number, patch: Partial<Mapping>) {
  const perMemory = panelScope(runtime, layer) === 'MEMORY';
  const layout = perMemory ? panelMemory(runtime) : settings(runtime);
  const next = layout[layer].map((entry, i) => i === index ? { ...entry, ...patch } : entry);
  if (!validLayout({ ...layout, [layer]: next })) return;
  if (perMemory) adoptPanelMemory(runtime, { ...panelMemory(runtime), [layer]: next });
  else updateSystem(runtime, { ...settings(runtime), [layer]: next });
}
export function editAssignment(runtime: BindingRuntime, index: number, patch: Partial<Assignment>) {
  const memory = panelMemory(runtime);
  const previous = memory.assignments[index];
  if (!previous) return;
  const entry = { ...previous, ...patch };
  if (validAssignment(entry)) adoptPanelMemory(runtime, { ...memory,
    assignments: memory.assignments.map((item, i) => i === index ? entry : item) });
}
export function activeAssignments(runtime: BindingRuntime, layer: PanelLayer, index: number) {
  const source = index + (layer === 'undo' ? 10 : 0);
  return panelMemory(runtime).assignments.filter(item => item.enabled && item.source === source);
}
// Latch the source on press. A PANEL MODE assignment can itself change the layer.
// Never dispatch a late release into a newly loaded Memory.
export function pressAssignments(runtime: BindingRuntime, items: Assignment[],
  send: (target: Assignment['target'], value: number) => void) {
  const held: Assignment[] = [];
  for (const entry of items) {
    if (entry.mode === 'MOMENT') held.push(entry);
    else if (toggles.has(entry)) { toggles.delete(entry); send(entry.target, entry.min); continue; }
    else toggles.add(entry);
    send(entry.target, entry.max);
  }
  return () => {
    for (const entry of held.splice(0)) {
      if (panelMemory(runtime).assignments.includes(entry)) send(entry.target, entry.min);
    }
  };
}
