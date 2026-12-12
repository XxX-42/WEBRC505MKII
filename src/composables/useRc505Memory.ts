import { memorySections, memoryWiring, parseWiring } from './rc505MemoryWiring';
import { reactive } from 'vue';
import { latestMixerWrites } from './latestMixerWrites';
import { AudioEngine } from '../audio/AudioEngine';
import { Rc505Memory, readMemoryMetadata, defaultMemoryName, type MemorySelection, type Rc505MemoryReplacement, type Rc505MemoryRuntime } from '../audio/Rc505Memory';
import { Rc505MemoryStore } from '../audio/Rc505MemoryStore';
import { adoptCommittedBrowserFxState, adoptCommittedNativeFxState } from './useFxPanelState';
import { wrapRc505MemoryUiRuntime } from './wrapRc505MemoryUiRuntime';

function readSelection(key: string): MemorySelection | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (Number.isInteger(value?.slot) && value.slot >= 1 && value.slot <= 99 &&
        typeof value.name === 'string' && [...value.name].length <= 12 && !/[\u0000-\u001f\u007f]/.test(value.name) &&
        (value.host === undefined || typeof value.host === 'string')) return value;
  } catch { /* Missing/blocked storage must never cause automatic graph replacement. */ }
}
interface SessionEntry {
  session: Rc505Memory;
  key: string;
  previous?: MemorySelection;
  host?: string;
  started: boolean;
}
const sessions = new WeakMap<Rc505MemoryRuntime, SessionEntry>();
const stores = { native: new Rc505MemoryStore('native'), browser: new Rc505MemoryStore('browser') };
const state = reactive({ number: 1 as number | null, name: defaultMemoryName(1), dirty: true, busy: false, available: false, exportAvailable: false, reason: '', error: '' });
const getRuntime = () => {
  const engine = AudioEngine.getInstance();
  const mode = engine.getMode();
  return wrapRc505MemoryUiRuntime(engine.createRc505MemoryRuntime(), mode, async () => {
    if (mode === 'native') await adoptCommittedNativeFxState();
    else {
      const configuration = engine.getBrowserMemoryConfiguration();
      if (!configuration) throw new Error('Committed Browser Memory configuration is unavailable.');
      await adoptCommittedBrowserFxState(configuration);
    }
  });
};
function getEntry(runtime = getRuntime()): SessionEntry {
  const host = runtime.hostId?.();
  let entry = sessions.get(runtime);
  if (!entry || (host && entry.host && entry.host !== host && !entry.session.busy)) {
    const mode = AudioEngine.getInstance().getMode();
    const key = 'webrc505.lastMemory.v1.' + mode;
    entry = { session: new Rc505Memory(runtime, stores[mode]), key, previous: readSelection(key), host, started: false };
    sessions.set(runtime, entry);
  }
  if (host && !entry.session.busy) entry.host = host;
  return entry;
}
function remember(entry: SessionEntry): void {
  const { currentNumber: slot, currentName: name } = entry.session;
  if (slot === null) return;
  const selection = { slot, name, host: entry.host };
  try {
    localStorage.setItem(entry.key, JSON.stringify(selection));
    entry.previous = selection;
  } catch { state.error = 'Cannot remember the last Memory on this device.'; }
}

// Show the previous patch even before audio starts, or when reattaching to
// a running host. Never initialize audio or replace a newer user edit here.
export async function previewMemoryWiring(mode: 'browser' | 'native'): Promise<void> {
  const key = 'webrc505.lastMemory.v1.' + mode;
  const slot = readSelection(key)?.slot;
  const wiring = memoryWiring[mode];
  const sections = memorySections[mode];
  if (!slot || wiring.revision || sections.revision || state.busy || typeof indexedDB === 'undefined') return;
  try {
    const bytes = await stores[mode].read(slot) ?? await stores[mode].readDraft(slot);
    if (!bytes || wiring.revision || sections.revision || state.busy || readSelection(key)?.slot !== slot) return;
    const { metadata } = readMemoryMetadata(bytes);
    if (metadata.memoryNumber === slot) {
      const links = parseWiring(metadata.extensions.WEBRC.wiringV1);
      sections.prepare(metadata.extensions.WEBRC.deskV1)();
      wiring.adopt(links);
    }
  } catch { /* Authoritative loading handles corrupt archives. */ }
}

/** Shared Classic semantic Memory. Legacy Enhanced project archives stay separate. */
export function useRc505Memory() {
  function refresh(): void {
    try {
      const runtime = getRuntime();
      const entry = getEntry(runtime);
      const { session, previous } = entry;
      const readiness = runtime.canSwitch();
      if (!entry.started && !session.busy && readiness.allowed && typeof indexedDB !== 'undefined' &&
          !latestMixerWrites.hasPending() && (!runtime.hostId || entry.host) && runtime.isPristine?.() !== null) {
        entry.started = true;
        void perform(target => target.start(previous)).catch(() => { /* surfaced via state.error */ });
      }
      if (readiness.allowed && entry.started) session.initializeCleanBaseline();
      const pending = !entry.started || (session.busy && session.currentNumber === null);
      Object.assign(state, {
        number: pending ? previous?.slot ?? 1 : session.currentNumber,
        name: pending ? previous?.name ?? defaultMemoryName(1) : session.currentName, dirty: session.dirty,
        busy: session.busy, available: typeof indexedDB !== 'undefined' && readiness.allowed,
        exportAvailable: (runtime.canExport?.() ?? readiness).allowed,
        reason: typeof indexedDB === 'undefined' ? 'Persistent Memory storage is unavailable.' : readiness.reason });
    } catch (error) { state.available = false; state.exportAvailable = false; state.reason = error instanceof Error ? error.message : String(error); }
  }
  async function perform<T>(action: (session: Rc505Memory) => Promise<T>): Promise<T> {
    if (state.busy) throw new Error('A Memory transaction is already pending.');
    if (latestMixerWrites.hasPending()) throw new Error('Wait for mixer level readback before changing Memory.');
    state.error = ''; state.busy = true;
    try {
      const entry = getEntry();
      const result = await action(entry.session);
      remember(entry);
      return result;
    }
    catch (error) { state.error = error instanceof Error ? error.message : String(error); throw error; }
    finally { state.busy = false; refresh(); }
  }
  return { state, refresh,
    setName: (name: string) => { const entry = getEntry(); entry.session.setName(name); remember(entry); refresh(); },
    save: (slot: number) => perform(session => session.save(slot, session.currentName)),
    load: (slot: number, replacement?: Rc505MemoryReplacement) => perform(session => session.load(slot, replacement)),
    exportProject: () => perform(session => session.exportProject()),
    importProject: (bytes: Uint8Array, replacement?: Rc505MemoryReplacement) => perform(session => session.importProject(bytes, replacement)),
    restoreBeforeSwitch: (replacement?: Rc505MemoryReplacement) => perform(session => session.restoreBeforeSwitch(replacement)),
    hasRecovery: () => getEntry().session.hasRecovery(),
    clear: (slot: number) => perform(session => session.clear(slot)),
  };
}
