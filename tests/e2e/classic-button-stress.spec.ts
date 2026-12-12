import { test, expect, type Locator, type Page } from '@playwright/test';

test.use({ viewport: { width: 1920, height: 1400 }, hasTouch: true, serviceWorkers: 'block' });
const face = (p: Page) => p.getByTestId('rc505-physical-face');
const lcd = (p: Page) => p.getByTestId('rc505-lcd-screen');
const key = (p: Page, name: string) => face(p).locator('[data-panel-control="' + name + '"]');
const strip = (p: Page, n: number) => face(p).locator('.track-strip[data-track-id="' + n + '"]');
const slot = (p: Page, bank: string, id: string) => p.getByTestId(bank + '-fx-slot-' + id);
const screen = (p: Page, expected: string) => expect(lcd(p)).toHaveAttribute('data-classic-screen', expected);
const hardware = 'button[data-hardware-control="button"]';
const tracks = [1, 2, 3, 4, 5];

async function point(button: Locator, id = 1) {
  const rect = await button.boundingBox();
  if (!rect) throw new Error('No hit box for ' + button);
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, id };
}

test.beforeEach(async ({ page, baseURL }) => {
  const origin = new URL(baseURL!);
  expect(['localhost', '127.0.0.1']).toContain(origin.hostname);
  expect(origin.port).not.toBe('5192');
  await page.route('**/*', r => new URL(r.request().url()).origin === origin.origin ? r.continue() : r.abort());
  await page.routeWebSocket(/.*/, ws => {
    if (new URL(ws.url()).host === origin.host) ws.connectToServer();
    else ws.close();
  });
  await page.clock.install();
  await page.goto('/?audio=browser&ui=classic&wiring=1');
  const panel = face(page);
  const dc = page.locator('[data-cable="dc"][data-end="0"]');
  await expect(panel).toHaveAttribute('data-boot-frame', '-1');
  await expect(page.getByRole('switch', { name: 'POWER', exact: true })).toBeChecked();
  await dc.press('Space');
  await expect(page.locator('[data-wiring-port="dc-in"]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dc).toHaveAttribute('data-connected-port', 'dc-in');
  await page.clock.fastForward(8400);
  await expect(panel).toHaveAttribute('data-boot-frame', '247');
  await expect(panel).toHaveAttribute('data-preview', 'true');
  await screen(page, 'memory-number');
  const count = await panel.evaluate((el, selector) => {
    const buttons = Array.from(el.querySelectorAll<HTMLButtonElement>(selector));
    const faults = new Set<string>();
    const guarded = new Set<HTMLButtonElement>();
    const name = (b: HTMLButtonElement) => [b.closest<HTMLElement>('[data-track-id]')?.dataset.trackId,
      b.dataset.testid || b.dataset.panelControl || b.dataset.trackControl || b.className].join('/');
    const check = () => {
      for (const b of buttons) {
        if (!b.isConnected || !el.contains(b)) faults.add('replaced ' + name(b));
        if (b.matches(':disabled,.is-disabled,[aria-disabled=true]')) faults.add('disabled ' + name(b));
        if (b.matches('.is-pressed,[data-pressed=true]')) faults.add('stuck ' + name(b));
      }
      return [...faults];
    };
    const observer = new MutationObserver(records => {
      for (const m of records) {
        const b = m.target as HTMLButtonElement;
        if (!buttons.includes(b)) continue;
        // Inspect old values too, so a change reversed within one task is still caught.
        if ((m.attributeName === 'disabled' && (m.oldValue !== null || b.disabled)) ||
            (m.attributeName === 'aria-disabled' && [m.oldValue, b.getAttribute('aria-disabled')].includes('true')) ||
            (m.attributeName === 'class' && /\bis-disabled\b/.test(m.oldValue + ' ' + b.className))) {
          faults.add('disabled ' + name(b));
        }
        if (guarded.has(b) && m.attributeName === 'data-led-on' &&
            (m.oldValue !== 'true' || b.dataset.ledOn !== 'true')) faults.add('lamp blinked ' + name(b));
      }
    });
    observer.observe(el, { subtree: true, attributeOldValue: true,
      attributeFilter: ['disabled', 'aria-disabled', 'class', 'data-led-on'] });
    Object.assign(window, { classicStress: { guarded, check } });
    check();
    return buttons.length;
  }, hardware);
  expect(count).toBeGreaterThanOrEqual(40);
});

test.afterEach(async ({ page }) => {
  if (!await page.evaluate(() => !!Reflect.get(window, 'classicStress'))) return;
  await page.clock.fastForward(1800);
  expect(await page.evaluate(() => Reflect.get(window, 'classicStress').check())).toEqual([]);
  await expect(face(page)).toHaveAttribute('data-preview', 'true');
  await expect(page.getByTestId('start-audio')).toHaveText(/^(START AUDIO|启动音频)$/);
});

async function guard(button: Locator) {
  await button.click();
  await expect(button).toHaveAttribute('data-led-on', 'true');
  await button.evaluate(b => Reflect.get(window, 'classicStress').guarded.add(b).size);
}

test('PLAY limits, repeated page presses, drag across keys and mouse focus', async ({ page }) => {
  await guard(slot(page, 'input', 'a'));
  await guard(strip(page, 5).locator('[data-track-control="fx"]'));
  const pages = ['memory-number', 'track-status', 'loop-tracks', 'loop-status', 'loop-level', 'input-fx', 'track-fx'];
  const next = await point(key(page, 'page-next'));
  const prev = await point(key(page, 'page-prev'));
  for (let cycle = 0; cycle < 3; cycle++) {
    for (const pos of [next, prev]) {
      await page.mouse.click(pos.x, pos.y, { clickCount: 5 });
      await screen(page, pages[pos === next ? 5 : 1]!);
      await page.mouse.click(pos.x, pos.y, { clickCount: 8 });
      await screen(page, pages[pos === next ? 6 : 0]!);
    }
  }
  await page.mouse.move(next.x, next.y);
  await page.mouse.down();
  await screen(page, 'track-status');
  await page.mouse.move(prev.x, prev.y, { steps: 5 });
  await page.mouse.up();
  await screen(page, 'track-status');
  await key(page, 'page-prev').click();
  for (const name of ['menu', 'loop', 'rhythm-edit', 'tap-tempo']) {
    const button = key(page, name);
    await button.click();
    await screen(page, ({ menu: 'menu-root', loop: 'loop-root', 'rhythm-edit': 'editor-rhythm', 'tap-tempo': 'tempo' } as Record<string,string>)[name]!);
    const outlines = await face(page).locator('button[data-hardware-control="button"], button[data-hardware-control="button"] .button-label').evaluateAll(nodes =>
      nodes.filter(n => {
        const s = getComputedStyle(n);
        const [red, , blue] = s.outlineColor.match(/\d+/g)?.map(Number) ?? [];
        return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 && blue! - red! > 40;
      }).map(n => n.outerHTML.slice(0, 150)));
    expect.soft(outlines, name + ' mouse outline').toEqual([]);
    await key(page, 'exit').click();
    await screen(page, 'memory-number');
  }
});

for (const bank of ['input', 'track']) {
  test(bank + ' FX A-D repeated presses, middle click, two-touch chord and cancelled hold', async ({ page }) => {
    await guard(slot(page, bank === 'input' ? 'track' : 'input', 'a'));
    const edit = page.getByTestId(bank + '-fx-edit-button');
    const exit = key(page, 'exit');
    const client = await page.context().newCDPSession(page);
    const first = await point(edit);
    const touch = (type: 'touchStart' | 'touchEnd' | 'touchCancel', ...touchPoints: typeof first[]) =>
      client.send('Input.dispatchTouchEvent', { type, touchPoints });
    await touch('touchStart', first);
    await expect(edit).toHaveAttribute('data-pressed', 'true');
    await page.clock.fastForward(800);
    await touch('touchCancel');
    await page.clock.fastForward(1800);
    await expect(edit).toHaveAttribute('data-pressed', 'false');
    await expect(edit).toHaveAttribute('data-fx-layer', 'NORMAL');
    await screen(page, 'memory-number');
    await edit.click({ delay: 1 });
    await page.clock.fastForward(400);
    await screen(page, 'editor-' + bank + '-fx');
    await exit.click();
    await screen(page, 'memory-number');
    for (const id of ['a', 'b', 'c', 'd']) {
      const button = slot(page, bank, id);
      const second = await point(button, 2);
      await page.mouse.click(second.x, second.y, { clickCount: 7 });
      await expect(button).toHaveAttribute('data-fx-enabled', 'true');
      await expect(button).toHaveAttribute('data-led-on', 'true');
      await button.click({ button: 'middle' });
      await screen(page, 'editor-' + bank + '-fx');
      await expect(button).toHaveAttribute('data-fx-selected', 'true');
      await expect(button).toHaveAttribute('data-fx-enabled', 'true');
      await exit.click();
      await button.click();
      await expect(button).toHaveAttribute('data-fx-enabled', 'false');
      await touch('touchStart', first);
      await touch('touchStart', first, second);
      await screen(page, 'editor-' + bank + '-fx');
      await touch('touchEnd', first);
      await touch('touchEnd');
      await expect(button).toHaveAttribute('data-fx-enabled', 'false');
      await expect(button).toHaveAttribute('data-fx-selected', 'true');
      await expect(edit).toHaveAttribute('data-pressed', 'false');
      await exit.click();
      await screen(page, 'memory-number');
    }
    await touch('touchStart', first);
    await page.clock.fastForward(1600);
    await expect(edit).toHaveAttribute('data-fx-layer', 'BANK_SELECT');
    await touch('touchEnd');
    await edit.click();
    await expect(edit).toHaveAttribute('data-fx-layer', 'NORMAL');
    await screen(page, 'memory-number');
  });
}

test('five tracks retain phrases through editors, undo/redo, cancelled STOP and clear', async ({ page }) => {
  await guard(slot(page, 'input', 'd'));
  await guard(slot(page, 'track', 'b'));
  const undo = key(page, 'undo-redo');
  for (const id of tracks) {
    const track = strip(page, id);
    const select = track.locator('[data-track-control="select"]');
    const rec = track.locator('[data-panel-control="record-play"]');
    const fx = track.locator('[data-track-control="fx"]');
    await fx.click();
    await expect(fx).toHaveAttribute('data-led-on', 'true');
    await rec.click();
    await expect(rec).toHaveAttribute('data-led-color', 'red');
    await rec.click();
    await expect(rec).toHaveAttribute('data-led-color', 'green');
    await track.locator('.stop-disc').click();
    await expect(select).toHaveAttribute('data-phrase-status', 'present');
    await select.click();
    await screen(page, 'editor-track');
    await expect(lcd(page).locator('.lcd-row.top')).toContainText('TRACK ' + id);
    await key(page, 'exit').click();
    await screen(page, 'memory-number');
  }
  await undo.click();
  await expect(undo).toHaveAttribute('data-led-on', 'true');
  for (const id of tracks) {
    const rec = strip(page, id).locator('[data-panel-control="record-play"]');
    await expect(rec).toHaveAttribute('data-hardware-role', 'UNDO');
    await rec.click();
    await expect(rec).toHaveAttribute('data-hardware-role', 'REDO');
    await rec.click();
    await expect(rec).toHaveAttribute('data-hardware-role', 'UNDO');
  }
  await undo.click();
  await expect(undo).toHaveAttribute('data-led-on', 'false');
  await expect(face(page).locator('[data-hardware-role="REC_PLAY"]')).toHaveCount(5);
  await expect(face(page).locator('[data-track-control="fx"][data-led-on="true"]')).toHaveCount(5);
  const stop = strip(page, 3).locator('.stop-disc');
  const client = await page.context().newCDPSession(page);
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [await point(stop)] });
  await expect(stop).toHaveClass(/is-pressed/);
  await page.clock.fastForward(350);
  await client.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await page.clock.fastForward(2500);
  await expect(stop).not.toHaveClass(/is-pressed/);
  await expect(face(page).locator('[data-phrase-status="present"]')).toHaveCount(5);
  await stop.hover();
  await page.mouse.down();
  await page.clock.fastForward(2500);
  await page.mouse.up();
  await expect(strip(page, 3).locator('[data-track-control="select"]')).toHaveAttribute('data-phrase-status', 'empty');
  await expect(face(page).locator('[data-phrase-status="present"]')).toHaveCount(4);
});

