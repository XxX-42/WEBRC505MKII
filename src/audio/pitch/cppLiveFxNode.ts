const PROCESSOR_NAME = 'rc505-cpp-wasm-pitch';
const RPC_TIMEOUT_MS = 10_000;

export interface ConnectedPitchBackend extends AudioWorkletNode {
  wasmHeapBytes(): Promise<unknown>;
  disposeWasmMemory(): Promise<unknown>;
  latency(): Promise<unknown>;
  schedule(change: Record<string, unknown>): Promise<unknown>;
}

interface PitchReady {
  heapBytes: number;
  latencySamples: number;
}

interface PitchReply {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

let compiled: Promise<WebAssembly.Module> | undefined;
const registered = new WeakMap<BaseAudioContext, Promise<void>>();

async function loadModule(context: BaseAudioContext): Promise<WebAssembly.Module> {
  const worklets = `${import.meta.env.BASE_URL}worklets/`;
  compiled ??= (async () => {
    const response = await fetch(`${worklets}rc505-browser-pitch.wasm`);
    if (!response.ok) throw new Error(`C++ pitch WASM download failed (HTTP ${response.status})`);
    return WebAssembly.compile(await response.arrayBuffer());
  })().catch(error => {
    compiled = undefined;
    throw error;
  });
  let registration = registered.get(context);
  if (!registration) {
    registration = context.audioWorklet.addModule(`${worklets}${PROCESSOR_NAME}.js`).catch(error => {
      registered.delete(context);
      throw error;
    });
    registered.set(context, registration);
  }
  const [module] = await Promise.all([compiled, registration]);
  return module;
}

export async function createCppLiveFxNode(context: BaseAudioContext, channels: 1 | 2): Promise<ConnectedPitchBackend> {
  const module = await loadModule(context);
  const node = new AudioWorkletNode(context, PROCESSOR_NAME, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [channels],
    channelCount: channels,
    channelCountMode: 'explicit',
    channelInterpretation: 'speakers',
    processorOptions: { module, channels },
  });
  let resolveReady: (value: PitchReady) => void;
  let rejectReady: (reason: Error) => void;
  const ready = new Promise<PitchReady>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const startupTimer = setTimeout(() => rejectReady(new Error('C++ pitch worklet initialization timed out')), RPC_TIMEOUT_MS);
  const pending = new Map<number, PitchReply>();
  let nextId = 0;
  let failure: Error | null = null;
  const rejectPending = (error: Error): void => {
    failure = error;
    clearTimeout(startupTimer);
    rejectReady(error);
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    pending.clear();
  };
  node.port.onmessage = ({ data }) => {
    if (data?.type === 'ready') {
      clearTimeout(startupTimer);
      resolveReady(data);
    } else if (data?.type === 'initialization-failed') {
      rejectPending(new Error(data.error));
    } else if (data?.type === 'reply') {
      const request = pending.get(data.id);
      if (!request) return;
      clearTimeout(request.timer);
      pending.delete(data.id);
      if (data.error) request.reject(new Error(data.error));
      else request.resolve(data.value);
    }
  };
  node.addEventListener('processorerror', () => rejectPending(new Error('C++ pitch AudioWorklet processor failed')));
  const request = (type: 'schedule' | 'dispose', point?: Record<string, unknown>): Promise<unknown> => {
    if (failure && type !== 'dispose') return Promise.reject(failure);
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`C++ pitch ${type} request timed out`));
      }, RPC_TIMEOUT_MS);
      pending.set(id, { timer, resolve, reject });
      try {
        node.port.postMessage({ type, id, point });
      } catch (cause) {
        clearTimeout(timer);
        pending.delete(id);
        reject(cause);
      }
    });
  };

  // Return the node before its readiness ACK so the existing WASM lease
  // manager can release the instance on startup failure as well as success.
  return Object.assign(node, {
    wasmHeapBytes: () => ready.then(value => value.heapBytes),
    latency: () => ready.then(value => value.latencySamples / context.sampleRate),
    schedule: (point: Record<string, unknown>) => request('schedule', point),
    disposeWasmMemory: () => request('dispose'),
  });
}
