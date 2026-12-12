import { expect, test, type Locator, type Page } from '@playwright/test';
import { startBrowserAudio } from './uiHelpers';

const indicatorModeKey = 'webrc505_classic_loop_indicator_mode';
const statusColorsKey = 'webrc505_classic_loop_status_colors_v1';
const lcd = (page: Page) => page.getByTestId('rc505-lcd-screen');

async function openSetup(page: Page): Promise<void> {
  await page.locator('[data-panel-control="menu"]').click();
  await page.locator('[data-panel-control="page-next"]').click();
  await page.locator('[data-panel-control="page-next"]').click();
  await page.locator('[data-panel-control="screen-encoder-1"]').press('Enter');
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'editor-setup');
}

test('MENU > SETUP selects Classic loop indicator modes and displays Browser meter data', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/?audio=browser&ui=classic');
  await startBrowserAudio(page);
  await openSetup(page);
  const details = page.getByTestId('lcd-details-loop-indicator-mode');
  await details.click();
  await expect(page.getByTestId('lcd-details-view')).toContainText('APPROX · NOT HARDWARE-VERIFIED');
  await page.locator('[data-panel-control="exit"]').click();
  await expect(details).toBeFocused();

  const selector = page.getByTestId('lcd-field-loop-indicator-mode');
  await expect(selector).toHaveAttribute('aria-valuetext', 'STATUS');
  await selector.press('ArrowRight');
  await expect(page.locator('.loop-halo-container').first()).toHaveAttribute('data-indicator-mode', 'LOOP_POSITION');
  await expect(page.locator('.loop-halo-container').first()).toHaveAttribute('data-visual-mapping', 'engineering-approximation');
  await selector.press('ArrowRight');
  const rings = page.locator('.track-strip .loop-halo-container');
  await expect(rings).toHaveCount(5);
  for (let index = 0; index < 5; index += 1) {
    await expect(rings.nth(index)).toHaveAttribute('data-indicator-mode', 'LEVEL');
    await expect(rings.nth(index)).toHaveAttribute('data-visual-mapping', 'engineering-approximation');
    await expect(rings.nth(index)).toHaveAttribute('data-availability', 'available');
  }

  await page.keyboard.press('Escape');
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'menu-root');
});

test('a saved LEVEL mode stays unavailable until the Browser runtime publishes its meter', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('webrc505_classic_loop_indicator_mode', 'LEVEL'));
  await page.goto('/?audio=browser&ui=classic');
  const rings = page.locator('.track-strip .loop-halo-container');
  await expect(rings).toHaveCount(5);
  for (let index = 0; index < 5; index += 1) {
    await expect(rings.nth(index)).toHaveAttribute('data-indicator-mode', 'LEVEL');
    await expect(rings.nth(index)).toHaveAttribute('data-availability', 'unavailable');
  }
});

async function expectMovingArc(ring: Locator): Promise<void> {
  const canvas = ring.locator('canvas');
  const lengths = new Set<number>();
  await expect.poll(async () => {
    const length = await canvas.evaluate(element => {
      const canvas = element as HTMLCanvasElement;
      const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
      let lit = 0;
      // Sample the broad part of the diffuser clear of the fixed silver highlights.
      for (let angle = 132; angle <= 408; angle += 6) {
        const radians = angle * Math.PI / 180;
        const x = Math.round(64 + Math.cos(radians) * 49);
        const y = Math.round(64 + Math.sin(radians) * 49);
        const offset = (y * canvas.width + x) * 4;
        if (Math.max(pixels[offset]!, pixels[offset + 1]!, pixels[offset + 2]!) > 110) lit += 1;
      }
      return lit;
    });
    if (length > 0) lengths.add(length);
    return lengths.size;
  }, { intervals: [100, 150, 220] }).toBeGreaterThan(1);
}

