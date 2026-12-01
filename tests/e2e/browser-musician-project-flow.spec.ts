import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { activateLcdAction, ensureClassicStyle, lcdScreen, setLcdBoolean, startBrowserAudio } from './uiHelpers';

const control = (page: Page, id: string) => page.locator(`[data-panel-control="${id}"]`);
const track = (page: Page, id: number) => page.locator(`.track-strip[data-track-id="${id}"]`);
const rec = (page: Page, id: number) => track(page, id).locator('[data-panel-control="record-play"]');

async function freshProfile(browser: Browser) {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL, viewport: { width: 1920, height: 1080 },
  });
  // Only the input device is virtual. The application owns both its audio graphs,
  // capture Worklets, effects, PCM history, recovery transaction and WAV export.
  await context.addInitScript(() => {
    const fixture = window as Window & { microphoneCalls: number; outputPeak: () => number };
    fixture.microphoneCalls = 0;
    const meters: AnalyserNode[] = [];
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (...args: Parameters<AudioNode['connect']>) {
      const result = Reflect.apply(connect, this, args);
      if (args[0] === this.context.destination) {
        const meter = this.context.createAnalyser();
        Reflect.apply(connect, this, [meter]);
        meters.push(meter);
      }
      return result;
    } as AudioNode['connect'];
    fixture.outputPeak = () => Math.max(0, ...meters.map(meter => {
      const data = new Float32Array(meter.fftSize);
      meter.getFloatTimeDomainData(data);
      return data.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0);
    }));
    navigator.mediaDevices.getUserMedia = async () => {
      const input = new AudioContext();
      const stereo = input.createChannelMerger(2);
      const stream = input.createMediaStreamDestination();
      const voices = [317, 733].map((frequency, channel) => {
        const oscillator = input.createOscillator();
        oscillator.frequency.value = frequency;
        const gain = input.createGain();
        gain.gain.value = channel ? 0.12 : 0.18;
        oscillator.connect(gain).connect(stereo, 0, channel);
        oscillator.start();
        return oscillator;
      });
      stereo.connect(stream);
      await input.resume();
      Object.assign(window, { setTestPitches: (left: number, right: number) => {
        voices[0]!.frequency.value = left;
        voices[1]!.frequency.value = right;
      } });
      fixture.microphoneCalls++;
      return stream.stream;
    };
  });
  const page = await context.newPage();
  return { context, page };
}

async function softwareMenu(page: Page, category: 'start-here' | 'project' | 'performance') {
  const lcd = lcdScreen(page);
  if (await lcd.getAttribute('data-classic-screen') !== 'menu-root') await control(page, 'menu').click();
  const entry = lcd.locator(`[data-root-item="${category}"]`);
  for (let i = 0; i < 3 && !await entry.isVisible(); i++) await control(page, 'page-next').click();
  await expect(entry).toBeVisible();
  await control(page, 'screen-encoder-' + ({ 'start-here': 1, project: 2, performance: 3 }[category])).press('Enter');
  await expect(lcd).toHaveAttribute('data-classic-screen', 'editor-' + category);
}

async function fingerprints(page: Page) {
  return page.evaluate(async () => {
    const path = '/src/audio/AudioEngine.ts';
    const { AudioEngine } = await import(path);
    const engine = AudioEngine.getInstance();
    return Promise.all(engine.tracks.map(async (t: { audioBuffer: AudioBuffer | null }) => {
      const b = t.audioBuffer;
      if (!b) return null;
      const hashes = [];
      for (let i = 0; i < b.numberOfChannels; i++) {
        const data = new Float32Array(b.length);
        b.copyFromChannel(data, i);
        hashes.push(Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data.buffer)),
          byte => byte.toString(16).padStart(2, '0')).join(''));
      }
      return { frames: b.length, sampleRate: b.sampleRate, hashes };
    })) as Promise<({ frames: number; sampleRate: number; hashes: string[] } | null)[]>;
  });
}

async function setTestPitches(page: Page, left: number, right: number) {
  await page.evaluate(([l, r]) => {
    (window as Window & { setTestPitches: (l: number, r: number) => void }).setTestPitches(l!, r!);
  }, [left, right]);
}

