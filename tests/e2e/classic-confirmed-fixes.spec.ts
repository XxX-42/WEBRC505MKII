import { expect, test, type Page } from '@playwright/test';
import { openClassicFxEditor, selectLcdEnum, startBrowserAudio } from './uiHelpers';

const screen = (page: Page) => page.getByTestId('rc505-lcd-screen');
const control = (page: Page, key: string) => page.locator(`[data-panel-control="${key}"]`);

test('Classic LCD keeps its faceplate size and uses a native 128 by 64 pixel frame', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/?audio=browser&ui=classic');
  const lcd = screen(page);
  await expect(lcd).toHaveCSS('width', '190px');
  await expect(lcd).toHaveCSS('height', '96px');
  await expect(lcd).toHaveCSS('background-image', 'none');
  const pixels = lcd.locator('canvas.lcd-pixel-canvas');
  await expect(pixels).toHaveAttribute('data-render-width', '128');
  await expect(pixels).toHaveAttribute('data-render-height', '64');
  await expect(pixels).toHaveCSS('image-rendering', 'pixelated');
  const colors = await pixels.evaluate((canvas: HTMLCanvasElement) => {
    const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
    const result = new Set<string>();
    for (let i = 0; i < data.length; i += 4) result.add(data.subarray(i, i + 4).join(','));
    return [...result].sort();
  });
  expect(colors).toEqual(['238,240,255,255', '39,39,106,255']);
  await expect(page.getByTestId('clear-flash-interval')).toHaveCount(0);
  await expect(lcd.locator('svg[data-lcd-glyph="tempo-note"]')).toBeVisible();
  await control(page, 'rhythm-edit').click();
  await expect(lcd).toHaveAttribute('data-classic-screen', 'editor-rhythm');
  await expect(lcd.locator('svg[data-lcd-glyph="next-page"]')).toBeVisible();
  await expect(lcd.locator('.lcd-parameter-dial')).toHaveCount(4);
  await expect(control(page, 'screen-encoder-1')).toHaveAttribute('aria-label', 'GENRE screen control');
  await control(page, 'exit').click();
  await expect(lcd).toHaveAttribute('data-classic-screen', 'memory-number');
});

test('top buttons switch the actual LCD resolution with native glyphs at fixed panel size', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?audio=browser&ui=classic');
  const source = screen(page).locator('.lcd-pixel-canvas');
  await expect(source).toHaveAttribute('data-painted', 'true');
  await source.evaluate(canvas => canvas.setAttribute('data-test-original', 'yes'));
  const originalSize = await source.evaluate((canvas: HTMLCanvasElement) => [canvas.clientWidth, canvas.clientHeight, canvas.width, canvas.height]);
  for (const factor of [1, 2, 4, 8, 16]) {
    const button = page.getByTestId('lcd-scale-' + factor);
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await expect(source).toHaveAttribute('data-render-width', String(128 * factor));
    await expect(source).toHaveAttribute('data-render-height', String(64 * factor));
    await expect(source).toHaveAttribute('data-lcd-font', 'RC505 eng04');
    await expect(source).toHaveAttribute('data-test-original', 'yes');
    await expect(page.locator('canvas.lcd-pixel-canvas')).toHaveCount(1);
    expect(await source.evaluate((canvas: HTMLCanvasElement) => [canvas.clientWidth, canvas.clientHeight, canvas.width, canvas.height])).toEqual(originalSize);
    const colors = await source.evaluate((canvas: HTMLCanvasElement) => {
      const buffer = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
      return new Set(new Uint32Array(buffer.data.buffer)).size;
    });
    expect(colors).toBe(2);
  }
  const before = await source.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
  await control(page, 'menu').click();
  await expect(screen(page)).toHaveAttribute('data-classic-screen', 'menu-root');
  await expect.poll(() => source.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())).not.toBe(before);
  await expect(source).toHaveAttribute('data-render-width', '2048');
});

