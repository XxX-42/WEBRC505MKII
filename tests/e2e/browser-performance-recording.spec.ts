import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { activateLcdAction, lcdScreen, startBrowserAudio } from './uiHelpers';

const tracks = [
  [370, 470], [620, 730], [960, 1120], [1590, 1860], [2500, 2900],
] as const;
const overdub = [3390, 3910] as const;
const thru = [4270, 4630] as const;

function tone(wav: Buffer, rate: number, second: number, frequency: number, channel: number): number {
  // A short read span tolerates the loop seam. Take the strongest of four
  // independent windows so one seam cannot suppress a real steady tone.
  const count = Math.floor(rate * 0.2);
  const omega = 2 * Math.PI * frequency / rate;
  let max = 0;
  for (let block = 0; block < 4; block++) {
    const start = Math.floor(second * rate) + block * count;
    let real = 0;
    let imaginary = 0;
    for (let frame = 0; frame < count; frame++) {
      const sample = wav.readInt16LE(44 + (start + frame) * 4 + channel * 2) / 32768;
      real += sample * Math.cos(omega * frame);
      imaginary += sample * Math.sin(omega * frame);
    }
    max = Math.max(max, 2 * Math.hypot(real, imaginary) / count);
  }
  return max;
}

function peak(wav: Buffer, rate: number, second: number, duration: number): number {
  const end = Math.floor((second + duration) * rate);
  let result = 0;
  for (let frame = Math.floor(second * rate); frame < end; frame++) {
    result = Math.max(result, Math.abs(wav.readInt16LE(44 + frame * 4)), Math.abs(wav.readInt16LE(46 + frame * 4)));
  }
  return result;
}

