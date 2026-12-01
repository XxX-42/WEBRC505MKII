import { expect, test } from '@playwright/test';
import { startBrowserAudio } from './uiHelpers';

test('complete Browser project restores five independent stereo loops in a fresh profile', async ({ page, browser }) => {
  await page.goto('/?audio=browser&ui=classic');
  await startBrowserAudio(page);
  const source = await page.evaluate(async () => {
    const load = (path: string) => (new Function('path', 'return import(path)') as (path: string) => Promise<any>)(path);
    const { AudioEngine } = await load('/src/audio/AudioEngine.ts');
    const { Transport } = await load('/src/core/Transport.ts');
    const { TrackAudio } = await load('/src/audio/TrackAudio.ts');
    const { useRc505Memory } = await load('/src/composables/useRc505Memory.ts');
    const memory = useRc505Memory();
    memory.refresh();
    const pristine = !memory.state.dirty;
    const engine = AudioEngine.getInstance().tracks[0].engine;
    const transport = Transport.getInstance();
    const bpm = 99.73;
    const frameCount = Math.round(2 * 3 * 60 * engine.context.sampleRate / bpm);
    const buffers = Array.from({ length: 5 }, (_, track) => {
      const buffer = engine.context.createBuffer(2, frameCount + track, engine.context.sampleRate);
      for (let channel = 0; channel < 2; channel++) {
        const data = buffer.getChannelData(channel);
        for (let frame = 0; frame < data.length; frame++) {
          data[frame] = Math.fround(((frame % 73) - 36) * 0.002 + 0.01 * track - 0.1 * channel);
        }
      }
      return buffer;
    });
    const installed = TrackAudio.restoreProjectBuffersAtomically(engine.tracks, buffers, undefined,
      'memory-boundary', Array.from({ length: 5 }, () => bpm));
    if (!installed.ok) throw new Error(installed.reason);
    transport.timeSignature = [6, 8];
    transport.setBpm(bpm);
    transport.masterTrackId = 1;
    transport.masterLoopLengthSamples = frameCount;
    transport.measureLength = transport.getMeasureDuration();
    engine.tracks[2].track.pan = -23;
    await engine.setMixerLevel(2, 73);
    await engine.setMixerLevel('MAIN', 82);
    await engine.setMixerLevel('MASTER', 65);
    await engine.tracks[3].setLiveMonoPitchEnabled(true, { semitones: 3 });
    engine.rhythmEngine.setSettings({ kitIndex: 2, patternIndex: 106, variation: 'A', section: 'main',
      swingPercent: 54, quantizeGrid: '1/8' });
    engine.rhythmEngine.setVolume(38);
    engine.setFxType('input', 0, 'FILTER');
    engine.setFxNamedParameters('input', 0, { frequency: 0.44, resonance: 0.25 });
    engine.setFxActive('input', 0, true);
    engine.setTrackFxType(2, 0, 'DSP LPF');
    engine.setTrackFxNamedParameters(2, 0, { cutoffHz: 731, q: 0.8, mix: 0.75 });
    engine.setTrackFxActive(2, 0, true);
    await engine.setTrackFxApply(1, false);
    const runtime = engine.createRc505MemoryRuntime();
    const deadline = performance.now() + 8000;
    while (!runtime.canSwitch().allowed) {
      if (performance.now() >= deadline) throw new Error(runtime.canSwitch().reason);
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    const { useRc505FxSwitchSettings } = await load('/src/composables/useRc505FxSwitchSettings.ts');
    const bankB = useRc505FxSwitchSettings('browser', 'input', 'B');
    if (!bankB.update({ mode: 'SINGLE', switchModes: { A: 'TOGGLE', B: 'MOMENT', C: 'TOGGLE', D: 'TOGGLE' } })) {
      throw new Error(bankB.state.error);
    }
    memory.setName('STEREO SET');
    await memory.save(4);
    const wasSaved = !memory.state.dirty;
    await engine.tracks[0].play();
    const playing = engine.tracks[0].state;
    memory.refresh();
    const cleanPlaying = !memory.state.dirty;
    await engine.tracks[0].triggerStop();
    memory.refresh();
    const cleanStopped = !memory.state.dirty;
    const project = await memory.exportProject();
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(new Blob([new Uint8Array(project)]));
    });
    await engine.setMixerLevel(2, 19);
    memory.refresh();
    return { dataUrl, pristine, wasSaved, playing, cleanPlaying, cleanStopped,
      dirtyFromEdit: memory.state.dirty };
  });
  expect(source).toMatchObject({ pristine: true, wasSaved: true, playing: 'PLAYING',
    cleanPlaying: true, cleanStopped: true, dirtyFromEdit: true });

  const target = await browser.newContext({ permissions: ['microphone'] });
  try {
    const fresh = await target.newPage();
    await fresh.goto(page.url());
    await startBrowserAudio(fresh);
    const result = await fresh.evaluate(async dataUrl => {
      const load = (path: string) => (new Function('path', 'return import(path)') as (path: string) => Promise<any>)(path);
      const { AudioEngine } = await load('/src/audio/AudioEngine.ts');
      const { Transport } = await load('/src/core/Transport.ts');
      const { useRc505Memory } = await load('/src/composables/useRc505Memory.ts');
      const { decodeRc505Memory } = await load('/src/audio/Rc505Memory.ts');
      const { decodeProjectArchive } = await load('/src/audio/projectArchive.ts');
      const memory = useRc505Memory();
      const engine = AudioEngine.getInstance().tracks[0].engine;
      const transport = Transport.getInstance();
      const before = engine.tracks.map((track: any) => track.state);
      const bytes = new Uint8Array(await (await fetch(dataUrl)).arrayBuffer());
      const envelope = await decodeRc505Memory(bytes);
      const archive = await decodeProjectArchive(envelope.archive);
      await memory.importProject(bytes, { decision: 'discard' });
      const pcm = engine.tracks.map((track: any, index: number) => {
        const take = track.getProjectPcmSnapshot();
        const saved = archive.tracks[index];
        if (take.sampleRate !== saved.sampleRate || take.frameCount !== saved.frameCount ||
            take.originalRecordingBpm !== saved.originalTempoBpm || take.channels !== 2) return false;
        let stereo = false;
        for (let frame = 0; frame < take.frameCount; frame++) {
          const l = take.channelData[0][frame], r = take.channelData[1][frame];
          if (l !== saved.pcm[2 * frame] || r !== saved.pcm[2 * frame + 1]) return false;
          stereo ||= l !== r;
        }
        return stereo;
      });
      const configuration = engine.captureMemoryConfiguration();
      const saved = envelope.extensions.WEBRC.browserMemory;
      const { useRc505FxSwitchSettings } = await load('/src/composables/useRc505FxSwitchSettings.ts');
      const bankB = useRc505FxSwitchSettings('browser', 'input', 'B').state.settings;
      const fx = configuration.fx;
      return { before, pcm, after: engine.tracks.map((track: any) => track.state), name: memory.state.name,
        slot: memory.state.number, dirty: memory.state.dirty, monitoring: engine.monitoringEnabled,
        hasBankSidecar: !!envelope.extensions.WEBRC.rc505FxUi,
        bankBMode: bankB.mode, bankBSlotB: bankB.switchModes.B,
        bpm: transport.bpm, meter: [...transport.timeSignature], masterTrackId: transport.masterTrackId,
        exactTiming: transport.masterLoopLengthSamples === archive.transport.masterLoopLengthSamples
          && transport.measureLength === archive.transport.measureLengthSeconds,
        pan: configuration.tracks[2].settings.pan, pitch: configuration.tracks[3].pitch.liveMono.semitones,
        privateCutoff: fx.privateTracks[1][0].parameters.cutoffHz,
        inputFrequency: fx.input[0].parameters.frequency,
        gates: configuration.trackFxApply, kit: configuration.rhythm.kitIndex,
        volume: configuration.rhythm.volumePercent, rhythmPlaying: configuration.rhythm.wasRunning,
        mixer: Math.abs(configuration.outputGain - saved.outputGain) < 1e-7
          && Math.abs(configuration.mainGain - saved.mainGain) < 1e-7
          && configuration.tracks[1].settings.playLevel === saved.tracks[1].settings.playLevel };
    }, source.dataUrl);
    expect(result).toEqual({ before: Array(5).fill('EMPTY'), pcm: Array(5).fill(true),
      after: Array(5).fill('STOPPED'), name: 'STEREO SET', slot: 4, dirty: false, monitoring: false,
      hasBankSidecar: true, bankBMode: 'SINGLE', bankBSlotB: 'MOMENT', bpm: 99.73, meter: [6, 8], masterTrackId: 1, exactTiming: true,
      pan: 'L23', pitch: 3, privateCutoff: 731, inputFrequency: 0.44,
      gates: [false, true, true, true, true], kit: 2, volume: Math.fround(0.38) * 100, rhythmPlaying: false, mixer: true });
  } finally {
    await target.close();
  }
});