/** Read-only observations of the actual render patches and their owning overdub. */
async function dubReadback(page: Page) {
  return page.evaluate(async () => {
    const path = '/src/audio/AudioEngine.ts';
    const { AudioEngine } = await import(path);
    const engine = AudioEngine.getInstance();
    const t = engine.tracks[0];
    return {
      generation: Number(t.overdubStartGeneration), state: String(t.state),
      appliedFrames: Number(t.overdubAppliedFrameCount), pcmRevision: Number(t.projectRevision),
      historyReady: !t.historyBusy && engine.getTrackHistoryStatus(1).canUndo,
      diagnostic: t.overdubDiagnostic as string | null,
      captureError: engine.getUiStatus().lastInputCaptureError,
    };
  });
}

async function audioElapsed(page: Page, seconds: number) {
  await page.evaluate(async duration => {
    const path = '/src/audio/AudioEngine.ts';
    const { AudioEngine } = await import(path);
    const engine = AudioEngine.getInstance();
    const anchor = engine.getMidiAudioClockAnchor();
    if (anchor?.contextState !== 'running') throw new Error('Audio clock is stopped');
    const target = anchor.audioTimeSeconds + duration;
    while (engine.getMidiAudioClockAnchor()?.audioTimeSeconds < target) await new Promise(resolve => setTimeout(resolve, 15));
  }, seconds);
}

async function enableLoopSync(page: Page, id: number) {
  await track(page, id).locator('[data-track-control="select"]').click();
  await expect(lcdScreen(page)).toHaveAttribute('data-classic-screen', 'editor-track');
  await setLcdBoolean(page, 'track-loop-sync', true);
  await control(page, 'exit').click();
}

