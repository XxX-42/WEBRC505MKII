import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test, expect } from '@playwright/test';
import type { NativeStatus } from '../../src/audio/NativeBridgeClient';

const host = process.env.NATIVE_BRIDGE_SIMULATION_EXECUTABLE;
const endpoint = 'http://127.0.0.1:18755';
const url = '/?audio=native&ui=classic&wiring=1';

test('Native desktop routing survives closing the UI and reopening an empty desk', async ({ page, context }) => {
  test.skip(!host, 'Requires the isolated Native simulation host.');
  test.setTimeout(90_000);
  const healthy = () => fetch(endpoint + '/health').then(r => r.ok).catch(() => false);
  expect(await healthy(), 'Dedicated simulation port must be free').toBe(false);
  const child = spawn(host!, [], { windowsHide: true, stdio:'ignore',
    env: { ...process.env, WEBRC_NATIVE_BRIDGE_PORT:'18755' } });
  const state = async (): Promise<NativeStatus> => {
    const response = await fetch(endpoint + '/v1/status');
    expect(response.ok).toBeTruthy();
    return response.json();
  };
  try {
    await expect.poll(healthy).toBe(true);
    // Even a production preview must never send this test to a real host.
    await context.route('http://127.0.0.1:17755/**', route =>
      route.continue({ url: route.request().url().replace(':17755/', ':18755/') }));
    await page.goto('/?audio=native&ui=classic');
    await expect(page).toHaveURL(url);
    await expect(page.getByTestId('wiring-scene')).toHaveCount(1);
    const ui = (name: string) => page.getByTestId(name);
    await ui('desk-audio').click();
    await ui('desk-mode').selectOption('select');
    for (const [jack,channel] of [['desk-mic-1','1:1'],['desk-phones','1:2']] as const) {
      await page.locator('[data-route-jack="' + jack + '"]').click();
      await ui('desk-device').selectOption('WASAPI:1');
      await ui('desk-channel').selectOption(channel);
      await ui('desk-apply').click();
    }
    await page.locator('dialog .link').filter({hasText:/主设备|primary devices/i}).click();
    await ui('apply-native-device-settings').click();
    const live = async () => (await state()).audioRouteStatus?.filter(s => s.online && (s.level ?? 0) > 0).length;
    await expect.poll(live,{timeout:15000}).toBe(2);
    const before = await state();
    await page.close();
    await expect.poll(live).toBe(2);
    const newPage = await context.newPage();
    await newPage.addInitScript(() => {
      localStorage.removeItem('webrc505.desk.devices.v1.native');
      localStorage.removeItem('webrc505.desk.mode');
    });
    await newPage.goto(url);
    await newPage.getByTestId('desk-audio').click();
    await expect(newPage.getByRole('button',{name:/应用当前接线|Apply desk patch/})).toBeVisible({timeout:15000});
    const reopened = await state();
    expect(reopened.hostIncarnationId).toEqual(before.hostIncarnationId);
    expect(reopened.audioRoutes).toEqual(before.audioRoutes);
    await expect.poll(live).toBe(2);
    await newPage.close();
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child,'exit');
      child.kill();
      await exit;
    }
  }
});
