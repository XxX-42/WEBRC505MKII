// node bench/native-fx-knob-drag.mjs <built UI directory> <simulation executable>
// Only the local build is served. Every Native request is routed to a fresh
// simulation host, even when the bundle embeds a real performance port.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import { preview } from 'vite';

const dist = process.argv[2] ?? 'dist';
const host = process.argv[3] ?? process.env.NATIVE_BRIDGE_SIMULATION_EXECUTABLE ??
  '.tools/native-http-simulation-build/native_bridge_host_simulation.exe';
const port = 19593;
const deployed = process.argv[2] === '--5192';
const origin = deployed ? 'http://127.0.0.1:5192' : 'http://127.0.0.1:19592';
const sim = 'http://127.0.0.1:' + port;
// The simulator validates this header. No HTTP requests go to this origin.
const simulatedOrigin = 'http://127.0.0.1:4174';
assert.equal(await fetch(sim + '/health').then(() => true, () => false), false, 'Simulation port already in use');
const runner = spawn(host, [], {
  env: { ...process.env, WEBRC_NATIVE_BRIDGE_PORT: String(port) },
  windowsHide: true, stdio: 'ignore',
});
let server, browser, page, release;
async function api(path, data) {
  const response = await fetch(sim + path, data ? {
    method: 'POST', headers: { origin: simulatedOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  } : {});
  const status = await response.json();
  assert.ok(response.ok && status.ok !== false, path + ': ' + status.error);
  return status;
}
const scenarios = [
  ['PITCH BEND', 'pitch_bend', [
    [3, 'BEND', 'official_bend', 12, 50, 62],
  ]],
  ['REVERSE REVERB', 'reverse_reverb', [
    [2, 'TIME', 'official_time', 6, 3, 3.6],
    [3, 'PRE DELAY', 'official_pre_delay', -6, 500, 494],
    [4, 'GATE TIME', 'official_gate_time', 3, 0.5, 0.8],
  ]],
];
try {
  await expect.poll(async () => {
    if (runner.exitCode != null) throw Error('Simulation failed');
    return api('/health').then(() => true, () => false);
  }).toBe(true);
  const devices = await api('/v1/devices');
  const input = devices.inputsByBackend.WASAPI[0], output = devices.outputsByBackend.WASAPI[0];
  for (const device of [input, output]) assert.match(device.name, /SIMULATION ONLY/);
  await api('/v1/config/apply', { backend: 'WASAPI', inputDeviceId: input.id, outputDeviceId: output.id,
    sampleRate: 48000, bufferFrames: 64, monitoringEnabled: false });
  await api('/v1/engine/start', {});
  if (!deployed) server = await preview({ build: { outDir: dist }, preview: { host: '127.0.0.1', port: 19592, strictPort: true } });
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : { channel: 'chrome' }) });
  page = await browser.newPage({ viewport: { width: 1600, height: 1040 }, serviceWorkers: 'block' });
  const writes = [], errors = [];
  let blockFirst;
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === origin) return route.continue();
    if (url.hostname !== '127.0.0.1' || !/^\/(health|v1\/)/.test(url.pathname)) return route.abort();
    if (url.pathname.endsWith('/catalog-slot') && req.method() === 'POST') {
      writes.push(req.postDataJSON());
      if (blockFirst && writes.length === 1) await blockFirst;
    }
    const reply = await route.fetch({ url: sim + url.pathname + url.search, headers: { ...req.headers(), origin: simulatedOrigin } });
    await route.fulfill({ response: reply, headers: { ...reply.headers(), 'access-control-allow-origin': origin } });
  });
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(origin + '/?audio=native&ui=classic');
  await expect(page.getByText(/本机音频已就绪|Native audio ready/i).first()).toBeVisible();
  for (const [path, key] of [['input', 'inputCatalogSlots'], ['track', 'catalogSlots']]) {
    const read = async () => (await api('/v1/status')).nativeFx[key][0];
    const btn = page.getByRole('button', { name: new RegExp('^' + path.toUpperCase() + ' FX FX A( active)?$') });
    // Exercise both a live and a bypassed slot, with the same encoder path.
    if (path === 'input') {
      await btn.click();
      await expect.poll(async () => (await read()).appliedBypassed).toBe(false);
    }
    await btn.click({ button: 'middle' });
    const type = page.getByRole('slider', { name: 'FX TYPE', exact: true });
    await expect(type).toBeAttached();
    const labels = JSON.parse(await type.getAttribute('data-option-labels'));
    for (const [effect, id, fields] of scenarios) {
      assert.ok(labels.includes(effect));
      await type.fill(String(labels.indexOf(effect)));
      await expect.poll(async () => (await read()).effectId).toBe(id);
      for (const [encoder, label, parameter, steps, start, target] of fields) {
        const knob = page.locator('[data-panel-control="screen-encoder-' + encoder + '"]');
        await expect(knob).toHaveAttribute('aria-label', label + ' screen control');
        await expect(knob).toHaveAttribute('aria-disabled', 'false');
        await expect(knob).toHaveAttribute('aria-valuenow', String(start));
        const before = await read();
        const lcd = page.locator('.lcd-pixel-canvas');
        const valuePixels = () => lcd.evaluate((canvas, column) => {
          const w = Math.floor(canvas.width / 4);
          const y = Math.floor(canvas.height * 0.15);
          return Array.from(canvas.getContext('2d').getImageData((column - 1) * w, y, w, y * 2).data)
            .reduce((hash, v) => Math.imul(hash ^ v, 16777619), 2166136261);
        }, encoder);
        const initialPixels = await valuePixels();
        const snapshot = () => lcd.evaluate(c => c.toDataURL());
        const firstImage = await snapshot();
        const step = (target - start) / steps;
        const displayed = async () => Number(await knob.getAttribute('aria-valuenow'));
        const applied = async () => {
          const slot = await read();
          return slot.requestedRevision === slot.appliedRevision && slot.parameters[parameter];
        };
        const box = await knob.boundingBox();
        const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2);
        await knob.evaluate(k => {
          k.dragValues = [];
          k.dragObserver = new MutationObserver(() => k.dragValues.push(Number(k.getAttribute('aria-valuenow'))));
          k.dragObserver.observe(k, { attributes: true, attributeFilter: ['aria-valuenow'] });
        });
        await page.mouse.move(x, y);
        await page.mouse.down();
        writes.length = 0;
        blockFirst = new Promise(resolve => { release = resolve; });
        // Leave the first command in flight until the pointer is released.
        // 4px of dead zone followed by one tick per 4px.
        for (let i = 1; i <= Math.abs(steps) + 1; i++) {
          await page.mouse.move(x, y - i * 4 * Math.sign(steps));
          if (i === 2) await expect.poll(() => writes.length).toBe(1);
        }
        const changes = await knob.evaluate(k => {
          k.dragObserver.disconnect();
          return k.dragValues;
        });
        const expectedChanges = Array.from({ length: Math.abs(steps) }, (_, i) =>
          Number((start + step * Math.sign(steps) * (i + 1)).toFixed(4)));
        assert.deepEqual(changes, expectedChanges, path + ' ' + label + ' should follow every pointer tick');
        const text = await page.locator('.lcd-dial-value').nth(encoder - 1).textContent();
        assert.equal(parseFloat(text), target, path + ' ' + label + ' LCD text must track the encoder');
        await lcd.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
        if (await valuePixels() === initialPixels) {
          const { writeFileSync } = await import('node:fs');
          for (const [name, url] of [['before', firstImage], ['during', await snapshot()]]) {
            writeFileSync('.tools/drag-lcd-' + name + '.png', Buffer.from(url.split(',')[1], 'base64'));
          }
          assert.fail(path + ' ' + label + ' LCD unchanged during drag: ' + await page.locator('.lcd-dial-value').allTextContents());
        }
        assert.equal(writes.length, 1);
        const blocked = await read();
        assert.equal(blocked.appliedRevision, before.appliedRevision);
        assert.equal(blocked.parameters[parameter], before.parameters[parameter]);
        const held = await knob.evaluate(k => ({ dragging: k.classList.contains('is-interacting'),
          disabled: k.getAttribute('aria-disabled'), reason: k.parentElement.title }));
        await page.mouse.up();
        release();
        blockFirst = null;
        assert.ok(held.dragging, path + ' ' + label + ' lost its drag while awaiting ACK: ' + JSON.stringify(held));
        await expect.poll(applied).toBeCloseTo(target, 4);
        await expect.poll(displayed).toBeCloseTo(target, 4);
        const after = await read();
        assert.equal(writes.length, 2, 'only first and latest values should be sent');
        assert.equal(after.appliedRevision, after.requestedRevision);
        assert.equal(after.processingFaulted, false);
        assert.equal(after.effectId, id);
        assert.equal(after.appliedBypassed, before.appliedBypassed);
        for (const [name, value] of Object.entries(before.parameters)) {
          if (name !== parameter) assert.equal(after.parameters[name], value, 'unrelated parameter ' + name);
        }
        console.log(path, label, start, '->', target, 'writes', writes.map(w => w.parameters[parameter]));
        // In the reverse direction, prove live host application before release.
        await page.mouse.move(x, y);
        await page.mouse.down();
        let revision = after.appliedRevision;
        for (const ticks of [1, 2, Math.abs(steps)]) {
          await page.mouse.move(x, y + (ticks + 1) * 4 * Math.sign(steps));
          const expected = target - ticks * step * Math.sign(steps);
          await expect.poll(displayed).toBeCloseTo(expected, 4);
          await expect.poll(applied).toBeCloseTo(expected, 4);
          const live = await read();
          assert.ok(live.appliedRevision > revision && !live.processingFaulted);
          assert.equal(live.appliedBypassed, before.appliedBypassed);
          assert.ok(await knob.evaluate(k => k.classList.contains('is-interacting')));
          revision = live.appliedRevision;
        }
        await page.mouse.up();
        await expect.poll(displayed).toBeCloseTo(start, 4);
        console.log(path, label, '3 live ACKs before release, revision', revision);
      }
    }
  }
  assert.deepEqual(errors, []);
} finally {
  release?.();
  await page?.goto('about:blank');
  await page?.unrouteAll({ behavior: 'wait' });
  await browser?.close();
  await server?.close();
  if (runner.exitCode === null) runner.kill();
}
