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
export function inspectBrowserAudioCapabilities(environment: {
  readonly isSecureContext?: boolean;
  readonly crossOriginIsolated?: boolean;
  readonly AudioContext?: unknown;
  readonly SharedArrayBuffer?: unknown;
  readonly AudioWorkletNode?: unknown;
  readonly navigator?: { readonly mediaDevices?: { readonly getUserMedia?: unknown } };
} = globalThis): BrowserAudioCapabilityReport {
  let outputIssue: BrowserAudioCapabilityIssue | null = null;
  if (!environment.isSecureContext) {
    outputIssue = { code: 'secure-context', message: 'Open this page through HTTPS or localhost to use Browser audio.' };
  } else if (typeof environment.AudioContext !== 'function') {
    outputIssue = { code: 'audio-context', message: 'This browser does not provide Web Audio AudioContext.' };
  } else if (!environment.crossOriginIsolated) {
    outputIssue = { code: 'origin-isolation', message: 'Browser audio requires cross-origin isolation. Serve this page with COOP same-origin and COEP require-corp.' };
  } else if (typeof environment.SharedArrayBuffer !== 'function') {
    outputIssue = { code: 'shared-buffer', message: 'SharedArrayBuffer is unavailable in this browser environment.' };
  } else if (typeof environment.AudioWorkletNode !== 'function' || !('audioWorklet' in environment.AudioContext.prototype)) {
    outputIssue = { code: 'audio-worklet', message: 'AudioWorklet is unavailable in this browser environment.' };
  }

  return {
    outputIssue,
    inputIssue: typeof environment.navigator?.mediaDevices?.getUserMedia === 'function'
      ? null : { code: 'microphone-api', message: 'Microphone capture is unavailable. Open this page in a browser that supports getUserMedia.' },
  };
}
