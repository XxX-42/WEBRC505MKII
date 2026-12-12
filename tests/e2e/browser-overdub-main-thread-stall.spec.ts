import { expect, test } from '@playwright/test';
import { startJsCapture } from './jsCaptureFixture';

for (const blockedMs of [50, 100, 500]) {
  test(`Browser overdub survives or rolls back a ${blockedMs} ms main-thread block`, async ({ page }, testInfo) => {
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        // Stress the main thread without introducing an unrelated second
        // synthetic device clock into the capture continuity check.
        const { AudioEngine } = await import('/src/audio/AudioEngine.ts');
        const context = (AudioEngine.getInstance().tracks[0] as any).engine.context as AudioContext;
        const merger = context.createChannelMerger(2);
        const destination = context.createMediaStreamDestination();
        const start = context.currentTime;
        [371, 887].forEach((frequency, channel) => {
          const oscillator = context.createOscillator();
          const gain = context.createGain();
          // Both takes use this stream. A fixed tone can cancel for a whole
          // 1024-frame block when two loops start half a cycle apart. Sweep
          // continuously so successive takes contain different frequencies.
          const hzPerSecond = channel === 0 ? 300 : 400;
          oscillator.frequency.setValueAtTime(frequency, start);
          oscillator.frequency.linearRampToValueAtTime(frequency + 30 * hzPerSecond, start + 30);
          gain.gain.value = channel === 0 ? 0.24 : 0.13;
          oscillator.connect(gain).connect(merger, 0, channel);
          oscillator.start(start);
        });
        merger.connect(destination);
        await context.resume();
        return destination.stream;
      };
    });
    await startJsCapture(page);

    const evidence = await page.evaluate(async (blockedMs) => {
      const { TrackState } = await import('../../src/core/types');
      const { engine } = window.__rc505JsCapture;
      // Inspect the active JS worklet ports and committed buffers on the same two tracks.
      const sessionTracks = engine.tracks.slice(0, 2) as any[];
      const runtime = sessionTracks[0]!.engine as import('../../src/audio/BrowserAudioEngine').BrowserAudioEngine;
      const context = runtime.context;
      const assert = (ok: unknown, message: string) => { if (!ok) throw new Error(message); };
      const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
      const until = async (predicate: () => boolean, label: string) => {
        const deadline = performance.now() + 5000;
        while (!predicate()) {
          if (performance.now() > deadline) throw new Error(`${label}: ${sessionTracks.map(track => track.recordingDiagnostic || track.overdubDiagnostic || track.state).join(', ')}`);
          await wait(10);
        }
      };
      const stall = () => {
        const start = performance.now();
        while (performance.now() - start < blockedMs) { /* stall this document only */ }
        return performance.now() - start;
      };

      runtime.setMonitoring(false);
      const tracksBefore = [];
      for (const track of sessionTracks) {
        await track.startRecording();
        await until(() => track.recordingFramesCaptured > 1024, 'recording input');
        if (blockedMs < 500) stall();
        // Exactly long enough for the phase and audio source to be stable.
        await wait(290);
        await track.stopRecording();
        await until(() => track.state === TrackState.PLAYING && track.audioBuffer !== null, 'recording completion');
        const buffer = track.audioBuffer!;
        assert(buffer.numberOfChannels === 2 && buffer.length > 7000, 'missing stereo capture');
        tracksBefore.push([
          Float32Array.from(buffer.getChannelData(0)), Float32Array.from(buffer.getChannelData(1)),
        ]);
      }

      await runtime.ensureTrackIoWorkletModule();
      const observed = sessionTracks.map(() => ({
        edits: [] as Array<{ sequence: number; from: number; to: number; indices: Uint32Array; values: Float32Array; right: Float32Array; old: Float32Array; oldRight: Float32Array }>,
        ack: null as null | { overflowFrames: number; overflowEvents: number; patchesSent: number; requestedStopFrame: number },
      }));

      for (const track of sessionTracks) track.triggerRecord();
      await until(() => sessionTracks.every(track => track.overdubProcessor !== null && track.state === TrackState.OVERDUBBING), 'overdub start');
      for (const [index, track] of sessionTracks.entries()) {
        const node = track.overdubProcessor!;
        const original = node.port.onmessage!;
        const witness = observed[index]!;
        node.port.onmessage = event => {
          const data = event.data;
          if (data.type === 'OVERDUB_PATCH') {
            const frames: number = data.validFrames;
            witness.edits.push({
              sequence: data.sequence, from: data.startInputFrame, to: data.endInputFrame,
              indices: data.indices.slice(0, frames), values: data.values.slice(0, frames), right: data.rightValues.slice(0, frames),
              old: data.oldValues.slice(0, frames), oldRight: data.oldRightValues.slice(0, frames),
            });
          } else if (data.type === 'OVERDUB_STOPPED') witness.ack = data;
          original.call(node.port, event);
        };
      }
      // Exclude processor setup time from the fixed master-output window.
      // The live patch lead-in places the stall after the first warmup block.
      const frames = Math.ceil(context.sampleRate * 0.9);
      const capture = new AudioWorkletNode(context, 'rc505-loopback-capture', {
        numberOfInputs: 1, numberOfOutputs: 1,
        processorOptions: { captureFrames: frames },
      });
      const sink = context.createGain();
      sink.gain.value = 0;
      const played = new Promise<Float32Array>(resolve => {
        capture.port.onmessage = ({ data }) => resolve(data.samples);
      });
      const captureStart = context.currentTime;
      runtime.masterGainNode.connect(capture);
      capture.connect(sink).connect(context.destination);
      await until(() => context.currentTime >= captureStart + 1024 / context.sampleRate
        && observed.every(witness => witness.edits.length >= 3), 'overdub live patches');
      const stallStartFrame = Math.round((context.currentTime - captureStart) * context.sampleRate);
      const elapsedMs = stall();
      const stallEndFrame = Math.round((context.currentTime - captureStart) * context.sampleRate);
      await wait(140);
      for (const track of sessionTracks) track.triggerRecord();
      await until(() => sessionTracks.every(track => track.state === TrackState.PLAYING && track.overdubProcessor === null), 'overdub stop ACK');
      const samples = await played;
      capture.port.close();
      runtime.masterGainNode.disconnect(capture);
      capture.disconnect();
      sink.disconnect();
      let minimumBlockRms = Number.POSITIVE_INFINITY;
      for (let from = 1024; from + 1024 <= samples.length; from += 1024) {
        let sum = 0;
        for (let i = from; i < from + 1024; i++) sum += samples[i]! ** 2;
        minimumBlockRms = Math.min(minimumBlockRms, Math.sqrt(sum / 1024));
      }

      const overdubs = sessionTracks.map((track, index) => {
        const original = tracksBefore[index]!;
        const witness = observed[index]!;
        const ack = witness.ack!;
        assert(ack && ack.patchesSent > 3 && ack.requestedStopFrame > 0, 'missing terminal ACK');
        const after = track.audioBuffer!;
        const expected = original.map(channel => channel.slice());
        // The listener attaches while exact startup is staging. If a first
        // patch raced listener installation, fail rather than invent its PCM.
        assert(witness.edits[0]?.sequence === 0, 'missed first production patch');
        let expectedNext = witness.edits[0]!.from;
        let framesVerified = 0;
        let gapFrames = 0;
        for (const [sequence, edit] of witness.edits.entries()) {
          assert(edit.sequence === sequence && edit.to - edit.from === edit.indices.length, 'patch sequence or range mismatch');
          assert(edit.from >= expectedNext, 'patch overlap');
          gapFrames += edit.from - expectedNext;
          expectedNext = edit.to;
          if (ack.overflowFrames) continue;
          for (let i = 0; i < edit.indices.length && edit.from + i < ack.requestedStopFrame; i++) {
            const dest = edit.indices[i]!;
            assert(Object.is(expected[0]![dest], edit.old[i]) && Object.is(expected[1]![dest], edit.oldRight[i]), 'patch predecessor mismatch');
            expected[0]![dest] = edit.values[i]!;
            expected[1]![dest] = edit.right[i]!;
            framesVerified++;
          }
        }
        for (let c = 0; c < 2; c++) {
          const data = after.getChannelData(c);
          assert(data.length === original[c]!.length && data.every((sample, i) => Object.is(sample, expected[c]![i])), 'committed PCM does not match exact replay or rollback');
        }
        return {
          captureFrames: after.length, patchCount: witness.edits.length,
          maxPatchFrames: Math.max(...witness.edits.map(edit => edit.indices.length)),
          overflowFrames: ack.overflowFrames, overflowEvents: ack.overflowEvents, gapFrames, framesVerified,
          diagnostic: track.overdubDiagnostic,
        };
      });
      return { sampleRate: context.sampleRate, elapsedMs, minimumBlockRms, overdubs,
        stallStartFrame, stallEndFrame, captureFrames: samples.length };
    }, blockedMs);

    await testInfo.attach('production-audio-receipt', { body: JSON.stringify(evidence, null, 2), contentType: 'application/json' });
    expect(evidence.elapsedMs).toBeGreaterThanOrEqual(blockedMs);
    expect(evidence.stallStartFrame).toBeGreaterThanOrEqual(1024);
    expect(evidence.stallEndFrame).toBeLessThanOrEqual(Math.floor(evidence.captureFrames / 1024) * 1024);
    expect(evidence.minimumBlockRms).toBeGreaterThan(0.01);
    expect(evidence.overdubs).toHaveLength(2);
    for (const take of evidence.overdubs) {
      if (blockedMs === 500) {
        expect(take.overflowFrames).toBeGreaterThan(0);
        expect(take.gapFrames).toBeGreaterThan(0);
        expect(take.diagnostic).toContain('rolled back');
      } else {
        expect(take.overflowFrames).toBe(0);
        expect(take.gapFrames).toBe(0);
        expect(take.framesVerified).toBeGreaterThan(evidence.sampleRate * blockedMs / 1000);
        expect(take.maxPatchFrames).toBeGreaterThan(512);
        expect(take.diagnostic).toBeNull();
      }
    }
  });
}