test('Classic loop tracks keep full, outlined and empty glyphs distinct and sweep inside the track', async ({ page }, info) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/?audio=browser&ui=classic');
  await startBrowserAudio(page);
  const screen = page.getByTestId('rc505-lcd-screen');
  const strip = page.locator('.track-strip[data-track-id="1"]');
  const rec = strip.locator('[data-panel-control="record-play"]');
  const stop = strip.locator('.stop-disc');
  const icon = screen.locator('.play-track[data-track="1"] svg');
  const empty = screen.locator('.play-track[data-track="2"] svg');
  await control(page, 'page-next').click();
  await expect(icon).toHaveAttribute('data-state', 'empty');
  await expect(icon.locator('g')).toHaveCount(0);
  await rec.click();
  await expect(icon).toHaveAttribute('data-state', 'active');
  await expect(icon.locator('g > path').first()).toHaveAttribute('fill', 'currentColor');
  await page.waitForTimeout(2100);
  await stop.click();
  await expect(icon).toHaveAttribute('data-state', 'stopped');
  await expect(icon.locator('g > path').first()).toHaveAttribute('fill', 'none');
  await control(page, 'page-next').click();
  await rec.click();
  await expect(icon).toHaveAttribute('data-state', 'active');
  await expect(empty).toHaveAttribute('data-state', 'empty');
  const sector = icon.locator('.play-progress');
  const clipId = await icon.locator('clipPath').getAttribute('id');
  expect(clipId).toBeTruthy();
  await expect(sector).toHaveAttribute('clip-path', 'url(#' + clipId + ')');
  const firstPosition = await sector.getAttribute('data-progress');
  await expect.poll(() => sector.getAttribute('data-progress')).not.toBe(firstPosition);
  await screen.screenshot({ path: info.outputPath('loop-tracks-with-phrase.png') });
  await rec.click();
  await expect(rec).toHaveAttribute('data-led-color', 'yellow');
  await expect(sector).toBeVisible();
  await stop.click();
  await expect(icon).toHaveAttribute('data-state', 'stopped');
  await expect(sector).toHaveCount(0);
});

test('TAP exposes tempo on encoder four, including decimals, and EXIT restores the Play page', async ({ page }) => {
  await page.goto('/?audio=browser&ui=classic');
  await startBrowserAudio(page);
  await control(page, 'page-next').click();
  await control(page, 'tap-tempo').click();
  await expect(page.getByTestId('tempo-screen')).toBeVisible();
  const knob = control(page, 'screen-encoder-4');
  await expect(knob).toHaveAttribute('aria-label', 'TEMPO screen control');
  const before = Number(await knob.getAttribute('aria-valuenow'));
  await knob.focus(); await page.keyboard.press('ArrowUp');
  await expect(knob).toHaveAttribute('aria-valuenow', String(before + 1));
  await page.keyboard.down('Space'); await page.keyboard.press('ArrowDown'); await page.keyboard.up('Space');
  await expect(knob).toHaveAttribute('aria-valuenow', String(before + 0.9));
  await control(page, 'exit').click();
  await expect(screen(page)).toHaveAttribute('data-classic-screen', 'track-status');
  await expect(knob).toHaveAttribute('aria-disabled', 'true');
  await control(page, 'tap-tempo').click(); await control(page, 'menu').click();
  await expect(page.getByTestId('tempo-screen')).toHaveCount(0);
  await expect(screen(page).locator('[data-classic-root="menu"]')).toBeVisible();
});

test('TAP keeps flashing after the framed tempo popup returns to the original page', async ({ page }) => {
  await page.clock.install();
  await page.goto('/?audio=browser&ui=classic');
  for (let index = 0; index < 6; index += 1) await control(page, 'page-next').evaluate(el => el.click());
  await expect(screen(page)).toHaveAttribute('data-classic-screen', 'track-fx');
  const tap = control(page, 'tap-tempo');
  const popup = page.getByTestId('tempo-screen');
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(new Date(now + 3000));
  await tap.evaluate(el => el.click());
  await page.clock.runFor(455);
  await tap.evaluate(el => el.click());
  await expect(popup).toContainText('131.9');
  await expect(tap).toHaveAttribute('data-led-color', 'red');
  const rim = tap.locator('.led-dot');
  await expect(rim).toHaveCSS('visibility', 'visible');
  await expect(rim).toHaveCSS('transition-duration', '0s');
  const rimBounds = await rim.boundingBox();
  await page.clock.runFor(100);
  await expect(rim).toHaveCSS('visibility', 'hidden');
  expect(await rim.boundingBox()).toEqual(rimBounds);
  await page.clock.runFor(356);
  await expect(tap).toHaveAttribute('data-led-color', 'green');
  await page.clock.fastForward(4444);
  expect(await popup.count()).toBe(1);
  await page.clock.runFor(115);
  expect(await popup.count()).toBe(0);
  await expect(screen(page)).toHaveAttribute('data-classic-screen', 'track-fx');
  await expect(tap).toHaveAttribute('data-led-color', 'green');
});

