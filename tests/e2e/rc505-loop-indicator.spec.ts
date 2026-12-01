import { expect, test, type Locator, type Page } from '@playwright/test';
import { startBrowserAudio } from './uiHelpers';

const indicatorModeKey = 'webrc505_classic_loop_indicator_mode';
const statusColorsKey = 'webrc505_classic_loop_status_colors_v1';
const lcd = (page: Page) => page.getByTestId('rc505-lcd-screen');

test('the bottom slider retimes the active clear flash without delaying the outer ring', async ({ page }) => {
  await page.clock.install();
  await page.goto('/?audio=browser&ui=classic');
  const slider = page.getByTestId('clear-flash-interval');
  await expect(slider).toHaveValue('120');
  await slider.press('End');
  await expect(slider).toHaveValue('700');
  const strip = page.locator('[data-track-id="1"]');
  const rec = strip.locator('[data-panel-control="record-play"]');
  const outer = strip.locator('.loop-halo-container');
  await rec.evaluate(button => button.click());
  await rec.evaluate(button => button.click());
  await expect(outer).not.toHaveAttribute('data-indicator-pattern', 'off');
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(new Date(now + 1000));
  await strip.locator('.stop-disc').dispatchEvent('dblclick');
  await page.clock.runFor(150);
  await expect(rec).toHaveAttribute('data-led-color', 'off');
  await expect(outer).toHaveAttribute('data-indicator-pattern', 'off');
  await slider.press('Home');
  await expect(slider).toHaveValue('10');
  await page.clock.runFor(1);
  await expect(rec).toHaveAttribute('data-led-color', 'red');
  await page.clock.runFor(10);
  await expect(rec).toHaveAttribute('data-led-color', 'off');
  await page.clock.runFor(10);
  await expect(rec).not.toHaveClass(/clear-flashing/);
});

test('double STOP flashes REC/PLAY red and immediately shuts off the outer ring', async ({ page }) => {
  await page.clock.install();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.addInitScript(key => localStorage.setItem(key, JSON.stringify({
    blank: 'cyan',
  })), statusColorsKey);
  await page.goto('/?audio=browser&ui=classic');
  const strip = page.locator('[data-track-id="1"]');
  const rec = strip.locator('[data-panel-control="record-play"]');
  const stop = strip.locator('.stop-disc');
  const fx = strip.locator('[data-track-control="fx"]');
  const trackRed = 'rgb(255, 51, 51)';
  const expectRedRecordKey = async () => {
    await expect(rec.locator('.led-ring')).toHaveCSS('border-top-color', trackRed);
    await expect(rec.locator('.rec-play-symbols')).toHaveCSS('color', trackRed);
  };
  await expect(stop).toHaveCSS('border-top-width', '6px');
  await rec.evaluate(button => button.click());
  await expectRedRecordKey();
  await rec.evaluate(button => button.click());
  await stop.evaluate(button => button.click());
  await expectRedRecordKey();
  await expect(strip.locator('[data-track-control="select"] .led-dot')).toHaveCSS('border-top-width', '7px');
  await fx.evaluate(button => button.click());
  await expect(fx.locator('.led-dot')).toHaveCSS('border-top-color', trackRed);
  await rec.evaluate(button => button.click());
  await expect(rec).toHaveAttribute('data-led-color', 'green');
  const ring = strip.locator('.loop-halo-container');
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'measure-position');
  const bounds = (await stop.boundingBox())!;
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(new Date(now + 5000));
  await page.mouse.dblclick(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  expect(await ring.getAttribute('data-indicator-pattern')).toBe('off');
  await expect(rec.locator('.led-ring')).toHaveCSS('transition-duration', '0s');

  for (const [current, next] of [['off', 'red'], ['red', 'off'], ['off', 'cyan']]) {
    expect(await rec.getAttribute('data-led-color')).toBe(current);
    await page.clock.runFor(119);
    expect(await rec.getAttribute('data-led-color')).toBe(current);
    await page.clock.runFor(1);
    expect(await rec.getAttribute('data-led-color')).toBe(next);
    if (next === 'red') await expectRedRecordKey();
    expect(await ring.getAttribute('data-indicator-pattern')).toBe('off');
  }
});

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
  const details = page.getByTestId('lcd-details-loop-indicator-visual-limit');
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
  const encoder = page.locator('[data-panel-control="screen-encoder-1"]');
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
  await expect.poll(() => ring.locator('canvas').evaluate(element => {
    const ctx = (element as HTMLCanvasElement).getContext('2d')!;
    let bright = false;
    let fadingSamples = 0;
    for (let degrees = 126; degrees < 417; degrees += 2) {
      const radians = degrees * Math.PI / 180;
      const [red, green, blue] = ctx.getImageData(
        Math.round(64 + 49 * Math.cos(radians)), Math.round(64 + 49 * Math.sin(radians)), 1, 1,
      ).data;
      const chroma = red! - Math.max(green!, blue!);
      if (chroma > 140) { bright = true; fadingSamples = 0; }
      else if (bright && chroma > 12 && chroma < 130) fadingSamples++;
      else if (chroma <= 12) {
        if (fadingSamples >= 4) return true;
        bright = false;
        fadingSamples = 0;
      }
    }
    return false;
  })).toBe(true);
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
