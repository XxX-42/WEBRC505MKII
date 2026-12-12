import { expect, test, type Page } from '@playwright/test';

const classic = '/?audio=browser&ui=classic';
const face = (page: Page) => page.getByTestId('rc505-physical-face');
const dc = (page: Page) => page.locator('[data-cable="dc"][data-end="0"]');
const power = (page: Page) => page.getByRole('switch', { name: 'POWER', exact: true });
const frame = (page: Page) => face(page).getAttribute('data-boot-frame');

test.use({ viewport: { width: 1920, height: 1400 } });

async function openDesk(page: Page) {
  await page.clock.install();
  await page.addInitScript(() => {
    const calls: string[] = [];
    Object.assign(window, { audioRequests: calls });
    const resume = AudioContext.prototype.resume;
    AudioContext.prototype.resume = function () {
      calls.push('resume');
      return resume.call(this);
    };
    const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = constraints => {
      calls.push('getUserMedia');
      return capture(constraints);
    };
  });
  await page.goto(classic + '&wiring=1');
  await expect(dc(page)).toBeVisible();
  await expect(page.getByTestId('rc505-boot-lcd').locator('svg')).toHaveCSS('border-top-width', '0px');
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 500);
  await expect(power(page)).toBeChecked();
  await expect(face(page)).toHaveAttribute('data-boot-frame', '-1');
  await expect(page.getByTestId('rc505-boot-lcd')).toHaveAttribute('data-boot-phase', 'off');
}

