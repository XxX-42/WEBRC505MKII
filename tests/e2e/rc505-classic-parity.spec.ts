import { expect, test, type Page } from '@playwright/test';
import { startBrowserAudio, openAppSettingsMenu } from './uiHelpers';

const screens = ['memory-number', 'track-status', 'loop-tracks', 'loop-status', 'loop-level', 'input-fx', 'track-fx'];
const lcd = (page: Page) => page.getByTestId('rc505-lcd-screen');
const button = (page: Page, name: string) => page.locator(`[data-panel-control="${name}"]`);

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/?audio=browser&ui=classic');
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'memory-number');
});

test('five faders start fully up and move independently of all MIXER track levels', async ({ page }, testInfo) => {
  const start = page.getByTestId('start-audio');
  await start.click();
  await expect(start).toBeDisabled({ timeout: 25000 });
  const faders = page.locator('.track-strip .fader-input');
  await expect(faders).toHaveCount(5);
  for (const fader of await faders.all()) {
    await expect(fader).toHaveAttribute('max', '100');
    await expect(fader).toHaveValue('100');
  }
  await button(page, 'enter').click();
  await button(page, 'page-next').click();
  const values = lcd(page).locator('.lcd-mixer-gain');
  await expect(values).toHaveText(['100', '100', '100', '100']);
  await page.getByTestId('rc505-physical-face').screenshot({ path: testInfo.outputPath('initial-mixer.png') });
  await faders.first().fill('50');
  await expect(values).toHaveText(['100', '100', '100', '100']);
  await button(page, 'screen-encoder-1').press('ArrowRight');
  await expect(values).toHaveText(['101', '100', '100', '100']);
  await expect(faders.first()).toHaveValue('50');
  await button(page, 'page-next').click();
  await expect(values.first()).toHaveText('100');
  await faders.last().fill('0');
  await button(page, 'screen-encoder-1').press('ArrowLeft');
  await expect(values.first()).toHaveText('99');
  await expect(faders.last()).toHaveValue('0');
  await button(page, 'page-prev').click();
  await expect(values).toHaveText(['101', '100', '100', '100']);
  await expect(faders.first()).toHaveValue('50');
});

test('seven Play screens stop at both ends and retain the returning page', async ({ page }) => {
  for (const screen of screens) {
    await expect(lcd(page)).toHaveAttribute('data-classic-screen', screen);
    await button(page, 'page-next').click();
  }
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', screens[6]!);
  for (const screen of [...screens].reverse().slice(1)) {
    await button(page, 'page-prev').click();
    await expect(lcd(page)).toHaveAttribute('data-classic-screen', screen);
  }
  await button(page, 'page-prev').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', screens[0]!);
  await button(page, 'page-next').click();
  await button(page, 'enter').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'mixer-inputs');
  await button(page, 'enter').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'mixer-inputs');
  await button(page, 'page-next').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'mixer-tracks');
  await button(page, 'page-next').click();
  // Fifth-track page is the existing web layout pending hardware capture.
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'mixer-track-five');
  await button(page, 'page-next').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'mixer-outputs');
  await button(page, 'page-next').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'mixer-master');
  await button(page, 'exit').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'track-status');
});

test('LOOP and MENU expose hardware roots; encoder push and EXIT retain context', async ({ page }) => {
  await startBrowserAudio(page);
  await button(page, 'loop').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'loop-root');
  await expect(lcd(page)).toContainText('TRACK');
  await expect(lcd(page)).toContainText('REC');
  await button(page, 'screen-encoder-1').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'editor-track');
  await expect(lcd(page).locator('[data-field-key="track-level"] .lcd-dial-label')).toHaveText('PLAY LEVEL');
  await button(page, 'exit').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'loop-root');
  await button(page, 'exit').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'memory-number');
  await button(page, 'menu').click();
  await expect(lcd(page)).toContainText('INPUT');
  await expect(lcd(page)).toContainText('OUTPUT');
  await button(page, 'screen-encoder-1').press('Enter');
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'editor-input');
  await button(page, 'screen-encoder-1').press('Enter');
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'editor-input-setup');
  await expect(lcd(page).locator('[data-field-key="phantom-1"]')).toHaveClass(/is-disabled/);
  await button(page, 'exit').click();
  await button(page, 'exit').click();
  await button(page, 'screen-encoder-3').press('Enter');
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'mixer-inputs');
  await button(page, 'exit').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'menu-root');
});

