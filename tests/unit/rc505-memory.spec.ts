import { webcrypto } from 'node:crypto';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { encodeProjectArchive, decodeProjectArchive, projectArchiveManifestSha256, PROJECT_ARCHIVE_DEFAULT_TRANSPORT } from '../../src/audio/projectArchive';
import { Rc505Memory, Rc505MemoryCommittedError, encodeRc505Memory, decodeRc505Memory, type Rc505MemoryDocument, type Rc505MemoryRuntime, type Rc505MemoryPersistence } from '../../src/audio/Rc505Memory';

beforeAll(() => {
  vi.stubGlobal('crypto', webcrypto);
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_name: string, _options: unknown, operation: () => Promise<unknown>) => operation() } });
});
afterAll(() => vi.unstubAllGlobals());
async function document(number: number | null = null): Promise<Rc505MemoryDocument> {
  return { version: 1, memoryNumber: number, name: 'TEST',
    semantics: { tempo: 120, meter: [4, 4], fields: {
      'track.1.playLevel': { value: 87, availability: 'supported' },
      'routing.physical': { value: null, availability: 'unknown', reason: 'No hardware mapping.' },
    } }, extensions: { WEBRC: { projectDisplayName: 'Original project title is retained' } },
    archive: await encodeProjectArchive({ name: 'Legacy archive name remains intact', bpm: 120,
      tracks: [{ pcm: new Float32Array([0.5, -0.25, 0.125, -0.75]), sampleRate: 48000, channels: 2, frameCount: 2 }, null, null, null, null],
      transport: { ...PROJECT_ARCHIVE_DEFAULT_TRANSPORT } }),
  };
}
describe('independent RC505 semantic Memory envelope', () => {
  it('binds the original tempo and the exact stereo PCM independently of the current BPM', async () => {
    const d = await document();
    const archive = (originalTempoBpm: number | null, first = 0.5) => encodeProjectArchive({ name: 'TAKE', bpm: 120,
      tracks: [{ originalTempoBpm, pcm: Float32Array.of(first, -0.25, 0.125, -0.75), sampleRate: 48000, channels: 2,
        frameCount: 2 }, null, null, null, null] }, { version: 2 });
    d.archive = await archive(95.75);
    d.extensions.WEBRC.pcmManifestSha256 = await projectArchiveManifestSha256(d.archive);
    const saved = await decodeRc505Memory(await encodeRc505Memory(d));
    expect((await decodeProjectArchive(saved.archive)).tracks[0]!.originalTempoBpm).toBe(95.75);
    for (const replacement of [await archive(120), await archive(null), await archive(95.75, -0.5)]) {
      await expect(encodeRc505Memory({ ...saved, archive: replacement })).rejects.toThrow(/PCM manifest/);
    }
  });
  it('preserves exact v1 bytes, stereo content and separate extension name', async () => {
    const original = await document(2);
    const restored = await decodeRc505Memory(await encodeRc505Memory(original));
    expect(restored).toEqual(original);
    expect((await decodeProjectArchive(restored.archive)).name).toBe('Legacy archive name remains intact');
  });
  it('rejects corrupt payload rather than loading an unchecked semantic shell', async () => {
    const bytes = await encodeRc505Memory(await document(1));
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
    await expect(decodeRc505Memory(bytes)).rejects.toThrow();
  });
  it('rejects inconsistent duplicated tempo/meter, invalid number and long names', async () => {
    const d = await document(1);
    await expect(encodeRc505Memory({ ...d, semantics: { ...d.semantics, tempo: 121 } })).rejects.toThrow(/does not match/);
    await expect(encodeRc505Memory({ ...d, memoryNumber: 100 })).rejects.toThrow(/metadata/);
    await expect(encodeRc505Memory({ ...d, name: '1234567890123' })).rejects.toThrow(/metadata/);
  });
  it('rejects invented values for fields explicitly marked unavailable', async () => {
    const d = await document(); d.semantics.fields['routing.physical']!.value = 0;
    await expect(encodeRc505Memory(d)).rejects.toThrow(/field/);
  });
});

