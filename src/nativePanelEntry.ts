import { resolveInitialMode } from './audio/audioMode';

// Normalize before the desk, transport and audio settings read their startup flags.
// Updating the current history entry avoids a second mount or audio connection.
if (resolveInitialMode({ remember: false }) === 'native') {
  const url = new URL(window.location.href);
  url.searchParams.set('audio', 'native');
  url.searchParams.set('ui', 'classic');
  url.searchParams.set('wiring', '1');
  if (url.href !== window.location.href) history.replaceState(history.state, '', url);
}
