import { expect, test, type Page } from '@playwright/test';
import { startBrowserAudio } from './uiHelpers';

const key = (page: Page, control: string) => page.locator(`[data-panel-control="${control}"]`);
const encoder = (page: Page, index: number) => key(page, `screen-encoder-${index}`);
const lcd = (page: Page) => page.getByTestId('rc505-lcd-screen');
const track = (page: Page, id: number) => page.locator(`[data-track-id="${id}"]`);
const record = (page: Page, id: number) => track(page, id).locator('[data-panel-control="record-play"]');

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(2000));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/?audio=browser&ui=classic');
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'memory-number');
});

test('LOOP K1 selects the track and plain Play EXIT locates it without navigating', async ({ page }) => {
  await key(page, 'loop').click();
  await encoder(page, 1).press('ArrowUp');
  await encoder(page, 1).press('ArrowUp');
  await expect(lcd(page).locator('.lcd-loop-target')).toHaveText('TRK3');
  await encoder(page, 1).click();
  await expect(lcd(page).locator('.lcd-row.top')).toContainText('TRACK 3');
  await key(page, 'exit').click();
  await key(page, 'exit').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'memory-number');
  await key(page, 'tap-tempo').click();
  await key(page, 'exit').click();
  const stop = track(page, 3).locator('.stop-disc');
  await expect(stop).not.toHaveClass(/locate-track/);
  await key(page, 'exit').click();
  await expect(stop).toHaveClass(/locate-track/);
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'memory-number');
  await expect(page.getByTestId('panel-feedback')).toHaveText('CURRENT TRACK 3');
});

test('LOOP PLAY has three pages with paired rotary and push controls on the track list page', async ({ page }, info) => {
  await key(page, 'loop').click();
  await encoder(page, 3).click();
  await expect(lcd(page)).toHaveAttribute('data-page-counter', '1/3');
  for (const field of ['play-track-change', 'play-current-track', 'play-fade-in', 'play-fade-out']) {
    await expect(lcd(page).locator(`[data-field-key="${field}"]`)).toHaveCount(1);
  }
  await key(page, 'page-next').click();
  await expect(lcd(page)).toHaveAttribute('data-page-counter', '2/3');
  const start = lcd(page).locator('[data-play-track-group="0"]');
  const stop = lcd(page).locator('[data-play-track-group="1"]');
  for (const [left, right, group] of [[1, 2, start], [3, 4, stop]] as const) {
    await encoder(page, left).press('ArrowUp');
    await encoder(page, right).press('ArrowUp');
    await expect(group).toHaveAttribute('data-selected-track', '3');
    await encoder(page, right).click();
    await expect(group).toContainText('OFF');
    await encoder(page, left).click();
    await expect(group).toContainText('ON');
  }
  await lcd(page).screenshot({ path: info.outputPath('loop-play-all-tracks.png') });
  await key(page, 'page-next').click();
  await key(page, 'page-next').click();
  await expect(lcd(page)).toHaveAttribute('data-page-counter', '3/3');
  for (const field of ['play-loop-length', 'play-speed-change', 'play-sync-adjust']) {
    await expect(lcd(page).locator(`[data-field-key="${field}"]`)).toHaveCount(1);
  }
});

test('QUICK CLEAR defaults on and double-click only clears the chosen track', async ({ page }) => {
  const stop = track(page, 1).locator('.stop-disc');
  const select = (id: number) => track(page, id).locator('[data-track-control="select"]');
  for (const id of [1, 2]) {
    await record(page, id).click();
    await record(page, id).click();
    await expect(select(id)).toHaveAttribute('data-led-on', 'true');
  }
  await stop.dblclick();
  await expect(select(1)).toHaveAttribute('data-led-on', 'false');
  await expect(select(2)).toHaveAttribute('data-led-on', 'true');
});

test('QUICK CLEAR flashes the central lamp for three 120 ms phases and keeps the outer indicator dark', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('webrc505_classic_loop_status_colors_v1', JSON.stringify({
    rec: 'red', play: 'green', dub: 'yellow', stop: 'off', blank: 'cyan',
  })));
  await page.clock.install();
  await page.reload();
  const first = record(page, 1);
  const second = record(page, 2);
  const halo = track(page, 1).locator('.halo-layer');
  const readLamp = (id: number) => record(page, id).evaluate((button) => [
    button.getAttribute('data-led-on'), button.getAttribute('data-led-color'),
  ]);
  await expect(first).toHaveAttribute('data-led-color', 'cyan');
  for (const button of [first, second]) {
    await button.click();
    await button.click();
  }
  await expect(halo).toHaveAttribute('data-indicator-pattern', 'measure-position');
  const playing = await readLamp(2);
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 500);
  await track(page, 1).locator('.stop-disc').dispatchEvent('dblclick');

  const expectLamp = async (on: string, color: string) => {
    expect(await readLamp(1)).toEqual([on, color]);
    expect(await halo.getAttribute('data-indicator-pattern')).toBe('off');
    expect(await readLamp(2)).toEqual(playing);
  };
  await expectLamp('false', 'off');
  await page.clock.runFor(119);
  await expectLamp('false', 'off');
  await page.clock.runFor(1);
  await expectLamp('true', 'red');
  await page.clock.runFor(119);
  await expectLamp('true', 'red');
  await page.clock.runFor(1);
  await expectLamp('false', 'off');
  await page.clock.runFor(119);
  await expectLamp('false', 'off');
  await page.clock.runFor(1);
  await expectLamp('true', 'cyan');
  await expect(page.getByTestId('clear-flash-interval')).toHaveCount(0);
});