test('Empty REC immediately pulses TAP red, without re-triggering on finish or overdub', async ({ page }) => {
  await page.clock.install();
  await page.goto('/?audio=browser&ui=classic');
  const rec = control(page, 'record-play').first();
  const tap = control(page, 'tap-tempo');
  await expect(rec).toBeVisible();
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 2500));
  await page.clock.runFor(150);
  await rec.evaluate(el => el.click());
  await expect(tap).toHaveAttribute('data-led-color', 'red');
  await page.clock.runFor(101);
  await expect(tap).toHaveAttribute('data-led-color', 'off');
  await rec.evaluate(el => el.click());
  await expect(tap).toHaveAttribute('data-led-color', 'off');
  await page.clock.runFor(407);
  await expect(tap).toHaveAttribute('data-led-color', 'green');
  await rec.evaluate(el => el.click());
  await expect(tap).toHaveAttribute('data-led-color', 'green');
});

test('TRACK retains rotary settings across pages with sync initially bypassed', async ({ page }) => {
  await page.goto('/?audio=browser&ui=classic&transport=wasm&dsp=wasm');
  await startBrowserAudio(page);
  await page.locator('[data-track-id="1"] [data-track-control="select"]').click();
  const next = control(page, 'page-next');
  const prev = control(page, 'page-prev');
  await next.click(); await next.click();
  const knob = (i: number) => control(page, 'screen-encoder-' + i);
  const drag = async (i: number) => {
    await expect(knob(i)).toHaveAttribute('aria-disabled', 'false');
    const box = (await knob(i).boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y); await page.mouse.down();
    await page.mouse.move(x, y - 40, { steps: 10 }); await page.mouse.up();
  };
  await drag(1); await drag(2); await drag(4);
  await expect(knob(1)).toHaveAttribute('aria-valuenow', '1');
  await expect(knob(3)).toHaveAttribute('aria-valuenow', '0');
  await expect(knob(4)).toHaveAttribute('aria-valuenow', '2');
  const bars = Number(await knob(2).getAttribute('aria-valuenow'));
  expect(bars).toBeGreaterThan(1);
  await drag(3);
  await next.click();
  await drag(2);
  await expect(knob(1)).toHaveAttribute('aria-valuenow', '0');
  await expect(knob(2)).toHaveAttribute('aria-valuenow', '1');
  await prev.click();
  for (const [index, value] of [1, bars, 100, 2].entries()) {
    await expect(knob(index + 1)).toHaveAttribute('aria-valuenow', String(value));
  }
});

test('Classic rhythm advances from off to beat-flashing standby, steady playback and off', async ({ page }) => {
  await page.goto('/?audio=browser&ui=classic');
  await startBrowserAudio(page);
  const rhythm = control(page, 'rhythm-start');
  await expect(rhythm).toHaveAttribute('data-rhythm-state', 'off');
  await rhythm.evaluate((button) => {
    const phases = new Set<string>();
    const observe = () => {
      if (button.getAttribute('data-rhythm-state') === 'standby') {
        phases.add(button.getAttribute('data-led-on') ?? '');
        button.setAttribute('data-test-observed-standby', [...phases].sort().join(','));
      }
    };
    new MutationObserver(observe).observe(button, { attributes: true, attributeFilter: ['data-rhythm-state', 'data-led-on'] });
    observe();
  });
  await rhythm.click();
  await expect(rhythm).toHaveAttribute('data-rhythm-state', 'standby');
  await expect(rhythm).toHaveAttribute('data-test-observed-standby', 'false,true');
  await rhythm.click();
  await expect(rhythm).toHaveAttribute('data-rhythm-state', 'playing');
  await expect(rhythm).toHaveAttribute('data-led-on', 'true');
  await rhythm.click();
  await expect(rhythm).toHaveAttribute('data-rhythm-state', 'off');
  await expect(rhythm).toHaveAttribute('data-led-on', 'false');
  await rhythm.click();
  await expect(rhythm).toHaveAttribute('data-rhythm-state', 'standby');
  await page.locator('.track-strip').first().locator('[data-panel-control="record-play"]').click();
  await expect(rhythm).toHaveAttribute('data-rhythm-state', 'playing');
});

