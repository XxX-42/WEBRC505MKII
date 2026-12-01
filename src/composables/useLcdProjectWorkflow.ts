import { ref, shallowRef } from 'vue';
import { MAX_RC505_PROJECT_FILE_BYTES, type Rc505MemoryReplacement } from '../audio/Rc505Memory';
import { downloadProjectEnvelope } from '../audio/export/downloadProjectEnvelope';
import type { useRc505Memory } from './useRc505Memory';

type Memory = ReturnType<typeof useRc505Memory>;
type Replacement = Rc505MemoryReplacement;
type Source = { kind: 'load'; slot: number } | { kind: 'import'; file: File } | { kind: 'restore' };
interface Intent {
  origin: string;
  number: number | null;
  abort: AbortController;
  committing: boolean;
  source?: Source;
}

export { downloadLcdFile } from '../audio/export/downloadProjectEnvelope';

function selectFile(signal: AbortSignal): Promise<File | null> {
  const picker = document.createElement('input');
  picker.type = 'file';
  picker.accept = '.rc505mem,.rc505proj,application/octet-stream';
  picker.hidden = true;
  document.body.append(picker);
  return new Promise<File | null>((resolve, reject) => {
    const cancelled = () => resolve(null);
    signal.addEventListener('abort', cancelled, { once: true });
    picker.onchange = () => resolve(picker.files?.[0] ?? null);
    picker.oncancel = cancelled;
    try {
      if (signal.aborted) cancelled();
      else picker.click();
    } catch (error) { reject(error); }
  }).finally(() => picker.remove());
}

/** A picker or an unanswered LCD prompt can outlive its original project or backend. */
export function useLcdProjectWorkflow(memory: Memory, identity: () => string) {
  const pending = shallowRef<{ kind: Source['kind']; label: string } | null>(null);
  const saveSlot = ref<number | null>(null);
  const notice = ref('');
  const hasRecovery = ref(false);
  const busy = ref(false);
  let recoveryCheck = 0;
  let active: Intent | null = null;

  function begin(needsStorage = true): Intent {
    if (active || memory.state.busy) throw new Error('Another project operation is pending.');
    memory.refresh();
    if (needsStorage && !memory.state.available) throw new Error(memory.state.reason || 'Stop all tracks before changing the project.');
    const intent = { origin: identity(), number: memory.state.number, abort: new AbortController(), committing: false };
    active = intent;
    busy.value = true;
    notice.value = '';
    return intent;
  }

  function check(intent: Intent): void {
    if (active !== intent || intent.abort.signal.aborted) throw new Error('Project operation cancelled.');
    memory.refresh();
    if (identity() !== intent.origin || memory.state.number !== intent.number) {
      throw new Error('The project or audio backend changed. Select the operation again.');
    }
  }

  function finish(intent: Intent): void {
    if (active !== intent) return;
    active = null;
    intent.abort.abort();
    pending.value = null;
    busy.value = false;
    saveSlot.value = null;
  }

  async function guarded(intent: Intent, operation: () => Promise<void>): Promise<void> {
    try { await operation(); }
    catch (error) {
      if (active !== intent) return;
      notice.value = error instanceof Error ? error.message : String(error);
      finish(intent);
      throw error;
    }
  }

  function cancel(): void {
    if (!active || active.committing) return;
    finish(active);
    notice.value = 'CANCELLED';
  }

  async function refreshRecovery(): Promise<void> {
    const checkNumber = ++recoveryCheck;
    let available = false;
    try { available = await memory.hasRecovery(); }
    finally { if (checkNumber === recoveryCheck) hasRecovery.value = available; }
  }

  async function replace(intent: Intent, source: Source, replacement?: Replacement): Promise<void> {
    check(intent);
    if (!replacement && memory.state.dirty) {
      intent.source = source;
      const label = source.kind === 'load' ? `LOAD ${String(source.slot).padStart(2, '0')}` : source.kind.toUpperCase();
      pending.value = { kind: source.kind, label };
      saveSlot.value = source.kind === 'load' && source.slot === intent.number ? null : intent.number;
      busy.value = false;
      notice.value = 'UNSAVED PROJECT';
      return;
    }
    busy.value = true;
    if (source.kind === 'import') {
      const bytes = new Uint8Array(await source.file.arrayBuffer());
      check(intent);
      if (bytes.byteLength !== source.file.size) throw new Error('The complete project file could not be read.');
      intent.committing = true;
      await memory.importProject(bytes, replacement);
    } else {
      intent.committing = true;
      if (source.kind === 'load') await memory.load(source.slot, replacement);
      else await memory.restoreBeforeSwitch(replacement);
    }
    hasRecovery.value = true;
    ++recoveryCheck;
    notice.value = source.kind === 'restore' ? 'PROJECT RESTORED' : 'PROJECT LOADED';
    finish(intent);
  }

  async function decide(decision: Replacement['decision']): Promise<void> {
    const intent = active;
    const source = intent?.source;
    if (!intent || !source || !pending.value || busy.value) return;
    if (decision === 'cancel') { cancel(); return; }
    const slot = saveSlot.value;
    if (decision === 'save' && (slot === null || !Number.isInteger(slot) || slot < 1 || slot > 99 ||
      (source.kind === 'load' && source.slot === slot))) {
      notice.value = 'Choose a save slot separate from the load destination.';
      return;
    }
    await guarded(intent, () => replace(intent, source, decision === 'save' ? { decision, saveSlot: slot! } : { decision }));
  }

  async function load(slot: number): Promise<void> {
    const intent = begin();
    await guarded(intent, () => replace(intent, { kind: 'load', slot }));
  }

  async function restore(): Promise<void> {
    const intent = begin();
    await guarded(intent, () => replace(intent, { kind: 'restore' }));
  }

  async function importFile(): Promise<void> {
    const intent = begin();
    await guarded(intent, async () => {
      const file = await selectFile(intent.abort.signal);
      if (active !== intent) return;
      if (!file) { cancel(); return; }
      if (!file.size || file.size > MAX_RC505_PROJECT_FILE_BYTES) throw new Error('Project file is empty or exceeds the Memory envelope limit.');
      await replace(intent, { kind: 'import', file });
    });
  }

  async function exportFile(): Promise<void> {
    const intent = begin(false);
    await guarded(intent, async () => {
      const bytes = await memory.exportProject();
      check(intent);
      downloadProjectEnvelope(bytes, memory.state.name);
      notice.value = 'PROJECT EXPORTED';
      finish(intent);
    });
  }

  return { pending, saveSlot, notice, busy, hasRecovery, refreshRecovery, load, restore, importFile, exportFile, decide, cancel };
}
