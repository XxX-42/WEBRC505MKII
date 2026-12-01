import { expect, test } from '@playwright/test';

for (const scenario of [
  { name: 'Web Audio', missing: 'AudioContext', hint: /AudioContext/ },
  { name: 'shared memory', missing: 'SharedArrayBuffer', hint: /SharedArrayBuffer/ },
  { name: 'isolation headers', missing: 'crossOriginIsolated', hint: /COOP.*COEP/ },
  { name: 'secure context', missing: 'isSecureContext', hint: /HTTPS or localhost/ },
] as const) {
  test(`Browser startup explains missing ${scenario.name} before panel initialization`, async ({ page }) => {
    const uncaught: string[] = [];
    page.on('pageerror', (error) => uncaught.push(error.message));
    await page.addInitScript((missing) => {
      Object.defineProperty(window, missing, { configurable: true, value: undefined });
      // Without isolation or a secure page Chromium also hides SharedArrayBuffer.
      if (missing === 'crossOriginIsolated' || missing === 'isSecureContext') {
        Object.defineProperty(window, 'SharedArrayBuffer', { configurable: true, value: undefined });
      }
    }, scenario.missing);
    await page.goto('/?audio=browser&ui=classic');
    await expect(page.getByRole('alert')).toContainText(scenario.hint);
    expect(uncaught).toEqual([]);
  });
}

test('a missing microphone API leaves the five-track Browser panel and output available', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: undefined });
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.dataset.panelMountedAtLoad = String(Boolean(document.querySelector('.app-root')));
    }, { once: true });
  });
  await page.goto('/?audio=browser&ui=classic');
  expect(await page.locator('html').getAttribute('data-panel-mounted-at-load')).toBe('true');
  await page.getByRole('button', { name: 'START AUDIO' }).click();
  await expect(page.locator('[data-panel-control="record-play"]')).toHaveCount(5);
  await expect(page.getByRole('alert')).toContainText('getUserMedia');
  await expect(page.getByTestId('start-audio')).toHaveText('CONNECT INPUT');
});

test('a missing browser AudioContext still opens the Native panel', async ({ page }) => {
  await page.route(/:(?:17755|18755)\//, (route) => route.abort());
  await page.addInitScript(() => {
    Object.defineProperty(window, 'AudioContext', { configurable: true, value: undefined });
  });
  await page.goto('/?audio=native&ui=classic');
  await expect(page.locator('[data-panel-control="record-play"]')).toHaveCount(5);
  await expect(page.locator('.top-status-strip')).toContainText('NATIVE');
});
