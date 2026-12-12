import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { lcdField, selectLcdEnum, startBrowserAudio } from './uiHelpers';

type Path = 'input' | 'track';
type Mode = 'browser-js' | 'browser-wasm' | 'native';
const wasmReady = ['dsp', 'rack', 'pitch'].every(name =>
  existsSync(new URL('../../public/worklets/rc505-browser-' + name + '.wasm', import.meta.url)));
const host = process.env.NATIVE_BRIDGE_SIMULATION_EXECUTABLE;
const port = process.env.FX_E2E_PORT ?? '18755';
const bridge = 'http://127.0.0.1:' + port;

// Set FX_E2E_SLOTS=ABCD to exercise every hardware slot on every backend.
const selectedSlots = process.env.FX_E2E_SLOTS?.toUpperCase() ?? 'A';
if (!/^[ABCD]+$/.test(selectedSlots)) throw new Error('FX_E2E_SLOTS must use A, B, C or D');

// One common stimulus, matching the no-hardware callback in simulation_support/RtAudio.h.
async function setUp(page: Page, mode: Mode, path: Path, index: number) {
  await page.addInitScript(() => {
    performance.setResourceTimingBufferSize(5000);
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: undefined });
  });
  const backend = mode === 'browser-wasm' ? 'wasm' : 'js';
  const audio = mode === 'native' ? 'native' : 'browser&dsp=' + backend + '&transport=' + backend;
  await page.goto('/?audio=' + audio + '&ui=classic');
  if (mode !== 'native') await startBrowserAudio(page);
  else await expect(page.locator('.status-pill')).toContainText('NATIVE AUDIO READY', { timeout: 20_000 });
  await page.evaluate(async ({ mode, path, index }) => {
    const { AudioEngine } = await import('/src/audio/AudioEngine.ts');
    const engine = AudioEngine.getInstance();
    if (mode !== 'native') {
      const { context, currentInputStream, inputFxChain, sharedTrackFxInputBus, masterGainNode } = engine.browserEngine;
      currentInputStream.disconnect(inputFxChain.input);
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      gain.gain.value = 0.1;
      oscillator.frequency.value = 440;
      oscillator.connect(gain).connect(path === 'input' ? inputFxChain.input : sharedTrackFxInputBus);
      oscillator.start();
      const analyser: AnalyserNode = context.createAnalyser();
      masterGainNode.connect(analyser);
      Reflect.set(window, 'readFxPeak', () => {
        const samples = new Float32Array(analyser.fftSize);
        analyser.getFloatTimeDomainData(samples);
        return samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0);
      });
    }
    if (path === 'input') await engine.setMonitoring(true);
    // Seed a live, disposable preset after startup hydration. All subsequent edits use the faceplate.
    const { useFxPanelState } = await import('/src/composables/useFxPanelState.ts');
    Object.assign(useFxPanelState(path).slots.value[index], {
      type: 'DIST', value: 35, active: false,
      namedParametersByType: { DIST: { official_tone: 8, official_dist: 66 } },
    });
  }, { mode, path, index });
}

async function readApplied(page: Page, mode: Mode, path: Path, index: number) {
  if (mode === 'native') {
    const status = await (await fetch(bridge + '/v1/status')).json();
    const slot = (path === 'input' ? status.nativeFx.inputCatalogSlots : status.nativeFx.catalogSlots)[index];
    return {
      type: slot.effectId, active: slot.prepared && !slot.appliedBypassed && !slot.processingFaulted && !slot.controlFaulted,
      revision: slot.appliedRevision, requested: slot.requestedRevision, frame: null,
      dist: slot.parameters.official_dist, tone: slot.parameters.official_tone,
      mix: slot.parameters.mix_percent, peak: status.outputPeak,
    };
  }
  return page.evaluate(async ({ path, index }) => {
    const { AudioEngine } = await import('/src/audio/AudioEngine.ts');
    const processor = AudioEngine.getInstance().getBrowserSharedFxSnapshot(path)[index];
    const applied = processor.applied;
    return {
      type: applied?.algorithm, active: processor.active,
      revision: applied?.revision, requested: processor?.requestedRevision, frame: applied?.frame,
      dist: applied?.parameters.official_dist, tone: applied?.parameters.official_tone,
      mix: processor?.parameters.mix * 100, peak: Reflect.get(window, 'readFxPeak')?.(),
    };
  }, { path, index });
}

