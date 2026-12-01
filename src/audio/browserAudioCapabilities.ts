export type BrowserAudioCapabilityCode =
  | 'secure-context'
  | 'audio-context'
  | 'audio-worklet'
  | 'origin-isolation'
  | 'shared-buffer'
  | 'microphone-api';

export interface BrowserAudioCapabilityIssue {
  readonly code: BrowserAudioCapabilityCode;
  readonly message: string;
}

export interface BrowserAudioCapabilityReport {
  readonly outputIssue: BrowserAudioCapabilityIssue | null;
  readonly inputIssue: BrowserAudioCapabilityIssue | null;
}

/** Inspect capabilities without constructing a context, opening a device, or asking for permission. */
export function inspectBrowserAudioCapabilities(): BrowserAudioCapabilityReport {
  let outputIssue: BrowserAudioCapabilityIssue | null = null;
  if (!globalThis.isSecureContext) {
    outputIssue = { code: 'secure-context', message: 'Open this page through HTTPS or localhost to use Browser audio.' };
  } else if (typeof AudioContext !== 'function') {
    outputIssue = { code: 'audio-context', message: 'This browser does not provide Web Audio AudioContext.' };
  } else if (!globalThis.crossOriginIsolated) {
    outputIssue = { code: 'origin-isolation', message: 'Browser audio requires cross-origin isolation. Serve this page with COOP same-origin and COEP require-corp.' };
  } else if (typeof SharedArrayBuffer !== 'function') {
    outputIssue = { code: 'shared-buffer', message: 'SharedArrayBuffer is unavailable in this browser environment.' };
  } else if (typeof AudioWorkletNode !== 'function' || !('audioWorklet' in AudioContext.prototype)) {
    outputIssue = { code: 'audio-worklet', message: 'AudioWorklet is unavailable in this browser environment.' };
  }

  return {
    outputIssue,
    inputIssue: typeof globalThis.navigator?.mediaDevices?.getUserMedia === 'function'
      ? null : { code: 'microphone-api', message: 'Microphone capture is unavailable. Open this page in a browser that supports getUserMedia.' },
  };
}
