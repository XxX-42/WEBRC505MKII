import { ref, watch } from 'vue';

const zoomKey = 'webrc505.panel-zoom.v1';

export function readPanelZoom(): number | null {
  try {
    const value = Number(localStorage.getItem(zoomKey));
    if (value >= 0.8 && value <= 1.2) return value;
  } catch { /* Storage may be disabled. */ }
  return null;
}

export function savePanelZoom(value: number | null): void {
  try {
    if (value === null) localStorage.removeItem(zoomKey);
    else localStorage.setItem(zoomKey, String(value));
  } catch { /* Keep zoom usable for this page. */ }
}

function panelChoice<T extends string>(key: string, fallback: T, alternative: T) {
  let value = fallback;
  try {
    if (localStorage.getItem(key) === alternative) value = alternative;
  } catch { /* Use defaults in private mode. */ }
  const choice = ref(value);
  watch(choice, next => {
    try { localStorage.setItem(key, next); }
    catch { /* A blocked preference should not interrupt the session. */ }
  });
  return choice;
}

export const powerLight = panelChoice('webrc505.power-light.v1', 'symbol', 'ring');
