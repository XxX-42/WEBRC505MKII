import { expect, test, type Page } from '@playwright/test';
import type { AudioRoute } from '../../src/audio/DeskRouting';

test.use({ viewport: { width: 1920, height: 1700 }, locale: 'en-US' });
const url = '/?audio=browser&ui=classic&wiring=1';
const device = (page: Page, id: string) => page.locator(`[data-desk-device="${id}"]`);
const endpoint = (page: Page, id: string) => page.locator('.peripheral').filter({ has: device(page, id) });
const tip = (page: Page, id: string) => page.locator(`[data-connected-port="${id}"]`);

async function patch(page: Page, desk: string, rear: string) {
  await page.locator(`[data-desk-port="${desk}"]`).press('Space');
  await page.locator(`[data-wiring-port="${rear}"]`).press('Enter');
  await expect(tip(page, desk)).toHaveCount(1);
  await expect(tip(page, rear)).toHaveCount(1);
}

async function bind(page: Page, id: string, channel: string, value?: string) {
  await page.locator(`[data-route-jack="${id}"]`).click();
  await page.getByTestId('desk-device').selectOption(value ?? { index: 1 });
  await page.getByTestId('desk-channel').selectOption(channel);
  await page.getByTestId('desk-apply').click();
  await expect(page.getByTestId('desk-routing').getByRole('status')).toBeVisible();
}

test('Browser opens the selected capture only with a complete cable in physical mode', async ({ page }) => {
  // Chromium's fake media devices exercise the actual browser stream and its lifetime.
  await page.addInitScript(() => {
    const tracks: MediaStreamTrack[] = [];
    const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      const stream = await get(constraints);
      tracks.push(...stream.getAudioTracks());
      return stream;
    };
    Object.defineProperty(window, 'liveDeskCaptures', { get: () => tracks.filter(t => t.readyState === 'live').length });
  });
  const captures = () => page.evaluate(() => Reflect.get(window, 'liveDeskCaptures'));
  const mic = endpoint(page, 'desk-mic-1');
  await page.goto(url);
  await device(page, 'desk-mic-1').click();
  await expect(page.getByTestId('desk-mode')).toHaveValue('physical');
  await bind(page, 'desk-mic-1', '1:1');
  await bind(page, 'desk-phones', '1:2');
  await page.getByTestId('desk-close').click();
  await patch(page, 'desk-phones', 'phones');
  await page.getByTestId('start-audio').click();
  await expect(endpoint(page, 'desk-phones')).toHaveAttribute('data-state', 'online', { timeout: 15000 });
  await expect(mic).toHaveAttribute('data-state', 'idle');
  expect(await captures()).toBe(0);
  await patch(page, 'desk-mic-1', 'mic-1');
  await expect(mic).toHaveAttribute('data-state', 'online');
  await expect.poll(captures).toBe(1);
  await tip(page, 'mic-1').press('Delete');
  await expect(tip(page, 'desk-mic-1')).toHaveCount(1);
  await expect(mic).toHaveAttribute('data-state', 'idle');
  await expect.poll(captures).toBe(0);
  await device(page, 'desk-mic-1').click();
  await page.getByTestId('desk-mode').selectOption('select');
  await expect(mic).toHaveAttribute('data-state', 'online');
  await expect.poll(captures).toBe(1);
  await page.getByTestId('desk-mode').selectOption('physical');
  await expect.poll(captures).toBe(0);
  await expect(endpoint(page, 'desk-phones')).toHaveAttribute('data-state', 'online');
});

