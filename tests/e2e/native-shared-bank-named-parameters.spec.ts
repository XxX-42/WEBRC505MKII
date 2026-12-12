import { spawn, type ChildProcess } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { expectPhaserApplied, holdPhaserWrite, slotStatus } from './nativeFxHelpers';
import { findLcdField, openClassicFxEditor, selectLcdEnum, setLcdRange } from './uiHelpers';

const simulationHost = process.env.NATIVE_BRIDGE_SIMULATION_EXECUTABLE;
test.skip(!simulationHost, 'Set NATIVE_BRIDGE_SIMULATION_EXECUTABLE to the explicit no-audio Native simulation host.');

test('Native Input and shared Track banks expose schema-backed controls and persist only after host ACK', async ({ page }) => {
  if (!simulationHost) return;
  let host: ChildProcess | undefined;
  let hostStartError: Error | undefined;
  const hostStderr: string[] = [];
  const browserErrors: string[] = [];
  try {
    host = spawn(simulationHost, [], { env: { ...process.env, WEBRC_NATIVE_BRIDGE_PORT: '18755' }, stdio: ['ignore', 'ignore', 'pipe'] });
    host.stderr?.on('data', (chunk: Buffer) => hostStderr.push(chunk.toString()));
    host.once('error', (error) => { hostStartError = error; });
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (hostStartError) throw hostStartError;
      if (host.exitCode !== null) throw new Error(`Native simulation host exited early with code ${host.exitCode}`);
      try {
        const response = await fetch('http://127.0.0.1:18755/health');
        ready = response.ok && (await response.json()).ok === true;
        if (ready) break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    expect(ready, 'Native simulation host did not start on 127.0.0.1:18755').toBe(true);
    page.on('pageerror', (error) => browserErrors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') browserErrors.push(`console: ${message.text()}`); });
    await page.goto('/?audio=native&ui=classic');
    await expect(page.locator('.top-status-strip')).toContainText('NATIVE AUDIO READY', { timeout: 20_000 });
    const stored = (path: 'input' | 'track') => page.evaluate(target => {
      const state = JSON.parse(localStorage.getItem('webrc505_native_fx_catalog') ?? '{}');
      return state[target + 'Slots']?.[0]?.namedParametersByType?.PHASER ?? null;
    }, path);

    for (const [path, rate] of [['input', 2.5], ['track', 3]] as const) {
      await openClassicFxEditor(page, path);
      await selectLcdEnum(page, 'type', 'PHASER');
      await expectPhaserApplied(page, path);
      const key = `native-${path}-0-rate_hz`;
      const editor = await findLcdField(page, key);
      await expect(editor).toBeVisible();
      expect(await stored(path)).toBeNull();

      // Classic submits each dial edit immediately. Hold the first one across
      // live status polls to prove it stays pending without entering storage.
      const first = path === 'input' ? 1.75 : rate;
      const pending = await holdPhaserWrite(page, path);
      try {
        await setLcdRange(page, key, first);
        expect((await pending.request).postDataJSON()).toMatchObject({ parameters: { rate_hz: first } });
        for (let i = 0; i < 2; i++) await page.waitForResponse('**/v1/status');
        await expect.poll(() => slotStatus(page, path)).toMatchObject({
          editInFlight: true, acknowledged: false, requestedParameters: { rate_hz: first },
        });
        expect(await stored(path)).toBeNull();
      } finally {
        pending.release();
      }
      await expect.poll(() => stored(path), { timeout: 10_000 }).toEqual({ rate_hz: first });
      if (rate !== first) await setLcdRange(page, key, rate);
      await expect.poll(() => slotStatus(page, path), { timeout: 10_000 }).toMatchObject({
        acknowledged: true, acknowledgedEffectId: 'phaser', error: '', pendingApply: false,
        requestedParameters: { rate_hz: rate }, acknowledgedParameters: { rate_hz: rate },
      });
      await expect.poll(() => stored(path), { timeout: 10_000 }).toEqual({ rate_hz: rate });
      await expect(page.locator('.panel-feedback')).toContainText('ACKNOWLEDGED');
      await expect(page.locator('.panel-feedback')).not.toContainText('FX BANK ERROR');
      await page.locator('[data-panel-control="exit"]').click();
    }
    expect((await fetch('http://127.0.0.1:18755/health')).ok).toBe(true);
    const persistedBanks = await page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem('webrc505_native_fx_catalog') ?? '{}');
      return {
        input: saved.inputSlots?.[0]?.namedParametersByType?.PHASER,
        track: saved.trackSlots?.[0]?.namedParametersByType?.PHASER,
      };
    });
    expect(persistedBanks).toEqual({ input: { rate_hz: 2.5 }, track: { rate_hz: 3 } });
    expect(browserErrors).toEqual([]);
    expect(host.exitCode).toBeNull();
  } catch (error) {
    await test.info().attach('native-shared-schema-controls-diagnostics.json', {
      body: JSON.stringify({ hostStartError: hostStartError?.message, hostExitCode: host?.exitCode, hostStderr, browserErrors }, null, 2),
      contentType: 'application/json',
    });
    throw error;
  } finally {
    if (host && host.exitCode === null) host.kill();
  }
});