test('live Browser QUICK CLEAR removes one recorded buffer and preserves the other', async ({ page }) => {
  await startBrowserAudio(page);
  const select = (id: number) => track(page, id).locator('[data-track-control="select"]');
  const buffers = () => page.evaluate(async () => {
    const url = performance.getEntriesByType('resource').find(entry =>
      new URL(entry.name).pathname === '/src/audio/AudioEngine.ts')?.name;
    if (!url) throw Error('Missing mounted AudioEngine');
    const { AudioEngine } = await import(url) as typeof import('../../src/audio/AudioEngine');
    return AudioEngine.getInstance().tracks.slice(0, 2).map((item) => 'committedLoopDurationSeconds' in item ? item.committedLoopDurationSeconds ?? 0 : 0);
  });
  for (const id of [1, 2]) {
    await record(page, id).click();
    await page.waitForTimeout(350);
    await track(page, id).locator('.stop-disc').click();
    await expect(select(id)).toHaveAttribute('data-phrase-status', 'present');
  }
  const before = await buffers();
  expect(before[0]).toBeGreaterThan(0);
  expect(before[1]).toBeGreaterThan(0);
  await track(page, 1).locator('.stop-disc').dblclick();
  await expect(select(1)).toHaveAttribute('data-phrase-status', 'empty');
  await expect.poll(buffers).toEqual([0, before[1]]);
});

test('web settings and LCD share QUICK CLEAR and persist explicit OFF', async ({ page }) => {
  const settings = page.locator('.app-menu summary');
  const preference = page.getByRole('checkbox', { name: 'QUICK CLEAR' });
  await settings.click();
  await expect(preference).toBeChecked();
  await preference.uncheck();
  await settings.click();

  await record(page, 1).click();
  await record(page, 1).click();
  await track(page, 1).locator('.stop-disc').dblclick();
  await expect(track(page, 1).locator('[data-track-control="select"]')).toHaveAttribute('data-led-on', 'true');

  await key(page, 'menu').click();
  await key(page, 'page-next').click();
  await encoder(page, 1).click();
  await encoder(page, 4).click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'editor-ctl-func-preference');
  const lcdPreference = lcd(page).getByTestId('lcd-field-ctl-quick-clear');
  await expect(lcdPreference).toHaveAttribute('aria-pressed', 'false');
  await encoder(page, 3).press('ArrowUp');
  await expect(lcdPreference).toHaveAttribute('aria-pressed', 'true');
  await settings.click();
  await expect(preference).toBeChecked();
  await preference.uncheck();
  await page.reload();
  await settings.click();
  await expect(preference).not.toBeChecked();
});

test('INPUT shortcut holds Bank only through the second press and keeps the Play page', async ({ page }) => {
  const edit = page.getByTestId('input-fx-edit-button');
  await edit.hover();
  await page.mouse.click((await edit.boundingBox())!.x + 10, (await edit.boundingBox())!.y + 10);
  await page.mouse.down();
  await expect(edit).toHaveAttribute('data-fx-layer', 'BANK_SELECT');
  const bankA = page.getByTestId('input-fx-slot-a');
  await expect(bankA).toHaveAttribute('data-led-color', 'blue');
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'memory-number');
  await page.keyboard.press('b');
  await expect(page.getByTestId('input-fx-slot-b')).toHaveAttribute('data-led-color', 'blue');
  await page.mouse.up();
  await expect(edit).toHaveAttribute('data-fx-layer', 'NORMAL');
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'memory-number');
});

test('live ALL and UNDO light from actual state', async ({ page }) => {
  await startBrowserAudio(page);
  const all = key(page, 'all-transport');
  const undo = key(page, 'undo-redo');
  await expect(all).toHaveAttribute('data-led-on', 'false');
  await expect(undo).toHaveAttribute('data-led-on', 'false');
  await undo.click();
  await expect(undo).toHaveAttribute('data-led-on', 'true');
  await undo.click();
  await expect(undo).toHaveAttribute('data-led-on', 'false');
  await record(page, 1).click();
  await expect(all).toHaveAttribute('data-led-on', 'true');
  await all.click();
  await expect(all).toHaveAttribute('data-led-on', 'false');
});

test('the live FX common-page SW follows the selected slot and INSERT stays unavailable', async ({ page }, info) => {
  await startBrowserAudio(page);
  const slot = page.getByTestId('input-fx-slot-a');
  await page.getByTestId('input-fx-edit-button').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'editor-input-fx');
  await key(page, 'page-prev').click();
  const sw = lcd(page).getByTestId('lcd-field-fx-slot-sw');
  await expect(sw).toHaveAttribute('aria-pressed', 'false');
  await expect(lcd(page).getByTestId('lcd-field-fx-insert')).toBeDisabled();
  await encoder(page, 1).press('ArrowUp');
  await expect(sw).toHaveAttribute('aria-pressed', 'true');
  await expect(slot).toHaveAttribute('data-led-on', 'true');
  await lcd(page).screenshot({ path: info.outputPath('input-fx-common.png') });
  await encoder(page, 1).click();
  await expect(sw).toHaveAttribute('aria-pressed', 'false');
  await expect(slot).toHaveAttribute('data-led-on', 'false');
});