const backends = ['browser-wasm', 'native', 'browser-js'] as const;
const cases = backends.flatMap(mode => (['input', 'track'] as const).map(path => ({ mode, path })));
for (const id of new Set(selectedSlots)) for (const { mode, path } of cases) {
  const index = 'ABCD'.indexOf(id);
  test(mode + ' Classic ' + path + ' FX ' + id + ' preserves the DIST target and held mouse through processor ACKs', async ({ page }, info) => {
    test.skip(mode === 'browser-wasm' && !wasmReady, 'Build the Browser WASM modules before running this path');
    test.skip(mode === 'native' && !host, 'Requires the no-audio Native simulation bridge');
    const processHost = mode === 'native' ? spawn(host!, [], {
      windowsHide: true, stdio: 'ignore', env: { ...process.env, WEBRC_NATIVE_BRIDGE_PORT: port },
    }) : undefined;
    const trace: unknown[] = [];
    try {
      if (processHost) {
        await expect.poll(async () => {
          try { return (await fetch(bridge + '/v1/test/simulation/callback-gate')).ok; } catch { return false; }
        }).toBe(true);
        expect(processHost.exitCode).toBeNull();
      }
      await setUp(page, mode, path, index);
      if (mode === 'browser-wasm') {
        await expect.poll(() => page.evaluate(() => performance.getEntriesByType('resource')
          .map(entry => new URL(entry.name).pathname))).toEqual(expect.arrayContaining([
          '/worklets/rc505-browser-dsp.wasm', '/worklets/rc505-browser-rack.wasm',
        ]));
      }
      const knob = page.locator('.fx-bank-' + path + ' .fx-bank-knob');
      const button = page.getByTestId(path + '-fx-slot-' + id.toLowerCase());
      const lcd = lcdField(page, mode === 'native' ? 'native-' + path + '-' + index + '-official_dist' : path + '-official_dist');
      const read = () => readApplied(page, mode, path, index);
      const dist = mode === 'native' ? 'dist' : 'distortion';
      const verify = async (value: number) => {
        let state: Awaited<ReturnType<typeof read>>;
        await expect.poll(async () => {
          state = await read();
          return { ...state, settled: state.revision === state.requested };
        }).toMatchObject({ type: dist, active: true, tone: 8, mix: 35, dist: value, settled: true });
        await expect(knob).toHaveAttribute('aria-valuenow', String(value));
        await expect(knob).toHaveAttribute('data-fx-applied-value', String(value));
        await expect(lcd).toHaveValue(String(value));
        await expect(button).toHaveAttribute('data-led-on', 'true');
        trace.push(state!);
        return state!;
      };
      await expect.poll(read).toMatchObject({ type: dist, dist: 66, active: false });
      // Before and after replacing the processor, bypass must expose exactly
      // one dry path. Stale send-to-tail edges multiply this 0.1 peak.
      const checkDry = async () => {
        if (mode === 'native' && path === 'track') return;
        await expect.poll(async () => (await read()).peak).toBeCloseTo(0.1, 2);
        trace.push(await read());
      };
      await checkDry();
      await button.click();
      await expect(button).toHaveAttribute('data-fx-selected', 'true');
      await expect(knob).toHaveAttribute('data-fx-parameter', 'official_dist');
      await expect(knob).toHaveAttribute('aria-valuenow', '66');
      await page.getByTestId(path + '-fx-edit-button').click();
      await verify(66);
      // One notch on the LCD encoder and a corrective drag must reach the same processor.
      const encoder = page.locator('[data-panel-control="screen-encoder-4"]');
      const turn = (await encoder.boundingBox())!;
      const cx = Math.round(turn.x + turn.width / 2);
      const cy = Math.round(turn.y + turn.height / 2);
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx, cy + 8);
      await page.mouse.up();
      await verify(65);
      const box = (await knob.boundingBox())!;
      const x = Math.round(box.x + box.width / 2);
      const y = Math.round(box.y + box.height / 2);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y - 2);
      await page.mouse.up();
      await verify(66);
      await selectLcdEnum(page, 'type', 'EQ');
      await expect.poll(read).toMatchObject({ type: 'eq', active: true });
      await expect(knob).toHaveAttribute('data-fx-parameter', 'official_level');
      trace.push(await read());
      await expect(button).toHaveAttribute('data-led-on', 'true');
      await selectLcdEnum(page, 'type', 'DIST');
      let previous = await verify(66);
      const target = await knob.getAttribute('data-fx-target');
      expect(target).toBeTruthy();
      const peaks = [previous.peak];
      // Watch all eight LEDs continuously, including transient flicker between async polls.
      await knob.evaluate(knob => {
        const buttons = Array.from(document.querySelectorAll('.fx-slot-button'));
        const changes: string[] = [];
        const observer = new MutationObserver(records => {
          for (const record of records) changes.push(record.attributeName!);
        });
        for (const button of buttons) observer.observe(button, { attributes: true, attributeFilter: ['data-led-on', 'data-led-color'] });
        Reflect.set(window, 'watchFxRelease', () => {
          observer.observe(knob, { attributes: true, attributeFilter: ['aria-valuenow', 'data-fx-applied-value'] });
          return new Promise(resolve => setTimeout(() => {
            observer.disconnect();
            resolve({ changes, mounted: knob.isConnected && buttons.every(button => button.isConnected) });
          }, 5000));
        });
      });
      await page.mouse.move(x, y);
      await page.mouse.down();
      for (const offset of [24, 52, 92, 38]) {
        await page.mouse.move(x, y + offset, { steps: 5 });
        await expect(knob).toHaveAttribute('data-pointer-capture', 'true');
        await expect(knob).toHaveAttribute('data-fx-target', target!);
        const current = await verify(66 - offset / 2);
        expect(current.revision).toBeGreaterThan(previous.revision);
        if (mode !== 'native') expect(current.frame).toBeGreaterThan(previous.frame);
        peaks.push(current.peak);
        previous = current;
      }
      await page.mouse.move(x, y + 30);
      await page.mouse.up();
      await verify(51);
      expect(await page.evaluate(() => Reflect.get(window, 'watchFxRelease')())).toEqual({ changes: [], mounted: true });
      await verify(51);
      expect(await knob.getAttribute('data-last-cancel')).toBeNull();
      if (mode !== 'native' || path === 'input') {
        expect(Math.min(...peaks)).toBeGreaterThan(0);
        expect(Math.max(...peaks) - Math.min(...peaks)).toBeGreaterThan(0.01);
      }
      await button.click();
      await expect(button).toHaveAttribute('data-led-on', 'false');
      await expect.poll(read).toMatchObject({ active: false, dist: 51, mix: 35, tone: 8 });
      await checkDry();
    } finally {
      await info.attach('fx-drag.json', { body: JSON.stringify(trace, null, 2), contentType: 'application/json' });
      if (processHost) {
        try { await page.close(); } finally { processHost.kill(); }
      }
    }
  });
}
