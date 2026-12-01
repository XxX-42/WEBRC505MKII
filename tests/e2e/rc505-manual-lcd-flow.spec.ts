import { expect, test, type Page } from '@playwright/test';
import { startBrowserAudio } from './uiHelpers';

const lcd = (page: Page) => page.getByTestId('rc505-lcd-screen');
const button = (page: Page, name: string) => page.locator(`[data-panel-control="${name}"]`);
async function chord(page: Page) {
  await button(page, 'exit').dispatchEvent('pointerdown', { pointerId: 41, pointerType: 'touch', button: 0, isPrimary: true });
  await button(page, 'enter').dispatchEvent('pointerdown', { pointerId: 42, pointerType: 'touch', button: 0, isPrimary: false });
  await button(page, 'enter').dispatchEvent('pointerup', { pointerId: 42, pointerType: 'touch', button: 0, isPrimary: false });
  await button(page, 'exit').dispatchEvent('pointerup', { pointerId: 41, pointerType: 'touch', button: 0, isPrimary: true });
}
test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/?audio=browser&ui=classic');
  await startBrowserAudio(page);
});
test('manual MENU and LOOP navigation', async ({ page }) => {
  await button(page, 'menu').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'menu-root');
  await button(page, 'screen-encoder-3').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'mixer-inputs');
  await button(page, 'exit').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'menu-root');
  await button(page, 'exit').click();
  await button(page, 'loop').click();
  await expect(lcd(page)).toContainText('REC');
  await button(page, 'page-next').click();
  await expect(lcd(page)).toContainText('RHYTHM');
  await button(page, 'page-prev').click();
  await button(page, 'screen-encoder-2').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'editor-rec');
  await button(page, 'exit').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'loop-root');
});
test('manual TRACK page navigation and LOOP track selection', async ({ page }) => {
  await page.locator('[data-track-id="1"] [data-track-control="select"]').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'editor-track');
  await expect(lcd(page).locator('.lcd-row.top')).toContainText('TRACK 1');
  const first = await lcd(page).innerText();
  await button(page, 'page-next').click();
  await expect.poll(() => lcd(page).innerText()).not.toBe(first);
  await button(page, 'loop').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'editor-track');
  await expect(lcd(page).locator('.lcd-row.top')).toContainText('TRACK 2');
  await button(page, 'exit').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'memory-number');
});
test('manual RHYTHM EDIT enters the trigger page via PAGE', async ({ page }) => {
  await button(page, 'rhythm-edit').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'editor-rhythm');
  await expect(lcd(page)).toContainText('GENRE');
  await button(page, 'page-next').click();
  await expect(lcd(page)).toContainText('START TRIG');
});
for (const encoder of [1, 2, 3, 4]) {
  test(`manual WRITE chooser knob ${encoder} can cancel`, async ({ page }) => {
    await chord(page);
    await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'memory-choose');
    await button(page, `screen-encoder-${encoder}`).click();
    await expect(lcd(page)).toHaveAttribute('data-classic-screen', encoder <= 2 ? 'memory-write' : 'memory-clear');
    await button(page, 'exit').click();
    await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'memory-number');
  });
}
