import { expect, test } from '@playwright/test';

test('dragging over webpage labels does not select them and settings inputs stay editable', async ({ page }) => {
  await page.goto('/?audio=browser&ui=classic');
  const status = page.locator('.status-label');
  await expect(status).toBeVisible();
  const area = (await status.boundingBox())!;
  await page.mouse.move(area.x + 2, area.y + area.height / 2);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width - 2, area.y + area.height / 2, { steps: 8 });
  await page.mouse.up();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('');
  await expect(page.getByTestId('rc505-lcd-screen')).toHaveCSS('user-select', 'none');

  await page.locator('.app-menu summary').click();
  await page.getByRole('button', { name: 'AUDIO SETTINGS', exact: true }).click();
  const offset = page.getByRole('spinbutton', { name: 'OFFSET (MS)' });
  await expect(offset).toHaveCSS('user-select', 'text');
  await offset.fill('10');
  await expect(offset).toHaveValue('10');
});