test('Memory overrides a global device without overwriting it and can inherit it again', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.enumerateDevices = async () => ['Vocal A', 'Vocal B'].map(label => ({
      deviceId: label, kind: 'audioinput', label, groupId: label,
      getCapabilities: () => ({ channelCount: { max: 4 } }), toJSON: () => ({}),
    } as InputDeviceInfo));
  });
  await page.goto(url);
  await device(page, 'desk-mic-1').click();
  const scope = page.getByTestId('desk-scope');
  const source = page.getByTestId('desk-device');
  const channel = page.getByTestId('desk-channel');
  const routing = page.getByTestId('desk-routing');
  await expect(scope).toHaveValue('global');
  await bind(page, 'desk-mic-1', '1:1', 'Vocal A');
  await scope.selectOption('memory');
  await routing.locator('.tracks label').nth(1).click();
  await bind(page, 'desk-mic-1', '3:2', 'Vocal B');
  await expect(device(page, 'desk-mic-1')).toContainText('Vocal B');
  await page.getByTestId('desk-close').click();
  await device(page, 'desk-mic-1').click();
  await expect(scope).toHaveValue('memory');
  await expect(source).toHaveValue('Vocal B');
  await expect(channel).toHaveValue('3:2');
  await expect(routing.locator('.tracks input').nth(1)).not.toBeChecked();
  await scope.selectOption('global');
  await expect(source).toHaveValue('Vocal A');
  await expect(channel).toHaveValue('1:1');
  await expect(routing.locator('.tracks input').nth(1)).toBeChecked();
  await expect(device(page, 'desk-mic-1')).toContainText('Vocal B');
  await scope.selectOption('memory');
  await page.getByTestId('desk-inherit').click();
  await expect(device(page, 'desk-mic-1')).toContainText('Vocal A');
  await page.getByTestId('desk-mode').selectOption('select');
  await page.reload();
  await page.locator('.app-menu summary').click();
  await page.locator('.app-menu').getByRole('button', { name: 'AUDIO SETTINGS', exact: true }).click();
  await expect(page.locator('.desk-summary')).toContainText('Vocal A');
  await expect(page.locator('#browser-input-device')).toHaveCount(0);
  await page.getByTestId('open-desk-routes').click();
  await expect(routing).toBeVisible();
  await expect(source).toHaveValue('Vocal A');
  await expect(channel).toHaveValue('1:1');
  await expect(scope).toHaveValue('global');
  await expect(page.getByTestId('desk-mode')).toHaveValue('select');
});

test('WRITE saves a device override with its patch, leaving a blank Memory on global settings', async ({ page }) => {
  test.setTimeout(60000);
  await page.goto(url);
  await page.locator('[data-cable="dc"][data-end="0"]').press('Space');
  await page.locator('[data-wiring-port="dc-in"]').press('Enter');
  await page.locator('[data-ac-outlet="ac-1"]').click();
  await device(page, 'desk-mic-1').click();
  await bind(page, 'desk-mic-1', '1:1');
  await bind(page, 'desk-phones', '1:1');
  await page.getByTestId('desk-scope').selectOption('memory');
  await bind(page, 'desk-phones', '1:2');
  await page.getByTestId('desk-close').click();
  await patch(page, 'desk-mic-1', 'mic-1');
  await patch(page, 'desk-phones', 'phones');
  await page.getByTestId('start-audio').click();
  await expect(page.getByTestId('rc505-physical-face')).toHaveAttribute('data-boot-frame', '255', { timeout: 18000 });
  const key = (id: string) => page.locator(`[data-panel-control="${id}"]`);
  const lcd = page.getByTestId('rc505-lcd-screen');
  for (const [control, pointerId, event] of [['exit', 41, 'pointerdown'], ['enter', 42, 'pointerdown'],
    ['enter', 42, 'pointerup'], ['exit', 41, 'pointerup']] as const) {
    await key(control).dispatchEvent(event, { pointerId, pointerType: 'touch', button: 0, isPrimary: pointerId === 41 });
  }
  await expect(lcd).toHaveAttribute('data-classic-screen', 'memory-choose');
  const encoder = key('screen-encoder-1');
  await encoder.click();
  await key('enter').click();
  await expect(lcd).toHaveAttribute('data-classic-screen', 'memory-number');
  await encoder.press('ArrowRight');
  await expect(tip(page, 'phones')).toHaveCount(0);
  await device(page, 'desk-phones').click();
  await expect(page.getByTestId('desk-channel')).toHaveValue('1:1');
  await expect(page.getByTestId('desk-scope')).toHaveValue('global');
  await page.getByTestId('desk-close').click();
  await encoder.press('ArrowLeft');
  await expect(tip(page, 'phones')).toHaveCount(1);
  await expect(tip(page, 'desk-phones')).toHaveCount(1);
  await device(page, 'desk-phones').click();
  await expect(page.getByTestId('desk-channel')).toHaveValue('1:2');
  await expect(page.getByTestId('desk-scope')).toHaveValue('memory');
});

