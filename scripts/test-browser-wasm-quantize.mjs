import { chromium, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});

try {
  const page = await browser.newPage({ permissions: ['microphone'], viewport: { width: 1660, height: 1000 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('webrc505.ui-language.v1', 'en');
    const Context = window.AudioContext;
    let context;
    window.AudioContext = class extends Context {
      constructor(options) { super({ ...options, sinkId: { type: 'none' } }); context = this; }
    };
    navigator.mediaDevices.getUserMedia = async () => {
      const destination = context.createMediaStreamDestination();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = 381;
      gain.gain.value = .18;
      oscillator.connect(gain).connect(destination);
      oscillator.start();
      return destination.stream;
    };
    const Worklet = window.AudioWorkletNode;
    const inspector = window.wasmQuantized = { tracks: [], acknowledgements: [], phase: null, frame: 0, legacyRhythm: false };
    window.AudioWorkletNode = class extends Worklet {
      constructor(context, name, options) {
        super(context, name, options);
        if (name === 'rc505-rhythm-processor') inspector.legacyRhythm = true;
        if (name === 'rc505-cpp-wasm-rhythm') {
          const analyser = context.createAnalyser();
          const silent = context.createGain();
          silent.gain.value = 0;
          this.connect(analyser).connect(silent).connect(context.destination);
          const samples = new Float32Array(analyser.fftSize);
          inspector.rhythmPeak = () => {
            analyser.getFloatTimeDomainData(samples);
            return samples.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0);
          };
        }
        this.port.addEventListener('message', ({ data }) => {
          if (name === 'rc505-cpp-wasm-rhythm' && data.type === 'measure-phase') inspector.phase = data.available ? data : null;
          if (name !== 'rc505-cpp-wasm-rack' || !data.tracks) return;
          inspector.tracks = data.tracks;
          if (typeof data.frame === 'number') inspector.frame = data.frame;
          if (data.type === 'ack') inspector.acknowledgements.push(data);
        });
      }
    };
  });
  const port = Number(process.env.RC505_TEST_UI_PORT ?? 5192);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid test port');
  await page.goto(`http://127.0.0.1:${port}/?audio=browser&ui=classic&dsp=wasm&transport=wasm`);
  await page.getByRole('button', {name:'START AUDIO', exact: true}).click();
  await expect(page.locator('[data-panel="status"] .status-label')).toHaveText('BROWSER AUDIO READY');
  const trackElement = id => page.locator(`[data-track-id="${id}"]`);
  const rec = id => trackElement(id).locator('[data-panel-control="record-play"]');
  const trackReadback = id => page.evaluate(i => window.wasmQuantized.tracks[i], id - 1);
  const phaseReadback = () => page.evaluate(() => window.wasmQuantized.phase);
  const rhythm = page.getByRole('button', { name: 'Toggle rhythm playback' });
  const pageNext = page.locator('[data-panel-control="page-next"]');
  const exit = page.locator('[data-panel-control="exit"]');
  const selector = page.getByTestId('lcd-field-track-loop-sync');
  for (const id of [1, 2, 3]) {
    await trackElement(id).locator('[data-track-control="select"]').click();
    for (let pageIndex = 0; pageIndex < 4 && !await selector.isVisible(); pageIndex++) await pageNext.click();
    await expect(selector).toHaveAttribute('aria-pressed', 'false');
    await selector.click();
    await expect(selector).toHaveAttribute('aria-pressed', 'true');
    await exit.click();
  }

  async function startRhythm() {
    if (await rhythm.getAttribute('data-rhythm-state') === 'off') await rhythm.click();
    if (await rhythm.getAttribute('data-rhythm-state') === 'standby') await rhythm.click();
    await expect(rhythm).toHaveAttribute('data-rhythm-state', 'playing');
    await expect.poll(async () => (await phaseReadback())?.epoch).toBeGreaterThan(0);
    return phaseReadback();
  }
  const phase = await startRhythm();
  expect(phase.backend).toBe('cpp-wasm');
  expect(await page.evaluate(() => window.wasmQuantized.legacyRhythm)).toBe(false);
  const rhythmPeak = () => page.evaluate(() => window.wasmQuantized.rhythmPeak());
  await expect.poll(rhythmPeak).toBeGreaterThan(0.001);
  const bar = phase.stepsPerBar * phase.sampleRate * 15 / phase.bpm;
  const rhythmBoundary = frame => phase.originFrame + Math.round(Math.round((frame - phase.originFrame) / bar) * bar);
  await rec(1).click();
  await expect.poll(async () => (await trackReadback(1)).state, { timeout: 8000 }).toBe(1);
  const rhythmStart = (await trackReadback(1)).recordingStart;
  expect(rhythmStart).toBe(rhythmBoundary(rhythmStart));
  await rec(1).click();
  await expect.poll(async () => (await trackReadback(1)).state, { timeout: 8000 }).toBe(3);
  const rhythmTake = await trackReadback(1);
  expect(rhythmTake.recordingEnd).toBe(rhythmBoundary(rhythmTake.recordingEnd));
  expect(rhythmTake.frames).toBe(rhythmTake.recordingEnd - rhythmStart);
  expect(rhythmTake.recordingAligned).toBe(true);

  await rhythm.click();
  await expect(rhythm).toHaveAttribute('data-rhythm-state', 'off');
  await expect.poll(phaseReadback).toBeNull();
  await expect.poll(rhythmPeak).toBe(0);
  const masterBoundary = frame => (frame - rhythmTake.recordingEnd) % rhythmTake.frames === 0;
  await rec(2).click();
  await expect.poll(async () => (await trackReadback(2)).state, { timeout: 8000 }).toBe(1);
  expect(masterBoundary((await trackReadback(2)).recordingStart)).toBe(true);
  await rec(2).click();
  await expect.poll(async () => (await trackReadback(2)).state, { timeout: 8000 }).toBe(3);
  const slaveTake = await trackReadback(2);
  expect(masterBoundary(slaveTake.recordingEnd)).toBe(true);
  expect(slaveTake.frames).toBe(slaveTake.recordingEnd - slaveTake.recordingStart);
  expect(slaveTake.recordingAligned).toBe(true);

  await startRhythm();
  await expect.poll(() => page.evaluate(() => {
    const { frame, phase } = window.wasmQuantized;
    if (!phase || frame <= phase.originFrame) return 0;
    const bar = phase.stepsPerBar * phase.sampleRate * 15 / phase.bpm;
    const elapsed = frame - phase.originFrame;
    return (bar - elapsed % bar) / phase.sampleRate;
  })).toBeGreaterThan(0.65);
  await rec(3).click();
  await expect.poll(async () => (await trackReadback(3)).pending).toBe(0);
  const scheduled = await trackReadback(3);
  await rhythm.click();
  // Two synchronized loops are still a valid clock. Silencing rhythm must
  // not invalidate their grid or reset a scheduled recording's phase.
  await expect.poll(phaseReadback).toBeNull();
  await expect.poll(async () => (await trackReadback(3)).state).toBe(1);
  expect(await trackReadback(3)).toMatchObject({
    gridLost: false, operationId: scheduled.operationId, pending: -1,
    appliedFrame: scheduled.pendingFrame, recordingStart: scheduled.pendingFrame,
  });
  const stop = trackElement(3).locator('.stop-disc');
  await stop.dblclick({delay: 35});
  await expect.poll(() => trackReadback(3)).toMatchObject({ state: 0, frames: 0, pending: -1 });
  // An explicit cancellation still has to revoke the scheduled operation.
  await rec(3).click();
  await expect.poll(async () => (await trackReadback(3)).pending).toBe(0);
  const cancelled = await trackReadback(3);
  await stop.dblclick({delay: 35});
  await expect.poll(() => page.evaluate(() => window.wasmQuantized.frame)).toBeGreaterThan(cancelled.pendingFrame);
  expect(await trackReadback(3)).toMatchObject({ state: 0, frames: 0, pending: -1 });

  await page.getByRole('button', { name: 'Stop all tracks' }).click();
  await expect.poll(async () => (await trackReadback(2)).state).toBe(2);
  await page.getByText('SETTINGS', { exact: true }).click();
  await page.getByRole('button', { name: 'SESSION TOOLS' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'EXPORT PROJECT FILE' }).click();
  const document = await readFile(await (await download).path());
  const archive = document.subarray(12 + document.readUInt32LE(8));
  const payloadStart = 12 + archive.readUInt32LE(8);
  const manifest = JSON.parse(archive.toString('utf8', 12, payloadStart));
  expect(manifest.tracks[0].frameCount).toBe(rhythmTake.frames);
  expect(manifest.tracks[1].frameCount).toBe(slaveTake.frames);
  expect(manifest.tracks[2]).toBeNull();
  for (const track of manifest.tracks.slice(0, 2)) {
    const bytes = archive.subarray(payloadStart + track.payloadOffset, payloadStart + track.payloadOffset + track.byteLength);
    let peak = 0;
    for (let offset = 0; offset < bytes.length; offset += 4) peak = Math.max(peak, Math.abs(bytes.readFloatLE(offset)));
    expect(peak).toBeGreaterThan(.02);
  }
  expect(await page.evaluate(() => window.wasmQuantized.acknowledgements.filter(ack => !ack.ok))).toEqual([]);
  expect(errors).toEqual([]);
  console.log(`${port} Classic recorded ${rhythmTake.frames} and ${slaveTake.frames} PCM frames, preserved the scheduled frame across rhythm mute, and cancelled a new armed start.`);
} finally {
  await browser.close();
}
