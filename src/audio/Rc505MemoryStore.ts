import type { Rc505MemoryPersistence } from './Rc505Memory';

/** Separate namespace; legacy ProjectMemory data and codecs are never modified. */
export class Rc505MemoryStore implements Rc505MemoryPersistence {
  private database: Promise<IDBDatabase> | null = null;
  private readonly draftPrefix: string;
  constructor(mode: 'browser' | 'native') {
    this.draftPrefix = mode === 'native' ? 'draft:' : 'browser-draft:';
  }
  private open(): Promise<IDBDatabase> {
    if (!this.database) this.database = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('webrc505-semantic-memory', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('memories');
        request.result.createObjectStore('recovery');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('Semantic Memory storage is blocked by another page.'));
    }).catch((error: unknown) => { this.database = null; throw error; });
    return this.database;
  }
  private slot(slot: number): void { if (!Number.isInteger(slot) || slot < 1 || slot > 99) throw new RangeError('Memory number must be 01–99.'); }
  private async put(store: string, key: IDBValidKey, bytes: Uint8Array | null, draftSlot?: number): Promise<void> {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(store === 'memories' ? ['memories', 'recovery'] : store, 'readwrite');
      if (bytes) tx.objectStore(store).put(bytes.slice(), key); else tx.objectStore(store).delete(key);
      if (store === 'memories') tx.objectStore('recovery').delete(this.draftPrefix + key);
      if (draftSlot !== undefined && bytes) tx.objectStore('recovery').put(bytes, this.draftPrefix + draftSlot);
      tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error ?? new Error('Memory transaction aborted.'));
    });
  }
  public async read(slot: number): Promise<Uint8Array | null> {
    this.slot(slot);
    return this.get('memories', slot);
  }
  public readDraft(slot: number): Promise<Uint8Array | null> {
    this.slot(slot);
    return this.get('recovery', this.draftPrefix + slot);
  }
  private async get(store: string, key: IDBValidKey): Promise<Uint8Array | null> {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(store, 'readonly');
      const request = tx.objectStore(store).get(key);
      let bytes: Uint8Array | null = null;
      request.onsuccess = () => { if (request.result !== undefined) {
        if (!(request.result instanceof Uint8Array)) { tx.abort(); return; }
        bytes = request.result.slice();
      } };
      tx.oncomplete = () => resolve(bytes); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error ?? new Error('Corrupt Memory record.'));
    });
  }
  public write(slot: number, bytes: Uint8Array): Promise<void> { this.slot(slot); return this.put('memories', slot, bytes); }
  public recovery(bytes: Uint8Array, draftSlot?: number): Promise<void> {
    if (draftSlot !== undefined) this.slot(draftSlot);
    return this.put('recovery', 'before-switch', bytes, draftSlot);
  }
  public clear(slot: number): Promise<void> { this.slot(slot); return this.put('memories', slot, null); }
  public async hasRecovery(): Promise<boolean> {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const tx = database.transaction('recovery', 'readonly');
      const request = tx.objectStore('recovery').count('before-switch');
      tx.oncomplete = () => resolve(request.result === 1);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('Recovery lookup aborted.'));
    });
  }
  public async readRecovery(): Promise<Uint8Array | null> {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const tx = database.transaction('recovery', 'readonly');
      const request = tx.objectStore('recovery').get('before-switch');
      let result: Uint8Array | null = null;
      request.onsuccess = () => { if (request.result instanceof Uint8Array) result = request.result.slice(); };
      tx.oncomplete = () => resolve(result); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
    });
  }
}
