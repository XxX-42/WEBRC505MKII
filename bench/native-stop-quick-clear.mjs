// Exercise the deployed UI against a disposable simulation. Block every
// cross-origin request except the bridge, which is fulfilled locally.
import { chromium, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { once } from 'node:events';
import assert from 'node:assert/strict';

// Run with a Native build served on 5192, pointing to port 18764.
// The browser context rewrites all Native traffic to this child only.
const ui = 'http://127.0.0.1:5192';
const sim = 'http://127.0.0.1:19584';
const exe = resolve('.tools/native-http-simulation-build/native_bridge_host_simulation.exe');
assert.equal(await fetch(sim+'/health').then(()=>true,()=>false), false, '19584 already in use');
const child = spawn(exe, [], { windowsHide: true, stdio: 'ignore', env: { ...process.env, WEBRC_NATIVE_BRIDGE_PORT: '19584' } });
let browser, page;
const call = async (path, data) => {
  assert.equal(child.exitCode, null);
  const result = await fetch(sim+path, data ? { method:'POST',headers:{'Content-Type':'application/json', origin:'http://127.0.0.1:4174'},body:JSON.stringify(data) } : {});
  assert(result.ok, path+' '+result.status);
  return result.json();
};
const status = () => call('/v1/status');
try {
  await expect.poll(() => fetch(sim+'/health').then(r=>r.ok,()=>false)).toBe(true);
  const devices = await call('/v1/devices');
  const input = devices.inputsByBackend.WASAPI[0], output = devices.outputsByBackend.WASAPI[0];
  for (const device of [input, output]) assert.match(device.name,/SIMULATION ONLY/);
  await call('/v1/config/apply',{backend:'WASAPI',inputDeviceId:input.id,outputDeviceId:output.id,sampleRate:48000,bufferFrames:128,monitoringEnabled:true});
  await call('/v1/engine/start',{});
  browser = await chromium.launch({channel:'chrome',headless:true});
  page = await browser.newPage({serviceWorkers:'block',viewport:{width:1660,height:1060}});
  const requests = [], failures = [], resets = [];
  let nav = 0, slow = false;
  page.on('framenavigated', frame=>{if(frame===page.mainFrame()) nav++;});
  page.on('pageerror', e=>failures.push(e.message));
  await page.route('**/*', async route=>{
    const req = route.request(), u = new URL(req.url());
    if (u.origin === ui) return route.continue();
    if (u.origin !== 'http://127.0.0.1:18764') return route.abort();
    const path = u.pathname+u.search;
    if (req.method()==='POST' && path.startsWith('/v1/transport/')) requests.push(path);
    const response = await route.fetch({ url:sim+path, headers:{...req.headers(),origin:'http://127.0.0.1:4174'},maxRedirects:0 });
    if (slow && path.startsWith('/v1/transport/stop')) await new Promise(done=>setTimeout(done,180));
    await route.fulfill({response,headers:{...response.headers(),'access-control-allow-origin':ui}});
  });
  await page.goto(ui+'/?audio=native&ui=classic');
  const strip = n=>page.locator('[data-track-id="'+n+'"]');
  const rec = n=>strip(n).locator('[data-panel-control="record-play"]');
  const stop = n=>strip(n).locator('.stop-disc');
  const track = async n=>(await status()).nativeTracks[n-1];
  const waitState = (n,state)=>expect.poll(async()=>(await track(n)).state).toBe(state);
  await expect(page.locator('.status-pill')).toContainText(/就绪|NATIVE AUDIO READY/i,{timeout:15000});
  for(const id of [1,2]) if ((await status()).nativeMemory.loopSync[id-1]) await call('/v1/record/loop-sync',{trackId:id,enabled:false});
  await expect.poll(async()=>(await status()).nativeMemory.loopSync.slice(0,2)).toEqual([false,false]);
  await page.exposeFunction('noteFailure', msg=>failures.push(msg));
  await page.exposeFunction('noteReset', msg=>resets.push(msg));
  await page.evaluate(()=>{
    new MutationObserver(()=>{
      const msg = document.body.innerText.match(/STOP FAILED|CLEAR FAILED|superseded|acknowledgement timed out|停止失败|清轨失败/i);
      if(msg) window.noteFailure(msg[0]);
    }).observe(document.body,{childList:true,characterData:true,subtree:true});
  });
  for(const n of [1,2]){
    await rec(n).click(); await waitState(n,'Recording');
    await expect(rec(n)).toHaveAttribute('data-led-color','red');
    await stop(n).click(); await waitState(n,'Stopped');
    await expect.poll(async()=>(await track(n)).loopLengthSamples).toBeGreaterThan(0);
    await expect(strip(n).locator('[data-track-control="select"]')).toHaveAttribute('data-led-on','true'); await expect(rec(n)).toBeEnabled();
    await rec(n).click(); await waitState(n,'Playing');
    await expect(rec(n)).toHaveAttribute('data-led-color','green');
  }
  const saved = await track(1);
  await rec(1).evaluate(el=>new MutationObserver(ms=>{
    for (const m of ms) if(m.oldValue!=='green'||el.getAttribute('data-led-color')!=='green') window.noteReset(m.oldValue);
  }).observe(el,{attributeFilter:['data-led-color'],attributeOldValue:true}));
  const verify = async()=>{
    const t=await track(1);
    assert.equal(t.state,'Playing');
    assert.equal(t.contentRevision,saved.contentRevision);
    assert.equal(t.loopLengthSamples,saved.loopLengthSamples);
    assert.deepEqual(failures,[]);assert.deepEqual(resets,[]);assert.equal(nav,1);
  };
  for (const delay of [false,true]){
    slow = delay;
    requests.length=0;
    await stop(2).dblclick();
    await waitState(2,'Empty');
    assert.equal((await track(2)).loopLengthSamples,0);
    console.log('double click',delay?'slow ACK':'normal ACK',requests);
    assert.deepEqual(requests,['/v1/transport/stop?trackId=2','/v1/transport/clear?trackId=2']);
    await verify();
    if(!delay){
      await expect(rec(2)).not.toHaveClass(/clear-flashing/);
      await rec(2).click(); await waitState(2,'Recording');
      await expect(rec(2)).toHaveAttribute('data-led-color','red');
      await stop(2).click(); await waitState(2,'Stopped');
      await expect(strip(2).locator('[data-track-control="select"]')).toHaveAttribute('data-led-on','true'); await expect(rec(2)).toBeEnabled();
      await rec(2).click();await waitState(2,'Playing');
      await expect(rec(2)).toHaveAttribute('data-led-color','green');
    }
  }
  await expect(rec(2)).not.toHaveClass(/clear-flashing/);
  await rec(2).click(); await waitState(2,'Recording');
  await expect(rec(2)).toHaveAttribute('data-led-color','red');
  requests.length=0;
  await stop(2).dblclick();
  await waitState(2,'Empty');
  console.log('double click while recording',requests);
  assert.equal(requests.length,4);
  assert(requests[0].startsWith('/v1/transport/stop?trackId=2'));
  assert.deepEqual(requests.slice(1),['/v1/transport/record-tempo/confirm','/v1/transport/record-tempo/release','/v1/transport/clear?trackId=2']);
  await verify();
  slow = false;
  await stop(2).click();
  // Observe beyond the old five-second false timeout.
  await new Promise(done=>setTimeout(done,5400));
  await verify();
  console.log('PASS: other track playing, original frames',saved.loopLengthSamples,'navigation',nav,'failures',failures,'resets',resets);
} finally {
  await page?.goto('about:blank');
  await page?.unrouteAll({ behavior: 'wait' });
  await browser?.close();
  if(child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}
}
