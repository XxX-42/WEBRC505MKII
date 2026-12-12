import { decodeProjectArchive, encodeProjectArchive, projectArchiveManifestSha256, PROJECT_ARCHIVE_DEFAULT_TRANSPORT, PROJECT_ARCHIVE_LIMITS } from './projectArchive';
import { withProjectArchiveMutationLock } from './projectArchiveMutationLock';

export type Rc505Json = null | boolean | number | string | Rc505Json[] | { [key: string]: Rc505Json };

/** Stable identity for small authored configuration objects, never raw PCM. */
export function rc505MemoryContentKey(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  if (Array.isArray(value)) return '[' + value.map(rc505MemoryContentKey).join(',') + ']';
  const object = value as Record<string, unknown>;
  const keys = Object.keys(object).sort();
  return '{' + keys.map(key => JSON.stringify(key) + ':' + rc505MemoryContentKey(object[key])).join(',') + '}';
}
export interface Rc505MemoryField {
  value: Rc505Json;
  availability: 'supported' | 'unsupported' | 'unknown';
  reason?: string;
}
export interface Rc505MemorySemantics {
  tempo: number;
  meter: [number, number];
  /** Official setting addresses; unavailable values are never applied. */
  fields: Record<string, Rc505MemoryField>;
}
export interface Rc505MemoryDocument {
  version: 1;
  memoryNumber: number | null;
  name: string;
  semantics: Rc505MemorySemantics;
  extensions: { WEBRC: Record<string, Rc505Json> };
  /** Exact validated ProjectArchive v1/v2 bytes, not a new Roland binary format. */
  archive: Uint8Array;
}
const MAGIC = new TextEncoder().encode('RC505ME1');
const META_LIMIT = 256 * 1024;
const HEADER_BYTES = 12;
export const MAX_RC505_PROJECT_FILE_BYTES = PROJECT_ARCHIVE_LIMITS.maxArchiveBytes + META_LIMIT + HEADER_BYTES;
const LEGACY_ARCHIVE_MAGIC = new TextEncoder().encode('RC505PA\0');
const allowedRoots = /^(track\.[1-5]|record|play|inputFx|trackFx|rhythm|routing|assign|mixer)\.[A-Za-z0-9_.-]+$/;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function jsonSafe(value: unknown, depth = 0): boolean {
  if (depth > 12) return false;
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return value.length <= 8192;
  if (Array.isArray(value)) return value.length <= 4096 && value.every((v) => jsonSafe(v, depth + 1));
  return record(value) && Object.entries(value).every(([key, v]) => key !== '__proto__'
    && key !== 'constructor' && key !== 'prototype' && jsonSafe(v, depth + 1));
}
function exactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}
export function validateRc505MemoryMetadata(value: unknown): asserts value is Omit<Rc505MemoryDocument, 'archive'> {
  if (!record(value) || !exactKeys(value, ['version', 'memoryNumber', 'name', 'semantics', 'extensions']) || value.version !== 1
    || !(value.memoryNumber === null || (Number.isInteger(value.memoryNumber) && Number(value.memoryNumber) >= 1 && Number(value.memoryNumber) <= 99))
    || typeof value.name !== 'string' || [...value.name].length > 12 || /[\u0000-\u001f\u007f]/.test(value.name)
    || !record(value.semantics) || !exactKeys(value.semantics, ['tempo', 'meter', 'fields'])
    || typeof value.semantics.tempo !== 'number' || !Number.isFinite(value.semantics.tempo)
    || value.semantics.tempo < 40 || value.semantics.tempo > 300
    || !Array.isArray(value.semantics.meter) || value.semantics.meter.length !== 2
    || !Number.isInteger(value.semantics.meter[0]) || value.semantics.meter[0] < 1 || value.semantics.meter[0] > 32
    || ![1, 2, 4, 8, 16, 32].includes(value.semantics.meter[1]) || !record(value.semantics.fields)
    || !record(value.extensions) || !exactKeys(value.extensions, ['WEBRC']) || !record(value.extensions.WEBRC) || !jsonSafe(value.extensions)) {
    throw new Error('Invalid RC505 semantic Memory metadata.');
  }
  for (const [address, field] of Object.entries(value.semantics.fields)) {
    if (!allowedRoots.test(address) || !record(field) || !['supported', 'unsupported', 'unknown'].includes(String(field.availability))
      || !Object.prototype.hasOwnProperty.call(field, 'value') || !jsonSafe(field.value)
      || Object.keys(field).some((key) => !['value', 'availability', 'reason'].includes(key))
      || (field.reason !== undefined && typeof field.reason !== 'string')
      || (field.availability !== 'supported' && (field.value !== null || typeof field.reason !== 'string' || !field.reason))) {
      throw new Error(`Invalid RC505 Memory field: ${address}`);
    }
  }
}
export async function assertMemoryArchiveIdentity(document: Rc505MemoryDocument): Promise<void> {
  const expected = document.extensions.WEBRC.pcmManifestSha256;
  if (expected !== undefined && expected !== await projectArchiveManifestSha256(document.archive)) {
    throw new Error('Memory track audio or original tempo does not match its saved PCM manifest.');
  }
}
async function validateArchive(document: Rc505MemoryDocument): Promise<void> {
  await assertMemoryArchiveIdentity(document);
  const archive = await decodeProjectArchive(document.archive);
  if (archive.bpm !== document.semantics.tempo || archive.transport.timeSignatureNumerator !== document.semantics.meter[0]
    || archive.transport.timeSignatureDenominator !== document.semantics.meter[1]) {
    throw new Error('Memory semantic tempo/meter does not match its PCM archive.');
  }
}
export async function encodeRc505Memory(document: Rc505MemoryDocument): Promise<Uint8Array> {
  const { archive, ...metadata } = document;
  validateRc505MemoryMetadata(metadata);
  await validateArchive(document);
  const bytes = new TextEncoder().encode(JSON.stringify(metadata));
  if (bytes.length > META_LIMIT) throw new Error('Memory semantic metadata exceeds its bounded size.');
  const result = new Uint8Array(HEADER_BYTES + bytes.length + archive.byteLength);
  result.set(MAGIC);
  new DataView(result.buffer).setUint32(8, bytes.length, true);
  result.set(bytes, HEADER_BYTES); result.set(archive, HEADER_BYTES + bytes.length);
  return result;
}
export function readMemoryMetadata(bytes: Uint8Array) {
  if (bytes.byteLength < HEADER_BYTES || bytes.byteLength > MAX_RC505_PROJECT_FILE_BYTES
    || !MAGIC.every((v, i) => bytes[i] === v)) throw new Error('Not a supported RC505 semantic Memory envelope.');
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8, true);
  if (length < 1 || length > META_LIMIT || HEADER_BYTES + length >= bytes.byteLength) throw new Error('Invalid Memory envelope length.');
  const metadata: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(HEADER_BYTES, HEADER_BYTES + length)));
  validateRc505MemoryMetadata(metadata);
  return { metadata, archiveOffset: HEADER_BYTES + length };
}
export async function decodeRc505Memory(bytes: Uint8Array): Promise<Rc505MemoryDocument> {
  const { metadata, archiveOffset } = readMemoryMetadata(bytes);
  const document = { ...metadata, archive: bytes.slice(archiveOffset) };
  await validateArchive(document);
  return document;
}

