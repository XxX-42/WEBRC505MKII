import { expect, test } from '@playwright/test';
import { startJsCapture } from './jsCaptureFixture';

test('Browser Bounce captures a finite stereo one-shot while the destination recording continues after its source ends', async ({ page }) => {
  // The shared JS capture session and AudioBuffer fields only exist on this backend.
  await startJsCapture(page);

  const result = await page.evaluate(async () => {
    const { engine: audio } = window.__rc505JsCapture;
    const browser = (audio as any).browser;
    const context = browser.context as AudioContext;
    const [destination, source] = audio.tracks as any[];
    if (context.state !== 'running') throw new Error('Browser AudioContext is not running');

    const silenceDestination = context.createMediaStreamDestination();
    const silenceGain = context.createGain();
    silenceGain.gain.value = 0;
    const silenceSource = new OscillatorNode(context, { frequency: 73 });
    silenceSource.connect(silenceGain).connect(silenceDestination);
    silenceSource.start();

    const waitFor = async (predicate: () => boolean, label: string, timeoutMs = 4_000) => {
      const deadline = performance.now() + timeoutMs;
      while (performance.now() < deadline) {
        if (predicate()) return;
        await new Promise((resolve) => window.setTimeout(resolve, 8));
      }
      throw new Error(`Timed out waiting for ${label}`);
    };

    try {
      const { installVirtualInput } = await import('/tests/e2e/browserInputFixture.ts');
      await installVirtualInput(browser, silenceDestination.stream);
      await audio.setRecordPlaySettings({ recAction: 'REC->PLAY', quantize: 'OFF' });
      source.track.loopSyncSw = 'OFF';
      destination.track.loopSyncSw = 'OFF';
      source.track.oneShot = 'ON';

      const sourceBuffer = context.createBuffer(2, Math.round(context.sampleRate * 0.24), context.sampleRate);
      const left = sourceBuffer.getChannelData(0);
      const right = sourceBuffer.getChannelData(1);
      for (let frame = 0; frame < sourceBuffer.length; frame += 1) {
        left[frame] = 0.22 * Math.sin(2 * Math.PI * 440 * frame / context.sampleRate);
        right[frame] = 0.34 * Math.sin(2 * Math.PI * 733 * frame / context.sampleRate);
      }
      source.audioBuffer = sourceBuffer;
      audio.setBrowserBounceSettings({
        bounceSw: true,
        bounceIn: [true, false, false, false, false],
        bounceTrack: [false, true, false, false, false],
      });

      await destination.startRecording();
      if (destination.state !== 'RECORDING' || !destination.recordingCaptureSession) {
        throw new Error(`Destination capture was not active: state=${destination.state}`);
      }
      await source.play();
      await waitFor(() => source.state === 'STOPPED', 'the finite one-shot source to end');

      // A stopped source must not stop or prematurely finalize the destination's
      // independent shared capture session; it should keep recording silence.
      await new Promise((resolve) => window.setTimeout(resolve, 140));
      const sourceStopped = source.state === 'STOPPED';
      const destinationStillRecording = destination.state === 'RECORDING'
        && destination.recordingCaptureSession !== null
        && destination.recordingFramesCaptured > Math.round(context.sampleRate * 0.30);
      const framesAfterSourceEnd = destination.recordingFramesCaptured;
      if (!destinationStillRecording) {
        throw new Error(`Destination did not remain recording after one-shot ended: state=${destination.state}, frames=${framesAfterSourceEnd}`);
      }

      await destination.stopRecording();
      await waitFor(() => !destination.isFinalizingRecording && destination.audioBuffer !== null, 'destination PCM finalization');
      const captured = destination.audioBuffer as AudioBuffer;
      const channels = Array.from({ length: captured.numberOfChannels }, (_, channel) => {
        const samples = captured.getChannelData(channel);
        let sumSquares = 0;
        let activeFrames = 0;
        const activeThreshold = 0.025;
        for (const sample of samples) {
          sumSquares += sample * sample;
          if (Math.abs(sample) > activeThreshold) activeFrames += 1;
        }
        const tailStart = Math.floor(samples.length * 0.75);
        let tailSquares = 0;
        for (let frame = tailStart; frame < samples.length; frame += 1) tailSquares += samples[frame]! * samples[frame]!;
        return {
          length: samples.length,
          rms: Math.sqrt(sumSquares / Math.max(1, samples.length)),
          activeFrames,
          tailRms: Math.sqrt(tailSquares / Math.max(1, samples.length - tailStart)),
        };
      });
      return {
        sourceStopped,
        destinationStillRecording,
        framesAfterSourceEnd,
        finalState: destination.state,
        channels,
        sourceFrames: sourceBuffer.length,
      };
    } finally {
      if (destination.recordingCaptureSession || destination.isRecording) await destination.stopRecording().catch(() => undefined);
      source.stop();
      silenceSource.stop();
      browser.setMonitoring(false);
      audio.setBrowserBounceSettings({ bounceSw: false,
        bounceIn: [false, false, false, false, false], bounceTrack: [false, false, false, false, false] });
      destination.stop();
      source.stop();
    }
  });

  expect(result.sourceStopped).toBe(true);
  expect(result.destinationStillRecording).toBe(true);
  expect(result.framesAfterSourceEnd).toBeGreaterThan(result.sourceFrames);
  expect(result.finalState).toBe('PLAYING');
  expect(result.channels).toHaveLength(2);
  expect(result.channels[0]!.activeFrames).toBeGreaterThan(100);
  expect(result.channels[1]!.activeFrames).toBeGreaterThan(100);
  expect(result.channels[0]!.rms).toBeGreaterThan(0.015);
  expect(result.channels[1]!.rms).toBeGreaterThan(0.02);
  expect(result.channels[0]!.tailRms).toBeLessThan(0.01);
  expect(result.channels[1]!.tailRms).toBeLessThan(0.01);
});

