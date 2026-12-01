import { expect, test } from '@playwright/test';
import { ensureClassicStyle, startBrowserAudio } from './uiHelpers';

test('continuing stereo playback renders committed overdubs and their Undo/Redo', async ({ page }, testInfo) => {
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

    // Capture one complete output cycle rather than short analyser windows,
    // which can miss a portion of the loop with more overdub passes.
    const processorSource = `
      class RoiLoopOutputProbe extends AudioWorkletProcessor {
        constructor(options) {
          super();
          const length = options.processorOptions.frames;
          this.left = new Float32Array(length);
          this.right = new Float32Array(length);
          this.offset = 0;
        }
        process(inputs) {
          const channels = inputs[0];
          if (!channels || channels.length !== 2) return true;
          const count = Math.min(channels[0].length, this.left.length - this.offset);
          this.left.set(channels[0].subarray(0, count), this.offset);
          this.right.set(channels[1].subarray(0, count), this.offset);
          this.offset += count;
          if (this.offset < this.left.length) return true;
          this.port.postMessage([this.left, this.right], [this.left.buffer, this.right.buffer]);
          return false;
        }
      }
      registerProcessor('roi-loop-output-probe', RoiLoopOutputProbe);
    `;
    const probeUrl = URL.createObjectURL(new Blob([processorSource], { type: 'text/javascript' }));
    try { await context.audioWorklet.addModule(probeUrl); }
    finally { URL.revokeObjectURL(probeUrl); }
    const quiet = context.createGain();
    quiet.gain.value = 0;
    quiet.connect(context.destination);

    const frequenciesByChannel = [[375, 937.5, 1500], [562.5, 1125, 1875]];
    const amplitudes = (samples: Float32Array, channel: number, periodic: boolean) =>
      frequenciesByChannel[channel]!.map(frequency => {
        const cycles = frequency * samples.length / context.sampleRate;
        // Whole-loop DFT bins have the same amplitude after a circular shift.
        const frequencyBins = periodic ? [Math.round(cycles) - 1, Math.round(cycles), Math.round(cycles) + 1] : [cycles];
        let energy = 0;
        for (const bin of frequencyBins) {
          let re = 0;
          let im = 0;
          for (let frame = 0; frame < samples.length; frame += 1) {
            const phase = 2 * Math.PI * bin * frame / samples.length;
            re += samples[frame]! * Math.cos(phase);
            im += samples[frame]! * Math.sin(phase);
          }
          energy += re * re + im * im;
        }
        return 2 * Math.sqrt(energy) / samples.length;
      });
    const readOutput = async () => {
      const frames = track.audioBuffer.length as number;
      const probe = new AudioWorkletNode(context, 'roi-loop-output-probe', {
        channelCount: 2, channelCountMode: 'explicit', outputChannelCount: [2],
        processorOptions: { frames },
      });
      browser.masterGainNode.connect(probe);
      probe.connect(quiet);
      try {
        const channels = await new Promise<Float32Array[]>((resolve, reject) => {
          const timeout = window.setTimeout(() => reject(new Error('Master output did not render a complete stereo loop')), 4000);
          probe.port.onmessage = event => { window.clearTimeout(timeout); resolve(event.data); };
          probe.onprocessorerror = () => { window.clearTimeout(timeout); reject(new Error('Master probe processor failed')); };
        });
        if (channels.length !== 2 || channels.some(channel => channel.length !== frames)) {
          throw new Error('Master output did not contain an entire stereo loop');
        }
        return channels.map((samples, channel) => amplitudes(samples, channel, true));
      } finally {
        browser.masterGainNode.disconnect(probe);
        probe.disconnect();
        probe.port.close();
      }
    };

    const pcmDigest = async () => {
      const pcm = track.getProjectPcmSnapshot();
      if (!pcm || pcm.channels !== 2) throw new Error('Expected complete stereo PCM');
      const stereo = new Float32Array(pcm.frameCount * 2);
      stereo.set(pcm.channelData[0], 0);
      stereo.set(pcm.channelData[1], pcm.frameCount);
      const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', stereo));
      return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    };
    const input = await browser.getProcessedInputNode() as AudioNode;
    const inputSplitter = context.createChannelSplitter(2);
    const inputAnalysers = [context.createAnalyser(), context.createAnalyser()];
    input.connect(inputSplitter);
    inputAnalysers.forEach((analyser, channel) => {
      analyser.fftSize = 4096;
      inputSplitter.connect(analyser, channel);
    });
    const readInput = () => inputAnalysers.map((analyser, channel) => {
      const samples = new Float32Array(4096);
      analyser.getFloatTimeDomainData(samples);
      return amplitudes(samples, channel, false);
    });
    const levels = (window as unknown as { testInputToneLevels: GainNode[][] }).testInputToneLevels;
    try {
      browser.setMonitoring(false);
      await track.startRecording();
      await sleep(400);
      await track.stopRecording();
      await waitFor(() => track.audioBuffer && track.state === 'PLAYING', 'the first loop to play');
      const original = await readOutput();
      const originalPcm = await pcmDigest();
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
      const firstOverdubPcm = await pcmDigest();
      if (!await audio.undoTrack(1)) throw new Error('Undo was rejected');
      await sleep(100);
      const undo = await readOutput();
      const undoPcm = await pcmDigest();
      if (!await audio.redoTrack(1)) throw new Error('Redo was rejected');
      await sleep(100);
      const redo = await readOutput();
      const redoPcm = await pcmDigest();
      for (const gain of levels[1]!) gain.gain.value = 0;
      for (const gain of levels[2]!) gain.gain.value = 0.15;
      await sleep(250);
      await waitFor(() => readInput().every(channel => channel[2]! > 0.06 && channel[1]! < channel[2]! * 0.04), 'the second overdub input tone');
      const secondOverdub = await overdub();
      return { original, thruDisabled, firstOverdub, secondOverdub, undo, redo, originalPcm, firstOverdubPcm, undoPcm, redoPcm };
    } finally {
      track.stop();
      quiet.disconnect();
      input.disconnect(inputSplitter);
      inputSplitter.disconnect();
    }
  });

  await testInfo.attach('rendered-master-and-pcm-history.json', {
    body: JSON.stringify(rendered, null, 2), contentType: 'application/json',
  });
  expect(rendered.firstOverdubPcm).not.toBe(rendered.originalPcm);
  expect(rendered.undoPcm).toBe(rendered.originalPcm);
  expect(rendered.redoPcm).toBe(rendered.firstOverdubPcm);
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