test('Classic editor LCD fits all field cards without reserving a routine status row', async ({ page }) => {
  for (const width of [1920, 1366]) {
    await page.setViewportSize({ width, height: width === 1920 ? 1080 : 768 });
    await button(page, 'loop').click();
    await button(page, 'screen-encoder-1').click();
    const screen = lcd(page);
    await expect(screen).toHaveAttribute('data-classic-screen', 'editor-track');
    const layout = await screen.evaluate((element) => {
      const rows = getComputedStyle(element).gridTemplateRows.split(' ').length;
      const status = element.querySelector('.lcd-status');
      const grid = element.querySelector('.lcd-field-grid')!;
      const gridRect = grid.getBoundingClientRect();
      const cards = Array.from(grid.querySelectorAll<HTMLElement>('.lcd-field-card'));
      const cardLayouts = cards.map((card) => {
        const rect = card.getBoundingClientRect();
        const children = Array.from(card.querySelectorAll<HTMLElement>('.lcd-dial-label, input, output, button'));
        return { empty: card.classList.contains('is-empty'), height: rect.height, childCount: children.length, childrenInside: children.every((child) => {
          const childRect = child.getBoundingClientRect();
          return childRect.height > 0 && childRect.top >= rect.top - 1 && childRect.bottom <= rect.bottom + 1;
        }) };
      });
      return { rows, hasStatus: status !== null, screenBottom: element.getBoundingClientRect().bottom, gridBottom: gridRect.bottom, cardLayouts };
    });
    expect(layout.rows).toBe(2);
    expect(layout.hasStatus).toBe(false);
    expect(layout.gridBottom).toBeLessThanOrEqual(layout.screenBottom);
    expect(layout.cardLayouts).toHaveLength(4);
    for (const card of layout.cardLayouts) {
      expect(card.height, `${width}px card height`).toBeGreaterThan(0);
      if (!card.empty) {
        expect(card.childCount, `${width}px card content`).toBeGreaterThan(0);
        expect(card.childrenInside, `${width}px card content visibility`).toBe(true);
      }
    }
    await button(page, 'exit').click();
  }
});

test('narrow viewport warning keeps its own flex space', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 480 });
  const warning = page.locator('.viewport-warning');
  await expect(warning).toBeVisible();
  expect(await warning.evaluate((el) => getComputedStyle(el).flex)).toBe('0 0 auto');
  expect(await warning.evaluate((el) => el.getBoundingClientRect().height)).toBeLessThan(100);
  expect(await page.locator('.viewport-toolbar').evaluate((el) => el.getBoundingClientRect().height)).toBeLessThan(180);
});

test('STOP pointer activation sends one stop and detail-zero activation remains accessible', async ({ page }) => {
  await startBrowserAudio(page);
  const strip = page.locator('.track-strip[data-track-id="1"]');
  const rec = strip.locator('[data-panel-control="record-play"]');
  const stop = strip.locator('.stop-disc');
  await rec.click();
  await expect(strip.locator('.track-state')).toHaveText('RECORD');
  await page.evaluate(async () => {
    // Use the exact Vite module instance that created the mounted controls.
    const moduleUrl = performance.getEntriesByType('resource')
      .find(entry => new URL(entry.name).pathname === '/src/audio/AudioEngine.ts')!.name;
    const { AudioEngine } = await import(moduleUrl);
    const track = AudioEngine.getInstance().tracks[0] as any;
    const original = track.triggerStop.bind(track);
    (window as any).__stopCalls = 0;
    track.triggerStop = (...args: unknown[]) => { (window as any).__stopCalls++; return original(...args); };
  });
  await stop.click();
  await expect(strip.locator('.track-state')).toHaveText('STOP');
  expect(await page.evaluate(() => (window as any).__stopCalls)).toBe(1);
  await rec.click();
  await expect(strip.locator('.track-state')).toHaveText('PLAY');
  await stop.evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 })));
  await expect(strip.locator('.track-state')).toHaveText('STOP');
  expect(await page.evaluate(() => (window as any).__stopCalls)).toBe(2);
});

