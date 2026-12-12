import { expect, test } from '@playwright/test';
import { startBrowserAudio } from './uiHelpers';

test('Classic MIDI routing follows virtual F8, holds on loss, and distinguishes Stop even after leaving settings', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('webrc505.ui-language.v1', 'en');
    const input = Object.assign(new EventTarget(), { name: 'Clock source', id: 'master', state: 'connected' });
    const bytes: number[] = [];
    const output = {
      name: 'Clock sink', id: 'slave', state: 'connected',
      async open() {}, async close() {}, clear() {},
      send(data: number[]) { bytes.push(data[0]); },
    };
    const access = Object.assign(new EventTarget(), {
      inputs: new Map([[input.id, input]]), outputs: new Map([[output.id, output]]),
    });
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: async () => access });
    Object.assign(window, { midiProbe: {
      bytes,
      receive(status: number, count = 1) {
        const now = performance.now();
        for (let i = 0; i < count; ++i) {
          const message = new Event('midimessage');
          Object.defineProperties(message, {
            data: { value: [status] },
            // 24 pulses per quarter note at 100 BPM.
            timeStamp: { value: now - (count - 1 - i) * 25 },
          });
          input.dispatchEvent(message);
        }
      },
    } });
  });
  await page.goto('/?audio=browser&ui=classic&dsp=wasm&transport=wasm');
  await startBrowserAudio(page);
  const key = (name: string) => page.locator('[data-panel-control="' + name + '"]');
  await key('menu').click();
  await key('page-next').click();
  await key('screen-encoder-4').click();
  await page.getByTestId('midi-input').selectOption('master');
  await page.getByTestId('midi-receive').check();
  await page.locator('#midi-start').selectOption('rhythm');
  await page.getByTestId('midi-output').selectOption('slave');
  await page.getByTestId('midi-send').check();
  await page.getByTestId('midi-apply').click();
  const status = page.getByTestId('midi-live');
  await expect(status).toContainText('IN ON');
  await expect(status).toContainText('OUT ON');

  type Probe = { midiProbe: { receive(status: number, count?: number): void; bytes: number[] } };
  const sent = () => page.evaluate(() => (window as unknown as Probe).midiProbe.bytes);
  await page.evaluate(() => {
    const probe = (window as unknown as Probe).midiProbe;
    probe.receive(0xf8, 12);
    probe.receive(0xfa);
  });
  await expect.poll(sent).toContain(0xfa);
  await expect(status).toContainText('holding tempo');
  await expect(status).toContainText('100.00 BPM');
  expect(await sent()).not.toContain(0xfc);
  await page.getByTestId('midi-sync').getByRole('button', { name: 'Close' }).click();
  const before = (await sent()).filter(byte => byte === 0xf8).length;
  await expect.poll(async () => (await sent()).filter(byte => byte === 0xf8).length).toBeGreaterThan(before);
  await page.evaluate(() => (window as unknown as Probe).midiProbe.receive(0xfc));
  await expect.poll(sent).toContain(0xfc);
  expect((await sent()).filter(byte => byte !== 0xf8)).toEqual([0xfa, 0xfc]);
});
