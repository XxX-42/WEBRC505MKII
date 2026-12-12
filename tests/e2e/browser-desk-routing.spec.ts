import { expect, test } from '@playwright/test';

// Real chromium graph with deterministic, in-process audio devices. No hardware is opened.
test('the wiring desk records its own sources per track and isolates missing cables', async ({ page }) => {
  await page.goto('/worklets/browser-input-capture.js?wiring=1');
  test.setTimeout(90000);
  await page.mouse.click(25, 25);
  const result = await page.evaluate(async () => {
    const path = '/src/audio/BrowserAudioEngine.ts';
    const { BrowserAudioEngine } = await import(path);
    const context = new AudioContext({ sampleRate:44100, sinkId:{ type:'none' } } as AudioContextOptions);
    const engine = new BrowserAudioEngine({ context, loadDevicePreferences: false });
    const calls: string[] = [];
    const streams = new Map<string, MediaStream>();
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async ({ audio }: any) => {
      const id = audio.deviceId.exact;
      calls.push(id);
      if (!['A', 'B'].includes(id)) throw Error('missing');
      const input = context.createMediaStreamDestination();
      const oscillator = context.createOscillator();
      oscillator.frequency.value = id === 'A' ? 375 : 937;
      const level = context.createGain();
      level.gain.value = id === 'A' ? .2 : .7;
      oscillator.connect(level).connect(input);
      oscillator.start();
      const track = input.stream.getAudioTracks()[0]!;
      Object.defineProperty(track, 'getSettings', {value: () => ({deviceId: id, channelCount: 2})});
      streams.set(id, input.stream);
      return input.stream;
    }});
    const input = (id: string, tracks: number[], side?: string) => ({
      deviceId: id, portId: id, direction: 'input', connected: true, tracks, side, channel: 1, channelCount: 2,
    });
    const routes = [input('A', [1], 'left'), input('B', [2], 'right'), input('X', [3])];
    await engine.applyRoutingGraph({ audioRoutes: routes });
    const beforeInit = calls.length;
    await engine.init();
    await engine.waitForInputCaptureReady();
    const ready = engine.getRoutingStatus();
    await engine.applyRoutingGraph({ audioRoutes: routes.slice(0, 2) });
    await engine.applyRoutingGraph({ audioRoutes: routes.slice(0, 2).map(r => ({...r, gain:.5})) });
    await new Promise(resolve => setTimeout(resolve, 250));
    const start = engine.getInputCaptureRequestFrame();
    const peaks = await Promise.all([0,1,2].map(i => new Promise<number[]>((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('missing recording for track ' + i)), 5000);
      const s = engine.beginInputCaptureSession(i, start, (msg: any) => {
        if (msg.type === 'CAPTURE_ERROR') reject(Error(JSON.stringify(msg)));
        if (msg.type === 'RECORD_CHUNK') {
          clearTimeout(timeout);
          resolve(msg.channels.map((c: Float32Array) => c.slice(0, msg.validFrames)
            .reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0)));
        }
      });
      if (!s || !engine.stopInputCaptureSession(s, start + 4096)) reject(Error('capture unavailable'));
    })));
    streams.get('A')!.getAudioTracks()[0]!.dispatchEvent(new Event('ended'));
    const remaining = engine.getRoutingStatus();
    await engine.applyRoutingGraph({ audioRoutes: [] });
    let disconnected = false;
    try { await engine.getInputStream(); } catch { disconnected = true; }
    await context.close();
    return { calls, beforeInit, peaks, ready, remaining, disconnected };
  });
  expect(result.beforeInit).toBe(0);
  expect(result.calls).toEqual(['A','B','X']);
  expect(result.ready.map((r: any) => r.online)).toEqual([true,true,false]);
  expect(result.peaks[0]![0]).toBeCloseTo(.1, 2);
  expect(result.peaks[0]![1]).toBe(0);
  expect(result.peaks[1]![0]).toBe(0);
  expect(result.peaks[1]![1]).toBeCloseTo(.35, 2);
  expect(result.peaks[2]).toEqual([0,0]);
  expect(result.remaining.map((r: any) => r.online)).toEqual([false,true]);
  expect(result.disconnected).toBe(true);
});

