import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  lcdField,
  openLcdPage,
  selectLcdEnum,
} from './uiHelpers';

test.beforeEach(async ({ page }) => {
  await page.addInitScript({ path: path.join(process.cwd(), 'tests', 'e2e', 'initMocks.js') });
});

test('Native rhythm reads host settings, edits Classic genre and sends the complete configuration', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/?audio=native&ui=classic&rhythmUiE2e=1');
  const screen = await openLcdPage(page, 'rhythm-edit-button');
  const pattern = lcdField(page, 'pattern');
  const kit = lcdField(page, 'kit');
  await expect(pattern).toBeEnabled();
  await expect(screen).toHaveAttribute('data-page-counter', '1/3');
  await expect(lcdField(page, 'genre')).toHaveAttribute('aria-valuetext', 'ELCTRO');
  await expect(pattern).toHaveValue('0');
  await expect(pattern).toHaveAttribute('aria-valuetext', /198 · ELCTRO/);
  const catalog = await page.evaluate(async () => {
    const { RHYTHM_PATTERN_CATALOG } = await import('/src/audio/rhythm/index.ts');
    return RHYTHM_PATTERN_CATALOG;
  });
  expect(catalog).toHaveLength(240);
  expect(JSON.parse((await pattern.getAttribute('data-option-labels')) ?? '[]')).toEqual(
    catalog.filter((p: { genre: string }) => p.genre === 'ELCTRO').map((p: { globalIndex: number; pattern: string }) =>
      `${p.globalIndex} · ELCTRO / ${p.pattern}`));
  await expect(kit).toHaveValue('12');
  await expect(kit).toHaveAttribute('aria-valuetext', /13 ·/);
  await expect(lcdField(page, 'variation')).toHaveValue('2');
  await expect(lcdField(page, 'variation')).toHaveAttribute('aria-valuetext', 'C');
  const readSettings = () => page.evaluate(async () => {
    const { AudioEngine } = await import('/src/audio/AudioEngine.ts');
    return AudioEngine.getInstance().rhythmEngine.settings;
  });
  await expect.poll(readSettings).toMatchObject({
    section: 'intro', swingPercent: 67, quantizeGrid: '1/8', volume: 73, bpm: 93,
  });
  expect(await page.evaluate(() => (window as unknown as { __rc505NativeRhythmRequests: unknown[] }).__rc505NativeRhythmRequests.length)).toBe(0);

  await selectLcdEnum(page, 'genre', 'USER');
  await selectLcdEnum(page, 'pattern', '240');
  await selectLcdEnum(page, 'kit', '16');
  await selectLcdEnum(page, 'variation', 'D');
  await expect.poll(readSettings).toMatchObject({ patternIndex: 240, kitIndex: 16, variation: 'D' });
  // Classic has no section, swing or quantize dials. Exercise the same settings
  // path used by the UI before starting playback with the physical key.
  await page.evaluate(async () => {
    const { rhythmUiState, applyRhythmUiSettings } = await import('/src/composables/rhythmUiState.ts');
    const { AudioEngine } = await import('/src/audio/AudioEngine.ts');
    const { Transport } = await import('/src/core/Transport.ts');
    Object.assign(rhythmUiState, { section: 'fill', swingPercent: 75, quantizeGrid: '1/4' });
    if (!await applyRhythmUiSettings()) throw new Error('Native rhythm settings rejected');
    await AudioEngine.getInstance().rhythmEngine.setVolume(84);
    Transport.getInstance().setBpm(94);
  });
  await expect.poll(readSettings).toMatchObject({ section: 'fill', swingPercent: 75, quantizeGrid: '1/4', volume: 84, bpm: 94 });
  const playStop = page.locator('[data-panel-control="rhythm-start"]');
  await expect(playStop).toHaveAttribute('data-rhythm-state', 'off');
  await playStop.click();
  await expect(playStop).toHaveAttribute('data-rhythm-state', 'standby');
  await playStop.click();
  await expect.poll(() => page.evaluate(() => {
    const requests = (window as unknown as { __rc505NativeRhythmRequests: unknown[] }).__rc505NativeRhythmRequests;
    return requests.at(-1);
  })).toEqual({ enabled: true, bpm: 94, kitIndex: 16, patternIndex: 240, variation: 'D', section: 'fill', swingPercent: 75, quantizeGrid: '1/4', volume: 84 });
  await expect(playStop).toHaveAttribute('data-rhythm-state', 'playing');
  await expect(playStop).toHaveAttribute('data-led-on', 'true');
  await expect(page.locator('.device-drawer-layer[data-open="true"]')).toHaveCount(0);

  await playStop.click();
  await expect.poll(() => page.evaluate(() => {
    const requests = (window as unknown as { __rc505NativeRhythmRequests: unknown[] }).__rc505NativeRhythmRequests;
    return requests.at(-1);
  })).toMatchObject({ enabled: false });
  await expect(playStop).toHaveAttribute('data-rhythm-state', 'off');
  await expect(playStop).toHaveAttribute('data-led-on', 'false');
});

