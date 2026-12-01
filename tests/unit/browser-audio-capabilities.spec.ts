import { describe, expect, it, vi } from 'vitest';
import { inspectBrowserAudioCapabilities } from '../../src/audio/browserAudioCapabilities';

class SupportedAudioContext {
  constructor() { throw new Error('Capability inspection must not construct an AudioContext.'); }
  get audioWorklet() { throw new Error('Capability inspection must not invoke the AudioWorklet getter.'); }
}

const getUserMedia = vi.fn();
const supportedBrowser = {
  isSecureContext: true,
  crossOriginIsolated: true,
  AudioContext: SupportedAudioContext,
  AudioWorkletNode: class {},
  SharedArrayBuffer,
  navigator: { mediaDevices: { getUserMedia } },
};

describe('Browser audio capability inspection', () => {
  it('finds output and input without constructing audio or requesting a stream', () => {
    expect(inspectBrowserAudioCapabilities(supportedBrowser)).toEqual({ outputIssue: null, inputIssue: null });
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it.each([
    ['isSecureContext', false, 'secure-context'],
    ['crossOriginIsolated', false, 'origin-isolation'],
    ['SharedArrayBuffer', undefined, 'shared-buffer'],
    ['AudioContext', undefined, 'audio-context'],
    ['AudioWorkletNode', undefined, 'audio-worklet'],
  ])('identifies the missing %s output requirement', (feature, value, code) => {
    expect(inspectBrowserAudioCapabilities({ ...supportedBrowser, [feature]: value }).outputIssue)
      .toMatchObject({ code, message: expect.any(String) });
  });

  it('leaves output usable when only the microphone API is missing', () => {
    expect(inspectBrowserAudioCapabilities({ ...supportedBrowser, navigator: {} })).toMatchObject({
      outputIssue: null, inputIssue: { code: 'microphone-api' },
    });
  });
});
