import { expect, type Page } from '@playwright/test';
import { startJsCapture } from './jsCaptureFixture';
import { startBrowserAudio } from './uiHelpers';

/** Classic is the only shell. Exercise the original detailed FX component
 * against the running JS engine without simulating a Tech style switch. */
export async function openLegacyFx(page: Page, reload = false) {
  if (reload) {
    await page.reload();
    await startBrowserAudio(page);
  } else {
    await startJsCapture(page);
  }
  await expect(page.locator('.app-root')).toHaveAttribute('data-ui-style', 'classic');
  await page.evaluate(async () => {
    const { createApp } = await import('/tests/e2e/vueFixture.ts');
    const { default: TopPanel } = await import('/src/components/TopPanel.vue');
    const host = document.body.appendChild(document.createElement('div'));
    host.style.cssText = 'position:fixed;inset:0;z-index:10000;overflow:auto;background:#111';
    createApp(TopPanel).mount(host);
  });
  const panel = page.locator('.top-panel');
  await expect(panel).toBeVisible();
  return panel;
}