async function plugIn(page: Page) {
  const adapter = page.locator('[data-cable="dc"][data-end="1"]');
  if (!await adapter.getAttribute('data-connected-port')) {
    await adapter.press('Space');
    await expect(page.locator('[data-wiring-port="ac-1"]')).toBeFocused();
    await page.keyboard.press('Enter');
  }
  await dc(page).press('Space');
  await expect(page.locator('[data-wiring-port="dc-in"]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dc(page)).toHaveAttribute('data-connected-port', 'dc-in');
}

async function expectLocked(page: Page) {
  const loop = page.getByTestId('physical-loop-button');
  const record = face(page).locator('[data-track-id="1"] [data-panel-control="record-play"]');
  for (const control of [loop, record]) {
    await control.focus();
    await expect(control).not.toBeFocused();
  }
}

async function expectInteractive(page: Page) {
  await page.getByTestId('physical-loop-button').click();
  await expect(page.getByTestId('rc505-lcd-screen')).toHaveAttribute('data-classic-screen', 'loop-root');
}

async function expectAudioIdle(page: Page) {
  await expect(page.getByTestId('start-audio')).toHaveText(/^(START AUDIO|启动音频)$/);
  expect(await page.evaluate(() => Reflect.get(window, 'audioRequests'))).toEqual([]);
}

test('DC insertion starts boot, unplug cancels it, and reconnection starts from zero', async ({ page }) => {
  await openDesk(page);
  await expectLocked(page);
  await plugIn(page);
  expect(await frame(page)).toBe('0');
  await page.clock.fastForward(1000);
  const progress = Number(await frame(page));
  expect(progress).toBeGreaterThan(0);
  expect(progress).toBeLessThan(240);
  await expectLocked(page);

  await dc(page).press('Delete');
  await expect(face(page)).toHaveAttribute('data-boot-frame', '-1');
  await page.clock.fastForward(5000);
  expect(await frame(page)).toBe('-1');
  await expect(power(page)).toBeChecked();
  await plugIn(page);
  expect(await frame(page)).toBe('0');
  await page.clock.fastForward(8600);
  await expect(face(page)).toHaveAttribute('data-boot-frame', '255');
  await expect(page.getByTestId('rc505-boot-lcd')).toBeHidden();
  await expectInteractive(page);
  await expectAudioIdle(page);
});

test('POWER gates DC and restarts boot, while folding and cancelling cable moves preserve it', async ({ page }) => {
  await openDesk(page);
  await power(page).click();
  await plugIn(page);
  await page.clock.fastForward(5000);
  expect(await frame(page)).toBe('-1');
  await power(page).click();
  expect(await frame(page)).toBe('0');
  await page.clock.fastForward(1000);
  const progress = await frame(page);
  expect(Number(progress)).toBeGreaterThan(0);

  const toggle = page.getByTestId('wiring-toggle');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(await frame(page)).toBe(progress);
  await toggle.click();
  for (const plug of [dc(page), page.locator('[data-cable="dc"][data-end="1"]')]) {
    await plug.press('Space');
    await expect(plug).toHaveAttribute('aria-pressed', 'true');
    expect(await frame(page)).toBe(progress);
    await page.keyboard.press('Escape');
    await expect(plug).toHaveAttribute('aria-pressed', 'false');
    expect(await frame(page)).toBe(progress);
  }

  await power(page).press('Space');
  await expect(dc(page)).toHaveAttribute('data-connected-port', 'dc-in');
  await expect(page.getByTestId('rc505-lcd-fade')).toBeAttached();
  expect(await frame(page)).toBe('-2');
  await page.clock.fastForward(500);
  expect(await frame(page)).toBe('-1');
  await power(page).press('Space');
  expect(await frame(page)).toBe('0');
  await page.clock.fastForward(8600);
  expect(await frame(page)).toBe('255');
  await power(page).click();
  expect(await frame(page)).toBe('-2');
  await expectLocked(page);
  await expectAudioIdle(page);
});

test('POWER fades the current LCD to black in 500 ms, hard unplug and restart cancel it', async ({ page }) => {
  await openDesk(page);
  const lcd = page.getByTestId('rc505-boot-lcd');
  await plugIn(page);
  await page.clock.fastForward(8600);
  await expectInteractive(page);
  const fade = page.getByTestId('rc505-lcd-fade');
  const screen = page.getByTestId('rc505-lcd-screen');
  await power(page).click();
  await expectLocked(page);
  await expect(fade).toHaveCSS('opacity', '0');
  await expect(fade.locator('svg')).toHaveCSS('background-color', 'rgb(0, 0, 0)');
  await expect(fade.locator('svg > *')).toHaveCount(0);
  await expect(face(page).locator('.boot-ring[data-boot-lit="true"]')).toHaveCount(0);
  for (const elapsed of [125, 250, 375, 499]) {
    await page.clock.runFor(elapsed === 499 ? 124 : 125);
    await expect(screen).toHaveAttribute('data-classic-screen', 'loop-root');
    const opacity = await fade.evaluate(el => Number(getComputedStyle(el).opacity));
    expect(Math.abs(opacity - elapsed / 500)).toBeLessThan(0.04);
  }
  await page.clock.runFor(1);
  await expect(fade).toHaveCount(0);
  await expect(lcd).toHaveAttribute('data-boot-phase', 'off');
  await expect(lcd.locator('svg')).toHaveCSS('background-color', 'rgb(0, 0, 0)');
  await power(page).click();
  await page.clock.fastForward(8600);
  await power(page).click();
  await page.clock.fastForward(350);
  await dc(page).press('Delete');
  await expect(lcd).toHaveAttribute('data-boot-phase', 'off');
  await plugIn(page);
  await expect(lcd).toHaveAttribute('data-boot-phase', 'off');
  await power(page).click();
  await page.clock.fastForward(8200);
  await power(page).click();
  await page.clock.fastForward(300);
  await power(page).click();
  await expect(fade).toHaveCount(0);
  expect(await frame(page)).toBe('0');
  await page.clock.fastForward(1500);
  await expect(lcd).toHaveAttribute('data-boot-phase', 'boss');
  await expectAudioIdle(page);
});

test('wired startup keeps the five physical faders at 100% and MIXER at 100', async ({ page }, testInfo) => {
  test.setTimeout(90000);
  await page.addInitScript(() => {
    localStorage.setItem('webrc505.desk.mode', 'select');
    localStorage.setItem('webrc505.desk.devices.v1.browser', JSON.stringify({
      'desk-mic-1': { deviceId: 'default', channel: 1, channelCount: 1 },
    }));
  });
  await page.goto(classic + '&wiring=1');
  await plugIn(page);
  const start = page.getByTestId('start-audio');
  await start.click();
  await expect(start).toBeDisabled({ timeout: 25000 });
  await expect(page.getByTestId('rc505-boot-lcd')).toBeHidden({ timeout: 20000 });
  const key = (name: string) => face(page).locator(`[data-panel-control="${name}"]`);
  await key('enter').click();
  await key('page-next').click();
  const gains = face(page).locator('.lcd-mixer-gain');
  await expect(gains).toHaveText(['100', '100', '100', '100']);
  const faders = face(page).locator('.track-strip .fader-input');
  await expect(faders).toHaveCount(5);
  for (const fader of await faders.all()) await expect(fader).toHaveValue('100');
  await face(page).screenshot({ path: testInfo.outputPath('wired-mixer.png') });
  await key('page-next').click();
  await expect(gains.first()).toHaveText('100');
});

test('LCD advances continuously and the five centre keys pulse once after Play', async ({ page }) => {
  test.setTimeout(180000);
  await openDesk(page);
  await face(page).evaluate(panel => {
    const sequence: string[] = [];
    const pulses: string[] = [];
    Object.assign(window, { bootSequence: sequence, bootPulses: pulses });
    const observer = new MutationObserver(() => {
      const phase = panel.querySelector<HTMLElement>('.boot-lcd')?.dataset.bootPhase ?? 'play';
      const lit = Array.from(panel.querySelectorAll('.boot-ring[data-boot-lit="true"]'),
        ring => ring.closest<HTMLElement>('[data-track-id]')!.dataset.trackId).join('');
      const red = panel.querySelectorAll('[data-panel-control="record-play"][data-led-on="true"][data-led-color="red"]').length;
      const bar = panel.querySelector('.boot-lcd rect')?.getAttribute('width') ?? '';
      if (Number(panel.dataset.bootFrame) >= 240) {
        pulses.push(Array.from(panel.querySelectorAll<HTMLElement>('[data-panel-control="record-play"]'),
          key => key.dataset.startupPulse ?? '-').join('/'));
      }
      sequence.push([panel.dataset.bootFrame, phase, lit, red, bar].join('/'));
    });
    observer.observe(panel, { attributeFilter: ['data-boot-frame'] });
  });
  await plugIn(page);
  await page.clock.runFor(7999);
  expect(await frame(page)).toBe('239');
  await page.clock.runFor(17);
  expect(await frame(page)).toBe('240');
  await expect(page.getByTestId('rc505-boot-lcd')).toBeHidden();
  await page.clock.runFor(100);
  const keys = face(page).locator('[data-panel-control="record-play"]');
  const stopWidths = await face(page).locator('.stop-disc').evaluateAll(buttons =>
    buttons.map(button => getComputedStyle(button).borderTopWidth));
  expect(stopWidths).toEqual(Array(5).fill('7px'));
  const lenses = await keys.evaluateAll(buttons => buttons.map(button => {
    const ring = getComputedStyle(button.querySelector('.led-ring')!);
    return {
      rim: ring.borderTopColor,
      width: ring.borderTopWidth,
      symbol: getComputedStyle(button.querySelector('.record-symbol')!).backgroundColor,
      capBorder: getComputedStyle(button).borderTopColor,
    };
  }));
  expect(lenses).toEqual(stopWidths.map(width => ({
    rim: 'rgb(217, 43, 43)', width, symbol: 'rgb(217, 43, 43)', capBorder: 'rgba(0, 0, 0, 0)',
  })));
  await page.clock.runFor(450);
  const sequence: string[] = await page.evaluate(() => Reflect.get(window, 'bootSequence'));
  const levels = ['-', '-', ...['0.78', '0.8024', '0.8458', '1'].flatMap(level => Array(3).fill(level)), '0', '-'];
  expect(await page.evaluate(() => Reflect.get(window, 'bootPulses')))
    .toEqual(levels.map(level => Array(5).fill(level).join('/')));
  const bars = sequence.slice(32, 240).map(row => Number(row.split('/')[4]));
  expect([bars[0], bars[207]]).toEqual([3, 127]);
  expect(bars.slice(1).every((value, index) => [0, 1].includes(value - bars[index]!))).toBe(true);
  const expected = Array.from({ length: 256 }, (_, n) => {
    const phase = n < 32 ? 'backlight' : n < 114 ? 'boss' : n < 240 ? 'model' : 'play';
    const lit = n < 28 || n >= 240 ? '' : n < 43 ? '1' : n < 45 ? '12' : n < 59 ? '2'
      : n < 62 ? '23' : n < 77 ? '3' : n < 79 ? '34' : n < 95 ? '4' : n < 97 ? '45'
      : n < 114 ? '5' : '12345';
    return [n, phase, lit, n >= 242 && n < 254 ? 5 : 0].join('/');
  });
  expect(sequence.map(row => row.slice(0, row.lastIndexOf('/')))).toEqual(expected);
  await expectInteractive(page);
  await power(page).click();
  await power(page).click();
  await page.clock.fastForward(8150);
  await expect(page.getByTestId('rc505-lcd-screen')).toHaveAttribute('data-classic-screen', 'memory-number');
  await expect(face(page).locator('[data-startup-pulse]')).toHaveCount(5);
  await power(page).click();
  await page.clock.fastForward(1000);
  await expect(face(page).locator('[data-startup-pulse]')).toHaveCount(0);
  expect(await frame(page)).toBe('-1');
  await expectAudioIdle(page);
});

test('Classic without wiring keeps its immediately interactive preview', async ({ page }) => {
  await page.goto(classic);
  await expect(face(page)).toBeVisible();
  expect(await frame(page)).toBeNull();
  await expect(page.getByTestId('rc505-boot-lcd')).toHaveCount(0);
  await power(page).click();
  expect(await frame(page)).toBeNull();
  await expectInteractive(page);
  await expect(page.getByTestId('start-audio')).toHaveText(/^(START AUDIO|启动音频)$/);
});