test('TRACK cycles five pages and LOOP switches tracks without leaving the editor', async ({ page }) => {
  await page.goto('/?audio=browser&ui=classic');
  const tracks = page.locator('.track-strip [data-track-control="select"]');
  await expect(tracks).toHaveCount(5);
  const track3 = tracks.nth(2);
  const readKeys = () => screen(page).locator('[data-field-key]').evaluateAll(items => items.map(item => item.getAttribute('data-field-key')));
  await control(page, 'loop').click();
  const pages = [
    ['track-reverse', 'track-one-shot', 'track-pan', 'track-level'],
    ['track-start-mode', 'track-stop-mode', 'track-dub-mode', 'track-fx-apply'],
    ['track-play-mode', 'track-measure', 'track-loop-sync', 'track-loop-sync-mode'],
    ['track-tempo-sync', 'track-tempo-sync-mode', 'track-tempo-sync-speed', 'track-bounce-in'],
    ['track-input-mic1', 'track-input-mic2', 'track-input-inst1-l', 'track-input-inst1-r', 'track-input-inst2', 'track-input-rhythm'],
  ];
  for (const keys of pages) {
    await track3.click();
    await expect.poll(readKeys).toEqual(keys);
  }
  await control(page, 'page-next').click();
  await expect.poll(readKeys).toEqual(pages[4]);
  await track3.click();
  await expect.poll(readKeys).toEqual(pages[0]);
  for (const id of [4, 5, 1, 2, 3]) {
    await control(page, 'loop').click();
    await expect(screen(page).locator('.lcd-row.top')).toContainText('TRACK ' + id);
    await expect.poll(readKeys).toEqual(pages[0]);
  }
  await control(page, 'exit').click();
  await expect(screen(page)).toHaveAttribute('data-classic-screen', 'loop-root');
  await expect(screen(page).locator('[data-root-item="track"]')).toContainText('TRK3');
});

test('RHYTHM EDIT advances the three hardware pages and EXIT returns to Play', async ({ page }) => {
  await page.goto('/?audio=browser&ui=classic');
  const edit = control(page, 'rhythm-edit');
  const readKeys = () => screen(page).locator('[data-field-key]').evaluateAll(items => items.map(item => item.getAttribute('data-field-key')));
  await edit.evaluate(el => el.click());
  await expect.poll(readKeys).toEqual(['genre', 'pattern', 'variation', 'kit']);
  await edit.evaluate(el => el.click());
  await expect.poll(readKeys).toEqual(['rhythm-beat', 'rhythm-start-trigger', 'rhythm-stop-trigger', 'rhythm-intro-rec']);
  await edit.evaluate(el => el.click());
  await expect.poll(readKeys).toEqual(['rhythm-intro-play', 'rhythm-ending', 'rhythm-fill', 'rhythm-variation-change']);
  await edit.evaluate(el => el.click());
  await expect.poll(readKeys).toEqual(['genre', 'pattern', 'variation', 'kit']);
  await control(page, 'exit').evaluate(el => el.click());
  await expect(screen(page)).toHaveAttribute('data-classic-screen', 'memory-number');
});

