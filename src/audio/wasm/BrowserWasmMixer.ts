import { loadCppDspModule } from './cppFxWorklet';

export async function createBrowserWasmMixers(context: AudioContext): Promise<{
  tracks: AudioWorkletNode;
  buses: AudioWorkletNode;
  master: AudioWorkletNode;
}> {
  const [module] = await Promise.all([
    loadCppDspModule(),
    context.audioWorklet.addModule(`${import.meta.env.BASE_URL}worklets/rc505-cpp-wasm-mixer.js`),
  ]);
  const stereo: AudioWorkletNodeOptions = {
    channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers', processorOptions: { module },
  };
  const tracks = new AudioWorkletNode(context, 'rc505-cpp-wasm-track-mixer', {
    ...stereo, numberOfInputs: 5, numberOfOutputs: 5, outputChannelCount: [2, 2, 2, 2, 2],
  });
  let master: AudioWorkletNode | undefined;
  let buses: AudioWorkletNode | undefined;
  try {
    buses = new AudioWorkletNode(context, 'rc505-cpp-wasm-track-buses', {
      ...stereo, numberOfInputs: 10, numberOfOutputs: 2, outputChannelCount: [2, 2],
    });
    master = new AudioWorkletNode(context, 'rc505-cpp-wasm-master-mixer', {
      ...stereo, numberOfInputs: 3, numberOfOutputs: 1, outputChannelCount: [2],
    });
    await Promise.all([waitForMixer(tracks), waitForMixer(buses), waitForMixer(master)]);
    return { tracks, buses, master };
  } catch (error) {
    disposeBrowserWasmMixer(tracks);
    if (buses) disposeBrowserWasmMixer(buses);
    if (master) disposeBrowserWasmMixer(master);
    throw error;
  }
}

export function disposeBrowserWasmMixer(node: AudioWorkletNode): void {
  node.onprocessorerror = null;
  node.port.postMessage({ type: 'dispose' });
  node.disconnect();
  node.port.close();
}

function waitForMixer(node: AudioWorkletNode): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = (error?: Error) => {
      window.clearTimeout(timer);
      node.port.onmessage = null;
      node.onprocessorerror = null;
      if (error) reject(error);
      else resolve();
    };
    const timer = window.setTimeout(() => finish(new Error('Browser WASM mixer did not initialize.')), 3000);
    node.port.onmessage = ({ data }) => {
      if (data?.type === 'ready' && data.backend === 'cpp-wasm') finish();
    };
    node.onprocessorerror = () => finish(new Error('Browser WASM mixer could not start.'));
  });
}
