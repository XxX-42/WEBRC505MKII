import type { NativeAudioInterface, NativeAudioRouteCatalog } from './NativeBridgeClient';
import { nativeBridgeEndpoint } from './nativeBridgeEndpoint';

const cacheKey = () => `webrc505.native-route-catalog.v1:${nativeBridgeEndpoint()}`;

function isInterface(value: unknown): value is NativeAudioInterface {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<NativeAudioInterface>;
  return typeof item.id === 'string' && typeof item.name === 'string' &&
    (item.backend === 'ASIO' || item.backend === 'WASAPI') &&
    Number.isInteger(item.channels) && item.channels! >= 0 && item.channels! <= 256 &&
    (item.deviceId === undefined || typeof item.deviceId === 'string') &&
    (item.available === undefined || typeof item.available === 'boolean') &&
    (item.channelNames === undefined || (Array.isArray(item.channelNames) && item.channelNames.every(name => typeof name === 'string'))) &&
    (item.sampleRates === undefined || (Array.isArray(item.sampleRates) && item.sampleRates.every(rate => Number.isInteger(rate) && rate > 0)));
}

export function readNativeRouteCatalog(): NativeAudioRouteCatalog | null {
  try {
    const catalog = JSON.parse(localStorage.getItem(cacheKey()) ?? 'null') as NativeAudioRouteCatalog | null;
    if (catalog?.ok === true && Array.isArray(catalog.inputs) && Array.isArray(catalog.outputs) &&
      catalog.inputs.every(isInterface) && catalog.outputs.every(isInterface)) return catalog;
  } catch { /* Storage is optional while Native audio is connected. */ }
  return null;
}

export function saveNativeRouteCatalog(catalog: NativeAudioRouteCatalog): void {
  try { localStorage.setItem(cacheKey(), JSON.stringify(catalog)); }
  catch { /* The in-memory list remains usable without storage. */ }
}