export interface Rc505MemoryRuntime {
  selectEmpty?(): void;
  hostId?(): string | undefined;
  /** Changes on every PCM, transport or semantic edit, including edit-and-revert. */
  revision(): string;
  /** Authored settings and committed PCM only; playback and UI focus are transient. */
  contentRevision?(): string;
  /** False for existing content, null when the backend has no authoritative snapshot yet. */
  isPristine?(): boolean | null;
  canSwitch(): { allowed: boolean; reason: string };
  canExport?(): { allowed: boolean; reason: string };
  capture(exportOnly?: boolean): Promise<Rc505MemoryDocument>;
  prepare(document: Rc505MemoryDocument, expectedRevision: string, source?: 'slot'): Promise<{
    commit(): Promise<void>;
    dispose(): Promise<void>;
  }>;
}
export interface Rc505MemoryPersistence {
  read(slot: number): Promise<Uint8Array | null>;
  write(slot: number, bytes: Uint8Array): Promise<void>;
  recovery(bytes: Uint8Array, draftSlot?: number): Promise<void>;
  readDraft?(slot: number): Promise<Uint8Array | null>;
  readRecovery?(): Promise<Uint8Array | null>;
  hasRecovery?(): Promise<boolean>;
  clear(slot: number): Promise<void>;
}
export type Rc505MemoryReplacement =
  | { decision: 'save'; saveSlot?: number }
  | { decision: 'discard' }
  | { decision: 'cancel' };