test('Classic LCD excludes software tools while Enhanced keeps the tools reachable', async ({ page }) => {
  const forbidden = /HQ WAV|NATIVE RENDERER|TECH COMPATIBILITY|MEMORY MIB|BROWSER BACKEND|PERFORMANCE|DIAGNOSTIC/;
  for (const target of ['menu', 'loop']) {
    await button(page, target).click();
    for (let index = 0; index < 3; index++) {
      await expect(lcd(page)).not.toContainText(forbidden);
      await button(page, 'page-next').click();
    }
    await button(page, 'exit').click();
  }
  const previous = await lcd(page).getAttribute('data-classic-screen');
  await openAppSettingsMenu(page);
  await page.getByRole('button', { name: 'MONITOR / DIAGNOSTICS', exact: true }).click();
  await page.getByRole('button', { name: 'ENHANCED', exact: true }).click();
  const enhanced = page.getByTestId('enhanced-tools');
  await expect(enhanced).toBeVisible();
  await enhanced.getByRole('button', { name: 'PITCH / HQ WAV', exact: true }).click();
  await enhanced.getByRole('button', { name: 'NEXT', exact: true }).click();
  await expect(enhanced).toContainText('WAV PITCH');
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', previous!);
  await expect(lcd(page)).not.toContainText(forbidden);
  await enhanced.getByRole('button', { name: 'CLOSE', exact: true }).click();
});

test('FX ordinary, EDIT chord, hold and Bank layers preserve actual switch state', async ({ page }, info) => {
  await startBrowserAudio(page);
  const a = page.getByTestId('input-fx-slot-a');
  const b = page.getByTestId('input-fx-slot-b');
  const edit = page.getByTestId('input-fx-edit-button');
  await a.click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'memory-number');
  await expect(a).toHaveAttribute('data-led-color', 'pink');
  await expect(a).toHaveAttribute('data-led-on', 'true');
  await b.click();
  await expect(a).toHaveAttribute('data-led-color', 'red');
  await expect(b).toHaveAttribute('data-led-color', 'pink');
  await page.screenshot({ path: info.outputPath('fx-red-pink.png'), fullPage: true });
  await edit.click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'editor-input-fx');
  await expect(b).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'page-next').click();
  const editorCounter = await lcd(page).locator('.lcd-row.top').innerText();
  await button(page, 'menu').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'menu-root');
  await button(page, 'exit').click();
  await expect(lcd(page).locator('.lcd-row.top')).toHaveText(editorCounter);
  await button(page, 'exit').click();
  await edit.focus();
  await page.keyboard.down('Space');
  await page.keyboard.press('c');
  await page.keyboard.up('Space');
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'editor-input-fx');
  await expect(page.getByTestId('input-fx-slot-c')).toHaveAttribute('aria-pressed', 'false');
  await button(page, 'exit').click();
  await edit.focus();
  await page.keyboard.down('Space');
  await page.waitForTimeout(1600);
  await page.keyboard.up('Space');
  await expect(edit).toHaveAttribute('data-fx-layer', 'BANK_SELECT');
  await b.click();
  await expect(b).toHaveAttribute('data-led-color', 'blue', { timeout: 8000 });
  await expect(b).toHaveAttribute('data-led-on', 'true');
  await expect(b).toHaveAttribute('aria-pressed', 'true');
  await expect(b).toHaveAttribute('aria-label', 'INPUT FX Bank B');
  await expect(a).toHaveAttribute('aria-pressed', 'false');
  await expect(b).toHaveAttribute('data-fx-selected', 'true');
  await expect(a).toHaveAttribute('data-fx-selected', 'false');
  await page.screenshot({ path: info.outputPath('fx-bank-blue.png'), fullPage: true });
  await edit.click();
  await expect(edit).toHaveAttribute('data-fx-layer', 'NORMAL');
  await expect(b).toHaveAttribute('data-led-on', 'false');
});

