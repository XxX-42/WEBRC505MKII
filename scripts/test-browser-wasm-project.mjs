import { chromium, expect } from '@playwright/test';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';

const bundle = await build({ entryPoints: ['src/audio/projectArchive.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const { encodeProjectArchive, decodeProjectArchive } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);

async function makeArchive(name, bpm, sourceTracks) {
  const tracks = sourceTracks.map((sampleRate, index) => {
    if (!sampleRate) return null;
    const frameCount = 5000 + index * 153;
    const left = Float32Array.from({ length: frameCount }, (_, frame) => .18 * Math.sin(frame * .045 + index));
    const channels = index === 2 ? 1 : 2;
    return { sampleRate, frameCount, channels, originalTempoBpm: 95 + index,
      channelData: channels === 1 ? [left] : [left, Float32Array.from(left, sample => -sample * 0.5)] };
  });
  const master = tracks[0];
  const bytes = await encodeProjectArchive({ name, bpm, tracks, transport: {
    masterTrackId: 1, masterLoopLengthSamples: master.frameCount, measureLengthSeconds: 3.5 * 60 / bpm,
    timeSignatureNumerator: 7, timeSignatureDenominator: 8,
  } }, { version: 2 });
  return { file: { name: `${name}.rc505proj`, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) }, tracks };
}

const original = await makeArchive('Five tracks', 132, [44100, 48000, 44100, 44100, 44100]);
const replacement = await makeArchive('Replacement', 103, [44100, 0, 0, 0, 0]);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe' });

try {
  const page = await browser.newPage({ viewport: { width: 1660, height: 1000 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('webrc505.ui-language.v1', 'en');
    const Context = window.AudioContext;
    window.AudioContext = class extends Context {
      constructor(options) { super({ ...options, sinkId: { type: 'none' } }); window.projectContext = this; }
    };
    const Worklet = window.AudioWorkletNode;
    window.projectWasmRacks = [];
    window.projectWasmEffects = [];
    window.legacySourceWorklets = [];
    window.AudioWorkletNode = class extends Worklet {
      constructor(context, name, options) {
        super(context, name, options);
        if (name === 'rc505-cpp-wasm-fx') window.projectWasmEffects.push(options.processorOptions.effectId);
        if (name === 'rc505-fx-processor' && ['beat-shift', 'vinyl-flick'].includes(options.processorOptions.algorithm)) {
          window.legacySourceWorklets.push(options.processorOptions.algorithm);
        }
        if (name !== 'rc505-cpp-wasm-rack') return;
        const record = { staging: options.processorOptions.staging, tracks: [], applied: false, sourceCommands: {} };
        window.projectWasmRacks.push(record);
        this.port.addEventListener('message', ({ data }) => {
          if (data.tracks) record.tracks = data.tracks;
          if (data.type === 'ack' && record.sourceCommands[data.id]) {
            record.sourceCommands[data.id].ack = data.ok ? true : data.error;
          }
        });
        const post = this.port.postMessage.bind(this.port);
        this.port.postMessage = (message, transfers) => {
          if (message.type === 'sourceConfig') record.sourceCommands[message.id] = { ...message };
          if (message.type === 'transport' || message.type === 'transportBatch') record.applied = true;
          if (record.staging && message.type === 'importSlice' && window.rejectProjectWasmSlice) {
            window.rejectProjectWasmSlice = false;
            message = { ...message, firstFrame: message.firstFrame + 1 };
          }
          return transfers ? post(message, transfers) : post(message);
        };
      }
    };
  });
  await page.goto('http://127.0.0.1:5192/?audio=browser&ui=classic&dsp=wasm&transport=wasm');
  await page.getByRole('button', { name: 'START AUDIO', exact: true }).click();
  await expect(page.locator('[data-panel="status"] .status-label')).toHaveText('BROWSER AUDIO READY');
  const dialog = page.getByRole('dialog', { name: 'SESSION TOOLS' });
  async function openTools() {
    await page.getByText('SETTINGS', { exact: true }).click();
    await page.getByRole('button', { name: 'SESSION TOOLS' }).click();
  }
  async function importFile(file, expected) {
    const selection = page.waitForEvent('filechooser');
    await dialog.getByRole('button', { name: 'IMPORT PROJECT FILE' }).click();
    await (await selection).setFiles(file);
    const discard = dialog.getByRole('button', { name: 'DISCARD', exact: true });
    const status = dialog.getByText(expected, { exact: true }).first();
    const alert = dialog.getByRole('alert');
    try {
      await expect(status.or(discard).or(alert).first()).toBeVisible({ timeout: 14000 });
      if (await discard.isVisible()) await discard.click();
      await expect(status.or(alert).first()).toHaveText(expected, { timeout: 14000 });
    } catch (error) {
      throw new Error(`Import ${file.name} did not finish as expected. ${await dialog.innerText()}`, { cause: error });
    }
  }
  async function exportProject() {
    const button = dialog.getByRole('button', { name: 'EXPORT PROJECT FILE' });
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 8000 }),
      button.click({ timeout: 8000 }),
    ]).catch(async (error) => {
      throw new Error(`Project export did not finish. ${await dialog.innerText()}`, { cause: error });
    });
    const bytes = await readFile(await download.path());
    expect(bytes.toString('ascii', 0, 8)).toBe('RC505ME1');
    const archive = await decodeProjectArchive(bytes.subarray(12 + bytes.readUInt32LE(8)));
    return { archive, bytes };
  }
  await openTools();
  await importFile(original.file, 'PROJECT LOADED');
  const before = (await exportProject()).archive;
  expect(before.bpm).toBe(132);
  expect(before.transport).toMatchObject({ masterTrackId: 1, masterLoopLengthSamples: 5000, timeSignatureNumerator: 7, timeSignatureDenominator: 8 });
  for (const [index, track] of before.tracks.entries()) {
    const source = original.tracks[index];
    expect(track.frameCount).toBe(Math.round(source.frameCount * 44100 / source.sampleRate));
    expect(track.originalTempoBpm).toBe(source.originalTempoBpm);
    expect(track.channels).toBe(2);
    expect(track.sampleRate).toBe(44100);
    if (source.sampleRate === 44100) {
      for (let frame = 0; frame < track.frameCount; frame++) {
        if (track.pcm[frame * 2] !== source.channelData[0][frame]
          || track.pcm[frame * 2 + 1] !== source.channelData[source.channels - 1][frame]) throw new Error(`Track ${index + 1} PCM changed at frame ${frame}`);
      }
    } else expect(track.pcm.some(sample => sample > 0.1)).toBe(true);
  }

  const pitchReadback = () => page.evaluate(() => window.projectWasmRacks.at(-1).tracks[0]?.pitch);
  await dialog.getByRole('button', { name: 'CLOSE' }).click();
  await page.getByText('SETTINGS', { exact: true }).click();
  await page.getByRole('button', { name: 'ENHANCED TOOLS', exact: true }).click();
  const enhanced = page.getByTestId('enhanced-tools');
  await enhanced.getByRole('button', { name: 'PITCH / HQ WAV', exact: true }).click();
  await enhanced.getByLabel('Enhanced track').selectOption('1');
  const mode = enhanced.getByTestId('enhanced-field-keep-pitch');
  const shift = enhanced.getByTestId('enhanced-field-keep-pitch-semitones');
  await mode.selectOption('1');
  await expect.poll(pitchReadback).toMatchObject({ mode: 1, status: 0 });
  async function findEnhancedField(field) {
    const pageCount = Number((await enhanced.locator('footer span').innerText()).split('/')[1]);
    for (let pageNumber = 0; pageNumber < pageCount && !(await field.isVisible()); pageNumber++) {
      await enhanced.getByRole('button', { name: 'NEXT', exact: true }).click();
    }
    await expect(field).toBeVisible();
    return field;
  }
  await findEnhancedField(shift);
  await shift.fill('7');
  await shift.press('Tab');
  await expect.poll(pitchReadback).toMatchObject({ mode: 1, semitones: 7 });
  const rate = await findEnhancedField(enhanced.getByTestId('enhanced-field-wav-rate'));
  await rate.fill('0.8');
  await rate.press('Tab');
  await expect(rate).toHaveValue('0.8');
  const exportWav = await findEnhancedField(enhanced.getByTestId('enhanced-field-wav-export'));
  const hqDownload = page.waitForEvent('download');
  await exportWav.click();
  const wav = await readFile(await (await hqDownload).path());
  expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
  expect(wav.readUInt16LE(22)).toBe(2);
  expect(wav.readUInt32LE(24)).toBe(44100);
  expect(wav.readUInt32LE(40) / 4).toBe(Math.ceil(before.tracks[0].frameCount / 0.8));
  await enhanced.getByRole('button', { name: 'CLOSE' }).click();
  await openTools();
  await page.evaluate(() => { window.rejectProjectWasmSlice = true; });
  await importFile(replacement.file, 'Browser WASM rejected the audio command.');
  const afterRejection = (await exportProject()).archive;
  expect(afterRejection.bpm).toBe(before.bpm);
  for (let index = 0; index < 5; index++) expect(afterRejection.tracks[index].pcm).toEqual(before.tracks[index].pcm);
  await dialog.getByRole('button', { name: 'CLOSE' }).click();
  const slot = page.getByTestId('input-fx-slot-a');
  await slot.click();
  await expect(slot).toHaveAttribute('data-led-on', 'true');
  const trackSlot = page.getByTestId('track-fx-slot-b');
  await trackSlot.click();
  await page.getByTestId('track-fx-edit-button').click();
  const effectType = page.getByTestId('lcd-field-type');
  const trackEffects = JSON.parse(await effectType.getAttribute('data-option-labels'));
  expect(trackEffects).toContain('SLOW GEAR');
  await effectType.fill(String(trackEffects.indexOf('SLOW GEAR')));
  await page.getByTestId('lcd-field-track-official_rise_time').fill('37');
  await page.getByTestId('lcd-field-track-official_level').fill('62');
  await expect(trackSlot).toHaveAttribute('data-led-on', 'true');
  await page.getByRole('button', { name: 'Exit current page', exact: true }).click();
  await openTools();
  const envelope = (await exportProject()).bytes;
  const metadataLength = envelope.readUInt32LE(8);
  const metadata = JSON.parse(envelope.toString('utf8', 12, 12 + metadataLength));
  const savedFx = metadata.extensions.WEBRC.browserMemory.fx;
  savedFx.outputDsp = { algorithm: 'eq', parameters: { eqLowGainDb: -9 }, enabled: true };
  const withMaster = Buffer.from(JSON.stringify(metadata));
  const header = Buffer.from(envelope.subarray(0, 12));
  header.writeUInt32LE(withMaster.length, 8);
  await dialog.getByRole('button', { name: 'CLOSE' }).click();
  await slot.click();
  await expect(slot).toHaveAttribute('data-led-on', 'false');
  await trackSlot.click();
  await expect(trackSlot).toHaveAttribute('data-led-on', 'false');
  await openTools();
  const slowGearNodes = () => page.evaluate(() => window.projectWasmEffects.filter(effect => effect === 'slow_gear').length);
  const nodeCountBeforeImport = await slowGearNodes();
  await importFile({ name: 'Five-tracks.rc505mem', mimeType: 'application/octet-stream',
    buffer: Buffer.concat([header, withMaster, envelope.subarray(12 + metadataLength)]) }, 'PROJECT LOADED');
  await expect.poll(pitchReadback).toMatchObject({ mode: 1, semitones: 7, status: 0 });
  const restored = (await exportProject()).bytes;
  const actualConfiguration = JSON.parse(restored.toString('utf8', 12, 12 + restored.readUInt32LE(8))).extensions.WEBRC.browserMemory;
  expect(actualConfiguration.fx.outputDsp).toEqual(metadata.extensions.WEBRC.browserMemory.fx.outputDsp);
  expect(actualConfiguration.fx.input[0].parameters.quarterNotesPerMeasure).toBe(3.5);
  expect(actualConfiguration.fx.sharedTrack[1]).toMatchObject({
    type: 'SLOW GEAR', active: true, parameters: { official_rise_time: 37, official_level: 62 },
  });
  expect(await page.evaluate(() => window.projectWasmEffects)).toContain('eq');
  expect(await slowGearNodes()).toBeGreaterThan(nodeCountBeforeImport);
  await dialog.getByRole('button', { name: 'CLOSE' }).click();
  await expect(slot).toHaveAttribute('data-led-on', 'true');
  await expect(trackSlot).toHaveAttribute('data-led-on', 'true');
  await page.getByRole('button', { name: 'Start all tracks' }).click();
  await expect.poll(() => page.evaluate(() => window.projectWasmRacks.at(-1).tracks.map(track => track.state))).toEqual([3, 3, 3, 3, 3]);
  await expect.poll(pitchReadback).toMatchObject({ mode: 1, semitones: 7, status: 1 });
  expect(await page.evaluate(() => window.projectWasmRacks.at(-1).tracks[1].pitch.mode)).toBe(0);
  await page.getByRole('button', { name: 'Stop all tracks' }).click();
  await expect.poll(() => page.evaluate(() => window.projectWasmRacks.at(-1).tracks.map(track => track.state))).toEqual([2, 2, 2, 2, 2]);
  await openTools();
  await dialog.getByRole('button', { name: 'RESTORE BEFORE SWITCH' }).click();
  const backupRestored = dialog.getByText('PROJECT RESTORED', { exact: true });
  const discard = dialog.getByRole('button', { name: 'DISCARD', exact: true });
  await expect(backupRestored.or(discard)).toBeVisible({ timeout: 14000 });
  if (await discard.isVisible()) await discard.click();
  await expect(backupRestored).toBeVisible({ timeout: 14000 });
  const backup = await exportProject();
  const backupConfiguration = JSON.parse(backup.bytes.toString('utf8', 12, 12 + backup.bytes.readUInt32LE(8))).extensions.WEBRC.browserMemory;
  expect(backupConfiguration.fx.outputDsp.algorithm).toBe(null);
  expect(backupConfiguration.fx.input[0].active).toBe(false);
  expect(backupConfiguration.tracks[0].pitch).toMatchObject({ mode: 'LIVE_MONO', liveMono: { semitones: 7 } });
  for (let index = 0; index < 5; index++) expect(backup.archive.tracks[index].pcm).toEqual(before.tracks[index].pcm);
  await page.evaluate(async () => { await window.projectContext.close(); });
  await dialog.getByRole('button', { name: 'CLOSE' }).click();
  await openTools();
  await expect(dialog.getByRole('button', { name: 'IMPORT PROJECT FILE' })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'EXPORT PROJECT FILE' })).toBeEnabled();
  const closed = await exportProject();
  expect(closed.archive.transport).toEqual(backup.archive.transport);
  expect(closed.archive.bpm).toBe(backup.archive.bpm);
  for (let index = 0; index < 5; index++) {
    expect(closed.archive.tracks[index].originalTempoBpm).toEqual(backup.archive.tracks[index].originalTempoBpm);
    expect(closed.archive.tracks[index].pcm).toEqual(backup.archive.tracks[index].pcm);
  }
  await page.reload();
  await page.getByRole('button', { name: 'START AUDIO', exact: true }).click();
  await expect(page.locator('[data-panel="status"] .status-label')).toHaveText('BROWSER AUDIO READY');
  await openTools();
  await importFile({
    name: 'Closed-five-tracks.rc505mem', mimeType: 'application/octet-stream', buffer: closed.bytes,
  }, 'PROJECT LOADED');
  await expect.poll(pitchReadback).toMatchObject({ mode: 1, semitones: 7, status: 0 });
  const afterRecoveryImport = await exportProject();
  const recoveredConfiguration = JSON.parse(afterRecoveryImport.bytes.toString('utf8', 12,
    12 + afterRecoveryImport.bytes.readUInt32LE(8))).extensions.WEBRC.browserMemory;
  expect(recoveredConfiguration.fx).toEqual(backupConfiguration.fx);
  expect(afterRecoveryImport.archive.transport).toEqual(closed.archive.transport);
  for (let index = 0; index < 5; index++) {
    expect(afterRecoveryImport.archive.tracks[index].pcm).toEqual(closed.archive.tracks[index].pcm);
  }
  await dialog.getByRole('button', { name: 'CLOSE' }).click();
  await slot.click();
  await expect(slot).toHaveAttribute('data-led-on', 'true');
  const sourceSlot = page.getByTestId('track-fx-slot-a');
  const sourceReadback = () => page.evaluate(() => window.projectWasmRacks.at(-1).tracks.map(({ sourceMode, sourceStatus }) =>
    [sourceMode, sourceStatus]));
  await sourceSlot.click({ button: 'middle' });
  const sourceType = page.getByTestId('lcd-field-type');
  const sourceEffects = JSON.parse(await sourceType.getAttribute('data-option-labels'));
  expect(sourceEffects).toContain('BEAT SHIFT');
  expect(sourceEffects).toContain('VINYL FLICK');
  await sourceType.fill(String(sourceEffects.indexOf('BEAT SHIFT')));
  if (await sourceSlot.getAttribute('data-led-on') !== 'true') await sourceSlot.click();
  await expect.poll(sourceReadback).toEqual([[1, 0], [1, 2], [1, 2], [1, 2], [1, 2]]);
  await page.getByRole('button', { name: 'Start all tracks' }).click();
  await expect.poll(() => page.evaluate(() => window.projectWasmRacks.at(-1).tracks.map(track => track.state))).toEqual([3, 3, 3, 3, 3]);
  await expect.poll(sourceReadback).toEqual([[1, 0], [1, 3], [1, 3], [1, 3], [1, 3]]);
  await sourceType.fill(String(sourceEffects.indexOf('VINYL FLICK')));
  await page.getByTestId('lcd-field-track-official_flick').fill('75');
  await expect(sourceSlot).toHaveAttribute('data-led-on', 'true');
  await expect.poll(sourceReadback).toEqual([[2, 0], [2, 3], [2, 3], [2, 3], [2, 3]]).catch(async error => {
    const commands = await page.evaluate(() => Object.values(window.projectWasmRacks.at(-1).sourceCommands).slice(-12));
    throw new Error(JSON.stringify({ commands, led: await sourceSlot.getAttribute('data-led-on'),
      selected: await sourceType.inputValue(), lcd: await page.getByTestId('rc505-lcd-screen').innerText() }), { cause: error });
  });
  await page.evaluate(async () => { await window.projectContext.close(); });
  const startAudio = page.getByTestId('start-audio');
  await expect(startAudio).toHaveText('RETRY AUDIO');
  await startAudio.click();
  await expect(startAudio).toHaveText('RESUME RECOVERED AUDIO').catch(async error => {
    throw new Error(await page.locator('[data-panel="status"]').innerText(), { cause: error });
  });
  expect(await page.evaluate(() => window.projectContext.state)).toBe('suspended');
  await expect.poll(pitchReadback).toMatchObject({ mode: 1, semitones: 7, status: 0 });
  expect(await page.evaluate(() => window.projectWasmRacks.at(-1).tracks.map(track => track.state))).toEqual([2, 2, 2, 2, 2]);
  expect(await sourceReadback()).toEqual([[2, 0], [2, 2], [2, 2], [2, 2], [2, 2]]);
  await startAudio.click();
  await expect(page.locator('[data-panel="status"] .status-label')).toHaveText('BROWSER AUDIO READY');
  await expect(slot).toHaveAttribute('data-led-on', 'true');
  await expect(sourceSlot).toHaveAttribute('data-led-on', 'true');
  await openTools();
  const adopted = await exportProject();
  expect(adopted.archive.transport).toEqual(closed.archive.transport);
  for (let index = 0; index < 5; index++) {
    expect(adopted.archive.tracks[index].pcm).toEqual(closed.archive.tracks[index].pcm);
  }
  await importFile({ name: 'Vinyl-source-transport.rc505mem', mimeType: 'application/octet-stream',
    buffer: adopted.bytes }, 'PROJECT LOADED');
  await expect.poll(sourceReadback).toEqual([[2, 0], [2, 2], [2, 2], [2, 2], [2, 2]]);
  const vinylImported = await exportProject();
  const vinylMetadata = JSON.parse(vinylImported.bytes.toString('utf8', 12, 12 + vinylImported.bytes.readUInt32LE(8)));
  expect(vinylMetadata.extensions.WEBRC.browserMemory.tracks[1].sourceTransport[0]).toMatchObject({
    type: 'VINYL FLICK', vinylFlickSpeed: 50, vinylFlickMix: 1,
  });
  for (let index = 0; index < 5; index++) {
    expect(vinylImported.archive.tracks[index].pcm).toEqual(closed.archive.tracks[index].pcm);
  }
  expect(pageErrors).toEqual([]);
  expect(await page.evaluate(() => window.legacySourceWorklets)).toEqual([]);
  console.log('5192 restored five WASM loops, retained the track pitch setting, verified active LIVE_MONO playback, and kept PCM and FX intact during archive rejection and backup restore.');
  console.log('5192 exported exact five-track stereo PCM, tempo provenance and transport metadata from a fully closed AudioContext and imported the result into a fresh C++ rack.');
  console.log('5192 recovered all five playing loops stopped and suspended in place, retained active Input FX and live pitch, then confirmed exact PCM after output resume.');
  console.log('5192 Classic verified BEAT SHIFT and VINYL FLICK on armed and playing C++ tracks, with the first track reserved for LIVE_MONO, and restored source controls after context loss.');
} finally {
  await browser.close();
}