test('Default Browser WASM bounces exactly one stereo pass and records silence after the source ends', async ({ page }) => {
  await page.goto('/?audio=browser&ui=classic');
  await page.locator('[data-panel-control="page-next"]').click();
  const result = await page.evaluate(async () => {
    const { BrowserAudioEngine } = await import('/src/audio/BrowserAudioEngine.ts');
    const { decodeProjectArchive } = await import('/src/audio/projectArchive.ts');
    const { Transport } = await import('/src/core/Transport.ts');
    const engine = new BrowserAudioEngine({
      trackTransport: Transport.createIsolated(), loadDevicePreferences: false,
      deferTransportBpmChangeSubscription: true,
    });
    const context = engine.context;
    const rate = context.sampleRate;
    const frames = Math.round(rate * 0.24);
    const phrase = context.createBuffer(2, frames, rate);
    for (const [channel, frequency, gain] of [[0, 440, .22], [1, 733, .34]] as const) {
      const samples = phrase.getChannelData(channel);
      for (let i = 0; i < frames; i++) samples[i] = gain * Math.sin(2 * Math.PI * frequency * i / rate);
    }
    try {
      await engine.init(() => Array.from({ length: 5 }, (_, i) => i === 1 ? phrase : context.createBuffer(2, 1, rate)));
      const settings = engine.getRc505Settings();
      if (!settings || context.state !== 'running') throw new Error('Expected the default live WASM rack');
      settings.tracks[0]!.inputMask = 0; // Bounce only, with no external or rhythm signal.
      if (!await engine.setRc505Settings(settings)) throw new Error('Input routing was not applied');
      await engine.setRecordPlaySettings({ recAction: 'REC->PLAY', quantize: 'OFF' });
      const destination = engine.tracks[0]!;
      const source = engine.tracks[1]!;
      if (!await destination.clear()) throw new Error('Could not prepare the empty destination');
      await source.setWasmTrackMode({ oneShot: 'ON' });
      engine.setBrowserBounceSettings({
        bounceSw: true, bounceIn: [true, false, false, false, false], bounceTrack: [false, true, false, false, false],
      });
      await destination.triggerRecord();
      const start = destination.wasmOperation?.appliedFrame;
      await source.play();
      const onset = source.wasmOperation?.appliedFrame;
      if (start === undefined || start < 0 || onset === undefined || onset < start) throw new Error('Missing audio-frame receipts');
      const deadline = performance.now() + 4000;
      while (source.state !== 'STOPPED' || context.currentTime * rate < onset + frames + rate * .14) {
        if (performance.now() > deadline) throw new Error('One-shot or its trailing silence did not complete');
        await new Promise(resolve => setTimeout(resolve, 8));
      }
      const stillRecording = destination.state === 'RECORDING';
      await destination.triggerRecord();
      const saved = await decodeProjectArchive(await engine.exportProjectArchive('one-shot-bounce'));
      const take = saved.tracks[0];
      if (take?.channels !== 2) throw new Error('Expected a stereo recording');
      const offset = onset - start;
      const channels = [0, 1].map(channel => {
        const original = phrase.getChannelData(channel);
        let errors = 0, activeFrames = 0, sumSquares = 0;
        for (let i = 0; i < take.frameCount; i++) {
          const sample = take.pcm[i * 2 + channel]!;
          if (sample !== (original[i - offset] ?? 0)) errors++;
          if (Math.abs(sample) > .025) activeFrames++;
          sumSquares += sample * sample;
        }
        return { errors, activeFrames, rms: Math.sqrt(sumSquares / take.frameCount) };
      });
      return { channels, stillRecording, state: destination.state, source: source.state,
        tail: take.frameCount - offset - frames, rate };
    } finally {
      await context.close();
      engine.retireAfterRecoveryAdoption();
    }
  });
  expect(result.source).toBe('STOPPED');
  expect(result.stillRecording).toBe(true);
  expect(result.state).toBe('PLAYING');
  expect(result.tail).toBeGreaterThanOrEqual(Math.floor(result.rate * .14));
  for (const [index, channel] of result.channels.entries()) {
    expect(channel.errors).toBe(0); // Includes silence before and after the one-shot.
    expect(channel.activeFrames).toBeGreaterThan(100);
    expect(channel.rms).toBeGreaterThan(index ? .02 : .015);
  }
});
