import path from 'node:path';
import { expect, test } from '@playwright/test';
import { lcdField, openEnhancedTools, openLcdPage } from './uiHelpers';

test.beforeEach(async ({ page }) => {
  await page.addInitScript({ path: path.join(process.cwd(), 'tests', 'e2e', 'initMocks.js') });
});

test('Native rhythm reads host settings in Classic and sends advanced settings from Enhanced', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/?audio=native&ui=tech&rhythmUiE2e=1');
  await openLcdPage(page, 'rhythm-edit-button');
  const pattern = lcdField(page, 'pattern');
  const kit = lcdField(page, 'kit');

  await expect(pattern).toBeEnabled();
  await expect(pattern).toHaveAttribute('aria-valuetext', /198 ·/);
  await expect(kit).toHaveValue('12');
  await expect(kit).toHaveAttribute('aria-valuetext', /13 ·/);
  await expect(lcdField(page, 'variation')).toHaveAttribute('aria-valuetext', 'C');
  expect(await page.evaluate(() => (window as unknown as { __rc505NativeRhythmRequests: unknown[] }).__rc505NativeRhythmRequests.length)).toBe(0);

  const tools = await openEnhancedTools(page, 'RHYTHM TOOLS');
  const setting = (key: string) => tools.getByTestId(`enhanced-field-${key}`);
  const next = tools.getByRole('button', { name: 'NEXT', exact: true });
  const setNumber = async (key: string, value: string) => {
    await setting(key).fill(value);
    await setting(key).press('Enter');
  };
  await expect(setting('pattern').locator('option')).toHaveCount(240);
  await expect(setting('volume')).toHaveValue('73');
  await setting('pattern').selectOption('240');
  await setting('kit').selectOption('16');
  await setNumber('volume', '84');
  await setNumber('bpm', '94');
  await next.click();
  await expect(setting('swing')).toHaveValue('67');
  await setting('variation').selectOption('3');
  await setting('section').selectOption({ label: 'FILL' });
  await setNumber('swing', '75');
  await setting('quantize').selectOption({ label: '1/4' });
  await next.click();
  const playStop = setting('play-stop');
  await expect(playStop).toContainText('START RHYTHM');

  await playStop.click();
  await expect.poll(() => page.evaluate(() => {
    const requests = (window as unknown as { __rc505NativeRhythmRequests: unknown[] }).__rc505NativeRhythmRequests;
    return requests.at(-1);
  })).toEqual({ enabled: true, bpm: 94, kitIndex: 16, patternIndex: 240, variation: 'D', section: 'fill', swingPercent: 75, quantizeGrid: '1/4', volume: 84 });
  await expect(playStop).toContainText('STOP RHYTHM');
  await expect(page.locator('.device-drawer-layer[data-open="true"]')).toHaveCount(0);

  await playStop.click();
  await expect.poll(() => page.evaluate(() => {
    const requests = (window as unknown as { __rc505NativeRhythmRequests: unknown[] }).__rc505NativeRhythmRequests;
    return requests.at(-1);
  })).toMatchObject({ enabled: false });
  await expect(playStop).toContainText('START RHYTHM');
});

test('Native rhythm LCD fields fail closed for incomplete or unavailable bridge status', async ({ page }) => {
  await page.goto('/?audio=native&ui=classic&rhythmUiE2e=1');
  const screen = await openLcdPage(page, 'rhythm-edit-button');
  const pattern = lcdField(page, 'pattern');
  await expect(pattern).toBeEnabled();

  await page.evaluate(() => {
    const state = (window as unknown as { __rc505NativeRhythmState: Record<string, unknown> }).__rc505NativeRhythmState;
    delete state.swingPercent;
  });
  await expect(pattern).toBeDisabled();
  await expect(screen.locator('.lcd-status')).toContainText('This Native bridge does not report the suppor');
  await expect(screen.locator('.lcd-status')).toHaveAttribute('title', /does not report the supported rhythm settings/);
  const playStop = page.locator('[data-panel-control="rhythm-start"]');
  await expect(playStop).toBeDisabled();

  await page.evaluate(() => {
    const state = (window as unknown as { __rc505NativeRhythmState: Record<string, unknown> }).__rc505NativeRhythmState;
    Object.assign(state, { swingPercent: 67, available: false, statusNote: 'Native rhythm DSP unavailable in this host' });
  });
  await expect(screen.locator('.lcd-status')).toHaveText('Native rhythm DSP unavailable in this host');
  await page.evaluate(() => {
    (window as unknown as { __rc505NativeRhythmState: Record<string, unknown> }).__rc505NativeRhythmState.available = true;
  });
  await expect(pattern).toBeEnabled();
  await expect(playStop).toBeEnabled();
  await expect(page.locator('.device-drawer-layer[data-open="true"]')).toHaveCount(0);
});

test('Native rhythm LCD action shows request failures and lights playback only after a successful retry', async ({ page }) => {
  await page.goto('/?audio=native&ui=classic&rhythmUiE2e=1');
  const screen = await openLcdPage(page, 'rhythm-edit-button');
  await page.evaluate(() => { (window as unknown as { __rc505RejectNativeRhythmConfig: boolean }).__rc505RejectNativeRhythmConfig = true; });

  const playStop = page.locator('[data-panel-control="rhythm-start"]');
  await playStop.click();
  await expect(playStop).toHaveAttribute('data-rhythm-state', 'standby');
  await playStop.click();
  await expect(screen.locator('.lcd-status')).toContainText('Native rhythm configuration rejected');
  await expect(screen.locator('.lcd-status')).toHaveAttribute('title', 'Native rhythm configuration rejected by test bridge');
  await expect(playStop).toBeEnabled();
  await expect(playStop).toHaveAttribute('data-rhythm-state', 'standby');

  await page.evaluate(() => { (window as unknown as { __rc505RejectNativeRhythmConfig: boolean }).__rc505RejectNativeRhythmConfig = false; });
  await playStop.click();
  await expect.poll(() => page.evaluate(() => {
    const requests = (window as unknown as { __rc505NativeRhythmRequests: Array<{ enabled?: boolean }> }).__rc505NativeRhythmRequests;
    return requests.at(-1)?.enabled;
  })).toBe(true);
  await expect(playStop).toHaveAttribute('data-led-on', 'true');
  await expect(playStop).toHaveAttribute('data-led-color', 'green');
  await expect(screen.locator('.lcd-status')).toHaveCount(0);
  await expect(page.locator('.device-drawer-layer[data-open="true"]')).toHaveCount(0);
});
