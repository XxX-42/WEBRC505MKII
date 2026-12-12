import path from 'node:path';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { closeDeviceDrawer, findLcdField, lcdField, openAppSettingsMenu, openClassicFxEditor, openEnhancedTools, openLcdPage, startBrowserAudio } from './uiHelpers';

const initScriptPath = path.join(process.cwd(), 'tests', 'e2e', 'initMocks.js');

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(2_000));
  await page.addInitScript({ path: initScriptPath });
});

async function fxPanel(page: Page, bank: 'input' | 'track') {
  const tools = await openEnhancedTools(page, bank === 'input' ? 'INPUT FX' : 'PRIVATE / SHARED FX');
  const panel = tools.locator(`[data-panel="${bank}-fx"]`);
  await expect(panel).toBeVisible();
  if (bank === 'track') await expect(panel.getByLabel('Track FX target')).toHaveValue('shared');
  return panel;
}

async function setInputMacro(panel: Locator, value: number) {
  const knob = panel.getByRole('slider', { name: 'INPUT FX', exact: true });
  const delta = value - Number(await knob.getAttribute('aria-valuenow'));
  for (let i = 0; i < Math.floor(Math.abs(delta) / 10); i++) await knob.press(delta > 0 ? 'PageUp' : 'PageDown');
  for (let i = 0; i < Math.abs(delta) % 10; i++) await knob.press(delta > 0 ? 'ArrowUp' : 'ArrowDown');
  await expect(knob).toHaveAttribute('aria-valuenow', String(value));
}

// The Classic footer no longer prints a mode summary. Read the mounted
// engine's capabilities and verify the corresponding controls separately.
async function engineState(page: Page) {
  return page.evaluate(async () => {
    const audio = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === '/src/audio/AudioEngine.ts');
    if (!audio) throw new Error('Missing mounted AudioEngine');
    const { AudioEngine } = await import(audio.name);
    const engine = AudioEngine.getInstance();
    return {
      modeSummary: engine.getCapabilities().modeSummary,
      rhythm: engine.getMode() === 'browser' ? engine.rhythmEngine.getRecoverySnapshot() : null,
    };
  });
}

// Only these standalone controls lack a direct equivalent in Enhanced Tools.
// Share the running app's Vue and audio services without switching shells.
async function mountControl(page: Page, name: 'TrackUnit' | 'RhythmControls') {
  await page.evaluate(async (component) => {
    const { createApp } = await import('/tests/e2e/vueFixture.ts');
    const { default: control } = await import(`/src/components/${component}.vue`);
    const host = document.body.appendChild(document.createElement('div'));
    host.style.cssText = 'position:fixed;top:100px;left:100px;z-index:100;background:#222';
    const app = createApp(control, component === 'TrackUnit' ? { trackId: 1 } : {});
    app.mount(host);
    host.addEventListener('remove-control', () => { app.unmount(); host.remove(); }, { once: true });
    host.dataset.testid = 'standalone-control';
  }, name);
  return page.getByTestId('standalone-control');
}

test('defaults to Classic and keeps it after reloading with a retired Tech preference', async ({ page }) => {
  await page.goto('/?audio=browser');
  await startBrowserAudio(page);

  await expect(page.locator('#app > [data-ui-style="classic"]')).toBeVisible();
  await expect(page.locator('[data-panel="center-main"]')).toBeVisible();
  await expect(page.locator('[data-panel="track-bay"]')).toBeVisible();
  await expect(page.getByTestId('rc505-physical-face')).toBeVisible();

  const lcd = await openClassicFxEditor(page, 'input');
  await expect(lcd).toContainText(/INPUT FX/i);
  await expect(page.locator('.device-drawer-layer[data-open="true"]')).toHaveCount(0);
  await openClassicFxEditor(page, 'track');
  await expect(lcd).toContainText(/TRACK FX/i);
  await expect(page.locator('.device-drawer-layer[data-open="true"]')).toHaveCount(0);

  await openAppSettingsMenu(page);
  const style = page.getByTestId('ui-style-toggle');
  await expect(style).toBeDisabled();
  await expect(style).toHaveText('UI CLASSIC');
  await page.evaluate(() => localStorage.setItem('webrc505_ui_style', 'tech'));

  await page.reload();
  await startBrowserAudio(page);
  await expect(page.locator('#app > [data-ui-style="classic"]')).toBeVisible();
  await expect(page.getByTestId('rc505-physical-face')).toBeVisible();
  await expect(page.locator('.tech-shell')).toHaveCount(0);
});