async function harness() {
  const live = await document(); const target = await encodeRc505Memory(await document(3));
  let epoch = 1; let content = 1; let allowed = true;
  const order: string[] = [];
  const runtime: Rc505MemoryRuntime = {
    revision: () => String(epoch), contentRevision: () => String(content), canSwitch: () => ({ allowed, reason: 'Stop all tracks and return to Play.' }),
    capture: vi.fn(async () => { order.push('capture'); return live; }),
    prepare: vi.fn(async () => { order.push('prepare'); return {
      commit: vi.fn(async () => { order.push('commit'); epoch++; }),
      dispose: vi.fn(async () => { order.push('dispose'); }),
    }; }),
  };
  const store: Rc505MemoryPersistence = {
    read: vi.fn(async () => target), write: vi.fn(async () => {}), clear: vi.fn(async () => {}),
    recovery: vi.fn(async () => { order.push('recovery'); }),
    readRecovery: vi.fn(async () => target),
  };
  const memory = new Rc505Memory(runtime, store);
  return { runtime, store, memory, order, transport: () => epoch++, mutate: () => { epoch++; content++; }, forbid: () => { allowed = false; } };
}
describe('Classic Memory startup and blank selection', () => {
  it('binds 01 without replacing existing loops on first use', async () => {
    const h = await harness();
    await h.memory.start();
    expect(h.memory.currentNumber).toBe(1);
    expect(h.memory.currentName).toBe('Memory01');
    expect(h.store.read).not.toHaveBeenCalled();
    expect(h.runtime.prepare).not.toHaveBeenCalled();
    expect(h.store.write).not.toHaveBeenCalled();
  });
  it('recalls saved audio on cold startup but never over the same host or existing phrases', async () => {
    for (const [host, pristine, recall] of [['old', true, false], ['new', false, false], ['new', true, true]] as const) {
      const h = await harness();
      h.runtime.isPristine = () => pristine;
      h.runtime.hostId = () => host;
      await h.memory.start({ slot: 3, name: 'Current', host: 'old' });
      expect(h.memory.currentNumber).toBe(3);
      expect(h.memory.currentName).toBe(recall ? 'TEST' : 'Current');
      expect(h.runtime.prepare).toHaveBeenCalledTimes(recall ? 1 : 0);
      expect(h.store.recovery).not.toHaveBeenCalled();
    }
  });
  it('opens an unwritten slot with empty tracks and restores prior PCM and settings on return', async () => {
    const h = await harness();
    const drafts = new Map<number, Uint8Array>();
    h.store.read = async () => null;
    h.store.readDraft = async slot => drafts.get(slot) ?? null;
    h.store.recovery = async (bytes, id) => { if (id) drafts.set(id, bytes); };
    await h.memory.start();
    await h.memory.load(2);
    expect(h.memory.currentName).toBe('Memory02');
    const empty = vi.mocked(h.runtime.prepare).mock.calls[0]![0];
    expect((await decodeProjectArchive(empty.archive)).tracks).toEqual([null,null,null,null,null]);
    expect(empty.semantics).toEqual((await document()).semantics);
    await h.memory.load(1);
    const restored = vi.mocked(h.runtime.prepare).mock.calls[1]![0];
    expect(restored.archive).toEqual((await document()).archive);
    expect(h.memory.currentName).toBe('Memory01');
    expect(h.store.write).not.toHaveBeenCalled();
  });
  it('selects an empty slot without reinstalling an already empty graph', async () => {
    const h = await harness();
    h.store.read = async () => null;
    const live = await document();
    live.archive = await encodeProjectArchive({ name: '', bpm: 120, tracks: [null,null,null,null,null] });
    h.runtime.capture = async () => live;
    await h.memory.start();
    await h.memory.load(99);
    expect(h.memory.currentName).toBe('Memory99');
    expect(h.runtime.prepare).not.toHaveBeenCalled();
    expect(h.store.recovery).toHaveBeenCalledOnce();
    const cold = new Rc505Memory({ ...h.runtime, isPristine: () => true }, h.store);
    await cold.start({ slot: 99, name: 'Memory99' });
    expect(cold.currentNumber).toBe(99);
    expect(cold.currentName).toBe('Memory99');
  });
  it('leaves the original slot active if the empty-slot backup fails', async () => {
    const h = await harness(); await h.memory.start();
    h.store.read = async () => null;
    h.store.recovery = async () => { throw new Error('Quota'); };
    await expect(h.memory.load(2)).rejects.toThrow('Quota');
    expect(h.memory.currentNumber).toBe(1);
    expect(h.runtime.prepare).not.toHaveBeenCalled();
  });
  it('does not resurrect a cleared Memory as a new draft when leaving it', async () => {
    const h = await harness();
    h.store.readDraft = async () => null;
    await h.memory.start();
    await h.memory.clear(1);
    await h.memory.load(3);
    expect(h.store.recovery).toHaveBeenCalledWith(expect.any(Uint8Array));
  });
  it('does not replace a new edit that races startup recall', async () => {
    const h = await harness();
    h.runtime.isPristine = () => true;
    h.store.read = async () => { h.mutate(); return encodeRc505Memory(await document(3)); };
    await expect(h.memory.start({ slot: 3, name: 'TEST' })).rejects.toThrow(/changed/);
    expect(h.runtime.prepare).not.toHaveBeenCalled();
    expect(h.memory.currentNumber).toBeNull();
  });
});
describe('Memory switch transaction guard', () => {
  it('keeps installed identity dirty when prepared resource cleanup fails', async () => {
    const h = await harness();
    vi.mocked(h.runtime.prepare).mockResolvedValue({ commit: async () => {}, dispose: async () => { throw new Error('cleanup failed'); } });
    await expect(h.memory.load(3)).rejects.toMatchObject({ committed: true, cause: { message: 'cleanup failed' } });
    expect(h.memory.currentNumber).toBe(3); expect(h.memory.dirty).toBe(true); expect(h.memory.busy).toBe(false);
  });
  it('preserves the primary failure and installed generation if cleanup also fails', async () => {
    const h = await harness(); const original = new Rc505MemoryCommittedError('readback failed', 7);
    vi.mocked(h.runtime.prepare).mockResolvedValue({ commit: async () => { throw original; }, dispose: async () => { throw new Error('cleanup failed'); } });
    await expect(h.memory.load(3)).rejects.toBe(original);
    expect(h.memory.currentNumber).toBe(3); expect(h.memory.dirty).toBe(true);
    const h2 = await harness(); const rejected = new Error('commit rejected');
    vi.mocked(h2.runtime.prepare).mockResolvedValue({ commit: async () => { throw rejected; }, dispose: async () => { throw new Error('cleanup failed'); } });
    await expect(h2.memory.load(3)).rejects.toBe(rejected); expect(h2.memory.currentNumber).toBeNull();
  });
  it('reports the newly installed identity as unverified if post-commit state synchronization fails', async () => {
    const h = await harness();
    vi.mocked(h.runtime.prepare).mockResolvedValue({ commit: async () => { throw new Rc505MemoryCommittedError('Memory installed; readback failed.', 42); }, dispose: async () => {} });
    await expect(h.memory.load(3)).rejects.toMatchObject({ committed: true, generation: 42 });
    expect(h.memory.currentNumber).toBe(3); expect(h.memory.currentName).toBe('TEST'); expect(h.memory.dirty).toBe(true);
  });
  it('tracks unsaved names and preserves the active identity in recovery, independently from archive naming', async () => {
    const h = await harness(); await h.memory.save(4, 'OLD NAME');
    expect(h.memory.dirty).toBe(false);
    h.memory.setName('EDITED'); expect(h.memory.dirty).toBe(true);
    await h.memory.load(3);
    const recovery = await decodeRc505Memory(vi.mocked(h.store.recovery).mock.calls[0]![0]);
    expect(recovery).toMatchObject({ memoryNumber: 4, name: 'EDITED' });
    expect(h.memory.currentName).toBe('TEST'); expect(h.memory.dirty).toBe(false);
  });
  it('rejects invalid names and marks a cleared active slot as unsaved without clearing live audio', async () => {
    const h = await harness();
    expect(() => h.memory.setName('1234567890123')).toThrow(/12/);
    expect(() => h.memory.setName('bad\nname')).toThrow();
    await h.memory.save(4, 'KEPT'); await h.memory.clear(4);
    expect(h.memory.currentName).toBe('KEPT'); expect(h.memory.dirty).toBe(true);
    expect(h.runtime.prepare).not.toHaveBeenCalled();
  });
  it('secures recovery before preparation and publishes selection only after commit', async () => {
    const h = await harness(); await h.memory.load(3);
    expect(h.order).toEqual(['capture', 'recovery', 'prepare', 'commit', 'dispose']);
    expect(h.memory.currentNumber).toBe(3); expect(h.memory.dirty).toBe(false);
  });
  it('does not prepare or change selection when recovery storage fails', async () => {
    const h = await harness(); vi.mocked(h.store.recovery).mockRejectedValue(new Error('Quota'));
    await expect(h.memory.load(3)).rejects.toThrow('Quota');
    expect(h.runtime.prepare).not.toHaveBeenCalled(); expect(h.memory.currentNumber).toBeNull(); expect(h.memory.busy).toBe(false);
  });
  it('blocks recording/playing and rejects edits that occur while securing recovery', async () => {
    const h = await harness(); h.forbid(); await expect(h.memory.load(3)).rejects.toThrow(/Stop/);
    expect(h.store.read).not.toHaveBeenCalled();
    const h2 = await harness(); vi.mocked(h2.store.recovery).mockImplementation(async () => h2.mutate());
    await expect(h2.memory.load(3)).rejects.toThrow(/changed/); expect(h2.runtime.prepare).not.toHaveBeenCalled();
  });
  it('rejects edit-and-revert epochs before commit and disposes the prepared candidate', async () => {
    const h = await harness(); const dispose = vi.fn(async () => {}); const commit = vi.fn(async () => {});
    vi.mocked(h.runtime.prepare).mockImplementation(async () => { h.mutate(); h.mutate(); return { commit, dispose }; });
    await expect(h.memory.load(3)).rejects.toThrow(/changed/);
    expect(commit).not.toHaveBeenCalled(); expect(dispose).toHaveBeenCalledOnce();
  });
  it('does not report a later edit as saved when IndexedDB WRITE completes', async () => {
    const h = await harness(); vi.mocked(h.store.write).mockImplementation(async () => h.mutate());
    await h.memory.save(4, 'SAVED'); expect(h.memory.dirty).toBe(true); expect(h.memory.currentNumber).toBeNull();
  });
  it('retains selection and releases staging after a rejected commit', async () => {
    const h = await harness(); const dispose = vi.fn(async () => {});
    vi.mocked(h.runtime.prepare).mockResolvedValue({ commit: async () => { throw new Error('revision mismatch'); }, dispose });
    await expect(h.memory.load(3)).rejects.toThrow('revision mismatch');
    expect(h.memory.currentNumber).toBeNull(); expect(dispose).toHaveBeenCalledOnce();
  });
});