test('NAME encoders edit character, case, cursor, delete and insert without replacing other fields', async ({ page }) => {
  await page.goto('/?audio=browser&ui=classic');
  await startBrowserAudio(page);
  await control(page, 'loop').click(); await control(page, 'page-next').click();
  await control(page, 'screen-encoder-4').focus(); await page.keyboard.press('Enter');
  await expect(screen(page)).toHaveAttribute('data-classic-screen', 'editor-name');
  const fields = screen(page).locator('[data-field-key]');
  await expect(fields).toHaveCount(4);
  expect(await fields.evaluateAll(elements => elements.map(e => e.getAttribute('data-field-key')))).toEqual(['memory-name-group', 'memory-name-case', 'memory-name-character', 'memory-name-cursor']);
  const character = control(page, 'screen-encoder-3');
  await character.focus(); await page.keyboard.press('ArrowUp');
  const changed = await character.getAttribute('aria-valuenow');
  await control(page, 'screen-encoder-2').focus(); await page.keyboard.press('ArrowUp');
  await expect(character).toHaveAttribute('aria-valuenow', changed!);
  const cursor = control(page, 'screen-encoder-4');
  await cursor.focus(); await page.keyboard.press('ArrowUp');
  await expect(cursor).toHaveAttribute('aria-valuenow', '2');
  await control(page, 'screen-encoder-2').focus(); await page.keyboard.press('Enter');
  await expect(cursor).toHaveAttribute('aria-valuenow', '2');
  await control(page, 'screen-encoder-1').focus(); await page.keyboard.press('Enter');
  await expect(cursor).toHaveAttribute('aria-valuenow', '2');
  await expect(fields).toHaveCount(4);
});

