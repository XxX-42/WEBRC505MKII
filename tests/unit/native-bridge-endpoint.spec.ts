import { afterEach, describe, expect, it, vi } from 'vitest';
import { nativeBridgeEndpoint } from '../../src/audio/nativeBridgeEndpoint';

describe('Native bridge endpoint isolation', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('isolates E2E from the default production bridge', () => {
    vi.stubEnv('VITE_RC505_NATIVE_HOST_PORT', undefined);
    expect(nativeBridgeEndpoint('e2e')).toBe('http://127.0.0.1:18755');
    for (const mode of ['production', 'development', 'test', '']) {
      expect(nativeBridgeEndpoint(mode)).toBe('http://127.0.0.1:17755');
    }
  });

  it('connects an isolated preview to its host and keeps the test endpoint fixed', () => {
    vi.stubEnv('VITE_RC505_NATIVE_HOST_PORT', '18763');
    expect(nativeBridgeEndpoint('production')).toBe('http://127.0.0.1:18763');
    expect(nativeBridgeEndpoint('e2e')).toBe('http://127.0.0.1:18755');
    vi.stubEnv('VITE_RC505_NATIVE_HOST_PORT', '17755/path');
    expect(() => nativeBridgeEndpoint('production')).toThrow('Native host port');
  });
});
