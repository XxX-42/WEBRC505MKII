import { customRef, shallowRef, type ShallowRef } from 'vue';
import { parseDeskOverrides } from '../audio/DeskRouting';
import { parseMidiBindings } from '../audio/deskMidi';
import { parsePreferenceValues } from '../ui/rc505/Rc505Preferences';
import { rc505MemoryContentKey, type Rc505Json } from '../audio/Rc505Memory';
import { cableTypes, connectionIssue, createCable, patchPorts,
  type CableTypeId, type DeskCable } from '../components/panel/rc505CableDesk';

type Link = { type: Exclude<CableTypeId, 'dc'>; a: string | null; b: string | null };

// Only the patch connections belong to a Memory. Loose ends, drag state and DC
// have no effect on its dirty flag or on an in-flight Memory transaction.
export function connectedLinks(cables: readonly DeskCable[]): Link[] {
  const links: Link[] = [];
  for (const { type, ends } of cables) {
    const a = ends[0].portId, b = ends[1].portId;
    if (type !== 'dc' && (a || b)) links.push({ type, a, b });
  }
  return links;
}

export function restoreCables(links: readonly Link[]): DeskCable[] {
  const cables = (Object.keys(cableTypes) as CableTypeId[]).map((type, i) => createCable(type, i + 1, i));
  for (const link of links) {
    let cable = cables.find(c => c.type === link.type && c.ends.every(e => !e.portId));
    if (!cable) {
      cable = createCable(link.type, cables.length + 1, cables.length);
      cables.push(cable);
    }
    for (const end of [0, 1] as const) {
      const id = end === 0 ? link.a : link.b;
      if (id === null) continue;
      const port = patchPorts.find(p => p.id === id);
      if (!port || connectionIssue(cables, cable, end, port)) throw new Error('Invalid Memory wiring connection.');
      cable.ends[end].portId = id;
    }
  }
  return cables;
}

export function parseWiring(raw: unknown): Link[] {
  if (raw === undefined) return []; // Memories written before the wiring desk
  if (!Array.isArray(raw) || raw.length > patchPorts.length) throw new Error('Invalid Memory wiring.');
  const links = raw.map(row => {
    if (!row || typeof row.type !== 'string' || !Object.prototype.hasOwnProperty.call(cableTypes, row.type) || row.type === 'dc' ||
        !(row.a === null || typeof row.a === 'string') || !(row.b === null || typeof row.b === 'string') ||
        (!row.a && !row.b)) throw new Error('Invalid Memory cable.');
    return { type: row.type, a: row.a, b: row.b };
  });
  restoreCables(links); // validate both ends and occupancy before committing audio
  return links;
}

function createWiring() {
  let links: Link[] = [];
  let signature = '[]';
  let revision = 0;
  let edited = false;
  const recalled = shallowRef<Link[]>([]);
  function update(next: Link[]) {
    const key = JSON.stringify(next);
    if (key === signature) return;
    signature = key;
    links = next;
    revision++;
    edited = true;
  }
  return {
    get edited() { return edited; },
    get revision() { return revision; },
    get signature() { return signature; },
    capture: () => links.map(link => ({ ...link })),
    update, recalled,
    adopt(next: Link[]) {
      update(next);
      recalled.value = next;
      edited = false;
    },
  };
}

export const memoryWiring = { browser: createWiring(), native: createWiring() };

type Mode = keyof typeof memoryWiring;
type Section = 'audioOverrides' | 'midiBindings' | 'preferenceValues';

// Keep device bindings separate from wire endpoints. Global choices, permissions,
// transient meters and live MIDI events never enter an exported Memory document.
function createSections() {
  const entries = new Map<Section, {
    ref: ShallowRef<unknown>;
    stage: (raw: unknown) => () => void;
    capture: () => Rc505Json;
  }>();
  let revision = 0;
  let signature = '';
  let edited = false;
  const capture = (): Record<string, Rc505Json> =>
    Object.fromEntries([...entries].map(([name, item]) => [name, item.capture()]));
  function register<T>(name: Section, parse: (raw: unknown) => T): ShallowRef<T> {
    const existing = entries.get(name);
    if (existing) return existing.ref as ShallowRef<T>;
    let value = parse(undefined);
    let notify!: () => void;
    const publish = (next: T) => {
      if (rc505MemoryContentKey(next) === rc505MemoryContentKey(value)) return;
      value = next;
      revision++;
      signature = rc505MemoryContentKey(capture());
      notify();
    };
    const state = customRef<T>((track, trigger) => {
      notify = trigger;
      return {
        get() { track(); return value; },
        set(next) {
          const before = revision;
          publish(parse(next));
          if (revision !== before) edited = true;
        },
      };
    });
    entries.set(name, {
      ref: state,
      capture: () => structuredClone(value) as Rc505Json,
      stage(raw) {
        const next = parse(raw);
        return () => publish(next);
      },
    });
    signature = rc505MemoryContentKey(capture());
    return state;
  }
  return {
    get revision() { return revision; },
    get signature() { return signature; },
    get edited() { return edited; },
    register, capture,
    prepare(raw: unknown) {
      // Absence is the original wiringV1 format or an empty slot.
      if (raw !== undefined && (!raw || typeof raw !== 'object' || Array.isArray(raw)
          || Object.keys(raw).some(key => !entries.has(key as Section)))) {
        throw new Error('Invalid Memory routing settings.');
      }
      const values = raw as Partial<Record<Section, unknown>> | undefined;
      const updates = [...entries].map(([name, section]) => section.stage(values?.[name]));
      return () => {
        updates.forEach(update => update());
        edited = false;
      };
    },
  };
}

export const memorySections = { browser: createSections(), native: createSections() };
export function useMemorySection<T>(runtime: Mode, key: Section, parse: (raw: unknown) => T): ShallowRef<T> {
  return memorySections[runtime].register(key, parse);
}
export const deskOverrides = {
  browser: useMemorySection('browser', 'audioOverrides', parseDeskOverrides),
  native: useMemorySection('native', 'audioOverrides', parseDeskOverrides),
};
export const midiMemory = {
  browser: useMemorySection('browser', 'midiBindings', parseMidiBindings),
  native: useMemorySection('native', 'midiBindings', parseMidiBindings),
};
export const memoryPreferenceValues = {
  browser: useMemorySection('browser', 'preferenceValues', parsePreferenceValues),
  native: useMemorySection('native', 'preferenceValues', parsePreferenceValues),
};