test('virtual input records, plays, overdubs, stops and uses the Undo secondary layer', async ({ page }, info) => {
  test.setTimeout(60_000);
  // Keep the recorded signal continuous so the LCD meter check is independent of fake-mic timing.
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const source = context.createOscillator();
      const gain = context.createGain();
      const destination = context.createMediaStreamDestination();
      source.frequency.value = 440;
      gain.gain.value = 0.1;
      source.connect(gain).connect(destination);
      source.start();
      await context.resume();
      return destination.stream;
    };
  });
  await startBrowserAudio(page);
  const strip = page.locator('.track-strip[data-track-id="1"]');
  const rec = strip.locator('[data-panel-control="record-play"]');
  const track = strip.locator('[data-track-control="select"]');
  const stop = strip.locator('.stop-disc');
  const indicator = strip.locator('.loop-halo-container');
  const halo = indicator.locator('canvas');
  // Sample each animation frame in the page. A remote locator round trip can
  // span most of a measure and repeatedly miss the short moving arc.
  async function expectHaloLight(minimum: number, maximum: number) {
    const observed = await halo.evaluate(async (element, [min, max]) => {
      const canvas = element as HTMLCanvasElement;
      const deadline = performance.now() + 6000;
      const samples = new Set<string>();
      do {
        await new Promise(requestAnimationFrame);
        const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
        const pixel = (x: number, y: number) => {
          const offset = (y * canvas.width + x) * 4;
          return [pixels[offset]!, pixels[offset + 1]!, pixels[offset + 2]!, pixels[offset + 3]!];
        };
        let lit = 0;
        let nonRed = 0;
        for (let angle = 126; angle <= 414; angle += 3) {
          const radians = angle * Math.PI / 180;
          const [red, green, blue] = pixel(Math.floor(64 + Math.cos(radians) * 49), Math.floor(64 + Math.sin(radians) * 49));
          if (Math.max(red!, green!, blue!) < 100) continue;
          if (red! > green! + 50 && red! > blue! + 50) lit += 1;
          // The last 0.7 cell blends into the dark lens. Dim tail samples
          // still need red dominance but do not count as fully lit.
          else if (red! >= 150 || red! <= Math.max(green!, blue!)) nonRed += 1;
        }
        const isSilver = (x: number, y: number) => {
          const [red, green, blue, alpha] = pixel(x, y);
          return alpha! > 190 && red! > 110 && Math.abs(blue! - green!) < 40;
        };
        const gap = pixel(64, 113)[3];
        const silver = isSilver(2, 64) && isSilver(101, 75);
        if (lit >= min && lit <= max && nonRed === 0 && gap === 0 && silver) return 'matched';
        samples.add(JSON.stringify({lit, nonRed, gap, silver}));
      } while (performance.now() < deadline);
      return [...samples].join(', ');
    }, [minimum, maximum] as const);
    expect(observed, `Expected ${minimum}–${maximum} red samples`).toBe('matched');
  }

  async function captureHaloLight(name: string, minimum: number, maximum: number) {
    await expectHaloLight(minimum, maximum);
    await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true });
  }

  await expect(indicator).toHaveAttribute('data-indicator-pattern', 'off');
  await expectHaloLight(0, 0);
  await track.click();
  await expect(track).toHaveAttribute('data-selected', 'true');
  await expect(track).toHaveAttribute('data-led-on', 'false');
  await button(page, 'exit').click();
  await rec.click();
  await expect(rec).toHaveAttribute('data-led-color', 'red');
  await expect(indicator).toHaveAttribute('data-indicator-pattern', 'tempo-blink');
  await captureHaloLight('record-red', 97, 97);
  await expectHaloLight(0, 0);
  // Leave at least one 120 BPM measure for the playback sweep checks.
  await expectHaloLight(97, 97);
  await page.waitForTimeout(2_000);
  await stop.click();
  await expect(strip.locator('.track-state')).toHaveText('STOP', { timeout: 15_000 });
  await expect(track).toHaveAttribute('data-led-on', 'true');
  await expect(rec).toHaveAttribute('data-led-on', 'true');
  await expect(rec).toHaveAttribute('data-led-color', 'red');
  await expect(indicator).toHaveAttribute('data-indicator-pattern', 'steady');
  await expectHaloLight(97, 97);
  await rec.click();
  await expect(rec).toHaveAttribute('data-led-color', 'green');
  await expect(indicator).toHaveAttribute('data-indicator-pattern', 'measure-position');
  await expectHaloLight(16, 48);
  await expectHaloLight(55, 91);
  await captureHaloLight('play-green', 45, 95);
  await button(page, 'page-next').click();
  await button(page, 'page-next').click();
  const playbackIcon = lcd(page).locator('.play-track[data-track="1"] .play-icon');
  const progress = playbackIcon.locator('.play-progress');
  await expect(playbackIcon).toHaveAttribute('data-state', 'active');
  await expect(progress).toHaveCount(1);
  const initialProgress = await progress.getAttribute('data-progress');
  await expect.poll(() => progress.getAttribute('data-progress')).not.toBe(initialProgress);
  await expect(lcd(page).locator('.play-track[data-track="2"] .play-icon')).toHaveAttribute('data-state', 'empty');
  await lcd(page).screenshot({ path: info.outputPath('loop-tracks-playing.png') });
  await button(page, 'page-next').click();
  await button(page, 'page-next').click();
  const meter = lcd(page).locator('.play-meter[data-track="1"]');
  await expect.poll(() => meter.locator('[data-meter-segment]').count()).toBeGreaterThan(0);
  await lcd(page).screenshot({ path: info.outputPath('loop-level-playing.png') });
  await rec.click();
  await expect(rec).toHaveAttribute('data-led-color', 'yellow', { timeout: 10_000 });
  await expect(indicator).toHaveAttribute('data-indicator-pattern', 'measure-position');
  await captureHaloLight('overdub-yellow', 16, 48);
  await expectHaloLight(55, 91);
  await stop.click();
  await expect(strip.locator('.track-state')).toHaveText('STOP', { timeout: 15_000 });
  await button(page, 'page-prev').click();
  await button(page, 'page-prev').click();
  await expect(playbackIcon).toHaveAttribute('data-state', 'stopped');
  await expect(progress).toHaveCount(0);
  await button(page, 'undo-redo').click();
  await expect(stop).toBeDisabled();
  await expect(stop).toHaveAttribute('data-hardware-role', 'MARK_BACK');
  await expect(track).toHaveAttribute('data-hardware-role', 'MARK_SET');
  await expect(rec).toHaveAttribute('data-hardware-role', 'UNDO');
  await expect(rec).toBeEnabled();
  await expect(indicator).toHaveAttribute('data-indicator-pattern', 'steady');
  await expectHaloLight(97, 97);
  await rec.click();
  await expect(rec).toHaveAttribute('data-hardware-role', 'REDO');
  await expect(rec).toHaveAttribute('data-led-color', 'red');
  await page.screenshot({ path: info.outputPath('undo-layer-redo.png'), fullPage: true });
  await rec.click();
  await expect(rec).toHaveAttribute('data-hardware-role', 'UNDO');
  await button(page, 'undo-redo').click();
  await expect(stop).toBeEnabled();
  await stop.focus();
  await page.keyboard.down('Space');
  await page.waitForTimeout(2100);
  await page.keyboard.up('Space');
  await expect(strip.locator('.track-state')).toHaveText('EMPTY');
  await expect(track).toHaveAttribute('data-led-on', 'false');
  await expect(indicator).toHaveAttribute('data-indicator-pattern', 'off');
  await expectHaloLight(0, 0);
});

