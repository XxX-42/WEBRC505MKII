import { expect, test, type Page } from '@playwright/test';
import { startBrowserAudio } from './uiHelpers';

async function openSessionTools(page: Page) {
  await page.locator('.app-menu summary').click();
  await page.getByRole('button', { name: 'SESSION TOOLS', exact: true }).click();
  return page.getByRole('dialog', { name: 'SESSION TOOLS' });
}

test('session Demo plays without opening a microphone or changing Classic preview', async ({ page }) => {
  await page.addInitScript(() => {
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    const runtime = globalThis as typeof globalThis & { inputRequests: number };
    runtime.inputRequests = 0;
    navigator.mediaDevices.getUserMedia = (constraints) => {
      runtime.inputRequests += 1;
      return getUserMedia(constraints);
    };
  });
  await page.goto('/?audio=browser&ui=classic');
  const lcd = page.getByTestId('rc505-lcd-screen');
  await page.locator('[data-panel-control="page-next"]').click();
  await expect(lcd).toHaveAttribute('data-classic-screen', 'track-status');
  const original = await lcd.getAttribute('data-classic-screen');
  const dialog = await openSessionTools(page);
  await dialog.getByRole('button', { name: 'PLAY DEMO' }).click();
  await expect(dialog.locator('[data-demo-state]')).toHaveAttribute('data-demo-state', 'playing');
  await expect.poll(() => page.evaluate(async () => {
    const { Transport } = await import('/src/core/Transport.ts');
    return Transport.getInstance().masterTrackId;
  })).toBe(null);
  expect(await page.evaluate(() => (globalThis as typeof globalThis & { inputRequests: number }).inputRequests)).toBe(0);
  await expect(page.getByTestId('start-audio')).toHaveText('START AUDIO');
  await dialog.getByRole('button', { name: 'STOP DEMO' }).click();
  await expect(dialog.getByRole('button', { name: 'PLAY DEMO' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'CLOSE' }).click();
  await expect(lcd).toHaveAttribute('data-classic-screen', original!);
});

test('web session tools export a Master WAV and a complete project independently', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/?audio=browser&ui=classic');
  await startBrowserAudio(page);
  const dialog = await openSessionTools(page);
  const recording = dialog.getByRole('button', { name: 'RECORD MASTER' });
  const stop = dialog.getByRole('button', { name: 'STOP RECORDING' });
  await recording.click();
  await expect(stop).toBeEnabled();
  await stop.click();

  const wav = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'EXPORT WAV' }).click();
  expect((await wav).suggestedFilename()).toBe('RC505-performance.wav');

  const project = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'EXPORT PROJECT FILE' }).click();
  expect((await project).suggestedFilename()).toMatch(/\.rc505mem$/);
});

test('Native load distinguishes missing live readback from the software reference', async ({ page }) => {
  await page.route('http://127.0.0.1:18755/**', route => route.abort('connectionrefused'));
  await page.goto('/?audio=native&ui=classic');
  const dialog = await openSessionTools(page);
  await expect(dialog.getByRole('heading', { name: 'NATIVE LOAD' })).toBeVisible();
  await expect(dialog).toContainText('Software reference at 48 kHz: 1024 frames');
  await expect(dialog).toContainText('UNAVAILABLE');
});

test('project import offers a cancel path and can restore the pre-import take', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/?audio=browser&ui=classic');
  await startBrowserAudio(page);
  const track = page.locator('[data-track-id="1"]');
  const phrase = track.locator('[data-track-control="select"]');
  let tools = await openSessionTools(page);
  const exported = page.waitForEvent('download');
  await tools.getByRole('button', { name: 'EXPORT PROJECT FILE' }).click();
  const projectPath = await (await exported).path();
  await tools.getByRole('button', { name: 'CLOSE' }).click();
  await track.locator('[data-panel-control="record-play"]').click();
  await page.waitForTimeout(350);
  await track.locator('.stop-disc').click();
  await expect(phrase).toHaveAttribute('data-phrase-status', 'present');
  tools = await openSessionTools(page);

  const selectProject = async () => {
    const choosing = page.waitForEvent('filechooser');
    await tools.getByRole('button', { name: 'IMPORT PROJECT FILE' }).click();
    await (await choosing).setFiles(projectPath);
    await expect(tools).toContainText('UNSAVED PROJECT');
  };
  await selectProject();
  await tools.getByRole('button', { name: 'CANCEL' }).click();
  await expect(phrase).toHaveAttribute('data-phrase-status', 'present');
  await selectProject();
  await tools.getByRole('button', { name: 'DISCARD' }).click();
  await expect(tools).toContainText('PROJECT LOADED');
  await expect(phrase).toHaveAttribute('data-phrase-status', 'empty');
  await tools.getByRole('button', { name: 'RESTORE BEFORE SWITCH' }).click();
  await expect(tools).toContainText('PROJECT RESTORED');
  await expect(phrase).toHaveAttribute('data-phrase-status', 'present');
});