test('UNDO, ALL, ENTER and rhythm preserve physical keys and keyboard focus', async ({ page }) => {
  const undo = key(page, 'undo-redo');
  const all = key(page, 'all-transport');
  await undo.click();
  await expect(undo).toHaveCSS('outline-style', 'none');
  await expect(undo).toHaveAttribute('data-led-on', 'true');
  await page.keyboard.press('Shift+Tab');
  await expect(all).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(undo).toBeFocused();
  await expect(undo).toHaveCSS('outline-color', 'rgb(229, 229, 229)');
  await undo.press('Space');
  await expect(undo).toHaveAttribute('data-led-on', 'false');
  const rec = strip(page, 2).locator('[data-panel-control="record-play"]');
  await rec.click();
  await rec.click();
  await expect(rec).toHaveAttribute('data-led-color', 'green');
  await all.click();
  await expect(all).toHaveAttribute('data-led-on', 'false');
  await all.click();
  await expect(all).toHaveAttribute('data-led-on', 'true');
  await key(page, 'enter').click();
  await screen(page, 'mixer-inputs');
  await key(page, 'exit').click();
  await screen(page, 'memory-number');
  await key(page, 'rhythm-start').click();
  await expect(key(page, 'rhythm-start')).toHaveAttribute('data-rhythm-state', 'playing');
  await key(page, 'rhythm-start').click();
  await expect(rec).toHaveAttribute('data-led-color', 'green');
});

test('a wrapping operation message cannot move the panel under the pointer', async ({ page }) => {
  const stage = await page.locator('.classic-stage').evaluate(el => el.scrollHeight);
  await page.setViewportSize({ width: 1600, height: Math.round(stage * 0.91) + 164 });
  const undo = key(page, 'undo-redo');
  const settle = async () => page.clock.runFor(100);
  await settle();
  const before = await undo.boundingBox();
  const feedback = page.locator('#rc505-panel-feedback');
  const height = async () => (await page.getByTestId('audio-status-footer').boundingBox())!.height;
  const short = await height();
  await feedback.evaluate(el => el.appendChild(document.createTextNode('Waiting for Native response. '.repeat(24))));
  await settle();
  expect(await height()).toBeGreaterThan(short);
  expect(await undo.boundingBox()).toEqual(before);
});