test('desk output sends only the selected track, rhythm and thru to each physical channel', async ({ page }) => {
  await page.goto('/worklets/browser-input-capture.js');
  const result = await page.evaluate(async () => {
    const path = '/src/audio/BrowserDeskRouter.ts';
    const { BrowserDeskRouter } = await import(path);
    const ctx = new OfflineAudioContext(6, 8192, 44100);
    const calls: string[] = [];
    Object.assign(ctx, {setSinkId: async (id: string) => { calls.push(id); }});
    const source = (value: number) => {
      const s = ctx.createConstantSource();
      s.offset.value = value;
      s.start();
      const pair = ctx.createChannelMerger(2);
      s.connect(pair, 0, 0); s.connect(pair, 0, 1);
      return pair;
    };
    const tracks = [.1,.2,.3,.4,.5].map(source);
    const mix = source(.9);
    const router = new BrowserDeskRouter(ctx, {
      tracks, mix, program: source(.6), rhythm: source(.04), monitor: source(.03),
      raw: ctx.createGain(), processed: ctx.createGain(),
      onChange: () => {}, gains: () => ({main:1, master:1, monitor:1}),
    }, new EventTarget());
    const output = (channel:number) => ({
      portId: String(channel), deviceId:'interface', direction:'output', connected:true, channel, channelCount:2,
    });
    // Start fully patched, then unplug R from the first pair and L from the
    // last pair. A leaked old edge would double the signal or bleed across sides.
    await router.apply([output(1), output(3), output(5)]);
    await router.apply([
      {...output(1), tracks:[1], rhythm:false, thru:false, side:'left'},
      {...output(3), tracks:[2], rhythm:true, thru:true, gain:.5},
      {...output(5), tracks:[], rhythm:false, thru:true, side:'right'},
      output(7),
    ]);
    const buffer = await ctx.startRendering();
    const samples = Array.from({length:6}, (_, i) => buffer.getChannelData(i)[8100]);
    const statuses = router.status();
    await router.dispose();
    return {calls,samples,statuses};
  });
  expect(result.calls).toEqual(['interface']);
  expect(result.statuses.map((s:any) => s.online)).toEqual([true,true,true,false]);
  expect(result.statuses[3].error).toBe('channel-unavailable');
  [.1,0,.135,.135,0,.03].forEach((sample, i) => expect(result.samples[i]).toBeCloseTo(sample, 4));
});


test('a second four-channel sink receives a separate pair without folding onto 1/2', async ({ page }) => {
  await page.goto('/worklets/browser-input-capture.js');
  await page.mouse.click(25,25);
  const result = await page.evaluate(async () => {
    const path = '/src/audio/BrowserDeskRouter.ts';
    const { BrowserDeskRouter } = await import(path);
    const probes: AnalyserNode[][] = [];
    const ids: string[] = [];
    // Replace only the physical destination. The two render clocks and the
    // MediaStream bridges between them are real Chromium audio graphs.
    class TestContext extends AudioContext {
      constructor() {
        super({ sampleRate:44100, sinkId:{ type:'none' } } as AudioContextOptions);
        const destination = this.createGain();
        destination.channelCountMode = 'explicit';
        destination.channelCount = 4;
        Object.defineProperty(destination, 'maxChannelCount', {value:4});
        const split = this.createChannelSplitter(4);
        destination.connect(split);
        const silent = this.createGain();
        silent.gain.value = 0;
        silent.connect(this.destination);
        probes.push([0,1,2,3].map(i => {
          const meter = this.createAnalyser();
          split.connect(meter, i, 0);
          meter.connect(silent);
          return meter;
        }));
        Object.defineProperty(this, 'destination', {value:destination});
        Object.defineProperty(this, 'setSinkId', {value:async (id:string) => {ids.push(id);}});
      }
    }
    Object.defineProperty(window,'AudioContext',{value:TestContext});
    const ctx = new TestContext();
    await ctx.resume();
    const mix = ctx.createGain();
    mix.channelCountMode = 'explicit';
    const input = ctx.createOscillator();
    input.connect(mix);
    input.start();
    const router = new BrowserDeskRouter(ctx, {
      tracks: [ctx.createGain()], mix, program:ctx.createGain(), rhythm:ctx.createGain(), monitor:ctx.createGain(),
      raw:ctx.createGain(), processed:ctx.createGain(), onChange:() => {},
      gains:() => ({main:1,master:1,monitor:1}),
    }, new EventTarget());
    await router.apply(['A','B'].map(id => ({
      portId:id,deviceId:id,direction:'output',connected:true,channel:3,channelCount:2,
      side:id === 'A' ? 'left':'right', gain:id === 'A' ? .2:.6,
    })));
    const read = () => probes.map(bank => bank.map(meter => {
      const samples = new Float32Array(2048);
      meter.getFloatTimeDomainData(samples);
      return Math.max(...samples);
    }));
    for (let n = 0; n < 30 && !(read()[1]?.[3]! > .5); n++)
      await new Promise(resolve => setTimeout(resolve,100));
    const peaks = read();
    const statuses = router.status();
    await router.dispose();
    await ctx.close();
    return {ids,peaks,statuses};
  });
  expect(result.statuses.map((s:any) => s.online)).toEqual([true,true]);
  expect(result.ids.sort()).toEqual(['A','B']);
  [0,0,.2,0].forEach((value,i) => expect(result.peaks[0]![i]).toBeCloseTo(value,2));
  [0,0,0,.6].forEach((value,i) => expect(result.peaks[1]![i]).toBeCloseTo(value,2));
});
