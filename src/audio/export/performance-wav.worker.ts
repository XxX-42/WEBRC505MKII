import { encodeWav } from './wavEncoder';
import type { PerformanceWavRequest, PerformanceWavResponse } from './BrowserPerformanceRecorder';

const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<PerformanceWavRequest>) => void) | null;
  postMessage(message: PerformanceWavResponse): void;
};

scope.onmessage = ({ data }) => {
  try {
    const { pcm, capacity, frames, sampleRate } = data;
    if (!Number.isSafeInteger(frames) || frames <= 0 || frames > capacity || pcm.byteLength !== capacity * 8) {
      throw new Error('Invalid performance PCM frame count.');
    }
    const left = new Float32Array(pcm, 0, frames);
    const right = new Float32Array(pcm, capacity * Float32Array.BYTES_PER_ELEMENT, frames);
    const wav = encodeWav([left, right], { sampleRate, format: 'pcm16' });
    // Encode the existing shared PCM directly. No PCM copy crosses the worker
    // port, and the main thread only receives the completed file.
    scope.postMessage({ blob: new Blob([wav.buffer as ArrayBuffer], { type: 'audio/wav' }) });
  } catch (error) {
    scope.postMessage({ error: error instanceof Error ? error.message : 'Performance WAV export failed.' });
  }
};