test('IndexedDB slot survives reload and legacy project rejection preserves all incumbent PCM', async ({ page }) => {
  await page.goto('/?audio=browser&ui=classic');
  await startBrowserAudio(page);
  await page.evaluate(async () => {
    const load = (path: string) => (new Function('path', 'return import(path)') as (path: string) => Promise<any>)(path);
    const { AudioEngine } = await load('/src/audio/AudioEngine.ts');
    const { TrackAudio } = await load('/src/audio/TrackAudio.ts');
    const { useRc505Memory } = await load('/src/composables/useRc505Memory.ts');
    const engine = AudioEngine.getInstance().tracks[0].engine;
    const buffer = engine.context.createBuffer(2, 4096, engine.context.sampleRate);
    buffer.getChannelData(0).fill(0.375);
    buffer.getChannelData(1).fill(-0.625);
    const installed = TrackAudio.restoreProjectBuffersAtomically(engine.tracks, [buffer, null, null, null, null]);
    if (!installed.ok) throw new Error(installed.reason);
    const memory = useRc505Memory();
    memory.setName('RELOAD TEST');
    await memory.save(19);
  });

  await page.reload();
  await startBrowserAudio(page);
  const result = await page.evaluate(async () => {
    const load = (path: string) => (new Function('path', 'return import(path)') as (path: string) => Promise<any>)(path);
    const { AudioEngine } = await load('/src/audio/AudioEngine.ts');
    const { useRc505Memory } = await load('/src/composables/useRc505Memory.ts');
    const { encodeProjectArchive } = await load('/src/audio/projectArchive.ts');
    const memory = useRc505Memory();
    const engine = AudioEngine.getInstance().tracks[0].engine;
    const track = engine.tracks[0];
    const snapshot = () => {
      const pcm = track.getProjectPcmSnapshot();
      return { name: memory.state.name, number: memory.state.number,
        frames: pcm.frameCount, left: pcm.channelData[0][0], right: pcm.channelData[1][0], state: track.state };
    };
    const stateBefore = track.state;
    await memory.load(19, { decision: 'discard' });
    const fromStorage = snapshot();
    await engine.setMixerLevel(1, 42);
    const frames = 4096;
    const data = new Float32Array(frames * 2);
    for (let i = 0; i < frames; i++) { data[i * 2] = 0.25; data[i * 2 + 1] = -0.75; }
    const archive = await encodeProjectArchive({ name: 'LEGACY', bpm: 122.5,
      tracks: [{ pcm: data, frameCount: frames, channels: 2, sampleRate: engine.context.sampleRate }, null, null, null, null] });
    const damaged = archive.slice();
    damaged[damaged.length - 1] ^= 0x01;
    let failure = '';
    try { await memory.importProject(damaged, { decision: 'discard' }); }
    catch (error) { failure = String(error); }
    const afterDamage = snapshot();
    await memory.importProject(archive, { decision: 'discard' });
    const form = snapshot();
    const dirtyAfterLegacy = memory.state.dirty;
    const recovery = await memory.hasRecovery();
    await memory.restoreBeforeSwitch({ decision: 'discard' });
    return { stateBefore, fromStorage, afterDamage, failure, form, dirtyAfterLegacy,
      recovery, restored: snapshot(), level: track.track.playLevel };
  });
  const expectedSaved = { name: 'RELOAD TEST', number: 19, frames: 4096, left: 0.375, right: -0.625, state: 'STOPPED' };
  expect(result.stateBefore).toBe('EMPTY');
  expect(result.fromStorage).toEqual(expectedSaved);
  expect(result.afterDamage).toEqual(expectedSaved);
  expect(result.failure).toContain('hash');
  expect(result.form).toEqual({ name: 'LEGACY', number: null, frames: 4096, left: 0.25, right: -0.75, state: 'STOPPED' });
  expect(result.dirtyAfterLegacy).toBe(true);
  expect(result.recovery).toBe(true);
  expect(result.restored).toEqual(expectedSaved);
  expect(result.level).toBe(42);
});
