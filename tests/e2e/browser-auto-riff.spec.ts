import { expect, test, type Page } from '@playwright/test';

async function verifyAutoRiffPhrase(page: Page, dsp: 'legacy' | 'wasm') {
  await page.goto(`/?audio=browser&dsp=${dsp}`);

  const result = await page.evaluate(async () => {
    const context = new AudioContext({ sampleRate: 48_000, latencyHint: 'interactive', sinkId: { type: 'none' } } as AudioContextOptions);
    await context.resume();
    const { BrowserAutoRiffFX } = await import('/src/audio/fx/BrowserAutoRiffFX.ts');
    const fx = new BrowserAutoRiffFX(context, async () => {
      await context.audioWorklet.addModule('/worklets/fx-processor.js');
    });
    fx.setParam('bpm', 120);
    fx.setParam('scale', 1);
    fx.setParam('rate_beats', 0.25);
    fx.setParam('sensitivity_percent', 75);
    fx.setParam('mix_percent', 100);
    await fx.ready;
    fx.setBypass(false);

    const oscillator = context.createOscillator();
    oscillator.frequency.value = 220;
    const analyser = context.createAnalyser();
    // Sample individual notes. A long FFT across the phrase combines the
    // two root steps with the single lower pickup and hides its level.
    analyser.fftSize = 4_096;
    analyser.smoothingTimeConstant = 0;
    oscillator.connect(fx.input);
    fx.output.connect(analyser);
    analyser.connect(context.destination);
    oscillator.start();
    const spectrum = new Float32Array(analyser.frequencyBinCount);
    const binHz = context.sampleRate / analyser.fftSize;
    const maximumNear = (frequency: number): number => {
      const center = Math.round(frequency / binHz);
      let maximum = Number.NEGATIVE_INFINITY;
      for (let bin = Math.max(0, center - 1); bin <= Math.min(spectrum.length - 1, center + 1); bin += 1) {
        maximum = Math.max(maximum, spectrum[bin] ?? Number.NEGATIVE_INFINITY);
      }
      return maximum;
    };
    let sourceDb = Number.NEGATIVE_INFINITY;
    let riffTargetDb = Number.NEGATIVE_INFINITY;
    for (let attempt = 0; attempt < 120; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 20));
      analyser.getFloatFrequencyData(spectrum);
      sourceDb = maximumNear(220);
      riffTargetDb = maximumNear(185);
      if (Number.isFinite(sourceDb) && riffTargetDb > -55 && riffTargetDb > sourceDb + 6) break;
    }
    const response = {
      state: context.state,
      sampleRate: context.sampleRate,
      latencyMs: fx.latencySeconds * 1000,
      error: fx.error,
      sourceDb,
      riffTargetDb,
    };
    oscillator.stop();
    fx.dispose();
    await context.close();
    return response;
  });

  expect(result.state).toBe('running');
  expect(result.sampleRate).toBe(48_000);
  expect(result.latencyMs).toBeGreaterThan(0);
  expect(result.latencyMs).toBeLessThanOrEqual(50);
  if (dsp === 'wasm') expect(result.latencyMs).toBeCloseTo(24);
  expect(result.error).toBe('');
  expect(result.riffTargetDb).toBeGreaterThan(-55);
  expect(result.riffTargetDb).toBeGreaterThan(result.sourceDb + 6);
}

test('renders the authored AUTO RIFF phrase with the legacy engine', ({ page }) => verifyAutoRiffPhrase(page, 'legacy'));
test('renders the authored AUTO RIFF phrase with the integrated C++ engine', ({ page }) => verifyAutoRiffPhrase(page, 'wasm'));

test('routes C++ AUTO RIFF through the BrowserAudioEngine Track A catalog slot', async ({ page }) => {
  await page.goto('/?audio=browser&dsp=wasm');

  const result = await page.evaluate(async () => {
    const { BrowserAudioEngine } = await import('/src/audio/BrowserAudioEngine.ts');
    // Match the direct worklet's silent clock while retaining the engine's
    // normal 44.1 kHz rate and the actual Track A catalog routing.
    const context = new AudioContext({ sampleRate: 44_100, latencyHint: 'interactive', sinkId: { type: 'none' } } as AudioContextOptions);
    const engine = new BrowserAudioEngine({ context });
    await context.resume();
    engine.setFxType('track', 0, 'AUTO RIFF (EXPERIMENTAL)');
    engine.setFxNamedParameters('track', 0, {
      bpm: 120,
      scale: 1,
      rate_beats: 0.25,
      sensitivity_percent: 75,
      mix_percent: 100,
    });
    engine.setFxActive('track', 0, true);

    const oscillator = context.createOscillator();
    oscillator.frequency.value = 220;
    const analyser = context.createAnalyser();
    analyser.fftSize = 4_096;
    analyser.smoothingTimeConstant = 0;
    const mute = context.createGain();
    mute.gain.value = 0;
    oscillator.connect(engine.trackMixNode);
    engine.outputFxChain.output.connect(analyser);
    analyser.connect(mute);
    mute.connect(context.destination);
    oscillator.start();

    const spectrum = new Float32Array(analyser.frequencyBinCount);
    const binHz = context.sampleRate / analyser.fftSize;
    const maximumNear = (frequency: number): number => {
      const center = Math.round(frequency / binHz);
      let maximum = Number.NEGATIVE_INFINITY;
      for (let bin = Math.max(0, center - 1); bin <= Math.min(spectrum.length - 1, center + 1); bin += 1) {
        maximum = Math.max(maximum, spectrum[bin] ?? Number.NEGATIVE_INFINITY);
      }
      return maximum;
    };
    let sourceDb = Number.NEGATIVE_INFINITY;
    let riffTargetDb = Number.NEGATIVE_INFINITY;
    for (let attempt = 0; attempt < 150; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      analyser.getFloatFrequencyData(spectrum);
      sourceDb = maximumNear(220);
      riffTargetDb = maximumNear(185);
      if (Number.isFinite(sourceDb) && riffTargetDb > -55 && riffTargetDb > sourceDb + 6) break;
    }
    const response = {
      state: context.state,
      sampleRate: context.sampleRate,
      error: engine.getUiStatus().lastError,
      sourceDb,
      riffTargetDb,
    };
    oscillator.stop();
    await context.close();
    return response;
  });

  expect(result.state).toBe('running');
  expect(result.sampleRate).toBeGreaterThan(8_000);
  expect(result.error).toBe('');
  expect(result.riffTargetDb).toBeGreaterThan(-55);
  expect(result.riffTargetDb).toBeGreaterThan(result.sourceDb + 6);
});
