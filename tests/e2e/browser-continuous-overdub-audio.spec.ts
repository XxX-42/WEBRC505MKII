import { expect, test } from '@playwright/test';
import { ensureClassicStyle, startBrowserAudio } from './uiHelpers';

test('continuing stereo playback renders committed overdubs and their Undo/Redo', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const stereo = context.createChannelMerger(2);
      const destination = context.createMediaStreamDestination();
      const levels: GainNode[][] = [];
      for (const pair of [[375, 562.5], [937.5, 1125], [1500, 1875]]) {
        levels.push(pair.map((frequency, channel) => {
          const tone = context.createOscillator();
          const gain = context.createGain();
          tone.frequency.value = frequency;
          gain.gain.value = levels.length === 0 ? 0.15 : 0;
          tone.connect(gain).connect(stereo, 0, channel);
          tone.start();
          return gain;
        }));
      }
      stereo.connect(destination);
      await context.resume();
      Object.assign(window, { testInputToneLevels: levels });
      return destination.stream;
    };
  });
  await page.goto('/?audio=browser');
  await ensureClassicStyle(page);
  await startBrowserAudio(page);

  const rendered = await page.evaluate(async () => {
    const loadModule = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<any>;
    const { AudioEngine } = await loadModule('/src/audio/AudioEngine.ts');
    const audio = AudioEngine.getInstance();
    const browser = audio.browser;
    const track = audio.tracks[0];
    const context = browser.context as AudioContext;
    const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
    const waitFor = async (predicate: () => boolean, label: string) => {
      const deadline = performance.now() + 4_000;
      while (!predicate()) {
        if (performance.now() >= deadline) throw new Error('Timed out while waiting for ' + label);
        await sleep(10);
      }
    };

    // Sample stereo output downstream of the normal playback and mixing graph.
    const splitter = context.createChannelSplitter(2);
    const analysers = [context.createAnalyser(), context.createAnalyser()];
    browser.masterGainNode.connect(splitter);
    analysers.forEach((analyser, channel) => {
      analyser.fftSize = 4096;
      splitter.connect(analyser, channel);
    });
    const input = await browser.getProcessedInputNode() as AudioNode;
    const inputSplitter = context.createChannelSplitter(2);
    const inputAnalysers = [context.createAnalyser(), context.createAnalyser()];
    input.connect(inputSplitter);
    inputAnalysers.forEach((analyser, channel) => {
      analyser.fftSize = 4096;
      inputSplitter.connect(analyser, channel);
    });
    const readOutput = async (source = analysers) => {
      // Each measurement spans a steady section of the short loop.
      const maxima = [[0, 0, 0], [0, 0, 0]];
      for (let attempt = 0; attempt < 6; attempt += 1) {
        for (let channel = 0; channel < 2; channel += 1) {
          const samples = new Float32Array(4096);
          source[channel]!.getFloatTimeDomainData(samples);
          const frequencies = channel === 0 ? [375, 937.5, 1500] : [562.5, 1125, 1875];
          frequencies.forEach((frequency, index) => {
            let re = 0;
            let im = 0;
            for (let frame = 0; frame < samples.length; frame += 1) {
              const phase = 2 * Math.PI * frequency * frame / context.sampleRate;
              re += samples[frame]! * Math.cos(phase);
              im += samples[frame]! * Math.sin(phase);
            }
            const amplitude = 2 * Math.hypot(re, im) / samples.length;
            maxima[channel]![index] = Math.max(maxima[channel]![index]!, amplitude);
          });
        }
        await sleep(45);
      }
      return maxima;
    };
    const levels = (window as unknown as { testInputToneLevels: GainNode[][] }).testInputToneLevels;
    try {
      browser.setMonitoring(false);
      await track.startRecording();
      await sleep(400);
      await track.stopRecording();
      await waitFor(() => track.audioBuffer && track.state === 'PLAYING', 'the first loop to play');
      const original = await readOutput();
      for (const gain of levels[0]!) gain.gain.value = 0;
      for (const gain of levels[1]!) gain.gain.value = 0.15;
      await sleep(100);
      const thruDisabled = await readOutput();

      const overdub = async () => {
        track.triggerRecord();
        await waitFor(() => track.state === 'OVERDUBBING' && !!track.overdubProcessor, 'the overdub Worklet to start');
        await sleep(track.audioBuffer.duration * 1000 + 35);
        track.triggerRecord();
        await waitFor(() => track.state === 'PLAYING' && !track.overdubProcessor && audio.getTrackHistoryStatus(1).canUndo, 'the overdub to commit');
        await sleep(100);
        return readOutput();
      };
      const firstOverdub = await overdub();
      if (!await audio.undoTrack(1)) throw new Error('Undo was rejected');
      await sleep(100);
      const undo = await readOutput();
      if (!await audio.redoTrack(1)) throw new Error('Redo was rejected');
      await sleep(100);
      const redo = await readOutput();
      for (const gain of levels[1]!) gain.gain.value = 0;
      for (const gain of levels[2]!) gain.gain.value = 0.15;
      await sleep(250);
      const inputBeforeSecond = await readOutput(inputAnalysers);
      if (!inputBeforeSecond.every(channel => channel[2]! > 0.06 && channel[1]! < channel[2]! * 0.04)) {
        throw new Error('Virtual input did not switch to the second overdub stimulus: ' + JSON.stringify(inputBeforeSecond));
      }
      const secondOverdub = await overdub();
      return { original, thruDisabled, firstOverdub, secondOverdub, undo, redo };
    } finally {
      track.stop();
      browser.masterGainNode.disconnect(splitter);
      splitter.disconnect();
      input.disconnect(inputSplitter);
      inputSplitter.disconnect();
    }
  });

  for (let channel = 0; channel < 2; channel += 1) {
    const original = rendered.original[channel]!;
    const thruDisabled = rendered.thruDisabled[channel]!;
    const first = rendered.firstOverdub[channel]!;
    const second = rendered.secondOverdub[channel]!;
    const undo = rendered.undo[channel]!;
    const redo = rendered.redo[channel]!;
    const detail = JSON.stringify(rendered);
    expect(original[0], detail).toBeGreaterThan(0.06);
    expect(original[1]! / original[0]!, detail).toBeLessThan(0.04);
    expect(thruDisabled[1]! / original[0]!, detail).toBeLessThan(0.04);
    for (const state of [first, undo, redo, second]) {
      expect(Math.abs(state[0]! / original[0]! - 1), detail).toBeLessThan(0.12);
    }
    expect(first[1]! / original[0]!, detail).toBeGreaterThan(0.4);
    expect(undo[1]! / original[0]!, detail).toBeLessThan(0.04);
    expect(Math.abs(redo[1]! / first[1]! - 1), detail).toBeLessThan(0.17);
    expect(Math.abs(second[1]! / first[1]! - 1), detail).toBeLessThan(0.17);
    expect(second[2]! / original[0]!, detail).toBeGreaterThan(0.4);
  }
});
