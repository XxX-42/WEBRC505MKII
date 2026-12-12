import { expect, test, type Page } from '@playwright/test';
import { startJsCapture } from './jsCaptureFixture';

async function readWav(page: Page) {
  return page.evaluate(async () => {
    const bytes = await (await window.__rc505JsCapture.engine.exportPerformanceWav()).arrayBuffer();
    const header = new DataView(bytes);
    const samples = new Int16Array(bytes, 44);
    const peak = samples.reduce((highest, sample) => Math.max(highest, Math.abs(sample)), 0);
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
    return { channels: header.getUint16(22, true), rate: header.getUint32(24, true), frames: samples.length / 2, peak, hash };
  });
}

test('a closed Browser graph retains the rendered rhythm take across recovery and suspended output', async ({ page }) => {
  await startJsCapture(page);
  await page.evaluate(async () => {
    const engine = window.__rc505JsCapture.engine;
    await engine.startPerformanceRecording();
    engine.rhythmEngine.start();
  });
  const readStatus = () => page.evaluate(async () => {
    return window.__rc505JsCapture.engine.getPerformanceRecordingStatus();
  });
  await expect.poll(async () => (await readStatus()).durationSeconds).toBeGreaterThan(1);
  await page.evaluate(async () => {
    await (window.__rc505JsCapture.engine.tracks[0] as any).engine.context.close();
  });
  await expect.poll(readStatus).toMatchObject({ state: 'ready', canExport: true, hasUnsavedTake: true });
  const closed = await readStatus();
  const firstWav = await readWav(page);
  expect(firstWav).toMatchObject({ channels: 2, rate: closed.sampleRate, frames: closed.frames });
  expect(firstWav.peak).toBeGreaterThan(10);
  await page.getByTestId('start-audio').click();
  await expect(page.getByTestId('recovery-awaiting-resume')).toBeVisible();
  expect(await readStatus()).toMatchObject({
    state: 'ready', frames: closed.frames, canStart: false, canExport: true, hasUnsavedTake: false,
  });
  expect(await readWav(page)).toEqual(firstWav);
});
