import { expect, type Page } from '@playwright/test';

/** Hold a single live edit before the simulator can ACK it. Status polling stays live. */
export async function holdPhaserWrite(page: Page, path: 'input' | 'track') {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const url = '**/v1/native-fx/catalog-slot';
  const request = page.waitForRequest(req => {
    if (!req.url().endsWith('/v1/native-fx/catalog-slot') || req.method() !== 'POST') return false;
    const body = req.postDataJSON();
    return body.path === path && body.slot === 'A' && body.effectId === 'phaser';
  });
  await page.route(url, async route => {
    await gate;
    await route.continue();
  }, { times: 1 });
  return { release, request };
}

export const slotStatus = (page: Page, path: 'input' | 'track') => page.evaluate(async target => {
  const { AudioEngine } = await import('/src/audio/AudioEngine.ts');
  return AudioEngine.getInstance().getNativeCatalogFxSlotStatus(target, 0);
}, path);

export async function expectPhaserApplied(page: Page, path: 'input' | 'track') {
  await expect.poll(() => slotStatus(page, path)).toMatchObject({
    acknowledged: true, acknowledgedEffectId: 'phaser', appliedBypassed: false,
    pendingRestart: false, pendingApply: false, error: '',
  });
}
