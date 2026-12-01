import type { AudioMode } from './AudioEngine';

const AUDIO_MODE_KEY = 'webrc505_audio_mode';

export function resolveInitialMode(): AudioMode {
  const requested = new URLSearchParams(window.location.search).get('audio');
  if (requested === 'browser' || requested === 'native') {
    rememberAudioMode(requested);
    return requested;
  }
  try {
    return localStorage.getItem(AUDIO_MODE_KEY) === 'native' ? 'native' : 'browser';
  } catch {
    return 'browser';
  }
}

export function rememberAudioMode(mode: AudioMode): void {
  try { localStorage.setItem(AUDIO_MODE_KEY, mode); }
  catch { /* An explicit URL still selects the backend when storage is unavailable. */ }
}
