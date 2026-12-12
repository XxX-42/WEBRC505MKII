import { expect, test, type Page } from '@playwright/test';
import { selectLcdEnum, startBrowserAudio } from './uiHelpers';

const lcd = (page: Page) => page.getByTestId('rc505-lcd-screen');
const button = (page: Page, key: string) => page.locator(`[data-panel-control="${key}"]`);
async function writeChord(page: Page) {
  await button(page, 'exit').dispatchEvent('pointerdown', { pointerId: 41, pointerType: 'touch', button: 0, isPrimary: true });
  await button(page, 'enter').dispatchEvent('pointerdown', { pointerId: 42, pointerType: 'touch', button: 0, isPrimary: false });
  await button(page, 'enter').dispatchEvent('pointerup', { pointerId: 42, pointerType: 'touch', button: 0, isPrimary: false });
  await button(page, 'exit').dispatchEvent('pointerup', { pointerId: 41, pointerType: 'touch', button: 0, isPrimary: true });
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'memory-choose');
}
async function startWithVirtualInput(page: Page, legacy = false) {
  // Direct TrackAudio fixture for legacy PCM. WASM uses test-browser-wasm-project.mjs.
  const route = legacy ? '&transport=js&dsp=js' : '';
  await page.addInitScript(() => performance.setResourceTimingBufferSize(2000));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/?audio=browser&ui=classic' + route);
  // This journey accepts virtual input. The app still resumes its actual
  // AudioContext from START AUDIO and warms the production capture worklet.
  // Permission rejection/timeout behavior is covered by the startup suite.
  await page.evaluate(async () => {
    const mounted = (path: string) => {
      const url = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === path)?.name;
      return import(url ?? path);
    };
    Object.assign(window, { mounted });
    const { AudioEngine } = await mounted('/src/audio/AudioEngine.ts');
    const engine = AudioEngine.getInstance().tracks[0].engine;
    const source = engine.context.createOscillator(), gain = engine.context.createGain();
    const destination = engine.context.createMediaStreamDestination();
    gain.gain.value = .05; source.frequency.value = 220;
    source.connect(gain); gain.connect(destination); source.start();
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: async () => destination.stream });
  });
  await startBrowserAudio(page);
}

