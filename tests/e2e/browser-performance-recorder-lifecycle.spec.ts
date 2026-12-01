import { expect, test } from '@playwright/test';
import { startBrowserAudio } from './uiHelpers';

function verifyStereoWave(bytes: number[], expectedFrames: number, sampleRate: number): void {
  const wav = Buffer.from(bytes);
  expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
  expect(wav.readUInt32LE(4)).toBe(wav.length - 8);
  expect(wav.toString('ascii', 8, 16)).toBe('WAVEfmt ');
  expect(wav.readUInt16LE(20)).toBe(1);
  expect(wav.readUInt16LE(22)).toBe(2);
  expect(wav.readUInt32LE(24)).toBe(sampleRate);
  expect(wav.readUInt16LE(34)).toBe(16);
  expect(wav.toString('ascii', 36, 40)).toBe('data');
  expect(wav.readUInt32LE(40)).toBe(expectedFrames * 4);
  expect(wav.length).toBe(44 + expectedFrames * 4);

  let mismatches = 0;
  for (let offset = 44; offset < wav.length; offset += 4) {
    if (wav.readInt16LE(offset) !== 4096 || wav.readInt16LE(offset + 2) !== -2048) mismatches += 1;
  }
  // The fixture feeds 0.25 / -0.125 through a 0.5 Master gain. Every
  // published frame, including the last one, must contain that stereo pair.
  expect(mismatches).toBe(0);
}

test('keeps the last take across failed start and preserves confirmed Master PCM after an AudioContext closes', async ({ page }) => {
  await page.goto('/?audio=browser&ui=classic');
  await startBrowserAudio(page);

  const result = await page.evaluate(async () => {
    const { BrowserPerformanceRecorder } = await import('/src/audio/export/BrowserPerformanceRecorder.ts');
    const context = new AudioContext({ sampleRate: 44_100 });
    const nextContext = new AudioContext({ sampleRate: 48_000 });
    const merger = context.createChannelMerger(2);
    const master = context.createGain();
    master.gain.value = 0.5;
    const left = context.createConstantSource();
    const right = context.createConstantSource();
    left.offset.value = 0.25;
    right.offset.value = -0.125;
    left.connect(merger, 0, 0);
    right.connect(merger, 0, 1);
    merger.connect(master).connect(context.destination);
    let failLoad = false;
    let moduleLoaded: Promise<void> | undefined;
    const recorder = new BrowserPerformanceRecorder(context, master, url => {
      if (failLoad) return Promise.reject(new Error('Injected capture module load failure.'));
      return moduleLoaded ??= context.audioWorklet.addModule(url);
    });
    const replacement = new BrowserPerformanceRecorder(nextContext, nextContext.createGain(),
      url => nextContext.audioWorklet.addModule(url));

    const waitFor = async (predicate: () => boolean, label: string) => {
      const until = performance.now() + 4_000;
      while (performance.now() < until) {
        if (predicate()) return;
        await new Promise(resolve => window.setTimeout(resolve, 15));
      }
      throw new Error('Timed out waiting for ' + label);
    };
    const toBytes = async (blob: Blob) => Array.from(new Uint8Array(await blob.arrayBuffer()));

    try {
      left.start();
      right.start();
      await context.resume();
      await waitFor(() => context.currentTime > 0.08, 'stereo test signal');
      const idle = recorder.getStatus();

      await recorder.start();
      const running = recorder.getStatus();
      await waitFor(() => recorder.getStatus().frames >= 6_144, 'a confirmed first take');
      await recorder.stop();
      const firstStop = recorder.getStatus();
      const first = await toBytes(await recorder.exportWav());
      const firstExport = recorder.getStatus();

      failLoad = true;
      let failedStart = '';
      try { await recorder.start(); } catch (error) {
        failedStart = error instanceof Error ? error.message : String(error);
      }
      const afterFailure = recorder.getStatus();
      const retriedExport = await toBytes(await recorder.exportWav());
      failLoad = false;

      await recorder.start();
      await waitFor(() => recorder.getStatus().frames >= 10_240, 'a confirmed second take prefix');
      const beforeClose = recorder.getStatus();
      await context.close();
      await waitFor(() => recorder.getStatus().state === 'ready', 'context close finalization');
      const afterClose = recorder.getStatus();
      replacement.adoptTakeFrom(recorder);
      const adopted = replacement.getStatus();
      const recovered = await toBytes(await replacement.exportWav());
      const recoveredExport = replacement.getStatus();

      return {
        idle, running, firstStop, firstExport, first, failedStart, afterFailure, retriedExport,
        beforeClose, afterClose, adopted, recovered, recoveredExport, replacementRate: nextContext.sampleRate,
      };
    } finally {
      recorder.dispose();
      replacement.dispose();
      if (context.state !== 'closed') await context.close();
      await nextContext.close();
    }
  });

  expect(result.idle).toMatchObject({ state: 'idle', canStart: true, hasUnsavedTake: false });
  expect(result.running).toMatchObject({ state: 'recording', canStop: true, hasUnsavedTake: true });
  expect(result.firstStop).toMatchObject({ state: 'ready', sampleRate: 44_100, canExport: true, hasUnsavedTake: true });
  expect(result.firstStop.frames).toBeGreaterThanOrEqual(6_144);
  expect(result.firstExport).toMatchObject({ state: 'ready', canExport: true, hasUnsavedTake: false });
  verifyStereoWave(result.first, result.firstStop.frames, 44_100);

  expect(result.failedStart).toBe('Injected capture module load failure.');
  expect(result.afterFailure).toMatchObject({
    state: 'error', frames: result.firstStop.frames, canExport: true, hasUnsavedTake: false,
  });
  expect(Buffer.from(result.retriedExport).equals(Buffer.from(result.first))).toBe(true);

  expect(result.afterClose.frames).toBeGreaterThanOrEqual(result.beforeClose.frames);
  expect(result.afterClose).toMatchObject({ state: 'ready', canStart: false, canExport: true, hasUnsavedTake: true });
  expect(result.afterClose.message).toContain('Saved all confirmed frames.');
  expect(result.replacementRate).toBe(48_000);
  expect(result.adopted).toMatchObject({
    state: 'ready', frames: result.afterClose.frames, sampleRate: 44_100, canExport: true, hasUnsavedTake: true,
  });
  expect(result.recoveredExport).toMatchObject({ state: 'ready', hasUnsavedTake: false });
  verifyStereoWave(result.recovered, result.afterClose.frames, 44_100);
});
