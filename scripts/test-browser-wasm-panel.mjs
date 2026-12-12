import { chromium, expect } from '@playwright/test';
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});
try {
  const page = await browser.newPage({ permissions: ['microphone'], viewport: {width: 1660, height: 1000} });
  await page.addInitScript(() => {
    localStorage.setItem('webrc505.ui-language.v1', 'en');
    window.loadedCpp = [];
    window.cppErrors = [];
    window.cppEdits = [];
    window.cppHeaps = {};
    window.cppPitch = { ready: 0, acknowledged: 0 };
    const Worklet = window.AudioWorkletNode;
    window.AudioWorkletNode = class extends Worklet {
      constructor(context, name, options) {
        super(context, name, options);
        if (name === 'rc505-cpp-wasm-fx') {
          this.port.addEventListener('message', ({ data }) => {
            if (data.type === 'ready') {
              window.loadedCpp.push(options.processorOptions.effectId);
              window.cppHeaps[options.processorOptions.effectId] = data.heapBytes;
            }
            if (data.type === 'error') window.cppErrors.push({ effect: options.processorOptions.effectId, message: data.message });
            if (data.type === 'configure-ack') window.cppEdits.push({ effect: options.processorOptions.effectId, keys: data.parameterKeys });
          });
        } else if (name === 'rc505-cpp-wasm-pitch') {
          this.port.addEventListener('message', ({ data }) => {
            if (data.type === 'ready' && data.backend === 'cpp-wasm') window.cppPitch.ready++;
            if (data.type === 'reply' && Number.isFinite(data.value?.semitones)) window.cppPitch.acknowledged++;
            if (data.error) window.cppErrors.push({ effect: 'pitch', message: data.error });
          });
        }
      }
    };
  });
  const unexpectedRequests = [];
  page.on('request', r => {
    if (new URL(r.url()).pathname.startsWith('/v1/')) unexpectedRequests.push(r.url());
  });
  await page.goto('http://127.0.0.1:5192/?audio=browser&ui=classic');
  await expect(page.getByTestId('rc505-lcd-screen')).toBeVisible();
  await page.getByRole('button', { name: 'START AUDIO', exact: true }).click();
  await expect(page.locator('[data-panel="status"] .status-label')).toHaveText('BROWSER AUDIO READY');
  await expect.poll(() => page.evaluate(() => window.loadedCpp.includes('filter.lpf'))).toBe(true);
  const slot = page.getByTestId('input-fx-slot-a');
  await slot.click();
  await expect(slot).toHaveAttribute('data-led-on', 'true');
  await page.getByTestId('input-fx-edit-button').click();
  const type = page.getByTestId('lcd-field-type');
  const values = JSON.parse(await type.getAttribute('data-option-labels'));
  for (const [label, effectId, key] of [
    ['BPF', 'filter.bpf'], ['HPF', 'filter.hpf'], ['RADIO', 'radio'], ['DYNAMICS', 'dynamics'],
    ['DIST', 'dist', 'official_tone'], ['DELAY', 'fractional_delay', 'official_time'], ['EQ', 'eq'], ['REVERB', 'reverb'],
    ['FLANGER', 'flanger', 'official_depth'], ['PHASER', 'phaser', 'official_depth'],
    ['CHORUS', 'chorus', 'official_depth'], ['TREMOLO', 'tremolo', 'official_depth'],
    ['AUTO PAN', 'auto_pan', 'official_depth'], ['RING.MOD', 'ring_mod', 'official_frequency'],
    ['PANNING DELAY', 'panning_delay', 'official_time'], ['MOD DELAY', 'mod_delay', 'official_time'],
    ['TAPE ECHO1', 'tape_echo', 'official_repeat_rate'], ['TAPE ECHO2', 'tape_echo', 'official_repeat_rate'],
    ['REVERSE DELAY', 'reverse_delay', 'official_time'],
    ['REVERSE REVERB', 'reverse_reverb'], ['GATE REVERB', 'gate_reverb', 'official_threshold'],
    ['PREAMP', 'preamp', 'official_gain'], ['SUSTAINER', 'sustainer', 'official_attack'],
    ['SLOW GEAR', 'slow_gear', 'official_rise_time'], ['LO-FI', 'lo_fi', 'official_bitdepth'],
    ['VIBRATO', 'vibrato', 'official_depth'], ['MANUAL PAN', 'manual_pan', 'official_position'],
    ['STEREO ENHANCE', 'stereo_enhance', 'official_enhance'],
  ]) {
    const index = values.indexOf(label);
    expect(index).toBeGreaterThanOrEqual(0);
    await type.fill(String(index));
    await expect.poll(() => page.evaluate(id => window.loadedCpp.includes(id), effectId)).toBe(true);
    if (key) {
      const counter = () => page.evaluate(({ effectId, key }) => window.cppEdits
        .filter(edit => edit.effect === effectId && edit.keys.includes(key)).length, { effectId, key });
      const before = await counter();
      const knob = page.getByTestId(`lcd-field-input-${key}`);
      await expect(knob).toBeEnabled();
      const next = (await knob.inputValue()) === '20' ? '25' : '20';
      await knob.fill(next);
      await expect.poll(counter).toBeGreaterThan(before);
    }
  }
  const reverseReverbIndex = values.indexOf('REVERSE REVERB');
  await type.fill(String(reverseReverbIndex));
  const gateTime = page.getByTestId('lcd-field-input-official_gate_time');
  await expect(gateTime).toBeEnabled();
  const minimumGateTime = await gateTime.getAttribute('min');
  const maximumGateTime = await gateTime.getAttribute('max');
  const gateTimeBefore = await page.evaluate(() => window.cppEdits.filter(edit =>
    edit.effect === 'reverse_reverb' && edit.keys.includes('official_gate_time')).length);
  await gateTime.fill((await gateTime.inputValue()) === minimumGateTime ? maximumGateTime : minimumGateTime);
  await expect.poll(() => page.evaluate(() => window.cppEdits.filter(edit =>
    edit.effect === 'reverse_reverb' && edit.keys.includes('official_gate_time')).length)).toBeGreaterThan(gateTimeBefore);
  for (const [count, label] of ['TRANSPOSE', 'PITCH BEND'].entries()) {
    const index = values.indexOf(label);
    expect(index).toBeGreaterThanOrEqual(0);
    const before = await page.evaluate(() => window.cppPitch.acknowledged);
    await type.fill(String(index));
    await expect.poll(() => page.evaluate(() => window.cppPitch.ready)).toBeGreaterThan(count);
    await expect.poll(() => page.evaluate(() => window.cppPitch.acknowledged)).toBeGreaterThan(before);
    const active = await slot.getAttribute('data-led-on');
    if (active !== 'true') await slot.click();
    await expect(slot).toHaveAttribute('data-led-on', 'true');
  }
  async function changeControl(location, effectId, key) {
    const count = () => page.evaluate(({ effectId, key }) => window.cppEdits
      .filter(edit => edit.effect === effectId && edit.keys.includes(key)).length, { effectId, key });
    const knob = page.getByTestId(`lcd-field-${location}-${key}`);
    await expect(knob).toBeEnabled();
    const minimum = await knob.getAttribute('min');
    const maximum = await knob.getAttribute('max');
    const before = await count();
    await knob.fill((await knob.inputValue()) === minimum ? maximum : minimum);
    await expect.poll(count).toBeGreaterThan(before);
  }
  for (const [location, effects] of [
    ['input', [
      ['SYNTH', 'synth', 'official_frequency'], ['G2B', 'g2b', 'official_balance'],
      ['ELECTRIC', 'electric', 'official_shift'], ['OSC BOT', 'osc_bot', 'official_osc'],
      ['VOCODER', 'vocoder', 'official_carrier'],
      ['OSC VOC (M)', 'osc_voc_m', 'official_carrier'],
      ['ROBOT', 'robot', 'official_note'],
      ['ROLL1', 'roll', 'official_time'], ['ROLL2', 'roll', 'official_time'],
      ['FREEZE', 'freeze', 'official_attack'], ['PATTERN SLICER', 'pattern_slicer', 'official_duty'],
      ['STEP SLICER', 'step_slicer', 'official_step_max'],
    ]],
    ['track', [
      ['BEAT REPEAT', 'beat_repeat', 'official_type'], ['BEAT SCATTER', 'beat_scatter', 'official_length'],
      ['ISOLATOR', 'isolator', 'official_band_level'], ['TWIST', 'twist', 'official_rise'],
      ['GRANULAR DELAY', 'granular_delay', 'official_e_level'], ['WARP', 'warp', 'official_level'],
      ['AUTO RIFF', 'auto_riff', 'official_tempo'],
      ['HRM AUTO (M)', 'hrm_auto_m', 'official_voice'],
      ['ROBOT', 'robot', 'official_note'],
    ]],
  ]) {
    if (location === 'track') {
      await page.getByRole('button', { name: 'Exit current page', exact: true }).click();
      await page.getByTestId('track-fx-edit-button').click();
    }
    const options = JSON.parse(await type.getAttribute('data-option-labels'));
    for (const [label, effectId, key] of effects) {
      const index = options.indexOf(label);
      expect(index, label).toBeGreaterThanOrEqual(0);
      const before = await page.evaluate(id => window.loadedCpp.filter(loaded => loaded === id).length, effectId);
      await type.fill(String(index));
      if (label !== 'ROLL2') {
        await expect.poll(() => page.evaluate(id => window.loadedCpp.filter(loaded => loaded === id).length, effectId))
          .toBeGreaterThan(before);
      }
      await changeControl(location, effectId, key);
    }
    if (location === 'input') {
      const next = page.getByRole('button', { name: 'Next display page', exact: true });
      const stepIndex = page.getByTestId('lcd-field-step-index');
      for (let pageIndex = 0; pageIndex < 3 && !(await stepIndex.count()); pageIndex++) await next.click();
      await expect(stepIndex).toBeEnabled();
      await stepIndex.fill('2');
      await changeControl(location, 'step_slicer', 'official_step_level_2');
    }
  }
  expect(await page.evaluate(() => window.cppErrors)).toEqual([]);
  expect(unexpectedRequests).toEqual([]);
  const heaps = await page.evaluate(() => window.cppHeaps);
  expect(heaps['filter.lpf']).toBeLessThan(2 * 1024 * 1024);
  expect(heaps.warp).toBeGreaterThan(heaps['filter.lpf']);
  console.log('5192 Classic acknowledged integrated ROBOT in both FX groups. LPF, AUTO RIFF, HRM AUTO, ROBOT and WARP WASM memory (bytes):',
    heaps['filter.lpf'], heaps.auto_riff, heaps.hrm_auto_m, heaps.robot, heaps.warp);
} finally { await browser.close(); }