/** PCM/graph already changed; callers must not describe this as a rolled-back load. */
export class Rc505MemoryCommittedError extends Error {
  public readonly committed = true;
  public readonly generation: number | null;
  public readonly cause: unknown;
  public constructor(message: string, generation: number | null = null, options?: { cause?: unknown }) {
    super(message); this.name = 'Rc505MemoryCommittedError'; this.generation = generation; this.cause = options?.cause;
  }
}
export const defaultMemoryName = (slot: number) => 'Memory' + String(slot).padStart(2, '0');
export interface MemorySelection { slot: number; name: string; host?: string }
interface ReplaceOptions {
  slot?: number;
  startup?: boolean;
  draft?: boolean;
  importFile?: boolean;
  restore?: boolean;
  replacement?: Rc505MemoryReplacement;
}

export class Rc505Memory {
  public currentNumber: number | null = null;
  public currentName = '';
  public busy = false;
  private savedRevision: string | null = null;
  private savedName = '';
  private writableSlot: number | null = null;
  private clearedContent: string | null = null;
  private initialBaselineResolved = false;
  private readonly runtime: Rc505MemoryRuntime;
  private readonly store: Rc505MemoryPersistence;
  public constructor(runtime: Rc505MemoryRuntime, store: Rc505MemoryPersistence) { this.runtime = runtime; this.store = store; }
  /** Only a fresh engine may recall stored audio automatically. A page reload
   * must never replace edits or loops on a live Native host. */
  public async start(previous?: MemorySelection): Promise<void> {
    if (this.currentNumber !== null || this.busy) return;
    const slot = previous?.slot ?? 1;
    this.assertSlot(slot);
    const sameHost = !!previous?.host && previous.host === this.runtime.hostId?.();
    if (previous && !sameHost && this.runtime.isPristine?.() === true) {
      await this.openSlot(slot, undefined, true);
      return;
    }
    this.currentNumber = slot;
    this.currentName = previous?.name || defaultMemoryName(slot);
    this.savedName = this.currentName;
    this.initializeCleanBaseline();
  }
  private contentRevision(): string { return this.runtime.contentRevision?.() ?? this.runtime.revision(); }
  public initializeCleanBaseline(): void {
    if (this.initialBaselineResolved || this.busy || !this.runtime.contentRevision) return;
    const pristine = this.runtime.isPristine?.();
    if (pristine === true) this.savedRevision = this.contentRevision();
    if (typeof pristine === 'boolean') this.initialBaselineResolved = true;
  }
  public get dirty(): boolean {
    return this.savedRevision === null || this.savedRevision !== this.contentRevision() || this.savedName !== this.currentName;
  }
  public setName(name: string): void {
    if (this.busy) throw new Error('A Memory transaction is already pending.');
    if ([...name].length > 12 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error('Memory names allow at most 12 visible characters.');
    this.initialBaselineResolved = true;
    this.currentName = name;
  }
  private assertStopped(exportOnly = false): void {
    const state = (exportOnly ? this.runtime.canExport?.() : undefined) ?? this.runtime.canSwitch();
    if (!state.allowed) throw new Error(state.reason);
  }
  private assertSlot(slot: number): void {
    if (!Number.isInteger(slot) || slot < 1 || slot > 99) throw new RangeError('Memory number must be 01–99.');
  }
  private async operation<T>(body: () => Promise<T>): Promise<T> {
    if (this.busy) throw new Error('A Memory transaction is already pending.');
    this.busy = true;
    try { return await body(); } finally { this.busy = false; }
  }
  private assertRevision(expected: string, message: string, exportOnly = false): void {
    this.assertStopped(exportOnly);
    if (this.runtime.revision() !== expected) throw new Error(message);
  }
  private async capture(revision: string, exportOnly = false): Promise<Rc505MemoryDocument> {
    const document = await (exportOnly ? this.runtime.capture(true) : this.runtime.capture());
    this.assertRevision(revision, 'Memory changed during capture.', exportOnly);
    return document;
  }
  private async persist(slot: number, name: string, document: Rc505MemoryDocument, revision: string): Promise<void> {
    const content = this.contentRevision();
    const bytes = await encodeRc505Memory({ ...document, memoryNumber: slot, name });
    this.assertRevision(revision, 'Memory changed before WRITE.');
    await this.store.write(slot, bytes);
    // A completed write belongs to the captured project, including when a later edit is pending.
    if (revision === this.runtime.revision()) {
      this.currentNumber = slot; this.currentName = name; this.savedName = name; this.savedRevision = content;
      this.writableSlot = slot;
      this.initialBaselineResolved = true;
    }
  }
  public save(slot: number, name: string): Promise<void> {
    return this.operation(async () => {
      this.assertSlot(slot);
      this.assertStopped();
      const revision = this.runtime.revision();
      await withProjectArchiveMutationLock(async () => {
        this.assertRevision(revision, 'Memory changed before the WRITE lock was acquired.');
        await this.persist(slot, name, await this.capture(revision), revision);
      });
    });
  }
  public exportProject(): Promise<Uint8Array> {
    return this.operation(async () => {
      this.assertStopped(true);
      const revision = this.runtime.revision();
      const document = await this.capture(revision, true);
      const bytes = await encodeRc505Memory({ ...document, memoryNumber: this.currentNumber, name: this.currentName });
      this.assertRevision(revision, 'Memory changed before export completed.', true);
      return bytes;
    });
  }
  public load(slot: number, replacement?: Rc505MemoryReplacement): Promise<void> {
    return this.openSlot(slot, replacement, false);
  }
  private openSlot(slot: number, replacement: Rc505MemoryReplacement | undefined, startup: boolean): Promise<void> {
    const options = { slot, replacement, startup, draft: false };
    return this.replace(async () => {
      this.assertSlot(slot);
      const bytes = await this.store.read(slot);
      if (bytes) return bytes;
      const draft = await this.store.readDraft?.(slot);
      options.draft = !!draft;
      return draft ?? null;
    }, options);
  }
  public importProject(bytes: Uint8Array, replacement?: Rc505MemoryReplacement): Promise<void> {
    return this.replace(async () => bytes, { importFile: true, replacement });
  }
  public async hasRecovery(): Promise<boolean> {
    return this.store.hasRecovery ? this.store.hasRecovery() : !!await this.store.readRecovery?.();
  }
  public restoreBeforeSwitch(replacement?: Rc505MemoryReplacement): Promise<void> {
    return this.replace(async () => {
      const bytes = await this.store.readRecovery?.();
      if (!bytes) throw new Error('No before-switch recovery project is stored.');
      return bytes;
    }, { restore: true, replacement });
  }
  private replace(read: () => Promise<Uint8Array | null>, options: ReplaceOptions): Promise<void> {
    if (options.replacement?.decision === 'cancel') return Promise.resolve();
    return this.operation(async () => {
      this.assertStopped();
      const revision = this.runtime.revision();
      await withProjectArchiveMutationLock(() => this.replaceLocked(read, options, revision));
    });
  }
  private async replaceLocked(read: () => Promise<Uint8Array | null>, options: ReplaceOptions, revision: string): Promise<void> {
    this.assertRevision(revision, 'Memory changed before the replacement lock was acquired.');
    const bytes = await read();
    const legacy = bytes && options.importFile && LEGACY_ARCHIVE_MAGIC.every((byte, index) => bytes[index] === byte);
    const archive = bytes && legacy ? await decodeProjectArchive(bytes) : null;
    let document = bytes && !archive ? await decodeRc505Memory(bytes) : null;
    if (bytes && options.slot !== undefined && document?.memoryNumber !== options.slot) throw new Error('Memory slot and envelope number disagree.');
    this.assertRevision(revision, 'Memory changed while preparing the switch.');
    if (options.startup && options.slot !== undefined) {
      if (this.runtime.isPristine?.() !== true) throw new Error('Memory changed during startup.');
      if (document) return this.install(document, revision, options.slot, !options.draft);
      return this.selectEmpty(options.slot);
    }
    const incumbent = await this.capture(revision);
    let alreadyEmpty = false;
    if (!bytes && options.slot !== undefined) {
      const name = defaultMemoryName(options.slot);
      const live = await decodeProjectArchive(incumbent.archive);
      alreadyEmpty = live.tracks.every(track => !track) && live.transport.masterTrackId === null;
      const empty = alreadyEmpty ? incumbent.archive : await encodeProjectArchive({
        name, bpm: live.bpm, tracks: [null, null, null, null, null],
        transport: { ...PROJECT_ARCHIVE_DEFAULT_TRANSPORT, timeSignatureNumerator: live.transport.timeSignatureNumerator,
          timeSignatureDenominator: live.transport.timeSignatureDenominator },
      }, { version: live.version });
      document = { ...incumbent, name, memoryNumber: options.slot, archive: empty,
        extensions: { WEBRC: { ...incumbent.extensions.WEBRC, wiringV1: [], deskV1: {}, pcmManifestSha256: await projectArchiveManifestSha256(empty) } } };
    }
    if (archive && bytes) {
      // Legacy files carry PCM/transport only. Keep the incumbent authored configuration.
      const label = [...archive.name.replace(/[\u0000-\u001f\u007f]/g, '')].slice(0, 12).join('');
      document = { ...incumbent, archive: bytes, memoryNumber: null, name: label,
        extensions: { WEBRC: { ...incumbent.extensions.WEBRC, pcmManifestSha256: await projectArchiveManifestSha256(bytes) } },
        semantics: { ...incumbent.semantics, tempo: archive.bpm,
          meter: [archive.transport.timeSignatureNumerator, archive.transport.timeSignatureDenominator] } };
    }
    if (!document) throw new Error('Project could not be decoded.');
    if (this.dirty && options.replacement?.decision === 'save') {
      const saveSlot = options.replacement.saveSlot ?? this.currentNumber;
      if (saveSlot === null) throw new Error('Choose an empty Memory slot for the current project.');
      this.assertSlot(saveSlot);
      if (saveSlot === options.slot) throw new Error('Choose a save slot other than the Memory being opened.');
      if (saveSlot !== this.writableSlot && await this.store.read(saveSlot)) {
        throw new Error(`Memory ${saveSlot} is already occupied. Choose an empty slot.`);
      }
      await this.persist(saveSlot, this.currentName, incumbent, revision);
    }
    if (!options.restore) {
      const recovery = await encodeRc505Memory({ ...incumbent, memoryNumber: this.currentNumber, name: this.currentName });
      this.assertRevision(revision, 'Memory changed before recovery was secured.');
      if (this.currentNumber !== null && this.dirty && this.clearedContent !== this.contentRevision() &&
          options.slot !== undefined && !options.replacement &&
          this.currentNumber !== this.writableSlot && this.store.readDraft) {
        await this.store.recovery(recovery, this.currentNumber);
      } else await this.store.recovery(recovery);
    }
    this.assertRevision(revision, 'Memory changed before recovery was secured.');
    if (alreadyEmpty && options.slot !== undefined) {
      this.runtime.selectEmpty?.();
      return this.selectEmpty(options.slot);
    }
    await this.install(document, revision, options.slot ?? null, !options.draft && (options.slot !== undefined || (options.importFile === true && !legacy)));
    if (!bytes) this.writableSlot = null;
  }
  private selectEmpty(slot: number): void {
    this.clearedContent = null;
    this.currentNumber = slot;
    this.currentName = this.savedName = defaultMemoryName(slot);
    this.savedRevision = this.contentRevision();
    this.initialBaselineResolved = true;
    this.writableSlot = null;
  }
  private async install(document: Rc505MemoryDocument, revision: string, loadedSlot: number | null, markSaved: boolean): Promise<void> {
    const prepared = loadedSlot === null
      ? await this.runtime.prepare(document, revision)
      : await this.runtime.prepare(document, revision, 'slot');
    let committed = false;
    let failure: unknown;
    let failed = false;
    try {
      this.assertRevision(revision, 'Memory changed before commit.');
      await prepared.commit();
      committed = true;
    } catch (error) {
      committed = error instanceof Rc505MemoryCommittedError;
      failure = error; failed = true;
    }
    try { await prepared.dispose(); }
    catch (error) {
      // Cleanup must not hide the primary failure or claim that installed PCM rolled back.
      if (!failed) {
        failure = committed ? new Rc505MemoryCommittedError('Memory installed; prepared resource cleanup failed.', null, { cause: error }) : error;
        failed = true;
      }
    }
    if (committed) {
      this.clearedContent = null;
      this.currentNumber = document.memoryNumber;
      this.writableSlot = markSaved ? loadedSlot : null;
      this.initialBaselineResolved = true;
      this.currentName = document.name;
      this.savedName = document.name;
      this.savedRevision = null;
    }
    if (failed) throw failure;
    if (markSaved) {
      try { this.savedRevision = this.contentRevision(); }
      catch (error) { throw new Rc505MemoryCommittedError('Memory installed; its revision could not be confirmed.', null, { cause: error }); }
    }
  }
  public clear(slot: number): Promise<void> { return this.operation(async () => {
    this.assertSlot(slot);
    this.assertStopped();
    const revision = this.runtime.revision();
    await withProjectArchiveMutationLock(async () => {
      this.assertRevision(revision, 'Memory changed before the CLEAR lock was acquired.');
      await this.store.clear(slot);
      if (this.writableSlot === slot) this.writableSlot = null;
      if (this.currentNumber === slot) {
        this.savedRevision = null;
        // CLEAR leaves the live graph intact, but navigating away must not
        // immediately re-create the deleted slot from that same graph.
        this.clearedContent = this.contentRevision();
      }
    });
  }); }
}
