import { expect, test } from '@playwright/test';
import { lcdScreen } from './uiHelpers';

test('the existing panel controls reach software tools without starting audio or opening the microphone', async ({ page }) => {
  await page.addInitScript(() => {
    const devices = navigator.mediaDevices;
    if (!devices) return;
    const getUserMedia = devices.getUserMedia.bind(devices);
    devices.getUserMedia = (...args) => {
      document.documentElement.dataset.micRequested = 'true';
      return getUserMedia(...args);
    };
  });
  await page.goto('/?audio=browser&ui=classic');
  const lcd = lcdScreen(page);
  const next = page.getByRole('button', { name: 'Next display page', exact: true });
  const exit = page.getByRole('button', { name: 'Exit current page', exact: true });
  await page.locator('[data-panel-control="menu"]').click();
  for (let i = 0; i < 3; i++) await next.click();
  const groups = [
    { id: 'start-here', fields: ['onboarding-demo', 'onboarding-record'] },
    { id: 'project', fields: ['project-import', 'project-export', 'project-recover'] },
    { id: 'performance', fields: ['performance-start', 'performance-stop', 'performance-export'] },
    { id: 'native-load', fields: [] },
  ];
  for (const [index, group] of groups.entries()) {
    const entry = lcd.locator('[data-root-item]').nth(index);
    await expect(entry).toHaveAttribute('data-root-item', group.id);
    await page.locator(`[data-panel-control="screen-encoder-${index + 1}"]`).press('Enter');
    await expect(lcd).toHaveAttribute('data-classic-screen', `editor-${group.id}`);
    const header = await lcd.locator('.lcd-row.top').innerText();
    const total = Number(/\d+\s*\/\s*(\d+)/.exec(header)?.[1] ?? 1);
    const found = new Set<string>();
    for (let number = 1; number <= total; number++) {
      for (const key of group.fields) {
        const action = lcd.getByTestId(`lcd-field-${key}`);
        if (await action.isVisible()) found.add(key);
      }
      if (number < total) await next.click();
    }
    expect([...found].sort()).toEqual([...group.fields].sort());
    await exit.click();
    await expect(lcd).toHaveAttribute('data-classic-screen', 'menu-root');
  }
  await expect(page.locator('html')).not.toHaveAttribute('data-mic-requested', 'true');
  await expect(page.getByTestId('start-audio')).toHaveText('START AUDIO');
});