test('Classic previews all three loop indicator modes and restores the saved mode when audio starts', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.addInitScript(key => localStorage.setItem(key, 'LOOP_POSITION'), indicatorModeKey);
  await page.goto('/?audio=browser&ui=classic');
  const start = page.getByTestId('start-audio');
  const strip = page.locator('[data-track-id="1"]');
  const rec = strip.locator('[data-panel-control="record-play"]');
  const ring = strip.locator('.loop-halo-container');

  await expect(start).toHaveText('START AUDIO');
  await rec.click();
  await expect(rec).toHaveAttribute('data-led-color', 'red');
  await rec.click();
  await expect(rec).toHaveAttribute('data-led-color', 'green');
  await openSetup(page);

  const selector = page.getByTestId('lcd-field-loop-indicator-mode');
  const encoder = page.locator('[data-panel-control="screen-encoder-3"]');
  await expect(selector).toHaveAttribute('aria-valuetext', 'LOOP_POSITION');
  await encoder.press('ArrowLeft');
  await expect(selector).toHaveAttribute('aria-valuetext', 'STATUS');
  await expect(ring).toHaveAttribute('data-indicator-mode', 'STATUS');
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'measure-position');
  await expectMovingArc(ring);

  await selector.press('ArrowRight');
  await expect(ring).toHaveAttribute('data-indicator-mode', 'LOOP_POSITION');
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'loop-position');
  await expectMovingArc(ring);

  await encoder.press('ArrowRight');
  await expect(selector).toHaveAttribute('aria-valuetext', 'LEVEL');
  await expect(ring).toHaveAttribute('data-indicator-mode', 'LEVEL');
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'level');
  await expect(ring).toHaveAttribute('data-availability', 'available');
  await expect(ring).toHaveAttribute('data-simulated', 'true');
  await expect(ring).toHaveAttribute('aria-label', /^Preview: Track 1 level/);
  await expectMovingArc(ring);

  await expect(start).toHaveText('START AUDIO');
  expect(await page.evaluate(key => localStorage.getItem(key), indicatorModeKey)).toBe('LOOP_POSITION');
  await startBrowserAudio(page);
  await expect(selector).toHaveAttribute('aria-valuetext', 'LOOP_POSITION');
  await expect(ring).toHaveAttribute('data-indicator-mode', 'LOOP_POSITION');
  await expect(ring).not.toHaveAttribute('data-simulated', 'true');
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'off');
  await expect(rec).toHaveAttribute('data-led-on', 'false');
  await expect(strip.locator('[data-track-control="select"]')).toHaveAttribute('data-phrase-status', 'empty');
  expect(await page.evaluate(key => localStorage.getItem(key), indicatorModeKey)).toBe('LOOP_POSITION');
});


