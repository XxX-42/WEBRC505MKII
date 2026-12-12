export type AudioMode = 'native' | 'browser';
export const AUDIO_MODE_KEY = 'webrc505_audio_mode';

export function resolveInitialMode({ remember = true } = {}): AudioMode {
  const requested = new URLSearchParams(window.location.search).get('audio');
  if (requested === 'browser' || requested === 'native') {
    if (remember) localStorage.setItem(AUDIO_MODE_KEY, requested);
    return requested;
  }
  return localStorage.getItem(AUDIO_MODE_KEY) === 'browser' ? 'browser' : 'native';
}