test('keeps the standalone track filter and fader working with a retired Tech link', async ({ page }) => {
  await page.goto('/?audio=browser&ui=tech');
  await startBrowserAudio(page);

  await expect(page.locator('#app > [data-ui-style="classic"]')).toBeVisible();
  await expect(page.locator('.track-strip')).toHaveCount(5);
  await expect.poll(async () => (await engineState(page)).modeSummary).toBe('BROWSER: 5 TRACKS; LIMITED EFFECTS/RHYTHM; DSP PARITY INCOMPLETE');

  const firstTrack = (await mountControl(page, 'TrackUnit')).locator('.track-unit');
  const filterButton = firstTrack.locator('button[aria-label="Toggle track filter"]');
  await expect(filterButton).toBeVisible();
  await filterButton.click();
  await expect(filterButton).toHaveClass(/active/);

  const fader = firstTrack.locator('.right-fader input[type="range"]').first();
  await fader.evaluate((element) => {
    const input = element as HTMLInputElement;
    input.value = '72';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(firstTrack.locator('.fader-value').first()).toContainText('72');
  await expect(page.locator('.track-strip[data-track-id="1"] .fader-input')).toHaveValue('72');
});

test('selects the explicitly experimental REVERSE REVERB from the Browser FX panel', async ({ page }) => {
  await page.goto('/?audio=browser');
  await startBrowserAudio(page);

  const panel = await fxPanel(page, 'input');
  const selector = panel.locator('select.fx-select').first();
  await expect(selector.locator('option')).toContainText(['REVERSE REVERB (EXPERIMENTAL)']);
  await selector.selectOption('REVERSE REVERB (EXPERIMENTAL)');

  await page.waitForFunction(() => {
    const records = (window as unknown as {
      __rc505AudioWorkletMessages?: Array<{
        algorithm?: string;
        message?: { type?: string; parameters?: Record<string, number> };
      }>;
    }).__rc505AudioWorkletMessages ?? [];
    return records.some(({ algorithm, message }) => algorithm === 'reverse-reverb'
      && message?.type === 'configure');
  });
  const routed = await page.evaluate(() => {
    const records = (window as unknown as {
      __rc505AudioWorkletMessages?: Array<{
        algorithm?: string;
        message?: { type?: string; parameters?: Record<string, number> };
      }>;
    }).__rc505AudioWorkletMessages ?? [];
    return records
      .filter(({ algorithm, message }) => algorithm === 'reverse-reverb' && message?.type === 'configure')
      .reduce<Record<string, number>>((parameters, { message }) => Object.assign(parameters, message?.parameters), {});
  });
  expect(routed.bpm).toBeGreaterThanOrEqual(30);
  expect(routed.bpm).toBeLessThanOrEqual(300);
});

test('shows Native capability reasons in Classic, Enhanced Tools and rhythm controls', async ({ page }) => {
  await page.goto('/?audio=native&ui=tech');

  await expect.poll(async () => (await engineState(page)).modeSummary).toBe(
    'NATIVE: 1 LOOP TRACK; INPUT A–D UNAVAILABLE; TRACK A–D UNAVAILABLE',
  );
  const inputPanel = await fxPanel(page, 'input');
  await expect(inputPanel.locator('.detail-note').first())
    .toContainText('Native catalog FX is unavailable');
  await page.getByTestId('enhanced-tools').getByRole('button', { name: 'CLOSE', exact: true }).click();
  await closeDeviceDrawer(page);
  await mountControl(page, 'RhythmControls');
  await expect(page.getByTestId('rhythm-status'))
    .toContainText('Native rhythm is unavailable in the current bridge status.');

  const secondTrack = page.locator('[data-panel="track-bay"] .track-strip[data-track-id="2"]');
  await expect(secondTrack.locator('.track-note').first())
    .toHaveText('TRACK 2 IS NOT EXPOSED BY THE NATIVE HOST');
  await expect(secondTrack.getByRole('slider', { name: /Track 2 level unavailable:/ }))
    .toBeDisabled();
});

test('edits and restores all six PREAMP controls from the live Browser FX panel', async ({ page }) => {
  await page.goto('/?audio=browser');
  await startBrowserAudio(page);

  const panel = await fxPanel(page, 'input');
  await panel.locator('select.fx-select').first().selectOption('PREAMP');
  const editor = panel.locator('[data-preamp-editor]');
  await expect(editor).toBeVisible();

  await editor.getByLabel('Preamp model').selectOption('3');
  const setRange = async (label: string, value: string) => {
    await editor.getByLabel(label).evaluate((element, nextValue) => {
      const input = element as HTMLInputElement;
      input.value = String(nextValue);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
  };
  await setRange('Preamp gain percent', '72');
  await setRange('Preamp bass in decibels', '4.5');
  await setRange('Preamp middle in decibels', '-2');
  await setRange('Preamp treble in decibels', '6');
  await setRange('Preamp level in decibels', '-3');

  await expect(editor.getByLabel('Preamp model')).toHaveValue('3');
  await expect(editor.getByLabel('Preamp gain percent')).toHaveValue('72');
  await expect(editor.getByLabel('Preamp bass in decibels')).toHaveValue('4.5');
  await expect(editor.getByLabel('Preamp middle in decibels')).toHaveValue('-2');
  await expect(editor.getByLabel('Preamp treble in decibels')).toHaveValue('6');
  await expect(editor.getByLabel('Preamp level in decibels')).toHaveValue('-3');
  // Trace the actual application route: the six Vue controls call
  // AudioEngine.setPreampParameters, which maps them to BrowserWorkletFX and
  // post configure updates to the slot's AudioWorklet port.
  await page.waitForFunction(() => {
    const records = (window as unknown as {
      __rc505AudioWorkletMessages?: Array<{
        algorithm?: string;
        message?: { type?: string; parameters?: Record<string, number> };
      }>;
    }).__rc505AudioWorkletMessages ?? [];
    const delivered = records
      .filter(({ algorithm, message }) => algorithm === 'preamp' && message?.type === 'configure')
      .reduce<Record<string, number>>((parameters, { message }) => Object.assign(parameters, message?.parameters), {});
    return delivered.preampModel === 3
      && delivered.preampGainPercent === 72
      && delivered.preampBassDb === 4.5
      && delivered.preampMiddleDb === -2
      && delivered.preampTrebleDb === 6
      && delivered.preampLevelDb === -3;
  });
  const deliveredPreampParameters = await page.evaluate(() => {
    const records = (window as unknown as {
      __rc505AudioWorkletMessages?: Array<{
        algorithm?: string;
        message?: { type?: string; parameters?: Record<string, number> };
      }>;
    }).__rc505AudioWorkletMessages ?? [];
    return records
      .filter(({ algorithm, message }) => algorithm === 'preamp' && message?.type === 'configure')
      .reduce<Record<string, number>>((parameters, { message }) => Object.assign(parameters, message?.parameters), {});
  });
  expect(deliveredPreampParameters).toMatchObject({
    preampModel: 3,
    preampGainPercent: 72,
    preampBassDb: 4.5,
    preampMiddleDb: -2,
    preampTrebleDb: 6,
    preampLevelDb: -3,
  });

  await setInputMacro(panel, 81);
  await expect(editor.getByLabel('Preamp gain percent')).toHaveValue('81');
  await setRange('Preamp gain percent', '72');

  await page.reload();
  await startBrowserAudio(page);
  const restored = (await fxPanel(page, 'input')).locator('[data-preamp-editor]');
  await expect(restored).toBeVisible();
  await expect(restored.getByLabel('Preamp model')).toHaveValue('3');
  await expect(restored.getByLabel('Preamp gain percent')).toHaveValue('72');
  await expect(restored.getByLabel('Preamp bass in decibels')).toHaveValue('4.5');
  await expect(restored.getByLabel('Preamp middle in decibels')).toHaveValue('-2');
  await expect(restored.getByLabel('Preamp treble in decibels')).toHaveValue('6');
  await expect(restored.getByLabel('Preamp level in decibels')).toHaveValue('-3');
});

test('sends all six PREAMP controls from the Browser Track A editor to its FX worklet', async ({ page }) => {
  await page.goto('/?audio=browser');
  await startBrowserAudio(page);

  const panel = await fxPanel(page, 'track');
  await panel.locator('select.fx-select').first().selectOption('PREAMP');
  const editor = panel.locator('[data-preamp-editor]');
  await expect(editor).toBeVisible();
  await editor.getByLabel('Preamp model').selectOption('2');
  const setRange = async (label: string, value: string) => {
    await editor.getByLabel(label).evaluate((element, nextValue) => {
      const input = element as HTMLInputElement;
      input.value = String(nextValue);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
  };
  await setRange('Preamp gain percent', '61');
  await setRange('Preamp bass in decibels', '-4');
  await setRange('Preamp middle in decibels', '2.5');
  await setRange('Preamp treble in decibels', '3.5');
  await setRange('Preamp level in decibels', '1');

  await page.waitForFunction(() => {
    const records = (window as unknown as {
      __rc505AudioWorkletMessages?: Array<{
        algorithm?: string;
        message?: { type?: string; parameters?: Record<string, number> };
      }>;
    }).__rc505AudioWorkletMessages ?? [];
    const delivered = records
      .filter(({ algorithm, message }) => algorithm === 'preamp' && message?.type === 'configure')
      .reduce<Record<string, number>>((parameters, { message }) => Object.assign(parameters, message?.parameters), {});
    return delivered.preampModel === 2
      && delivered.preampGainPercent === 61
      && delivered.preampBassDb === -4
      && delivered.preampMiddleDb === 2.5
      && delivered.preampTrebleDb === 3.5
      && delivered.preampLevelDb === 1;
  });

  await page.reload();
  await startBrowserAudio(page);
  const restored = (await fxPanel(page, 'track')).locator('[data-preamp-editor]');
  await expect(restored).toBeVisible();
  await expect(restored.getByLabel('Preamp model')).toHaveValue('2');
  await expect(restored.getByLabel('Preamp gain percent')).toHaveValue('61');
  await expect(restored.getByLabel('Preamp bass in decibels')).toHaveValue('-4');
  await expect(restored.getByLabel('Preamp middle in decibels')).toHaveValue('2.5');
  await expect(restored.getByLabel('Preamp treble in decibels')).toHaveValue('3.5');
  await expect(restored.getByLabel('Preamp level in decibels')).toHaveValue('1');
});

test('edits, routes and restores the Browser ROLL controls through the live FX worklet', async ({ page }) => {
  await page.goto('/?audio=browser');
  await startBrowserAudio(page);

  const panel = await fxPanel(page, 'input');
  await panel.locator('select.fx-select').first().selectOption('ROLL');
  const editor = panel.locator('[data-roll-editor]');
  await expect(editor).toBeVisible();
  await expect(editor.getByLabel('ROLL slice length in beats')).toHaveValue('0.5');
  await expect(editor.getByLabel('ROLL decay percent')).toHaveValue('20');
  await expect(editor.getByLabel('ROLL pitch semitones')).toHaveValue('0');
  await expect(editor.getByLabel('ROLL playback direction')).toHaveValue('0');

  await editor.getByLabel('ROLL slice length in beats').selectOption('1');
  const setRange = async (label: string, value: string) => {
    await editor.getByLabel(label).evaluate((element, nextValue) => {
      const input = element as HTMLInputElement;
      input.value = String(nextValue);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
  };
  await setRange('ROLL decay percent', '35');
  await setRange('ROLL pitch semitones', '-12');
  await editor.getByLabel('ROLL playback direction').selectOption('2');
  await panel.getByRole('button', { name: 'Toggle input FX slot A', exact: true }).click();

  await page.waitForFunction(() => {
    const records = (window as unknown as {
      __rc505AudioWorkletMessages?: Array<{
        algorithm?: string;
        message?: { type?: string; parameters?: Record<string, number>; bypassed?: boolean };
      }>;
    }).__rc505AudioWorkletMessages ?? [];
    const configured = records
      .filter(({ algorithm, message }) => algorithm === 'roll' && message?.type === 'configure')
      .reduce<Record<string, number>>((parameters, { message }) => Object.assign(parameters, message?.parameters), {});
    return configured.rollSliceBeats === 1
      && configured.rollDecayPercent === 35
      && configured.rollPitchSemitones === -12
      && configured.rollDirection === 2;
  });

  await expect(editor.getByLabel('ROLL slice length in beats')).toHaveValue('1');
  await expect(editor.getByLabel('ROLL decay percent')).toHaveValue('35');
  await expect(editor.getByLabel('ROLL pitch semitones')).toHaveValue('-12');
  await expect(editor.getByLabel('ROLL playback direction')).toHaveValue('2');

  await setInputMacro(panel, 65);
  await page.waitForFunction(() => {
    const records = (window as unknown as {
      __rc505AudioWorkletMessages?: Array<{
        algorithm?: string;
        message?: { type?: string; parameters?: Record<string, number> };
      }>;
    }).__rc505AudioWorkletMessages ?? [];
    return records.some(({ algorithm, message }) => algorithm === 'roll'
      && message?.type === 'configure'
      && typeof message.parameters?.mix === 'number'
      && message.parameters.mix === 0.65);
  });

  await page.reload();
  await startBrowserAudio(page);
  const restored = (await fxPanel(page, 'input')).locator('[data-roll-editor]');
  await expect(restored).toBeVisible();
  await expect(restored.getByLabel('ROLL slice length in beats')).toHaveValue('1');
  await expect(restored.getByLabel('ROLL decay percent')).toHaveValue('35');
  await expect(restored.getByLabel('ROLL pitch semitones')).toHaveValue('-12');
  await expect(restored.getByLabel('ROLL playback direction')).toHaveValue('2');
});

test('routes and restores the Browser FREEZE micro-loop controls through the FX worklet', async ({ page }) => {
  await page.goto('/?audio=browser');
  await startBrowserAudio(page);

  const panel = await fxPanel(page, 'input');
  await panel.locator('select.fx-select').first().selectOption('FREEZE');
  const editor = panel.locator('[data-freeze-editor]');
  await expect(editor).toBeVisible();
  await expect(editor.getByLabel('FREEZE capture length milliseconds')).toHaveValue('250');
  await expect(editor.getByLabel('FREEZE pitch semitones')).toHaveValue('0');

  const setRange = async (label: string, value: string) => {
    await editor.getByLabel(label).evaluate((element, nextValue) => {
      const input = element as HTMLInputElement;
      input.value = String(nextValue);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
  };
  await setRange('FREEZE capture length milliseconds', '420');
  await setRange('FREEZE pitch semitones', '-9');
  await editor.getByLabel('Capture or release FREEZE loop').click();
  await panel.getByRole('button', { name: 'Toggle input FX slot A', exact: true }).click();

  await page.waitForFunction(() => {
    const records = (window as unknown as {
      __rc505AudioWorkletMessages?: Array<{
        algorithm?: string;
        message?: { type?: string; parameters?: Record<string, number> };
      }>;
    }).__rc505AudioWorkletMessages ?? [];
    const configured = records
      .filter(({ algorithm, message }) => algorithm === 'freeze' && message?.type === 'configure')
      .reduce<Record<string, number>>((parameters, { message }) => Object.assign(parameters, message?.parameters), {});
    return configured.freezeCaptureLengthMs === 420
      && configured.freezePitchSemitones === -9
      && configured.freezeEnabled === 1;
  });

  await page.reload();
  await startBrowserAudio(page);
  const restored = (await fxPanel(page, 'input')).locator('[data-freeze-editor]');
  await expect(restored).toBeVisible();
  await expect(restored.getByLabel('FREEZE capture length milliseconds')).toHaveValue('420');
  await expect(restored.getByLabel('FREEZE pitch semitones')).toHaveValue('-9');
  await expect(restored.getByLabel('Capture or release FREEZE loop')).toHaveAttribute('aria-pressed', 'false');
});

test('sends and restores Browser SYNTH controls on Input and Track A worklet routes', async ({ page }) => {
  await page.goto('/?audio=browser');
  await startBrowserAudio(page);

  const setRange = async (editor: ReturnType<typeof page.locator>, label: string, value: string) => {
    await editor.getByLabel(label).evaluate((element, nextValue) => {
      const input = element as HTMLInputElement;
      input.value = String(nextValue);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
  };
  const expectDelivered = async (expected: Record<string, number>) => {
    await page.waitForFunction((target) => {
      const records = (window as unknown as {
        __rc505AudioWorkletMessages?: Array<{
          algorithm?: string;
          message?: { type?: string; parameters?: Record<string, number> };
        }>;
      }).__rc505AudioWorkletMessages ?? [];
      const delivered = records
        .filter(({ algorithm, message }) => algorithm === 'synth' && message?.type === 'configure')
        .reduce<Record<string, number>>((parameters, { message }) => Object.assign(parameters, message?.parameters), {});
      return Object.entries(target).every(([key, value]) => delivered[key] === value);
    }, expected);
  };

  const inputPanel = await fxPanel(page, 'input');
  await inputPanel.locator('select.fx-select').first().selectOption('SYNTH');
  const inputEditor = inputPanel.locator('[data-synth-editor]');
  await expect(inputEditor).toBeVisible();
  await setRange(inputEditor, 'Synth tracking sensitivity', '73');
  await inputEditor.getByLabel('Synth oscillator waveform').selectOption('2');
  await setRange(inputEditor, 'Synth oscillator octave', '-12');
  await setRange(inputEditor, 'Synth tone cutoff hertz', '6400');
  await setRange(inputEditor, 'Synth effect mix percent', '44');
  const inputParameters = {
    synthSensitivity: 73,
    synthWaveform: 2,
    synthOctave: -12,
    synthToneHz: 6400,
    synthMixPercent: 44,
  };
  await expectDelivered(inputParameters);

  await setInputMacro(inputPanel, 67);
  await expect(inputEditor.getByLabel('Synth effect mix percent')).toHaveValue('67');

  const trackPanel = await fxPanel(page, 'track');
  await trackPanel.locator('select.fx-select').first().selectOption('SYNTH');
  const trackEditor = trackPanel.locator('[data-synth-editor]');
  await expect(trackEditor).toBeVisible();
  await setRange(trackEditor, 'Synth tracking sensitivity', '31');
  await trackEditor.getByLabel('Synth oscillator waveform').selectOption('1');
  await setRange(trackEditor, 'Synth oscillator octave', '7');
  await setRange(trackEditor, 'Synth tone cutoff hertz', '900');
  await setRange(trackEditor, 'Synth effect mix percent', '22');
  const trackParameters = {
    synthSensitivity: 31,
    synthWaveform: 1,
    synthOctave: 7,
    synthToneHz: 900,
    synthMixPercent: 22,
  };
  await expectDelivered(trackParameters);

  await page.reload();
  await startBrowserAudio(page);
  const restoredInput = (await fxPanel(page, 'input')).locator('[data-synth-editor]');
  await expect(restoredInput).toBeVisible();
  await expect(restoredInput.getByLabel('Synth tracking sensitivity')).toHaveValue('73');
  await expect(restoredInput.getByLabel('Synth oscillator waveform')).toHaveValue('2');
  await expect(restoredInput.getByLabel('Synth oscillator octave')).toHaveValue('-12');
  await expect(restoredInput.getByLabel('Synth tone cutoff hertz')).toHaveValue('6400');
  await expect(restoredInput.getByLabel('Synth effect mix percent')).toHaveValue('67');
  const restoredTrack = (await fxPanel(page, 'track')).locator('[data-synth-editor]');
  await expect(restoredTrack).toBeVisible();
  await expect(restoredTrack.getByLabel('Synth tracking sensitivity')).toHaveValue('31');
  await expect(restoredTrack.getByLabel('Synth oscillator waveform')).toHaveValue('1');
  await expect(restoredTrack.getByLabel('Synth oscillator octave')).toHaveValue('7');
  await expect(restoredTrack.getByLabel('Synth tone cutoff hertz')).toHaveValue('900');
  await expect(restoredTrack.getByLabel('Synth effect mix percent')).toHaveValue('22');

  await expect(page.locator('#app > [data-ui-style="classic"]')).toBeVisible();
  const tools = await openEnhancedTools(page, 'INPUT FX');
  await expect(tools.locator('[data-panel="input-fx"] [data-synth-editor]')).toBeVisible();
  await tools.getByRole('button', { name: 'PRIVATE / SHARED FX', exact: true }).click();
  await expect(tools.locator('[data-panel="track-fx"] [data-synth-editor]')).toBeVisible();
});

test('sends and restores Browser G2B tracking, octave blend, and body controls on Input and Track A', async ({ page }) => {
  await page.goto('/?audio=browser');
  await startBrowserAudio(page);
  const setRange = async (editor: ReturnType<typeof page.locator>, label: string, value: string) => {
    await editor.getByLabel(label).evaluate((element, nextValue) => {
      const input = element as HTMLInputElement;
      input.value = String(nextValue);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
  };
  const expectDelivered = async (expected: Record<string, number>) => {
    await page.waitForFunction((target) => {
      const records = (window as unknown as {
        __rc505AudioWorkletMessages?: Array<{
          algorithm?: string;
          message?: { type?: string; parameters?: Record<string, number> };
        }>;
      }).__rc505AudioWorkletMessages ?? [];
      const delivered = records
        .filter(({ algorithm, message }) => algorithm === 'g2b' && message?.type === 'configure')
        .reduce<Record<string, number>>((parameters, { message }) => Object.assign(parameters, message?.parameters), {});
      return Object.entries(target).every(([key, value]) => delivered[key] === value);
    }, expected);
  };

  const inputPanel = await fxPanel(page, 'input');
  await inputPanel.locator('select.fx-select').first().selectOption('G2B');
  const inputEditor = inputPanel.locator('[data-g2b-editor]');
  await expect(inputEditor).toBeVisible();
  await setRange(inputEditor, 'G2B tracking sensitivity', '77');
  await setRange(inputEditor, 'G2B sub octave blend', '46');
  await setRange(inputEditor, 'G2B body cutoff hertz', '65');
  await expectDelivered({ g2bTrackingPercent: 77, g2bBlendPercent: 46, g2bBodyHz: 60 * (20 ** 0.65) });

  await setInputMacro(inputPanel, 68);
  await expect(inputEditor.getByLabel('G2B sub octave blend')).toHaveValue('68');

  const trackPanel = await fxPanel(page, 'track');
  await trackPanel.locator('select.fx-select').first().selectOption('G2B');
  const trackEditor = trackPanel.locator('[data-g2b-editor]');
  await expect(trackEditor).toBeVisible();
  await setRange(trackEditor, 'G2B tracking sensitivity', '33');
  await setRange(trackEditor, 'G2B sub octave blend', '81');
  await setRange(trackEditor, 'G2B body cutoff hertz', '79');
  await expectDelivered({ g2bTrackingPercent: 33, g2bBlendPercent: 81, g2bBodyHz: 60 * (20 ** 0.79) });

  await page.reload();
  await startBrowserAudio(page);
  const restoredInput = (await fxPanel(page, 'input')).locator('[data-g2b-editor]');
  await expect(restoredInput).toBeVisible();
  await expect(restoredInput.getByLabel('G2B tracking sensitivity')).toHaveValue('77');
  await expect(restoredInput.getByLabel('G2B sub octave blend')).toHaveValue('68');
  await expect(restoredInput.getByLabel('G2B body cutoff hertz')).toHaveValue('65');
  const restoredTrack = (await fxPanel(page, 'track')).locator('[data-g2b-editor]');
  await expect(restoredTrack).toBeVisible();
  await expect(restoredTrack.getByLabel('G2B tracking sensitivity')).toHaveValue('33');
  await expect(restoredTrack.getByLabel('G2B sub octave blend')).toHaveValue('81');
  await expect(restoredTrack.getByLabel('G2B body cutoff hertz')).toHaveValue('79');

  await expect(page.locator('#app > [data-ui-style="classic"]')).toBeVisible();
  const tools = await openEnhancedTools(page, 'INPUT FX');
  await expect(tools.locator('[data-panel="input-fx"] [data-g2b-editor]')).toBeVisible();
  await tools.getByRole('button', { name: 'PRIVATE / SHARED FX', exact: true }).click();
  await expect(tools.locator('[data-panel="track-fx"] [data-g2b-editor]')).toBeVisible();
});

test('exposes the full clean-room rhythm catalog and shared kit, variation, section, and timing controls', async ({ page }) => {
  await page.goto('/?audio=browser');
  await startBrowserAudio(page);

  const controls = await mountControl(page, 'RhythmControls');
  const topPattern = page.getByTestId('rhythm-pattern-select');
  await expect(topPattern.locator('option')).toHaveCount(240);
  await expect(topPattern).toHaveValue('106');
  await topPattern.selectOption('240');

  await page.locator('summary[aria-label="More rhythm settings"]').click();
  const kit = page.getByTestId('rhythm-kit-select');
  const variation = page.getByTestId('rhythm-variation-select');
  const section = page.getByTestId('rhythm-section-select');
  const quantize = page.getByTestId('rhythm-quantize-select');
  await expect(kit.locator('option')).toHaveCount(16);
  await expect(variation.locator('option')).toHaveCount(4);
  await expect(section.locator('option')).toHaveCount(4);
  await kit.selectOption('16');
  await variation.selectOption('D');
  await section.selectOption('fill');
  await quantize.selectOption('1/8');
  await page.getByTestId('rhythm-swing').evaluate((element) => {
    const input = element as HTMLInputElement;
    input.value = '67';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(kit).toHaveValue('16');
  await expect(variation).toHaveValue('D');
  await expect(section).toHaveValue('fill');
  await expect(quantize).toHaveValue('1/8');
  await expect(page.getByTestId('rhythm-swing')).toHaveValue('67');
  await expect(page.getByTestId('rhythm-provenance')).toContainText('not factory MIDI or samples');

  await expect(page.locator('#app > [data-ui-style="classic"]')).toBeVisible();
  await controls.dispatchEvent('remove-control');
  const lcd = await openLcdPage(page, 'rhythm-edit-button');
  await expect(lcd).toContainText(/RHYTHM/i);
  await expect(lcdField(page, 'pattern')).toHaveAttribute('aria-valuetext', /^240 ·/);
  await expect(lcdField(page, 'kit')).toHaveAttribute('aria-valuetext', '16 · 808+909');
  await findLcdField(page, 'variation');
  await expect(lcdField(page, 'variation')).toHaveAttribute('aria-valuetext', 'D');
  // Classic displays genre/pattern/variation/kit. Verify the software-only
  // section, grid and swing at the playback engine after closing the editor.
  expect((await engineState(page)).rhythm).toMatchObject({
    patternIndex: 240, kitIndex: 16, variation: 'D', section: 'fill', quantizeGrid: '1/8', swingPercent: 67,
  });
  await expect(page.locator('.device-drawer-layer[data-open="true"]')).toHaveCount(0);
});
