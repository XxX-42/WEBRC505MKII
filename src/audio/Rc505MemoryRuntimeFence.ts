import type { Rc505MemoryRuntime } from './Rc505Memory';

export interface Rc505MemoryRuntimeContext {
  /** Must change on mode switches, including a switch away and back. */
  revision(): string;
  active(): boolean;
  /** Blocks backend replacement until the prepared transaction is disposed. */
  acquire(): () => void;
}

export function fenceRc505MemoryRuntime(runtime: Rc505MemoryRuntime, context: Rc505MemoryRuntimeContext): Rc505MemoryRuntime {
  const revision = () => JSON.stringify([context.revision(), context.active(), runtime.revision()]);
  const inactive = { allowed: false, reason: 'This Memory belongs to an inactive audio backend.' };
  const assert = (expected: string) => {
    if (!context.active() || revision() !== expected) throw new Error('Audio backend changed during Memory operation; switch canceled.');
  };
  return {
    hostId: runtime.hostId,
    revision,
    contentRevision: () => runtime.contentRevision?.() ?? runtime.revision(),
    isPristine: () => context.active() ? runtime.isPristine?.() ?? null : null,
    canSwitch: () => context.active() ? runtime.canSwitch() : inactive,
    canExport: () => context.active() ? runtime.canExport?.() ?? runtime.canSwitch() : inactive,
    capture: async (exportOnly = false) => {
      const expected = revision();
      assert(expected);
      const document = await (exportOnly ? runtime.capture(true) : runtime.capture());
      assert(expected);
      return document;
    },
    prepare: async (document, expected, source) => {
      assert(expected);
      const rawRevision = runtime.revision();
      const release = context.acquire();
      let prepared: Awaited<ReturnType<Rc505MemoryRuntime['prepare']>> | undefined;
      try { prepared = await runtime.prepare(document, rawRevision, source); assert(expected); }
      catch (error) { try { await prepared?.dispose(); } finally { release(); } throw error; }
      let disposed = false;
      return {
        commit: async () => { if (disposed) throw new Error('Memory candidate is disposed.'); assert(expected); await prepared!.commit(); },
        dispose: async () => {
          if (disposed) return;
          disposed = true;
          try { await prepared!.dispose(); } finally { release(); }
        },
      };
    },
  };
}