for (const viewport of [{ width: 1920, height: 1080 }, { width: 1366, height: 768 }]) {
  test(`fixed Classic layout and LCD at ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    const compact = page.locator('.zoom-compact');
    if (await compact.isVisible()) await compact.selectOption('fit');
    else await page.getByRole('button', { name: 'FIT', exact: true }).click();
    const expectedFit = await page.locator('.classic-viewport').evaluate(el => {
      const gutter = 2 * parseFloat(getComputedStyle(el).getPropertyValue('--faceplate-gutter'));
      const stage = el.querySelector('.classic-stage')!;
      const fit = Math.max(.8, Math.min(1, (el.clientWidth - gutter) / stage.scrollWidth, (el.clientHeight - gutter) / stage.scrollHeight));
      return String(Math.round(fit * 20) / 20);
    });
    if (await compact.isVisible()) {
      expect(expectedFit).toBe('1');
      await expect(compact).toHaveValue('100');
    } else {
      await expect(page.getByRole('slider', { name: 'Faceplate zoom', exact: true })).toHaveValue(expectedFit);
    }
    const transportLabels = [
      ['all-transport', 'ALL\nSTART/STOP'], ['undo-redo', 'UNDO/\nREDO'],
      ['tap-tempo', 'TAP\nTEMPO'], ['rhythm-start', 'START/\nSTOP'],
    ] as const;
    const centers = [];
    for (const [key, label] of transportLabels) {
      const legend = button(page, key).locator('.button-label');
      expect(await legend.innerText()).toBe(label);
      expect(await legend.evaluate(element => {
        const height = Number.parseFloat(getComputedStyle(element).lineHeight);
        return Math.round(element.getBoundingClientRect().height / (height * (element.closest('.rc505-face')!.getBoundingClientRect().width / 1520)));
      })).toBe(2);
      centers.push(await legend.evaluate(element => {
        const face = element.closest('.rc505-face')!.getBoundingClientRect();
        const scale = face.width / 1520;
        const cap = element.closest('button')!.getBoundingClientRect();
        const text = element.getBoundingClientRect();
        return {
          width: Math.round(cap.width / scale),
          height: Math.round(cap.height / scale),
          top: Math.round((cap.top - face.top) / scale),
          horizontalError: Math.abs((text.left + text.right - cap.left - cap.right) / (2 * scale)),
        };
      }));
    }
    for (const cap of centers) {
      expect([cap.width, cap.height, cap.top]).toEqual([80, 40, centers[0]!.top]);
      expect(cap.horizontalError).toBeLessThanOrEqual(1);
    }
    const buttonAlignment = await page.locator('.rc505-face').evaluate(face => {
      const scale = face.getBoundingClientRect().width / 1520;
      const center = (element: Element) => {
        const box = element.getBoundingClientRect();
        return { x: (box.left + box.width / 2) / scale, y: (box.top + box.height / 2) / scale };
      };
      const spread = (values: number[]) => Math.max(...values) - Math.min(...values);
      const slots = [...face.querySelectorAll('.fx-slot-button')];
      const transport = [...face.querySelectorAll('.transport-key')];
      const tracks = [...face.querySelectorAll('.track-strip')];
      return {
        rowCount: slots.length + transport.length,
        slotY: spread(slots.map(element => center(element).y)),
        transportY: spread(transport.map(element => center(element).y)),
        rowOffset: center(slots[0]!).y - center(transport[0]!).y,
        strips: tracks.map(strip => {
          const buttons = [...strip.querySelectorAll('.track-function-button, .stop-disc')];
          const cap = strip.querySelector('[data-panel-control="record-play"]')!;
          const legend = cap.querySelector('.rec-play-symbols')!;
          const capCenter = center(cap);
          const legendCenter = center(legend);
          return {
            columnX: spread(buttons.map(element => center(element).x)),
            symbolsY: spread([...legend.children].map(symbol => center(symbol).y)),
            legendX: Math.abs(capCenter.x - legendCenter.x),
            legendY: Math.abs(capCenter.y - legendCenter.y),
          };
        }),
      };
    });
    expect(buttonAlignment.rowCount).toBe(12);
    expect(buttonAlignment.slotY).toBeLessThanOrEqual(1);
    expect(buttonAlignment.transportY).toBeLessThanOrEqual(1);
    // The calibrated transport row is 4 faceplate pixels above the side bank controls.
    expect(buttonAlignment.rowOffset).toBeCloseTo(4, 1);
    expect(buttonAlignment.strips).toHaveLength(5);
    for (const strip of buttonAlignment.strips) {
      expect(Math.max(strip.columnX, strip.symbolsY, strip.legendX, strip.legendY)).toBeLessThanOrEqual(1);
    }
    await page.screenshot({ path: info.outputPath(`classic-${viewport.width}.png`), fullPage: true });
    await lcd(page).screenshot({ path: info.outputPath(`lcd-${viewport.width}.png`) });
    await page.locator('.classic-viewport').evaluate((element) => { element.scrollTop = element.scrollHeight; });
    const rings = page.locator('.rc505-face .loop-halo-container');
    await expect(rings).toHaveCount(5);
    for (const ring of await rings.all()) await expect(ring).toBeInViewport({ ratio: 0.99 });
    await page.screenshot({ path: info.outputPath(`classic-scrolled-${viewport.width}.png`), fullPage: true });
    await button(page, 'page-next').click();
    await page.setViewportSize({ width: 700, height: 500 });
    await expect(page.locator('.viewport-warning')).toBeVisible();
    await page.setViewportSize(viewport);
    await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'track-status');
  });
}
