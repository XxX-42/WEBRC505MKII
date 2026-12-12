import type { Page } from '@playwright/test';
import { startBrowserAudio } from './uiHelpers';

declare global {
  interface Window {
    __rc505JsCapture: {
      engine: import('../../src/audio/AudioEngine').AudioEngine;
      TrackAudio: typeof import('../../src/audio/TrackAudio').TrackAudio;
      transport: import('../../src/core/Transport').Transport;
    };
  }
}

/** For tests inspecting JS-only capture sessions, PCM buffers and the Transport grid. */
export async function startJsCapture(page: Page, ui: 'classic' | 'tech' = 'classic') {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(2_000));
  await page.goto(`/?audio=browser&ui=${ui}&transport=js&dsp=js`);
  await startBrowserAudio(page);
  await page.evaluate(async () => {
    // After a Vite update the mounted app uses timestamped module URLs.
    // Importing a bare path would create a second, disconnected singleton.
    const resources = performance.getEntriesByType('resource');
    const mountedModule = (path: string) => {
      const url = resources.find(entry => new URL(entry.name).pathname === path)?.name;
      if (!url) throw new Error(`The running Browser app did not load ${path}`);
      return import(url);
    };
    const [{ AudioEngine }, { TrackAudio }, { Transport }] = await Promise.all([
      mountedModule('/src/audio/AudioEngine.ts'),
      mountedModule('/src/audio/TrackAudio.ts'),
      mountedModule('/src/core/Transport.ts'),
    ]);
    const engine = AudioEngine.getInstance();
    if (engine.getMode() !== 'browser' || !engine.getUiStatus().ready || engine.tracks[0]?.engine?.wasmRack) {
      throw new Error('Expected the mounted, ready JS capture engine.');
    }
    window.__rc505JsCapture = { engine, TrackAudio, transport: Transport.getInstance() };
  });
}