test('Native rhythm LCD fields fail closed for incomplete or unavailable bridge status', async ({ page }) => {
  await page.goto('/?audio=native&ui=classic&rhythmUiE2e=1');
  await openLcdPage(page, 'rhythm-edit-button');
  const pattern = lcdField(page, 'pattern');
  await expect(pattern).toBeEnabled();

  await page.evaluate(() => {
    const state = (window as unknown as { __rc505NativeRhythmState: Record<string, unknown> }).__rc505NativeRhythmState;
    delete state.swingPercent;
  });
  await expect(pattern).toBeDisabled();
  await expect(page.locator('.panel-feedback')).toContainText('This Native bridge does not report the suppor');
  await expect(page.locator('.panel-feedback')).toHaveAttribute('title', /does not report the supported rhythm settings/);
  const playStop = page.locator('[data-panel-control="rhythm-start"]');
  await expect(playStop).toBeDisabled();

  await page.evaluate(() => {
    const state = (window as unknown as { __rc505NativeRhythmState: Record<string, unknown> }).__rc505NativeRhythmState;
    Object.assign(state, { swingPercent: 67, available: false, statusNote: 'Native rhythm DSP unavailable in this host' });
  });
  await expect(page.locator('.panel-feedback')).toHaveText('Native rhythm DSP unavailable in this host');
  await page.evaluate(() => {
    (window as unknown as { __rc505NativeRhythmState: Record<string, unknown> }).__rc505NativeRhythmState.available = true;
  });
  await expect(pattern).toBeEnabled();
  await expect(playStop).toBeEnabled();
  await expect(page.locator('.device-drawer-layer[data-open="true"]')).toHaveCount(0);
});

test('Native rhythm START/STOP shows request failures and lights playback only after a successful retry', async ({ page }) => {
  await page.goto('/?audio=native&ui=classic&rhythmUiE2e=1');
  await openLcdPage(page, 'rhythm-edit-button');
  await page.evaluate(() => { (window as unknown as { __rc505RejectNativeRhythmConfig: boolean }).__rc505RejectNativeRhythmConfig = true; });

  const playStop = page.locator('[data-panel-control="rhythm-start"]');
  await playStop.click();
  await expect(playStop).toHaveAttribute('data-rhythm-state', 'standby');
  await playStop.click();
  await expect(page.locator('.panel-feedback')).toContainText('Native rhythm configuration rejected');
  await expect(page.locator('.panel-feedback')).toHaveAttribute('title', 'Native rhythm configuration rejected by test bridge');
  await expect(playStop).toBeEnabled();
  await expect(playStop).toHaveAttribute('data-rhythm-state', 'standby');
  expect(await page.evaluate(() =>
    (window as unknown as { __rc505NativeRhythmState: { enabled: boolean } }).__rc505NativeRhythmState.enabled)).toBe(false);
  await expect(playStop).toHaveAttribute('data-led-on', 'false');

  await page.evaluate(() => { (window as unknown as { __rc505RejectNativeRhythmConfig: boolean }).__rc505RejectNativeRhythmConfig = false; });
  await playStop.click();
  await expect.poll(() => page.evaluate(() => {
    const requests = (window as unknown as { __rc505NativeRhythmRequests: Array<{ enabled?: boolean }> }).__rc505NativeRhythmRequests;
    return requests.at(-1)?.enabled;
  })).toBe(true);
  await expect(playStop).toHaveAttribute('data-rhythm-state', 'playing');
  await expect(playStop).toHaveAttribute('data-led-on', 'true');
  await expect(page.locator('.panel-feedback')).toHaveCount(0);
  await expect(page.locator('.device-drawer-layer[data-open="true"]')).toHaveCount(0);
});