test('Classic LCD records and exports a real five-track stereo Master performance exceeding 60 seconds', async ({ page }, info) => {
  test.setTimeout(120_000); // This scenario must run the audio callback for 60+ genuine seconds.
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      // Replace the input device only. The browser carries this real MediaStream
      // through the production shared recorder, looper, FX, and Master output.
      const source = new AudioContext();
      const output = source.createMediaStreamDestination();
      const stereo = source.createChannelMerger(2);
      stereo.connect(output);
      const oscillators = [0, 1].map(channel => {
        const voice = source.createOscillator();
        const gain = source.createGain();
        gain.gain.value = channel === 0 ? 0.08 : 0.053;
        voice.connect(gain).connect(stereo, 0, channel);
        voice.start();
        return voice;
      });
      Object.assign(window, { setPerformanceFixturePitches(left: number, right: number) {
        oscillators[0]!.frequency.value = left;
        oscillators[1]!.frequency.value = right;
      } });
      await source.resume();
      return output.stream;
    };
  });
  await page.goto('/?audio=browser&ui=classic');
  await startBrowserAudio(page);

  const strip = (id: number) => page.locator('.track-strip[data-track-id="' + id + '"]');
  const control = (id: string) => page.locator('[data-panel-control="' + id + '"]');
  await page.evaluate(async () => {
    // Use the facade mounted by this page. A separate source import in a
    // running Vite server can resolve a different cache-busted module instance.
    const root = document.querySelector('.app-root') as (HTMLElement & {
      __vueParentComponent?: { setupState?: { engine?: any } };
    }) | null;
    const engine = root?.__vueParentComponent?.setupState?.engine;
    if (!engine) throw new Error('The mounted Browser audio facade is unavailable');
    const browser = engine.browser;
    const context = browser.context;
    await engine.setMonitoring(false);
    await engine.setOutputLevel(15);
    await engine.setRecordPlaySettings({ recAction: 'REC->PLAY', quantize: 'OFF' });
    for (const track of engine.tracks) {
      track.track.loopSyncSw = 'OFF';
      track.track.tempoSyncSw = 'OFF';
      track.updateSettings();
    }
    if (!engine.setTrackFxType(5, 0, 'DSP LPF')
      || !engine.setTrackFxNamedParameters(5, 0, { cutoffHz: 130, q: 0.707, mix: 1 })) {
      throw new Error('Could not prepare Track 5 low-pass filter');
    }
    engine.rhythmEngine.setPattern('METRONOME');
    engine.rhythmEngine.setVolume(80);
    const fixture = window as Window & {
      performanceFixture: { engine: any; context: AudioContext; browser: any };
    };
    fixture.performanceFixture = { engine, context, browser };
  });
  for (const [index, [left, right]] of tracks.entries()) {
    await page.evaluate(async ([leftPitch, rightPitch]) => {
      const fixture = window as Window & { setPerformanceFixturePitches(left: number, right: number): void };
      fixture.setPerformanceFixturePitches(leftPitch!, rightPitch!);
      await new Promise(resolve => setTimeout(resolve, 90));
    }, [left, right]);
    const rec = strip(index + 1).locator('[data-panel-control="record-play"]');
    await rec.click();
    await expect(strip(index + 1).locator('.track-state')).toHaveText('RECORD');
    await page.evaluate(async () => {
      const { context } = (window as Window & { performanceFixture: { context: AudioContext } }).performanceFixture;
      const end = context.currentTime + 0.72;
      while (context.currentTime < end) await new Promise(resolve => setTimeout(resolve, 15));
    });
    await rec.click();
    await expect(strip(index + 1).locator('.track-state')).toHaveText('PLAY');
    await strip(index + 1).locator('.stop-disc').click();
    await expect(strip(index + 1).locator('.track-state')).toHaveText('STOP');
  }

  const lcd = lcdScreen(page);
  await control('menu').click();
  const performanceEntry = lcd.locator('[data-root-item="performance"]');
  for (let i = 0; i < 3 && !await performanceEntry.isVisible(); i++) await control('page-next').click();
  await expect(performanceEntry).toBeVisible();
  await control('screen-encoder-3').press('Enter');
  await expect(lcd).toHaveAttribute('data-classic-screen', 'editor-performance');
  for (const id of [1, 2, 3, 4, 5]) await strip(id).locator('[data-panel-control="record-play"]').click();
  await activateLcdAction(page, 'performance-start');
  await expect(page.getByTestId('lcd-field-performance-stop')).toBeEnabled();
  await expect.poll(() => page.evaluate(() => {
    const { engine } = (window as Window & { performanceFixture: { engine: any } }).performanceFixture;
    return engine.getPerformanceRecordingStatus().state;
  })).toBe('recording');

  const observation = await page.evaluate(async ({ thru, overdub }) => {
    const fixture = window as Window & {
      setPerformanceFixturePitches(left: number, right: number): void;
      performanceFixture: { engine: any; context: AudioContext };
    };
    const { engine, context } = fixture.performanceFixture;
    const rate = context.sampleRate;
    const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    const at = async (time: number) => {
      while (engine.getPerformanceRecordingStatus().frames < time * rate) {
        const status = engine.getPerformanceRecordingStatus();
        if (status.state !== 'recording') throw new Error('Performance ended before ' + time + ' seconds: ' + JSON.stringify(status));
        await wait(20);
      }
    };
    await at(4);
    await engine.setMixerLevel(1, 20);
    await at(8);
    if (!engine.setTrackFxActive(5, 0, true)) throw new Error('Could not engage Track 5 FX');
    await at(13);
    if (!engine.setTrackFxActive(5, 0, false)) throw new Error('Could not bypass Track 5 FX');
    await at(17);
    engine.tracks[2].triggerStop();
    await at(21);
    await engine.tracks[2].play();
    await at(25);
    engine.rhythmEngine.start();
    await at(27);
    for (const track of engine.tracks) track.triggerStop();
    await at(30);
    engine.rhythmEngine.stop();
    await at(32);
    for (const track of engine.tracks) await track.play();
    await at(33);
    fixture.setPerformanceFixturePitches(...thru);
    await engine.setMonitoring(true);
    await at(37);
    await engine.setMonitoring(false);
    await at(40);
    fixture.setPerformanceFixturePitches(...overdub);
    await at(41);
    engine.tracks[1].triggerRecord();
    if (engine.tracks[1].state !== 'OVERDUBBING') throw new Error('The real track did not enter overdub');
    await at(45);
    engine.tracks[1].triggerRecord();
    await at(49);
    if (engine.tracks[1].state !== 'PLAYING') throw new Error('The real track did not leave overdub');
    await at(60.5);
    return { rate, playing: engine.tracks.map((track: { state: string }) => track.state) };
  }, { thru, overdub });
  expect(observation.playing).toEqual(Array(5).fill('PLAYING'));
  await activateLcdAction(page, 'performance-stop');
  await expect(page.getByTestId('lcd-field-performance-export')).toBeEnabled();
  const downloading = page.waitForEvent('download');
  await activateLcdAction(page, 'performance-export');
  const download = await downloading;
  const filename = info.outputPath(download.suggestedFilename());
  await download.saveAs(filename);
  const wav = await readFile(filename);
  expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
  expect(wav.toString('ascii', 8, 16)).toBe('WAVEfmt ');
  expect(wav.readUInt16LE(20)).toBe(1);
  expect(wav.readUInt16LE(22)).toBe(2);
  expect(wav.readUInt16LE(34)).toBe(16);
  expect(wav.readUInt16LE(32)).toBe(4);
  expect(wav.toString('ascii', 36, 40)).toBe('data');
  expect(wav.readUInt32LE(4) + 8).toBe(wav.length);
  expect(wav.readUInt32LE(40) + 44).toBe(wav.length);
  const rate = wav.readUInt32LE(24);
  expect(rate).toBe(observation.rate);
  expect(wav.readUInt32LE(28)).toBe(rate * 4);
  const frames = wav.readUInt32LE(40) / 4;
  const frozen = await page.evaluate(() => {
    const fixture = window as Window & { performanceFixture: { engine: any } };
    const { engine } = fixture.performanceFixture;
    return { frames: engine.getPerformanceRecordingStatus().frames, states: engine.tracks.map((t: {state: string}) => t.state) };
  });
  expect(frames).toBe(frozen.frames);
  expect(frames / rate).toBeGreaterThanOrEqual(60.5);
  expect(frozen.states).toEqual(observation.playing);

  for (const [left, right] of tracks) {
    expect(tone(wav, rate, 2, left, 0)).toBeGreaterThan(0.006);
    expect(tone(wav, rate, 2, right, 1)).toBeGreaterThan(0.004);
    expect(tone(wav, rate, 2, left, 0)).toBeGreaterThan(4 * tone(wav, rate, 2, left, 1));
  }
  expect(tone(wav, rate, 2, tracks[0][0], 0)).toBeGreaterThan(3 * tone(wav, rate, 6, tracks[0][0], 0));
  expect(tone(wav, rate, 15, tracks[4][0], 0)).toBeGreaterThan(8 * tone(wav, rate, 11, tracks[4][0], 0));
  expect(tone(wav, rate, 23, tracks[2][0], 0)).toBeGreaterThan(8 * tone(wav, rate, 19, tracks[2][0], 0));
  expect(peak(wav, rate, 28, 1.5)).toBeGreaterThan(100);
  expect(peak(wav, rate, 31, 0.5)).toBeLessThan(8);
  expect(tone(wav, rate, 35, thru[0], 0)).toBeGreaterThan(8 * tone(wav, rate, 38, thru[0], 0));
  expect(tone(wav, rate, 35, thru[1], 1)).toBeGreaterThan(8 * tone(wav, rate, 38, thru[1], 1));
  expect(tone(wav, rate, 51, overdub[0], 0)).toBeGreaterThan(8 * tone(wav, rate, 39, overdub[0], 0));
  expect(tone(wav, rate, 51, overdub[1], 1)).toBeGreaterThan(8 * tone(wav, rate, 39, overdub[1], 1));
  const finalWindow = frames / rate - 1;
  expect(tone(wav, rate, finalWindow, tracks[4][0], 0)).toBeGreaterThan(0.006);
  expect(tone(wav, rate, finalWindow, tracks[4][1], 1)).toBeGreaterThan(0.004);
  await info.attach('master-wav-evidence.json', {
    contentType: 'application/json',
    body: JSON.stringify({
      sampleRate: rate, frames, durationSeconds: frames / rate, channels: 2, bitsPerSample: 16,
      bytes: wav.length, eventsVerified: ['five stereo loops', 'fader', 'private FX', 'stop/restart', 'Rhythm', 'THRU', 'overdub', 'last audible second'],
    }),
  });
});