describe('portable semantic projects', () => {
  it('learns a clean initial identity only once from a known empty backend', async () => {
    const h = await harness();
    h.runtime.isPristine = vi.fn(() => null);
    h.memory.initializeCleanBaseline();
    expect(h.memory.dirty).toBe(true);
    vi.mocked(h.runtime.isPristine).mockReturnValue(true);
    h.memory.initializeCleanBaseline();
    expect(h.memory.dirty).toBe(false);
    h.mutate();
    h.memory.initializeCleanBaseline();
    expect(h.memory.dirty).toBe(true);

    const active = await harness();
    active.runtime.isPristine = vi.fn(() => false);
    active.memory.initializeCleanBaseline();
    vi.mocked(active.runtime.isPristine).mockReturnValue(true);
    active.memory.initializeCleanBaseline();
    expect(active.memory.dirty).toBe(true);
  });
  it('uses a content identity for Dirty and a separate changing transaction epoch', async () => {
    const h = await harness();
    await h.memory.save(4, 'SAVED');
    const before = h.runtime.revision();
    h.transport();
    expect(h.runtime.revision()).not.toBe(before);
    expect(h.memory.dirty).toBe(false);
    h.mutate();
    expect(h.memory.dirty).toBe(true);
  });
  it('exports a content envelope without modifying a saved slot and restores it in another session', async () => {
    const source = await harness();
    await source.memory.save(4, 'MY LOOP');
    const exported = await source.memory.exportProject();
    const document = await decodeRc505Memory(exported);
    expect(document.memoryNumber).toBe(4);
    expect(document.name).toBe('MY LOOP');
    expect((await decodeProjectArchive(document.archive)).tracks[0]?.pcm).toEqual(Float32Array.from([0.5, -0.25, 0.125, -0.75]));
    expect(source.store.write).toHaveBeenCalledOnce();

    const target = await harness();
    await target.memory.importProject(exported, { decision: 'discard' });
    expect(target.runtime.prepare).toHaveBeenCalledWith(document, '1');
    expect(target.memory.currentNumber).toBe(4);
    expect(target.memory.currentName).toBe('MY LOOP');
    expect(target.memory.dirty).toBe(false);
    expect(target.store.write).not.toHaveBeenCalled();
  });
  it('uses the exact legacy PCM file while keeping compatible incumbent semantics', async () => {
    const h = await harness();
    const original = await document();
    await h.memory.importProject(original.archive, { decision: 'discard' });
    expect(h.runtime.prepare).toHaveBeenCalledWith(expect.objectContaining({
      archive: original.archive, name: 'Legacy archi', memoryNumber: null, semantics: original.semantics,
    }), '1');
    expect(h.memory.dirty).toBe(true);
    const before = original.archive.slice();
    await h.memory.importProject(original.archive, { decision: 'discard' });
    const restored = vi.mocked(h.runtime.prepare).mock.calls[1]![0];
    expect((await decodeProjectArchive(restored.archive)).tracks[0]!.originalTempoBpm).toBeNull();
    expect(restored.extensions.WEBRC.pcmManifestSha256).toBe(await projectArchiveManifestSha256(before));
    expect(original.archive).toEqual(before);
    expect(h.store.write).not.toHaveBeenCalled();
  });
  it('leaves incumbent and recovery unchanged on corrupt input or CANCEL', async () => {
    const h = await harness();
    await h.memory.save(4, 'KEEP');
    h.memory.setName('UNSAVED');
    await expect(h.memory.importProject(Uint8Array.of(1, 2, 3), { decision: 'discard' })).rejects.toThrow(/supported RC505/);
    await h.memory.load(3, { decision: 'cancel' });
    expect(h.store.read).not.toHaveBeenCalled();
    expect(h.store.recovery).not.toHaveBeenCalled();
    expect(h.runtime.prepare).not.toHaveBeenCalled();
    expect(h.memory.currentName).toBe('UNSAVED');
  });
  it('checks that a save slot does not replace the target Memory or another project', async () => {
    const h = await harness();
    await expect(h.memory.load(3, { decision: 'save', saveSlot: 3 })).rejects.toThrow(/other than/);
    await expect(h.memory.load(3, { decision: 'save', saveSlot: 4 })).rejects.toThrow(/already occupied/);
    expect(h.store.write).not.toHaveBeenCalled();
    expect(h.runtime.prepare).not.toHaveBeenCalled();
  });
  it('aborts replacement if saving the incumbent fails and loads only after save succeeds', async () => {
    const h = await harness();
    await h.memory.save(4, 'KEEP');
    h.memory.setName('UNSAVED');
    vi.mocked(h.store.write).mockRejectedValueOnce(new Error('Quota'));
    await expect(h.memory.load(3, { decision: 'save' })).rejects.toThrow('Quota');
    expect(h.runtime.prepare).not.toHaveBeenCalled();
    expect(h.memory.currentName).toBe('UNSAVED');
    await h.memory.load(3, { decision: 'save' });
    const [slot, bytes] = vi.mocked(h.store.write).mock.lastCall!;
    expect(slot).toBe(4);
    expect((await decodeRc505Memory(bytes)).name).toBe('UNSAVED');
    expect(h.memory.currentNumber).toBe(3);
  });
  it('keeps the stored recovery available across failed and successful recovery attempts', async () => {
    const h = await harness();
    expect(await h.memory.hasRecovery()).toBe(true);
    vi.mocked(h.runtime.prepare).mockRejectedValueOnce(new Error('Incompatible host'));
    await expect(h.memory.restoreBeforeSwitch()).rejects.toThrow('Incompatible host');
    expect(h.memory.currentNumber).toBeNull();
    await h.memory.restoreBeforeSwitch();
    expect(h.memory.currentNumber).toBe(3);
    expect(h.memory.dirty).toBe(true);
    expect(h.store.recovery).not.toHaveBeenCalled();
    expect(await h.memory.hasRecovery()).toBe(true);
  });
});