test('Classic WRITE chord, NAME and encoder recall preserve real stereo PCM and recovery', async ({ page }) => {
  await startWithVirtualInput(page, true);
  await page.evaluate(async () => {
    const load = Reflect.get(window, 'mounted');
    const { AudioEngine } = await load('/src/audio/AudioEngine.ts');
    const { TrackAudio } = await load('/src/audio/TrackAudio.ts');
    const engine = AudioEngine.getInstance().tracks[0].engine;
    const buffer = engine.context.createBuffer(2, 4096, engine.context.sampleRate);
    buffer.getChannelData(0).fill(.25); buffer.getChannelData(1).fill(-.5);
    const result = TrackAudio.restoreProjectBuffersAtomically(engine.tracks, [buffer, null, null, null, null]);
    if (!result.ok) throw new Error(result.reason);
    engine.tracks[0].track.playLevel = 137; // distinguish WRITE from the default and the recovery copy
  });
  await button(page, 'loop').click(); await button(page, 'page-next').click(); await button(page, 'screen-encoder-4').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'editor-name');
  for (let i = 0; i < 'Memory01'.length; i++) await button(page, 'screen-encoder-1').click();
  await page.getByTestId('lcd-field-memory-name-group').focus(); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft');
  const memoryName = () => page.evaluate(async () => {
    const { useRc505Memory } = await Reflect.get(window, 'mounted')('/src/composables/useRc505Memory.ts');
    return useRc505Memory().state.name;
  });
  await expect.poll(memoryName).toBe('A');
  await page.getByTestId('lcd-field-memory-name-case').focus(); await page.keyboard.press('ArrowRight');
  await expect.poll(memoryName).toBe('a');
  await page.getByTestId('lcd-field-memory-name-character').focus(); await page.keyboard.press('ArrowRight');
  await expect.poll(memoryName).toBe('b');
  await page.getByTestId('lcd-field-memory-name-cursor').focus(); await page.keyboard.press('ArrowRight');
  await page.getByTestId('lcd-field-memory-name-group').focus(); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft');
  await expect.poll(memoryName).toBe('bA');
  await page.getByTestId('lcd-field-memory-name-cursor').focus(); await page.keyboard.press('ArrowLeft');
  await button(page, 'screen-encoder-2').click();
  await expect.poll(memoryName).toBe(' bA');
  await button(page, 'screen-encoder-1').click();
  await expect.poll(memoryName).toBe('bA');
  await button(page, 'screen-encoder-1').click();
  await expect.poll(memoryName).toBe('A');
  await button(page, 'exit').click(); await button(page, 'exit').click();
  await expect(lcd(page)).toContainText('A');
  await writeChord(page); await button(page, 'screen-encoder-1').click(); await button(page, 'enter').click();
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'memory-number');
  await expect.poll(() => page.evaluate(async () => {
    const { state } = (await Reflect.get(window, 'mounted')('/src/composables/useRc505Memory.ts')).useRc505Memory();
    return [state.number, state.dirty, state.busy];
  })).toEqual([1, false, false]);
  await page.evaluate(async () => {
    const { AudioEngine } = await Reflect.get(window, 'mounted')('/src/audio/AudioEngine.ts');
    AudioEngine.getInstance().tracks[0].track.playLevel = 23;
  });
  // Read the recovery copy before the next switch replaces it.
  await button(page, 'screen-encoder-1').press('ArrowRight');
  await expect.poll(memoryName).toBe('Memory02');
  const recoveryLevel = await page.evaluate(async () => {
    const load = Reflect.get(window, 'mounted');
    const { Rc505MemoryStore } = await load('/src/audio/Rc505MemoryStore.ts');
    const { decodeRc505Memory } = await load('/src/audio/Rc505Memory.ts');
    const recovery = await decodeRc505Memory(await new Rc505MemoryStore('browser').readRecovery());
    return recovery.extensions.WEBRC.browserMemory.tracks[0].settings.playLevel;
  });
  expect(recoveryLevel).toBe(23);
  await button(page, 'screen-encoder-1').press('ArrowLeft');
  await expect.poll(memoryName).toBe('A');
  const result = await page.evaluate(async () => {
    const load = Reflect.get(window, 'mounted');
    const { AudioEngine } = await load('/src/audio/AudioEngine.ts');
    const facade = AudioEngine.getInstance(), pcm = facade.tracks[0].getProjectPcmSnapshot();
    return { left: pcm.channelData[0][0], right: pcm.channelData[1][0], level: facade.tracks[0].track.playLevel };
  });
  expect(result).toEqual({ left: .25, right: -.5, level: 137 });
});

test('MOMENT pointer, keyboard, cancel, capture loss and blur all release the original FX', async ({ page }) => {
  await startWithVirtualInput(page);
  await page.getByTestId('input-fx-edit-button').click();
  await expect(page.getByTestId('lcd-field-type')).toBeVisible();
  await button(page, 'page-prev').click();
  await expect(page.getByTestId('lcd-field-fx-switch-mode')).toBeVisible();
  await selectLcdEnum(page, 'fx-switch-mode', 'MOMENT');
  await button(page, 'exit').click();
  const a = page.getByTestId('input-fx-slot-a');
  for (const release of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']) {
    await a.dispatchEvent('pointerdown', { pointerId: 31, pointerType: 'touch', button: 0, isPrimary: true });
    await expect(a).toHaveAttribute('data-led-on', 'true');
    if (release === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    else await a.dispatchEvent(release, { pointerId: 31, pointerType: 'touch', button: 0 });
    await expect(a).toHaveAttribute('data-led-on', 'false');
  }
  await a.focus(); await page.keyboard.down('Space'); await expect(a).toHaveAttribute('data-led-on', 'true');
  await page.keyboard.up('Space'); await expect(a).toHaveAttribute('data-led-on', 'false');
  await expect(lcd(page)).toHaveAttribute('data-classic-screen', 'memory-number');
});
