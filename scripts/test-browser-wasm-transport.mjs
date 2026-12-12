import { chromium, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});

try {
  const page = await browser.newPage({ permissions: ['microphone'], viewport: { width: 1660, height: 1000 } });
  const bridgeRequests = [];
  page.on('request', request => {
    if (/127\.0\.0\.1:(?:17755|18762)/.test(request.url())) bridgeRequests.push(request.url());
  });
  await page.addInitScript(() => {
    localStorage.setItem('webrc505.ui-language.v1', 'en');
    const Context = window.AudioContext;
    let activeContext;
    window.testInputRequests = 0;
    window.AudioContext = class extends Context {
      constructor(options) {
        super({ ...options, sinkId: { type: 'none' } });
        activeContext = this;
        window.testAudioContext = this;
      }
    };
    // Supply a steady, repeatable virtual microphone via the ordinary input
    // device acquisition path. The Chrome fake microphone emits a sparse beep.
    navigator.mediaDevices.getUserMedia = async () => {
      window.testInputRequests += 1;
      const destination = activeContext.createMediaStreamDestination();
      const oscillator = activeContext.createOscillator();
      const gain = activeContext.createGain();
      oscillator.frequency.value = 400;
      gain.gain.value = 0.15;
      window.setVirtualInputLevel = value => gain.gain.setValueAtTime(value, activeContext.currentTime);
      oscillator.connect(gain).connect(destination);
      oscillator.start();
      return destination.stream;
    };
    const Worklet = window.AudioWorkletNode;
    window.mixerProcessors = [];
    window.AudioWorkletNode = class extends Worklet {
      constructor(context, name, options) {
        if (name === 'rc505-cpp-wasm-rack' && options.processorOptions.recover && window.failWasmRecovery) {
          window.failWasmRecovery = false;
          const recovery = options.processorOptions.recover;
          const controls = recovery.controls.map((track, index) => index === 0 ? { ...track, dubMode: 99 } : track);
          options = { ...options, processorOptions: { ...options.processorOptions, recover: { ...recovery, controls } } };
        }
        super(context, name, options);
        if (/^rc505-cpp-wasm-(?:track-mixer|track-buses|master-mixer)$/.test(name)) window.mixerProcessors.push(name);
        if (name !== 'rc505-cpp-wasm-rack') return;
        const analyser = context.createAnalyser();
        const samples = new Float32Array(analyser.fftSize);
        this.connect(analyser, 4);
        analyser.connect(context.destination);
        const rack = window.testRack = {
          outputs: options.numberOfOutputs,
          split: options.processorOptions.split,
          peak() {
            analyser.getFloatTimeDomainData(samples);
            return samples.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0);
          },
          acks: [],
          tracks: [],
        };
        this.port.addEventListener('message', ({ data }) => {
          if (data.tracks) rack.tracks = data.tracks;
          if (data.type === 'ack') rack.acks.push({ ok: data.ok, error: data.error, states: data.tracks.map(track => track.state) });
        });
      }
    };
  });

  const read = (name) => page.evaluate(key => window.testRack?.[key], name);
  const track = (id) => page.evaluate(index => window.testRack?.tracks[index], id - 1);
  const state = async () => (await track(5))?.state;
  const ready = page.locator('[data-panel="status"] .status-label');
  await page.goto('http://127.0.0.1:5192/?audio=browser&ui=classic');
  await page.getByRole('button', { name: 'START AUDIO', exact: true }).click();
  await expect(ready).toHaveText('BROWSER AUDIO READY');
  expect(await page.evaluate(() => window.mixerProcessors.sort())).toEqual([
    'rc505-cpp-wasm-master-mixer', 'rc505-cpp-wasm-track-buses', 'rc505-cpp-wasm-track-mixer',
  ]);
  expect(await read('outputs')).toBe(5);
  expect(await read('split')).toBe(true);

  const fifth = page.locator('[data-track-id="5"]');
  const rec = fifth.locator('[data-panel-control="record-play"]');
  const stop = fifth.getByRole('button', { name: 'Stop track (hold to clear)' });
  const undoLayer = page.locator('[data-panel-control="undo-redo"]');
  const exportTrack = async (id = 5) => {
    await page.getByText('SETTINGS', { exact: true }).click();
    await page.getByRole('button', { name: 'SESSION TOOLS' }).click();
    const dialog = page.getByRole('dialog', { name: 'SESSION TOOLS' });
    const button = dialog.getByRole('button', { name: 'EXPORT PROJECT FILE' });
    await expect(button).toBeEnabled();
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), button.click()]);
    const document = await readFile(await download.path());
    await dialog.getByRole('button', { name: 'CLOSE' }).click();
    expect(document.toString('ascii', 0, 8)).toBe('RC505ME1');
    const archive = document.subarray(12 + document.readUInt32LE(8));
    expect(archive.toString('ascii', 0, 8)).toBe('RC505PA\0');
    const payloadOffset = 12 + archive.readUInt32LE(8);
    const manifest = JSON.parse(archive.toString('utf8', 12, payloadOffset));
    const descriptor = manifest.tracks[id - 1];
    if (!descriptor) return null;
    expect(descriptor.channels).toBe(2);
    const pcm = archive.subarray(payloadOffset + descriptor.payloadOffset, payloadOffset + descriptor.payloadOffset + descriptor.byteLength);
    expect(createHash('sha256').update(pcm).digest('hex')).toBe(descriptor.sha256);
    return { digest: descriptor.sha256, frames: descriptor.frameCount, pcm };
  };
  await rec.click();
  await expect.poll(state).toBe(1);
  await expect(rec).toHaveAttribute('data-led-color', 'red');
  await page.waitForTimeout(250);
  await rec.click();
  await expect.poll(state).toBe(3);
  const recordedFrames = (await track(5)).frames;
  expect(recordedFrames).toBeGreaterThan(0);
  await expect(rec).toHaveAttribute('data-led-color', 'green');
  await expect.poll(() => page.evaluate(() => window.testRack.peak())).toBeGreaterThan(0.01);
  await stop.click();
  await expect.poll(state).toBe(2);
  const base = await exportTrack();
  expect(base.frames).toBe(recordedFrames);
  await rec.click();
  await expect.poll(state).toBe(3);
  await rec.click();
  await expect.poll(state).toBe(4);
  await expect(rec).toHaveAttribute('data-led-color', 'yellow');
  await page.waitForTimeout(250);
  await stop.click();
  await expect.poll(state).toBe(2);
  expect((await track(5)).frames).toBe(recordedFrames);
  for (let id = 1; id < 5; id++) expect((await track(id)).state).toBe(0);

  const dubbed = await exportTrack();
  expect(dubbed.frames).toBe(recordedFrames);
  expect(dubbed.digest).not.toBe(base.digest);
  const { pcm } = dubbed;
  let archivePeak = 0;
  for (let offset = 0; offset < pcm.length; offset += 4) archivePeak = Math.max(archivePeak, Math.abs(pcm.readFloatLE(offset)));
  expect(archivePeak).toBeGreaterThan(0.01);
  await undoLayer.click();
  await expect(rec).toHaveAttribute('data-led-color', 'green');
  await fifth.locator('[data-track-control="select"]').click();
  await expect.poll(async () => (await track(5)).hasMark).toBe(true);
  await rec.click();
  await expect.poll(async () => (await track(5)).canRedo).toBe(true);
  await expect(rec).toHaveAttribute('data-led-color', 'red');
  expect((await exportTrack()).digest).toBe(base.digest);

  // Force an unpublished candidate to fail, then retry using the same frozen
  // rack. The old PCM must still be exportable, including after candidate failure.
  const withMarkAndRedo = await track(5);
  const inputsBeforeRecovery = await page.evaluate(() => window.testInputRequests);
  await page.evaluate(async () => {
    window.failWasmRecovery = true;
    await window.testAudioContext.close();
  });
  const startAudio = page.getByTestId('start-audio');
  await expect(startAudio).toHaveText('RETRY AUDIO');
  await startAudio.click();
  await expect(page.getByText('Track 1 recovery rejected its routing or settings.', { exact: true }).first()).toBeVisible();
  expect((await exportTrack()).digest).toBe(base.digest);
  await startAudio.click();
  await expect(startAudio).toHaveText('RESUME RECOVERED AUDIO');
  expect(await page.evaluate(() => window.testAudioContext.state)).toBe('suspended');
  expect(await track(5)).toMatchObject({
    state: 2, frames: recordedFrames, canUndo: false, canRedo: true, hasMark: true,
    markGeneration: withMarkAndRedo.markGeneration, historyBytes: withMarkAndRedo.historyBytes,
    markBytes: withMarkAndRedo.markBytes,
  });
  await startAudio.click();
  await expect(ready).toHaveText('BROWSER AUDIO READY');
  await expect(startAudio).toHaveText('CONNECT INPUT');
  expect(await page.evaluate(() => window.testInputRequests)).toBe(inputsBeforeRecovery);
  expect((await exportTrack()).digest).toBe(base.digest);
  if (await undoLayer.getAttribute('data-led-on') !== 'true') await undoLayer.click();
  await rec.click();
  await expect.poll(async () => (await track(5)).canUndo).toBe(true);
  expect((await exportTrack()).digest).toBe(dubbed.digest);
  await fifth.locator('[data-track-control="fx"]').click();
  await expect.poll(async () => (await track(5)).hasMark).toBe(false);
  await undoLayer.click();
  await startAudio.click();
  await expect(startAudio).toHaveText('READY');

  const first = page.locator('[data-track-id="1"]');
  await first.locator('[data-panel-control="record-play"]').click();
  await expect.poll(async () => (await track(1)).state).toBe(1);
  await first.getByRole('button', { name: 'Stop track (hold to clear)' }).click();
  await expect.poll(async () => (await track(1)).state).toBe(2);
  const beforeAllStart = (await read('acks')).length;
  await page.getByRole('button', { name: 'Start all tracks' }).click();
  await expect.poll(async () => (await read('acks')).at(-1).states).toEqual([3, 0, 0, 0, 3]);
  expect((await read('acks')).length).toBe(beforeAllStart + 1);
  await page.getByRole('button', { name: 'Stop all tracks' }).click();
  await expect.poll(async () => (await read('acks')).at(-1).states).toEqual([2, 0, 0, 0, 2]);
  expect((await read('acks')).length).toBe(beforeAllStart + 2);

  await stop.hover();
  await page.mouse.down();
  await expect.poll(state, { timeout: 3500 }).toBe(0);
  await page.mouse.up();
  expect((await track(5)).frames).toBe(0);
  expect(await exportTrack()).toBe(null);
  await undoLayer.click();
  await rec.click();
  await expect.poll(state).toBe(2);
  expect((await exportTrack()).digest).toBe(dubbed.digest);
  await rec.click();
  await expect.poll(state).toBe(0);
  await undoLayer.click();
  await rec.click();
  await expect.poll(state).toBe(1);
  await stop.click();
  await expect.poll(state).toBe(2);

  const pageControl = role => page.locator(`[data-panel-control="${role}"]`);
  await pageControl('loop').click();
  await pageControl('screen-encoder-2').click();
  const autoRec = page.getByTestId('lcd-field-auto-rec-sw');
  await autoRec.click();
  await expect(autoRec).toHaveAttribute('aria-pressed', 'true');
  await pageControl('exit').click();
  await pageControl('exit').click();
  await page.evaluate(() => window.setVirtualInputLevel(0));
  const auto = page.locator('[data-track-id="3"]');
  const autoButton = auto.locator('[data-panel-control="record-play"]');
  const autoStop = auto.getByRole('button', { name: 'Stop track (hold to clear)' });
  await autoButton.click();
  await expect.poll(async () => (await track(3)).autoRecArmed).toBe(true);
  await expect(autoButton).toHaveAttribute('data-led-blink-period-ms', '500');
  expect((await track(3)).frames).toBe(0);
  await autoStop.click();
  await expect.poll(async () => (await track(3)).autoRecArmed).toBe(false);
  expect((await track(3)).state).toBe(0);
  await autoButton.click();
  await expect.poll(async () => (await track(3)).autoRecArmed).toBe(true);
  await page.evaluate(() => window.setVirtualInputLevel(0.45));
  await expect.poll(async () => (await track(3)).state).toBe(1);
  await expect(autoButton).toHaveAttribute('data-led-blink-period-ms', '0');
  await autoStop.click();
  await expect.poll(async () => (await track(3)).state).toBe(2);
  expect((await track(3)).frames).toBeGreaterThan(0);

  const second = page.locator('[data-track-id="2"]');
  await second.locator('[data-track-control="select"]').click();
  await expect(page.getByTestId('rc505-lcd-screen')).toHaveAttribute('data-classic-screen', 'editor-track');
  for (let next = 0; next < 3; next++) await pageControl('page-next').click();
  const bounceIn = page.getByTestId('lcd-field-track-bounce-in');
  await bounceIn.click();
  await expect(bounceIn).toHaveAttribute('aria-pressed', 'true');
  await pageControl('exit').click();
  await pageControl('loop').click();
  await pageControl('screen-encoder-2').click();
  await autoRec.click();
  await expect(autoRec).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('lcd-field-record-quantize').fill('0');
  await pageControl('page-next').click();
  await page.getByTestId('lcd-field-bounce-sw').click();
  const sourceTrack = page.getByTestId('lcd-field-bounce-track-1');
  await sourceTrack.click();
  await expect(sourceTrack).toHaveAttribute('aria-pressed', 'true');
  await pageControl('exit').click();
  await pageControl('exit').click();
  await page.evaluate(() => window.setVirtualInputLevel(0));
  const sourceBefore = await exportTrack(1);
  await first.locator('[data-panel-control="record-play"]').click();
  await expect.poll(async () => (await track(1)).state).toBe(3);
  await second.locator('[data-panel-control="record-play"]').click();
  await expect.poll(async () => (await track(2)).state).toBe(1);
  await second.getByRole('button', { name: 'Stop track (hold to clear)' }).click();
  await expect.poll(async () => (await track(2)).state).toBe(2);
  await first.getByRole('button', { name: 'Stop track (hold to clear)' }).click();
  await expect.poll(async () => (await track(1)).state).toBe(2);
  const bounced = await exportTrack(2);
  let bouncedPeak = 0;
  for (let offset = 0; offset < bounced.pcm.length; offset += 4) bouncedPeak = Math.max(bouncedPeak, Math.abs(bounced.pcm.readFloatLE(offset)));
  expect(bouncedPeak).toBeGreaterThan(0.01);
  expect((await exportTrack(1)).digest).toBe(sourceBefore.digest);
  expect((await read('acks')).filter(ack => !ack.ok)).toEqual([]);
  expect(bridgeRequests).toEqual([]);
  console.log('5192 Classic verified transport, byte-exact Undo/Redo, Mark SET/CLEAR, ALL, rerecord, Auto Rec, and Bounce with silent input.');
  console.log('5192 recovered the stopped C++ rack and independent Mark after a candidate failure, then replayed the exact Redo without reconnecting the input.');
} finally {
  await browser.close();
}