test.describe.serial('one Browser musician session, saved and resumed in a fresh profile', () => {
  let active: BrowserContext;
  let page: Page;
  let originalPhrase: Awaited<ReturnType<typeof fingerprints>>[number];
  let editedProject: Awaited<ReturnType<typeof fingerprints>>;
  let projectFile: string;
  const nativeTraffic: string[] = [];

  test.afterAll(async () => { await active?.close(); });
  test.afterEach(async ({}, info) => {
    if (info.status === info.expectedStatus || !page || page.isClosed()) return;
    const state = await page.evaluate(async () => {
      const path = '/src/audio/AudioEngine.ts';
      const { AudioEngine } = await import(path);
      const engine = AudioEngine.getInstance();
      return {
        mode: engine.getMode(), panel: document.querySelector('.lcd-display')?.textContent,
        clock: engine.getMidiAudioClockAnchor()?.audioTimeSeconds,
        tracks: engine.tracks.map((t: {state: string; recordingDiagnostic: string | null; overdubDiagnostic: string | null; historyBusy: boolean}) => ({
          state: t.state, recordingDiagnostic: t.recordingDiagnostic, overdubDiagnostic: t.overdubDiagnostic, historyBusy: t.historyBusy,
        })),
        capture: engine.getUiStatus(), performance: engine.getPerformanceRecordingStatus(),
      };
    });
    await info.attach('live-state-at-failure.json', { contentType: 'application/json', body: JSON.stringify(state, null, 2) });
  });

  test('first visit plays the private demo and requests input only from the record guide', async ({ browser }) => {
    ({ context: active, page } = await freshProfile(browser));
    page.on('request', request => {
      if (['17755', '18755'].includes(new URL(request.url()).port)) nativeTraffic.push(request.url());
    });
    await page.goto('/');
    await ensureClassicStyle(page);
    await softwareMenu(page, 'start-here');
    await activateLcdAction(page, 'onboarding-demo');
    const demo = page.getByTestId('lcd-field-onboarding-demo');
    await expect(demo).toContainText(/STOP/i);
    await expect.poll(() => page.evaluate(() => (window as Window & { outputPeak: () => number }).outputPeak())).toBeGreaterThan(0.001);
    expect(await page.evaluate(() => (window as Window & { microphoneCalls: number }).microphoneCalls)).toBe(0);
    await expect.poll(() => fingerprints(page)).toEqual([null, null, null, null, null]);
    await demo.click();
    await expect(demo).not.toContainText(/STOP/i);
    await activateLcdAction(page, 'onboarding-record');
    await expect(page.getByTestId('input-status')).toHaveText('INPUT READY · OUTPUT READY');
    expect(await page.evaluate(() => (window as Window & { microphoneCalls: number }).microphoneCalls)).toBe(1);
    expect(nativeTraffic).toEqual([]);
  });

  test('record a free two-bar phrase and a second phrase on its real measure grid', async () => {
    await enableLoopSync(page, 1);
    await enableLoopSync(page, 2);
    await rec(page, 1).click();
    await expect(track(page, 1).locator('.track-state')).toHaveText('RECORD');
    await audioElapsed(page, 3.8);
    await rec(page, 1).click();
    await expect(track(page, 1).locator('.track-state')).toHaveText('PLAY');
    originalPhrase = (await fingerprints(page))[0]!;
    expect(originalPhrase).toBeTruthy();
    expect(originalPhrase!.hashes[0]).not.toEqual(originalPhrase!.hashes[1]);
    await setTestPitches(page, 479, 997);
    await rec(page, 2).click();
    await expect(track(page, 2).locator('.track-state')).toHaveText('RECORD');
    await audioElapsed(page, 0.2);
    await rec(page, 2).click();
    await expect(track(page, 2).locator('.track-state')).toHaveText('PLAY');
    const slave = (await fingerprints(page))[1]!;
    expect(slave).toBeTruthy();
    expect(Math.abs(slave.frames * 2 - originalPhrase!.frames)).toBeLessThanOrEqual(1);
    expect(slave.hashes[0]).not.toEqual(slave.hashes[1]);
  });

  test('overdub, undo and redo the recorded PCM, play Rhythm and FX, save the complete project', async ({}, info) => {
    await setTestPitches(page, 587, 1193);
    const prior = await dubReadback(page);
    const readTake = async () => {
      const take = await dubReadback(page);
      if (take.captureError && take.captureError.capturedAtEpochMs !== prior.captureError?.capturedAtEpochMs) {
        throw new Error('Shared input rejected the take: ' + JSON.stringify(take.captureError));
      }
      if (take.diagnostic) throw new Error(take.diagnostic);
      return take;
    };
    await rec(page, 1).click();
    await expect(track(page, 1).locator('.track-state')).toHaveText('OVERDUB');
    // The front-panel state changes before the Worklet can accept its backfill.
    // Send just one finish command, and only to the same successfully patching take.
    await expect.poll(async () => {
      const take = await readTake();
      return take.state === 'OVERDUBBING' && take.generation === prior.generation + 1
        && take.appliedFrames > 0 && take.pcmRevision > prior.pcmRevision;
    }).toBe(true);
    await audioElapsed(page, 0.55);
    expect(await readTake()).toMatchObject({ state: 'OVERDUBBING', generation: prior.generation + 1 });
    await rec(page, 1).click();
    await expect(track(page, 1).locator('.track-state')).toHaveText('PLAY');
    await expect.poll(async () => (await readTake()).historyReady).toBe(true);
    editedProject = await fingerprints(page);
    expect(editedProject[0]!.hashes[0]).not.toEqual(originalPhrase!.hashes[0]);
    expect(editedProject[0]!.hashes[1]).not.toEqual(originalPhrase!.hashes[1]);
    await control(page, 'undo-redo').click();
    await expect(rec(page, 1)).toHaveAttribute('data-hardware-role', 'UNDO');
    await rec(page, 1).click();
    await expect.poll(async () => (await fingerprints(page))[0]).toEqual(originalPhrase);
    await expect(rec(page, 1)).toHaveAttribute('data-hardware-role', 'REDO');
    await rec(page, 1).click();
    await expect.poll(() => fingerprints(page)).toEqual(editedProject);
    await control(page, 'undo-redo').click();
    const fx = page.getByTestId('track-fx-slot-a');
    await fx.click();
    await expect(fx).toHaveAttribute('data-led-on', 'true');
    const rhythm = control(page, 'rhythm-start');
    await rhythm.click();
    await expect(rhythm).toHaveAttribute('data-led-on', 'true');
    await audioElapsed(page, 0.35);
    await rhythm.click();
    await expect(rhythm).toHaveAttribute('data-led-on', 'false');
    for (const id of [1, 2]) {
      const strip = track(page, id);
      if (await strip.locator('.track-state').textContent() !== 'STOP') await strip.locator('.stop-disc').click();
      await expect(strip.locator('.track-state')).toHaveText('STOP');
    }
    await softwareMenu(page, 'project');
    const downloading = page.waitForEvent('download');
    await activateLcdAction(page, 'project-export');
    const download = await downloading;
    projectFile = info.outputPath(download.suggestedFilename());
    await download.saveAs(projectFile);
    expect((await readFile(projectFile)).subarray(0, 8).toString('ascii')).toBe('RC505ME1');
    await active.close();
  });

  test('a separate empty profile imports the file through the LCD and restores both stereo phrases', async ({ browser }) => {
    ({ context: active, page } = await freshProfile(browser));
    await page.goto('/');
    await startBrowserAudio(page);
    expect(await fingerprints(page)).toEqual([null, null, null, null, null]);
    await softwareMenu(page, 'project');
    const picking = page.waitForEvent('filechooser');
    await activateLcdAction(page, 'project-import');
    await (await picking).setFiles(projectFile);
    await expect.poll(() => fingerprints(page)).toEqual(editedProject);
    for (const id of [1, 2]) await expect(track(page, id).locator('.track-state')).toHaveText('STOP');
    await expect(page.getByTestId('track-fx-slot-a')).toHaveAttribute('data-led-on', 'true');
  });

  test('resume playback and export an independently decodable non-silent stereo performance', async ({}, info) => {
    await softwareMenu(page, 'performance');
    await activateLcdAction(page, 'performance-start');
    await expect(page.getByTestId('lcd-field-performance-stop')).toBeEnabled();
    for (const id of [1, 2]) {
      await rec(page, id).click();
      await expect(track(page, id).locator('.track-state')).toHaveText('PLAY');
    }
    await control(page, 'rhythm-start').click();
    await audioElapsed(page, 1);
    await activateLcdAction(page, 'performance-stop');
    const downloading = page.waitForEvent('download');
    await activateLcdAction(page, 'performance-export');
    const download = await downloading;
    const path = info.outputPath(download.suggestedFilename());
    await download.saveAs(path);
    const wav = await readFile(path);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.toString('ascii', 8, 12)).toBe('WAVE');
    expect(wav.readUInt32LE(4) + 8).toBe(wav.length);
    expect(wav.readUInt16LE(20)).toBe(1);
    expect(wav.readUInt16LE(22)).toBe(2);
    expect(wav.readUInt16LE(34)).toBe(16);
    expect(wav.toString('ascii', 36, 40)).toBe('data');
    expect(wav.readUInt32LE(40) + 44).toBe(wav.length);
    const frames = wav.readUInt32LE(40) / 4;
    const rate = wav.readUInt32LE(24);
    expect(rate).toBe(editedProject[0]!.sampleRate);
    expect(frames).toBeGreaterThanOrEqual(rate);
    let leftPower = 0, rightPower = 0, differencePower = 0;
    for (let offset = 44; offset < wav.length; offset += 4) {
      const left = wav.readInt16LE(offset), right = wav.readInt16LE(offset + 2);
      leftPower += left * left;
      rightPower += right * right;
      differencePower += (left - right) ** 2;
    }
    for (const power of [leftPower, rightPower, differencePower]) expect(Math.sqrt(power / frames)).toBeGreaterThan(30);
    await info.attach('flow-verification.json', { contentType: 'application/json', body: JSON.stringify({
      originalPhrase, restored: editedProject, performance: { rate, frames, leftPower, rightPower, differencePower }, nativeTraffic,
    }, null, 2) });
  });
});
