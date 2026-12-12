// Run against a production build, in an isolated origin. No user host or
// real input devices are used. Both paths use exactly the same mouse sequence.
import { chromium, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve, sep, extname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';

const host = process.env.NATIVE_BRIDGE_SIMULATION_EXECUTABLE;
if (!host || !/native_bridge_host_simulation(\.exe)?$/i.test(host)) throw Error('Simulation binary required.');
const port = 18819;
const base = 'http://127.0.0.1:4174';
const bridge = 'http://127.0.0.1:' + port;
const publicRoot = resolve('dist');
const alive = async () => {
  try { await fetch(bridge + '/health'); return true; } catch { return false; }
};
if (await alive()) throw Error('Simulation port busy.');
const child = spawn(host, [], { env: { ...process.env, WEBRC_NATIVE_BRIDGE_PORT: String(port) },
  windowsHide: true, stdio: 'ignore' });
let browser;
try {
  await expect.poll(alive).toBe(true);
  if (!child.pid || child.exitCode !== null) throw Error('Simulation did not start.');
  if (!(await fetch(bridge + '/v1/test/simulation/callback-gate')).ok) throw Error('Unexpected host type.');
  for (const [endpoint, body] of [
    ['config/apply', {backend:'WASAPI',inputDeviceId:'WASAPI:1',outputDeviceId:'WASAPI:1',
      sampleRate:48000,bufferFrames:64,monitoringEnabled:false}],
    ['engine/start', {}],
  ]) {
    const response = await fetch(bridge+'/v1/'+endpoint, {method:'POST',headers:{'Content-Type':'application/json',Origin:base},
      body:JSON.stringify(body)});
    const result = await response.json();
    if (!response.ok || !result.ok) throw Error('Simulation failed to ' + endpoint + ': ' + result.error);
  }
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    args: ['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--mute-audio'] });
  for (const backend of ['browser','native']) {
    const page = await browser.newPage({ permissions: ['microphone'], viewport: { width:1660,height:1000 } });
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.addInitScript(() => {
      localStorage.setItem('webrc505.ui-language.v1','en');
      window.nodes = [];
      window.AudioWorkletNode = class extends AudioWorkletNode {
        constructor(c,name,opts) { super(c,name,opts); window.nodes.push(name); }
      };
    });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== base) {
        if (backend !== 'native' || url.hostname !== '127.0.0.1' || !/^\/(v1\/|health)/.test(url.pathname))
          return route.abort();
        return route.fulfill({ response: await route.fetch({ url: bridge + url.pathname + url.search, maxRedirects: 0 }) });
      }
      const file = resolve(publicRoot, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
      if (!file.startsWith(publicRoot + sep)) return route.abort();
      const data = await readFile(file).catch(() => null);
      if (!data) return route.fulfill({status:404});
      const mime = {'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.html':'text/html','.wasm':'application/wasm'};
      return route.fulfill({body:data,contentType:mime[extname(file)],headers:{
        'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'}});
    });
    await page.goto(base + '/?audio=' + backend + '&ui=classic');
    const start = page.getByTestId('start-audio');
    try {
      if (backend === 'browser') {
        if ((await start.innerText()).trim() !== 'READY') await start.click();
        await expect(start).toHaveText('READY');
        expect(await page.evaluate(() => window.nodes)).toContain('rc505-cpp-wasm-rack');
      } else await expect(page.locator('.status-pill')).toContainText('NATIVE AUDIO READY');
      const key = name => page.locator('[data-panel-control="' + name + '"]');
      const trackFx = id => page.locator('[data-track-id="' + id + '"] [data-track-control="fx"]');
      await expect(trackFx(2)).toBeEnabled();
      await expect(trackFx(2)).toHaveAttribute('data-led-on','true');
      await trackFx(2).click();
      await expect(trackFx(2)).toHaveAttribute('data-led-on','false');
      await expect(trackFx(1)).toHaveAttribute('data-led-on','true');
      await trackFx(2).click();
      await expect(trackFx(2)).toHaveAttribute('data-led-on','true');
      await page.locator('[data-track-id="2"] [data-track-control="select"]').click();
      await key('page-next').click();
      const drag = async (i,delta,expected) => {
        const knob = key('screen-encoder-' + i);
        await expect(knob).toHaveAttribute('aria-disabled','false');
        const box = await knob.boundingBox();
        const x = box.x+box.width/2, y = box.y+box.height/2;
        await page.mouse.move(x,y);
        await page.mouse.down();
        await page.mouse.move(x,y-delta,{steps:14});
        await page.mouse.up();
        await expect(knob).toHaveAttribute('aria-valuenow',String(expected));
      };
      await drag(1,55,1);
      await drag(2,68,2);
      await delay(500);
      if (backend === 'native') {
        const {rc505Settings:s} = await (await fetch(bridge+'/v1/status')).json();
        expect(s.slice(10,12)).toEqual([1,2]);
        for (const i of [0,2,3,4]) expect(s.slice(i*10,i*10+2)).toEqual([0,0]);
      }
      await key('exit').click();
      await page.locator('[data-track-id="2"] [data-track-control="select"]').click();
      await key('page-next').click();
      await expect(key('screen-encoder-1')).toHaveAttribute('aria-valuenow','1');
      await expect(key('screen-encoder-2')).toHaveAttribute('aria-valuenow','2');
      await page.getByTestId('rc505-lcd-screen').screenshot({path:'.tools/track-'+backend+'.png'});
      await key('exit').click();
      const track = page.locator('[data-track-id="2"]');
      const rec = track.getByRole('button',{name:'Record or play track',exact:true});
      const select = track.locator('[data-track-control="select"]');
      const stop = track.locator('.stop-disc');
      await rec.click();
      await expect(rec).toHaveAttribute('data-led-color','red');
      await delay(600);
      await rec.click();
      await expect(rec).toHaveAttribute('data-led-color','green');
      await expect(select).toHaveAttribute('data-phrase-status','present');
      await stop.dblclick({delay:35});
      await expect(select).toHaveAttribute('data-phrase-status','empty');
      await rec.click();
      await expect(rec).toHaveAttribute('data-led-color','red');
      await delay(900);
      await expect(rec).toHaveAttribute('data-led-color','red');
      if (backend === 'native') {
        const status = await (await fetch(bridge+'/v1/status')).json();
        expect(status.nativeTracks.map(t => t.state)).toEqual(['Empty','Recording','Empty','Empty','Empty']);
      }
      await stop.click();
      await expect(select).toHaveAttribute('data-phrase-status','present');
      expect(errors).toEqual([]);
      console.log(backend,'TRACK 2 FX off/on, mouse drag FADE / LOOP, reopen, double STOP, rerecord passed');
    } catch (e) {
      console.error(backend, errors, await page.locator('.status-pill').allTextContents(),
        await page.locator('footer').allTextContents(), await page.evaluate(() => window.nodes));
      throw e;
    } finally {
      // Quiesce polling before the page disappears so in-flight status or
      // tempo acknowledgements can finish against the isolated simulator.
      await page.goto('about:blank');
      await page.unrouteAll({behavior:'wait'});
      await page.close();
    }
  }
} finally {
  await browser?.close();
  if (child.pid && child.exitCode === null) { const done = once(child,'exit'); child.kill(); await done; }
}