for (const width of [1920, 1366]) {
  test(`Classic dedicated Play layouts and readable details at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 1920 ? 1080 : 768 });
    await page.goto('/?audio=browser&ui=classic');
    await expect(screen(page).locator('.play-memory-large')).toBeVisible();
    for (let i = 0; i < 5; i++) {
      const layout = screen(page).locator('.play-overview');
      const measurements = await layout.evaluate(element => {
        const rect = element.getBoundingClientRect();
        return Array.from(element.querySelectorAll('.play-memory-large,.play-memory-name,.play-track,.play-loop-status,.play-meter')).map(child => {
          const box = child.getBoundingClientRect();
          return { left: box.left - rect.left, right: box.right - rect.right, top: box.top - rect.top, bottom: box.bottom - rect.bottom };
        });
      });
      for (const box of measurements) { expect(box.left).toBeGreaterThanOrEqual(-1); expect(box.right).toBeLessThanOrEqual(1); expect(box.top).toBeGreaterThanOrEqual(-1); expect(box.bottom).toBeLessThanOrEqual(1); }
      await screen(page).screenshot({ path: info.outputPath(`play-${i + 1}-${width}.png`) });
      await control(page, 'page-next').click();
    }
    await startBrowserAudio(page); await openClassicFxEditor(page, 'input');
    await selectLcdEnum(page, 'type', 'PREAMP');
    await screen(page).locator('.lcd-field-details').first().click();
    const details = page.getByTestId('lcd-details-view');
    await expect(details).toBeVisible();
    const contrast = await details.evaluate(element => {
      const rgb = getComputedStyle(element).color.match(/[\d.]+/g)!.slice(0, 3).map(Number);
      const lum = (c: number[]) => c.map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4).reduce((s, n, i) => s + n * [0.2126, 0.7152, 0.0722][i]!, 0);
      return (lum(rgb) + .05) / (lum([52, 50, 130]) + .05);
    });
    expect(contrast).toBeGreaterThanOrEqual(4.5);
    await screen(page).screenshot({ path: info.outputPath(`details-${width}.png`) });
  });
}


test('Classic preview accepts input and opens LCD pages without changing audio or persisted settings', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/?audio=browser&ui=classic');
  const start = page.getByTestId('start-audio');
  await expect(start).toHaveText('START AUDIO');
  const face = page.getByTestId('rc505-physical-face');
  await expect(face.locator('button[data-hardware-control="button"]:disabled')).toHaveCount(0);
  await expect(face.locator('[data-hardware-control="knob"][aria-disabled="true"]')).toHaveCount(0);
  await expect(face.locator('.fader-input:disabled')).toHaveCount(0);
  const track = face.locator('[data-track-id="1"]');
  const record = track.locator('[data-panel-control="record-play"]');
  const stop = track.locator('.stop-disc');
  await record.focus();
  await page.keyboard.down('Space');
  await expect(record).toHaveAttribute('data-pressed', 'true');
  await page.keyboard.up('Space');
  const ring = track.locator('.loop-halo-container');
  await expect(face).toHaveAttribute('data-preview', 'true');
  await expect(record).toHaveAttribute('data-led-color', 'red');
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'tempo-blink');
  const outerLensRed = () => ring.locator('canvas').evaluate(element => {
    const context = (element as HTMLCanvasElement).getContext('2d')!;
    return context.getImageData(64, 15, 1, 1).data[0]!;
  });
  await expect.poll(outerLensRed).toBeGreaterThan(180);
  await expect.poll(outerLensRed).toBeLessThan(80);
  await record.click();
  await expect(record).toHaveAttribute('data-led-color', 'green');
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'measure-position');
  await record.click();
  await expect(record).toHaveAttribute('data-led-color', 'yellow');
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'measure-position');
  const fx = track.locator('[data-track-control="fx"]');
  await fx.click();
  await expect(fx).toHaveAttribute('data-led-color', 'red');
  await fx.click();
  await expect(fx).toHaveAttribute('data-led-on', 'false');
  await stop.focus();
  await page.keyboard.down('Enter');
  await expect(stop).toHaveClass(/is-pressed/);
  await page.keyboard.up('Enter');
  await expect(stop).not.toHaveClass(/is-pressed/);
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'steady');
  const all = control(page, 'all-transport');
  await all.click();
  await expect(record).toHaveAttribute('data-led-color', 'green');
  await expect(all).toHaveAttribute('data-led-on', 'true');
  await all.click();
  await expect(record).toHaveAttribute('data-led-color', 'red');
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'steady');
  await stop.focus();
  await page.keyboard.down('Space');
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'off');
  await page.keyboard.up('Space');
  await expect(track.locator('[data-track-control="select"]')).toHaveAttribute('data-phrase-status', 'empty');
  const rhythm = control(page, 'rhythm-start');
  await rhythm.click();
  await expect(rhythm).toHaveAttribute('data-led-on', 'true');
  const fader = track.locator('.fader-input');
  const level = await fader.inputValue();
  await fader.press('ArrowDown');
  await expect(fader).toHaveValue(String(Number(level) - 1));
  const master = control(page, 'output-level');
  const output = await master.getAttribute('aria-valuenow');
  await master.press('ArrowDown');
  await expect(master).not.toHaveAttribute('aria-valuenow', output!);

  await track.locator('[data-track-control="select"]').click();
  await expect(screen(page)).toHaveAttribute('data-classic-screen', 'editor-track');
  const reverse = page.getByTestId('lcd-field-track-reverse');
  const reverseBefore = await reverse.getAttribute('aria-pressed');
  await reverse.click();
  await expect(reverse).toHaveAttribute('aria-pressed', reverseBefore!);
  await control(page, 'exit').click();
  const slot = page.getByTestId('input-fx-slot-a');
  await slot.click();
  await expect(slot).toHaveAttribute('data-led-on', 'true');
  await page.getByTestId('input-fx-edit-button').click();
  await expect(screen(page)).toHaveAttribute('data-classic-screen', 'editor-input-fx');
  await control(page, 'exit').click();
  await control(page, 'tap-tempo').click();
  const tempo = control(page, 'screen-encoder-4');
  const bpm = await tempo.getAttribute('aria-valuenow');
  await tempo.press('ArrowUp');
  await expect(tempo).not.toHaveAttribute('aria-valuenow', bpm!);
  await expect(start).toHaveText('START AUDIO');

  await record.click();
  await expect(record).toHaveAttribute('data-led-color', 'red');
  await startBrowserAudio(page);
  await expect(face).not.toHaveAttribute('data-preview', 'true');
  await expect(slot).toHaveAttribute('data-led-on', 'false');
  // Engine default applies shared FX to every track, even if the bank is bypassed.
  await expect(fx).toHaveAttribute('data-led-on', 'true');
  await expect(rhythm).toHaveAttribute('data-led-on', 'false');
  await expect(ring).toHaveAttribute('data-indicator-pattern', 'off');
  await expect(track.locator('[data-track-control="select"]')).toHaveAttribute('data-phrase-status', 'empty');
  await expect(fader).toHaveValue(level);
  await expect(master).toHaveAttribute('aria-valuenow', output!);
  await control(page, 'tap-tempo').click();
  await expect(tempo).toHaveAttribute('aria-valuenow', bpm!);
  await tempo.press('ArrowUp');
  await expect(tempo).toHaveAttribute('aria-valuenow', String(Number(bpm) + 1));
  await expect(record).toHaveAttribute('data-led-on', 'false');
});
