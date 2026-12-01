import { reactive } from 'vue';
import { latestMixerWrites } from './latestMixerWrites';
import { AudioEngine } from '../audio/AudioEngine';
import { Rc505Memory, type Rc505MemoryReplacement, type Rc505MemoryRuntime } from '../audio/Rc505Memory';
import { Rc505MemoryStore } from '../audio/Rc505MemoryStore';
import { adoptCommittedBrowserFxState, adoptCommittedNativeFxState } from './useFxPanelState';
import { wrapRc505MemoryUiRuntime } from './wrapRc505MemoryUiRuntime';

const sessions = new WeakMap<Rc505MemoryRuntime, Rc505Memory>();
const store = new Rc505MemoryStore();
const state = reactive({ number: null as number | null, name: '', dirty: true, busy: false, available: false, reason: '', error: '' });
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
const getSession = () => {
  const runtime = getRuntime();
  let session = sessions.get(runtime);
  if (!session) { session = new Rc505Memory(runtime, store); sessions.set(runtime, session); }
  return session;
};

/** Shared Classic semantic Memory. Legacy Enhanced project archives stay separate. */
export function useRc505Memory() {
  function refresh(): void {
    try {
      const session = getSession();
      const readiness = getRuntime().canSwitch();
      if (readiness.allowed) session.initializeCleanBaseline();
      Object.assign(state, { number: session.currentNumber, name: session.currentName, dirty: session.dirty,
        busy: session.busy, available: typeof indexedDB !== 'undefined' && readiness.allowed,
        reason: typeof indexedDB === 'undefined' ? 'Persistent Memory storage is unavailable.' : readiness.reason });
    } catch (error) { state.available = false; state.reason = error instanceof Error ? error.message : String(error); }
  }
  async function perform<T>(action: (session: Rc505Memory) => Promise<T>): Promise<T> {
    if (state.busy) throw new Error('A Memory transaction is already pending.');
    if (latestMixerWrites.hasPending()) throw new Error('Wait for mixer level readback before changing Memory.');
    state.error = ''; state.busy = true;
    try { return await action(getSession()); }
    catch (error) { state.error = error instanceof Error ? error.message : String(error); throw error; }
    finally { state.busy = false; refresh(); }
  }
  return { state, refresh,
    setName: (name: string) => { getSession().setName(name); refresh(); },
    save: (slot: number) => perform(session => session.save(slot, session.currentName)),
    load: (slot: number, replacement?: Rc505MemoryReplacement) => perform(session => session.load(slot, replacement)),
    exportProject: () => perform(session => session.exportProject()),
    importProject: (bytes: Uint8Array, replacement?: Rc505MemoryReplacement) => perform(session => session.importProject(bytes, replacement)),
    restoreBeforeSwitch: (replacement?: Rc505MemoryReplacement) => perform(session => session.restoreBeforeSwitch(replacement)),
    hasRecovery: () => getSession().hasRecovery(),
    clear: (slot: number) => perform(session => session.clear(slot)),
  };
}