test('Native sends independent ASIO and WASAPI assignments, including channel offsets and cable state', async ({ page }) => {
  const input = { backend: 'ASIO', id: 'ASIO:RC-505mk2', deviceId: 'ASIO:7', name: 'RC-505mk2', channels: 4,
    channelNames: ['MAIN', 'MAIN(R)', 'SUB1', 'SUB1(R)'], sampleRates: [48000] };
  const output = { backend: 'WASAPI', id: 'WASAPI:10', deviceId: 'WASAPI:10', name: 'Test phones', channels: 2, sampleRates: [48000] };
  let routes: AudioRoute[] = [];
  await page.route('http://127.0.0.1:18755/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/v1/audio/routes' && request.method() === 'POST') {
      routes = request.postDataJSON().audioRoutes ?? [];
    }
    const status = { ok: true, engineRunning: true, bridgeHealthy: true, backend: 'WASAPI', state: 'Empty',
      nativeLooperTrackCount: 5, sampleRate: 48000, bufferFrames: 128,
      audioRouteStatus: routes.map(r => ({ portId: r.portId, online: r.connected, level: 0 })) };
    const json = path === '/v1/audio/routes' && request.method() === 'GET'
      ? { ok: true, inputs: [input], outputs: [output] } : status;
    await route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json });
  });
  await page.goto('/?audio=native&ui=classic&wiring=1');
  await patch(page, 'desk-mic-1', 'mic-1');
  await device(page, 'desk-mic-1').click();
  await bind(page, 'desk-mic-1', '3:2', input.id);
  await expect(page.getByTestId('desk-channel').locator('option:checked')).toContainText('SUB1 · 3/4');
  await bind(page, 'desk-phones', '2:1', output.id);
  await expect.poll(() => routes).toMatchObject([
    { portId: 'desk-mic-1', direction: 'input', deviceId: input.deviceId, backend: 'ASIO', channel: 3, channelCount: 2, connected: true, rearPortId: 'mic-1' },
    { portId: 'desk-phones', direction: 'output', deviceId: output.deviceId, backend: 'WASAPI', channel: 2, channelCount: 1, connected: false },
  ]);
  await page.getByTestId('desk-close').click();
  await patch(page, 'desk-phones', 'phones');
  await expect.poll(() => routes[1]).toMatchObject({ connected: true, rearPortId: 'phones' });
  await tip(page, 'desk-mic-1').press('Delete');
  await expect.poll(() => routes.map(r => r.connected)).toEqual([false, true]);
});

test('MIDI Learn listens to patched inputs and exposes additional USB sources and global locks only in extended mode', async ({ page }) => {
  await page.addInitScript(() => {
    const inputs = new Map(['DIN', 'USB', 'Pad'].map(id =>
      [id, Object.assign(new EventTarget(), { id, name: id, state: 'connected' })] as const));
    const access = Object.assign(new EventTarget(), { inputs });
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: async () => access });
    Object.defineProperty(window, 'sendDeskCC', { value: (id: string, cc: number) =>
      inputs.get(id)!.dispatchEvent(Object.assign(new Event('midimessage'), { data: new Uint8Array([0xb1, cc, 96]) })) });
  });
  await page.goto(url);
  await patch(page, 'desk-midi', 'midi-in');
  await patch(page, 'desk-pc', 'usb');
  await device(page, 'desk-midi').click();
  const dialog = page.getByTestId('midi-desk');
  const signal = dialog.getByRole('status');
  const scope = page.getByTestId('midi-scope');
  await expect(page.getByTestId('midi-mode')).toHaveValue('false');
  await expect(scope.locator('option')).toHaveCount(1);
  await page.getByTestId('midi-connect').click();
  await page.getByTestId('midi-din').selectOption('DIN');
  await expect(page.getByTestId('midi-usb').locator('option[value="DIN"]')).toHaveAttribute('disabled', '');
  await page.getByTestId('midi-usb').selectOption('USB');
  await expect(signal).toContainText('Connected 2');
  await page.getByTestId('midi-clock').selectOption('USB');
  await page.getByTestId('midi-learn').click();
  await page.evaluate(() => {
    Reflect.get(window, 'sendDeskCC')('Pad', 4);
    Reflect.get(window, 'sendDeskCC')('DIN', 21);
  });
  await expect(dialog.getByLabel('Number', { exact: true })).toHaveValue('21');
  await page.getByTestId('midi-apply').click();
  await expect(dialog.locator('.assigns button').first()).toHaveClass(/enabled/);
  await page.getByTestId('midi-mode').selectOption('true');
  await dialog.getByLabel('Pad', { exact: true }).check();
  await expect(signal).toContainText('Connected 3');
  await scope.selectOption('true');
  await dialog.getByLabel('Lock', { exact: true }).check();
  await page.getByTestId('midi-learn').click();
  await page.evaluate(() => Reflect.get(window, 'sendDeskCC')('Pad', 70));
  await expect(dialog.getByLabel('Number', { exact: true })).toHaveValue('70');
  await page.getByTestId('midi-apply').click();
  await scope.selectOption('false');
  await expect(dialog.getByLabel('Number', { exact: true })).toHaveValue('21');
  await page.getByTestId('midi-close').click();
  await tip(page, 'usb').press('Delete');
  await device(page, 'desk-midi').click();
  await expect(signal).toContainText('Connected 1');
  await scope.selectOption('true');
  await expect(dialog.getByLabel('Lock', { exact: true })).toBeChecked();
  await expect(dialog.getByLabel('Number', { exact: true })).toHaveValue('70');
});