test('SETUP previews all five REC/PLAY colors locally, restores saved colors at startup, and keeps the outer ring independent', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const saved = { rec: 'blue', play: 'yellow', dub: 'purple', stop: 'off', blank: 'cyan' };
  await page.addInitScript(({ key, saved }) => localStorage.setItem(key, JSON.stringify(saved)), { key: statusColorsKey, saved });
  await page.goto('/?audio=browser&ui=classic');
  await openSetup(page);

  const start = page.getByTestId('start-audio');
  const nextPage = page.locator('[data-panel-control="page-next"]');
  const previousPage = page.locator('[data-panel-control="page-prev"]');
  const strip = page.locator('[data-track-id="1"]');
  const rec = strip.locator('[data-panel-control="record-play"]');
  const stop = strip.locator('.stop-disc');
  const otherRec = page.locator('[data-track-id="2"] [data-panel-control="record-play"]');
  const ring = strip.locator('.loop-halo-container');
  const field = (state: keyof typeof saved) => page.getByTestId(`lcd-field-loop-status-color-${state}`);
  const readStored = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)!), statusColorsKey);

  await expect(start).toHaveText('START AUDIO');
  await expect(rec).toHaveAttribute('data-led-color', 'cyan');
  await nextPage.click();
  const autoOff = page.getByTestId('lcd-field-auto-off');
  await expect(autoOff).toHaveAttribute('aria-pressed', 'true');
  await page.locator('[data-panel-control="screen-encoder-1"]').press('ArrowLeft');
  await expect(autoOff).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => localStorage.getItem('webrc505_classic_setup_v1'))).toBeNull();
  await nextPage.click();
  await expect(field('rec')).toHaveAttribute('data-option-labels', JSON.stringify(['OFF', 'RED', 'GREEN', 'AMBER', 'BLUE', 'PURPLE', 'CYAN', 'WHITE']));
  await expect(field('play')).toHaveAttribute('aria-valuetext', 'AMBER');

  await page.locator('[data-panel-control="screen-encoder-1"]').press('ArrowRight');
  await expect(field('rec')).toHaveAttribute('aria-valuetext', 'PURPLE');
  await field('play').press('ArrowRight');
  await field('dub').press('ArrowRight');
  await field('stop').press('ArrowRight');
  await nextPage.click();
  await field('blank').press('ArrowRight');
  await expect(field('blank')).toHaveAttribute('aria-valuetext', 'WHITE');
  await expect(rec).toHaveAttribute('data-led-color', 'white');
  await expect(otherRec).toHaveAttribute('data-led-color', 'white');
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'off');

  await rec.click();
  await expect(rec).toHaveAttribute('data-led-color', 'purple');
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'tempo-blink');
  await rec.click();
  await expect(rec).toHaveAttribute('data-led-color', 'blue');
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'measure-position');
  await expect.poll(() => ring.locator('canvas').evaluate(element => {
    const ctx = (element as HTMLCanvasElement).getContext('2d')!;
    // This pixel lies in the outer diffuser near the start of the arc.
    const [red, green, blue] = ctx.getImageData(25, 94, 1, 1).data;
    return red! > 175 && red! - green! > 50 && red! - blue! > 50;
  })).toBe(true);
  await rec.click();
  await expect(rec).toHaveAttribute('data-led-color', 'cyan');
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'measure-position');
  await stop.click();
  await expect(rec).toHaveAttribute('data-led-color', 'red');
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'steady');
  expect(await readStored()).toEqual(saved);

  await startBrowserAudio(page);
  await expect(field('blank')).toHaveAttribute('aria-valuetext', 'CYAN');
  await expect(rec).toHaveAttribute('data-led-color', 'cyan');
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'off');
  await expect(ring).not.toHaveAttribute('data-simulated', 'true');
  expect(await readStored()).toEqual(saved);

  await previousPage.click();
  await expect(field('rec')).toHaveAttribute('aria-valuetext', 'BLUE');
  await expect(field('play')).toHaveAttribute('aria-valuetext', 'AMBER');
  await expect(field('dub')).toHaveAttribute('aria-valuetext', 'PURPLE');
  await expect(field('stop')).toHaveAttribute('aria-valuetext', 'OFF');
  await field('rec').press('ArrowLeft');
  await expect(field('rec')).toHaveAttribute('aria-valuetext', 'AMBER');
  expect(await readStored()).toEqual({ ...saved, rec: 'yellow' });
});

test('Classic keeps overdub on the playback arc and uses a red stopped lamp', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/?audio=browser&ui=classic');
  const strip = page.locator('[data-track-id="1"]');
  const rec = strip.locator('[data-panel-control="record-play"]');
  const ring = strip.locator('.loop-halo-container');
  await expect(strip.locator('.fader-input')).toHaveValue('100');
  await rec.click();
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'tempo-blink');
  await rec.click();
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'measure-position');
  await rec.click();
  await expect(rec).toHaveAttribute('data-led-color', 'yellow');
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'measure-position');
  await expectMovingArc(ring);
  await strip.locator('.stop-disc').click();
  await expect(rec).toHaveAttribute('data-led-color', 'red');
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'steady');
});

test('FACTORY RESET needs confirmation and resets only local SETUP', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const key = 'webrc505_classic_setup_v1';
  const stored = JSON.stringify({ contrast: 6, displayMode: 0, memoryMin: 2, memoryMax: 98, autoOff: false });
  await page.addInitScript(({ key, stored }) => {
    localStorage.setItem(key, stored);
    localStorage.setItem('other-project', 'preserve');
  }, { key, stored });
  await page.goto('/?audio=browser&ui=classic');
  await startBrowserAudio(page);
  const control = (name: string) => page.locator('[data-panel-control="' + name + '"]');
  await control('menu').click();
  await control('page-next').click();
  await control('page-next').click();
  await control('screen-encoder-2').press('Enter');
  await control('enter').click();
  await expect(page.locator('#audio-confirm-message')).toContainText('KEEP LOOPS AND MEMORIES');
  await control('exit').click();
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(stored);
  await control('enter').click();
  await control('confirm').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'memory-number');
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('other-project'))).toBe('preserve');
});
