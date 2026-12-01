import { expect, test } from '@playwright/test';

test('private Browser demo renders five stereo tracks through its real FX worklet without touching the current project', async ({ page }) => {
  await page.route('**/browser-demo-test.html', route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
    body: '<!doctype html><meta charset="utf-8"><title>Browser demo audio graph</title>',
  }));
  await page.goto('/browser-demo-test.html');
  await page.evaluate(async () => {
    const { BrowserAudioEngine } = await import('/src/audio/BrowserAudioEngine.ts');
    const { BrowserLoopDemo } = await import('/src/audio/BrowserLoopDemo.ts');
    const { TrackAudio } = await import('/src/audio/TrackAudio.ts');
    const { Transport } = await import('/src/core/Transport.ts');
    const current = new BrowserAudioEngine({ loadDevicePreferences: false });
    // Bypass autoplay heuristics: the existing project is explicitly stopped,
    // which should remain true even after an unrelated test click.
    await current.context.suspend();
    const projectPhrase = current.context.createBuffer(2, 4096, current.context.sampleRate);
    projectPhrase.getChannelData(0).fill(0.32);
    projectPhrase.getChannelData(1).fill(-0.19);
    const installed = TrackAudio.restoreProjectBuffersAtomically(current.tracks,
      [projectPhrase, null, null, null, null], undefined, 'memory-boundary');
    if (!installed.ok) throw new Error(installed.reason);

    const transport = Transport.getInstance();
    transport.setMasterTrack(1, projectPhrase.duration, projectPhrase.sampleRate, projectPhrase.length);
    // A sentinel master phase ensures the demo's five TrackAudio.stop/dispose
    // calls cannot accidentally reset the current project transport.
    transport.establishMasterPhaseOrigin(1, 128, projectPhrase.length);
    const expectedPhaseRevision = transport.masterPhaseRevision;

    const demo = new BrowserLoopDemo();
    const capture = {
      streamRequests: 0,
      trackSources: 0,
      fxConnected: false,
      analysers: [] as AnalyserNode[],
      graph: null as AudioContext | null,
      result: '',
      stop: () => demo.stop(),
      checkProject: () => {
        const phrase = current.tracks[0].getRecoverySnapshot().buffer as AudioBuffer;
        return {
          samePhrase: phrase === projectPhrase && phrase.getChannelData(0)[9] === projectPhrase.getChannelData(0)[9]
            && phrase.getChannelData(1)[9] === projectPhrase.getChannelData(1)[9]
            && current.tracks.slice(1).every(track => !track.hasCommittedPhrase),
          sameTransport: transport.masterTrackId === 1 && transport.masterPhaseRevision === expectedPhaseRevision,
          currentState: current.context.state,
        };
      },
    };

    navigator.mediaDevices.getUserMedia = async () => {
      capture.streamRequests++;
      throw new Error('Demo must never request input permission.');
    };
    const nodeTypes = new WeakMap<AudioWorkletNode, string>();
    window.AudioWorkletNode = class extends AudioWorkletNode {
      constructor(context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
        super(context, name, options);
        nodeTypes.set(this, name);
      }
    };
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (this: AudioNode, destination: AudioNode | AudioParam, ...args: number[]) {
      const nodeType = this instanceof AudioWorkletNode ? nodeTypes.get(this) : null;
      if (this.context !== current.context && nodeType === 'rc505-browser-block-meter' && destination instanceof AudioDestinationNode) {
        capture.graph = this.context as AudioContext;
        // Observe the production edge that also feeds the real destination.
        // Inert analyser branches cannot change the signal at that output.
        const splitter = capture.graph.createChannelSplitter(2);
        connect.call(this, splitter);
        capture.analysers = Array.from({ length: 2 }, (_, channel) => {
          const analyser = capture.graph!.createAnalyser();
          analyser.fftSize = 1024;
          connect.call(splitter, analyser, channel);
          return analyser;
        });
      }
      if (this.context !== current.context && nodeType === 'rc505-fx-processor') {
        capture.fxConnected = true;
      }
      return (connect as (...args: any[]) => any).call(this, destination, ...args);
    } as typeof connect;
    const originalStart = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof originalStart>) {
      if (this.context !== current.context && this.buffer?.numberOfChannels === 2) capture.trackSources++;
      originalStart.apply(this, args);
    };

    // The test fixture furnishes a trusted click for the production demo
    // controller independently of Classic LCD integration.
    const trigger = document.createElement('button');
    trigger.textContent = 'TEST DEMO';
    trigger.addEventListener('click', () => {
      void demo.start().then(ok => { capture.result = ok ? 'playing' : 'stale'; }).catch(error => {
        capture.result = String(error);
      });
    });
    Object.assign(trigger.style, { position: 'fixed', top: '0', left: '0', zIndex: '1000000' });
    document.body.append(trigger);
    Object.assign(window, { browserDemoCapture: capture });
  });
  await page.getByRole('button', { name: 'TEST DEMO' }).click();

  const read = () => page.evaluate(() => {
    const capture = (window as any).browserDemoCapture;
    const channels = (capture.analysers as AnalyserNode[]).map(analyser => {
      const pcm = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(pcm);
      return pcm;
    });
    const [left, right] = channels;
    const rms = (pcm: Float32Array) => Math.sqrt(pcm.reduce((energy, sample) => energy + sample ** 2, 0) / pcm.length);
    const diff = left && right ? left.reduce((energy, sample, i) => energy + Math.abs(sample - right[i]!), 0) / left.length : 0;
    return {
      result: capture.result,
      streamRequests: capture.streamRequests,
      trackSources: capture.trackSources,
      fxConnected: capture.fxConnected,
      outputPcm: !!left && !!right && rms(left) > 0.003 && rms(right) > 0.003 && diff > 0.001,
      ...capture.checkProject(),
    };
  });
  await expect.poll(async () => (await read()).result).toBe('playing');
  await expect.poll(read).toMatchObject({
    result: 'playing', streamRequests: 0, trackSources: 5,
    fxConnected: true, outputPcm: true, samePhrase: true, sameTransport: true, currentState: 'suspended',
  });
  await page.evaluate(async () => {
    const capture = (window as any).browserDemoCapture;
    await capture.stop();
    if (capture.graph.state !== 'closed') throw new Error('Demo output context remained open after stop.');
  });
  await expect.poll(read).toMatchObject({ streamRequests: 0, samePhrase: true, sameTransport: true });
});
