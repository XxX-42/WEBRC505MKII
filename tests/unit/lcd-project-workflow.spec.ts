import { afterEach, expect, it, vi } from 'vitest';
import { MAX_RC505_PROJECT_FILE_BYTES } from '../../src/audio/Rc505Memory';
import { useLcdProjectWorkflow } from '../../src/composables/useLcdProjectWorkflow';
import type { useRc505Memory } from '../../src/composables/useRc505Memory';
import * as downloads from '../../src/audio/export/downloadProjectEnvelope';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { resolve, promise };
}

function setup(dirty = true) {
  let identity = 'browser:1';
  const memory = {
    state: { number: null as number | null, name: 'Test Memory', dirty, available: true, busy: false, reason: '', error: '' },
    refresh: vi.fn(), setName: vi.fn(), save: vi.fn(), load: vi.fn(), clear: vi.fn(),
    exportProject: vi.fn(async () => new Uint8Array([1, 2])),
    importProject: vi.fn(), restoreBeforeSwitch: vi.fn(), hasRecovery: vi.fn(async () => true),
  } satisfies ReturnType<typeof useRc505Memory>;
  const workflow = useLcdProjectWorkflow(memory, () => identity);
  return { memory, workflow, change: () => { identity += ':next'; } };
}

function choose(file: { size: number; arrayBuffer(): Promise<ArrayBuffer> }) {
  const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
  Object.defineProperty(input, 'files', { value: [file] });
  input.dispatchEvent(new Event('change'));
}

afterEach(() => { vi.restoreAllMocks(); });

it('defers dirty slot replacement until an LCD decision; cancel leaves the Memory untouched', async () => {
  const { memory, workflow: ui } = setup();
  await ui.load(5);
  expect(ui.pending.value).toEqual({ kind: 'load', label: 'LOAD 05' });
  expect(memory.load).not.toHaveBeenCalled();
  await ui.decide('cancel');
  expect(ui.pending.value).toBeNull();
  expect(memory.load).not.toHaveBeenCalled();
  expect(memory.state.dirty).toBe(true);
});

it('sends one atomic SAVE + LOAD only after a distinct destination has been chosen', async () => {
  const { memory, workflow: ui } = setup();
  await ui.load(8);
  for (const slot of [null, 8, 100, 1.5]) {
    ui.saveSlot.value = slot;
    await ui.decide('save');
    expect(memory.load).not.toHaveBeenCalled();
    expect(ui.pending.value?.kind).toBe('load');
  }
  ui.saveSlot.value = 7;
  const write = deferred<void>();
  memory.load.mockReturnValue(write.promise);
  const operation = ui.decide('save');
  await ui.decide('discard');
  ui.cancel();
  expect(memory.load).toHaveBeenCalledExactlyOnceWith(8, { decision: 'save', saveSlot: 7 });
  expect(ui.busy.value).toBe(true);
  write.resolve();
  await operation;
  expect(ui.pending.value).toBeNull();
  expect(ui.hasRecovery.value).toBe(true);
});

it('exposes a failed replacement without retrying it as discard', async () => {
  const { memory, workflow: ui } = setup();
  memory.state.number = 2;
  memory.restoreBeforeSwitch.mockRejectedValue(new Error('Storage quota exhausted'));
  await ui.restore();
  expect(ui.saveSlot.value).toBe(2);
  await expect(ui.decide('save')).rejects.toThrow('Storage quota exhausted');
  expect(memory.restoreBeforeSwitch).toHaveBeenCalledExactlyOnceWith({ decision: 'save', saveSlot: 2 });
  expect(ui.notice.value).toContain('quota');
  expect(ui.busy.value).toBe(false);
  expect(memory.state.dirty).toBe(true);
});

it('abandons a stale confirmation after the project or audio backend changes', async () => {
  const { memory, workflow: ui, change } = setup();
  await ui.load(4);
  change();
  await expect(ui.decide('discard')).rejects.toThrow(/changed/);
  expect(memory.load).not.toHaveBeenCalled();
  expect(ui.pending.value).toBeNull();
});

it('loads a clean slot directly and routes an explicit discard to the recovery operation', async () => {
  const { memory, workflow: ui } = setup(false);
  await ui.load(4);
  expect(memory.load).toHaveBeenCalledExactlyOnceWith(4, undefined);
  memory.state.dirty = true;
  await ui.restore();
  await ui.decide('discard');
  expect(memory.restoreBeforeSwitch).toHaveBeenCalledExactlyOnceWith({ decision: 'discard' });
});

it('delays reading a large selected file until consent and passes its exact bytes once', async () => {
  const { memory, workflow: ui } = setup();
  const bytes = new Uint8Array([0, 64, 128, 255]);
  const file = { size: bytes.length, arrayBuffer: vi.fn(async () => bytes.buffer) };
  const select = ui.importFile();
  choose(file);
  await select;
  expect(ui.pending.value?.kind).toBe('import');
  expect(file.arrayBuffer).not.toHaveBeenCalled();
  await ui.decide('discard');
  expect(file.arrayBuffer).toHaveBeenCalledTimes(1);
  expect(memory.importProject).toHaveBeenCalledExactlyOnceWith(bytes, { decision: 'discard' });
  expect(document.querySelector('input[type=file]')).toBeNull();
});

it('checks bytes before allocation and the original session again after an asynchronous file read', async () => {
  const { memory, workflow: ui, change } = setup(false);
  const read = deferred<ArrayBuffer>();
  const file = { size: MAX_RC505_PROJECT_FILE_BYTES + 1, arrayBuffer: vi.fn(() => read.promise) };
  const oversized = ui.importFile();
  choose(file);
  await expect(oversized).rejects.toThrow(/limit/);
  expect(file.arrayBuffer).not.toHaveBeenCalled();
  const selected = ui.importFile();
  choose({ ...file, size: 1 });
  await vi.waitFor(() => expect(file.arrayBuffer).toHaveBeenCalledTimes(1));
  change();
  read.resolve(new ArrayBuffer(1));
  await expect(selected).rejects.toThrow(/changed/);
  expect(memory.importProject).not.toHaveBeenCalled();
});

it('dismisses an outstanding file selection when the user exits', async () => {
  const { memory, workflow: ui } = setup();
  const select = ui.importFile();
  expect(document.querySelector('input[type=file]')).not.toBeNull();
  ui.cancel();
  await select;
  expect(document.querySelector('input[type=file]')).toBeNull();
  expect(memory.importProject).not.toHaveBeenCalled();
  expect(ui.pending.value).toBeNull();
  expect(ui.busy.value).toBe(false);
});

it('downloads the complete envelope while keeping the project dirty', async () => {
  const download = vi.spyOn(downloads, 'downloadProjectEnvelope').mockImplementation(() => {});
  const { memory, workflow: ui } = setup();
  await ui.exportFile();
  expect(download).toHaveBeenCalledExactlyOnceWith(new Uint8Array([1, 2]), 'Test Memory');
  expect(memory.save).not.toHaveBeenCalled();
  expect(memory.state.dirty).toBe(true);
});

it('ignores a stale recovery probe that finishes after a completed switch', async () => {
  const { memory, workflow: ui } = setup(false);
  const read = deferred<boolean>();
  memory.hasRecovery.mockReturnValueOnce(read.promise);
  const probe = ui.refreshRecovery();
  await ui.load(2);
  read.resolve(false);
  await probe;
  expect(ui.hasRecovery.value).toBe(true);
});
