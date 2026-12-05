import { expect, test } from '@playwright/test';
import { lcdScreen, selectLcdEnum, startBrowserAudio } from './uiHelpers';

type InputMonitorProbe = {
  read: () => { inputRms: number; outputRms: number };
  slot: () => { type: string; state: string; active: boolean };
};

declare global {
  interface Window { inputMonitorProbe: InputMonitorProbe }
}

test('Browser Input FX uses one serial monitoring route and keeps new effects audible', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto('/?audio=browser&ui=classic');
  await startBrowserAudio(page);

  await page.evaluate(async () => {
    const source = new URL('/src/audio/AudioEngine.ts', location.href).href;
    const { AudioEngine } = await import(/* @vite-ignore */ source);
    const engine = AudioEngine.getInstance().browserEngine;
    await Promise.all(engine.inputFxInstances.map((effect: { ready?: Promise<void> } | null) => effect?.ready));
    const { context, inputFxChain, currentInputStream, masterGainNode } = engine;
    // Replace the test microphone's processed feed with a fixed-amplitude tone.
    // The raw capture path is left alone and is not part of the monitor.
    currentInputStream.disconnect(inputFxChain.input);
    const oscillator = context.createOscillator();
    oscillator.frequency.value = 300;
    const signal = context.createGain();
    signal.gain.value = 0.1;
    const inputMeter = context.createAnalyser();
    const outputMeter = context.createAnalyser();
    oscillator.connect(signal);
    signal.connect(inputFxChain.input);
    signal.connect(inputMeter);
    masterGainNode.connect(outputMeter);
    engine.setMonitoring(true);
    oscillator.start();

    const rms = (analyser: AnalyserNode) => {
      const samples = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(samples);
      return Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
    };
    window.inputMonitorProbe = {
      read: () => ({ inputRms: rms(inputMeter), outputRms: rms(outputMeter) }),
      slot: () => engine.getSharedFxRecoverySnapshot('input')[0],
    };
  });

  const monitorRatio = () => page.evaluate(() => {
    const { inputRms, outputRms } = window.inputMonitorProbe.read();
    return inputRms > 0.05 ? outputRms / inputRms : 0;
  });
  await expect.poll(monitorRatio).toBeCloseTo(1, 1);

  const slot = page.getByTestId('input-fx-slot-a');
  await slot.click();
  await expect(slot).toHaveAttribute('data-led-on', 'true');
  await expect.poll(monitorRatio).toBeGreaterThan(0.25);
  const delay = page.getByTestId('input-fx-slot-b');
  await delay.click();
  await expect(delay).toHaveAttribute('data-led-on', 'true');
  await expect.poll(monitorRatio).toBeGreaterThan(0.25);
  await delay.click();
  await expect(delay).toHaveAttribute('data-led-on', 'false');
  // Restore focus to A without leaving it disabled.
  await slot.click();
  await slot.click();

  await page.getByTestId('input-fx-edit-button').click();
  await expect(lcdScreen(page)).toHaveAttribute('data-classic-screen', 'editor-input-fx');
  await page.getByRole('button', { name: 'Next display page', exact: true }).click();
  const cutoff = lcdScreen(page).getByTestId('lcd-field-input-official_cutoff');
  await expect(cutoff).toHaveAttribute('aria-valuetext', '50');

  const bigKnob = page.getByRole('slider', { name: 'INPUT FX selected effect value' });
  await bigKnob.press('ArrowUp');
  await expect(cutoff).toHaveAttribute('aria-valuetext', '51');
  await cutoff.press('ArrowUp');
  await expect(bigKnob).toHaveAttribute('aria-valuenow', '52');
  await bigKnob.press('ArrowUp');
  await expect(cutoff).toHaveAttribute('aria-valuetext', '53');

  await slot.click();
  await expect(slot).toHaveAttribute('data-led-on', 'false');
  await page.getByRole('button', { name: 'Previous display page', exact: true }).click();
  await expect(lcdScreen(page).getByTestId('lcd-field-type')).toBeVisible();
  await selectLcdEnum(page, 'type', 'REVERB');
  await expect.poll(() => page.evaluate(() => window.inputMonitorProbe.slot())).toMatchObject({ type: /REVERB/, state: 'ready' });
  await expect.poll(monitorRatio).toBeCloseTo(1, 1);
  await slot.click();
  await expect(slot).toHaveAttribute('data-led-on', 'true');
  await expect.poll(monitorRatio).toBeGreaterThan(0.15);
});
