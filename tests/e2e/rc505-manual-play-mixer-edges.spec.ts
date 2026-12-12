import { expect, test, type Page } from '@playwright/test';
import { startBrowserAudio } from './uiHelpers';

const play = ['memory-number', 'track-status', 'loop-tracks', 'loop-status', 'loop-level', 'input-fx', 'track-fx'];
// Manual p.8 illustrates inputs (240), tracks 1–4 (252), outputs (244), master (248).
// The track-five page is a software extension and is deliberately tested separately.
const mixer = ['mixer-inputs', 'mixer-tracks', 'mixer-track-five', 'mixer-outputs', 'mixer-master'];
const screen = (page: Page) => page.getByTestId('rc505-lcd-screen');
const control = (page: Page, name: string) => page.locator(`[data-panel-control="${name}"]`);
const click = async (page: Page, name: string) => control(page, name).click();
async function expectScreen(page: Page, id: string, counter: string) {
  await expect(screen(page)).toHaveAttribute('data-classic-screen', id);
  await expect(screen(page)).toHaveAttribute('data-page-counter', counter);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/?audio=browser&ui=classic');
});

test('Play physical PAGE edges clamp at both ends and traverse both directions', async ({ page }) => {
  await expectScreen(page, play[0]!, '1/7');
  await click(page, 'page-prev');
  await expectScreen(page, play[0]!, '1/7');
  for (let i = 1; i < play.length; i++) {
    await click(page, 'page-next');
    await expectScreen(page, play[i]!, `${i + 1}/7`);
  }
  await click(page, 'page-next');
  await expectScreen(page, play[6]!, '7/7');
  for (let i = play.length - 2; i >= 0; i--) {
    await click(page, 'page-prev');
    await expectScreen(page, play[i]!, `${i + 1}/7`);
  }
});

for (const [start, end] of [[0, 3], [4, 6]] as const) {
  test(`ENTER / EXIT restores exact Play pages ${start + 1}–${end + 1}`, async ({ page }) => {
    for (let i = 0; i <= end; i++) {
      if (i >= start) {
        await expectScreen(page, play[i]!, `${i + 1}/7`);
        await click(page, 'enter');
        await expectScreen(page, mixer[0]!, '1/5');
        await click(page, 'exit');
        await expectScreen(page, play[i]!, `${i + 1}/7`);
      }
      if (i < end) await click(page, 'page-next');
    }
  });
}

test('Mixer physical PAGE edges traverse four manual references and software TRACK5 in both directions', async ({ page }) => {
  await click(page, 'enter');
  await expectScreen(page, mixer[0]!, '1/5');
  await click(page, 'page-prev');
  await expectScreen(page, mixer[0]!, '1/5');
  for (let i = 1; i < mixer.length; i++) {
    await click(page, 'page-next');
    await expectScreen(page, mixer[i]!, `${i + 1}/5`);
  }
  await click(page, 'page-next');
  await expectScreen(page, mixer[4]!, '5/5');
  await click(page, 'enter');
  await expectScreen(page, mixer[4]!, '5/5');
  for (let i = mixer.length - 2; i >= 0; i--) {
    await click(page, 'page-prev');
    await expectScreen(page, mixer[i]!, `${i + 1}/5`);
  }
  await click(page, 'exit');
  await expectScreen(page, play[0]!, '1/7');
});

test('Mixer supported track and MAIN encoders update their own readback; unavailable inputs stay disabled', async ({ page }) => {
  await startBrowserAudio(page);
  await click(page, 'enter');
  const capture = control(page, 'screen-encoder-1');
  const input = screen(page).locator('[data-mixer-channel="AUDIO"]');
  await expect(capture).toHaveAttribute('aria-disabled', 'false');
  await expect(capture).toHaveAttribute('aria-label', 'AUDIO screen control');
  await expect(input).toHaveAttribute('data-input-muted', 'false');
  const trim = Number(await capture.getAttribute('aria-valuenow'));
  const adjusted = trim < 200 ? trim + 1 : trim - 1;
  await capture.press(trim < 200 ? 'ArrowUp' : 'ArrowDown');
  await expect(capture).toHaveAttribute('aria-valuenow', String(adjusted));
  await expect(input.locator('.lcd-mixer-gain')).toHaveText(String(adjusted));
  await capture.press('Enter');
  await expect(input).toHaveAttribute('data-input-muted', 'true');
  await expect(capture).toHaveAttribute('aria-valuenow', String(adjusted));
  await capture.press('Enter');
  await expect(input).toHaveAttribute('data-input-muted', 'false');
  await expect(capture).toHaveAttribute('aria-valuenow', String(adjusted));
  for (let i = 2; i <= 4; i++) await expect(control(page, `screen-encoder-${i}`)).toHaveAttribute('aria-disabled', 'true');
  await click(page, 'page-next');
  async function changeEncoder(index: number) {
    const knob = control(page, `screen-encoder-${index}`);
    await expect(knob).toHaveAttribute('aria-disabled', 'false');
    const before = Number(await knob.getAttribute('aria-valuenow'));
    const max = Number(await knob.getAttribute('aria-valuemax'));
    await knob.focus();
    await page.keyboard.press(before < max ? 'ArrowUp' : 'ArrowDown');
    await expect.poll(async () => Number(await knob.getAttribute('aria-valuenow'))).not.toBe(before);
  }
  await changeEncoder(1);
  await click(page, 'page-next'); // software-only TRACK5
  await changeEncoder(1);
  await click(page, 'page-next'); // manual outputs
  await changeEncoder(1);
  await click(page, 'page-next'); // Rhythm volume now lives on the Master mixer page.
  await expectScreen(page, 'mixer-master', '5/5');
  const rhythm = screen(page).locator('[data-mixer-channel="RHYTHM"]');
  await expect(rhythm.locator('.lcd-mixer-label')).toContainText('RHYTHM');
  await changeEncoder(1);
  await expect(rhythm.locator('.lcd-mixer-gain')).toHaveText((await control(page, 'screen-encoder-1').getAttribute('aria-valuenow'))!);
  await click(page, 'exit');
  await expectScreen(page, play[0]!, '1/7');
});

test('screen encoder grips turn past one revolution at maximum without a fixed pointer', async ({ page }) => {
  for (let i = 1; i <= 4; i++) {
    const knob = control(page, `screen-encoder-${i}`);
    await expect(knob.locator('.knob-grip')).toBeVisible();
    await expect(knob.locator('.knob-indicator')).toHaveCount(0);
  }
  await expect(control(page, 'output-level').locator('.knob-indicator')).toBeVisible();
  await click(page, 'tap-tempo');

  const tempo = control(page, 'screen-encoder-4');
  const cap = tempo.locator('.knob-cap');
  await expect(tempo).toHaveAttribute('aria-label', 'TEMPO screen control');
  await tempo.press('End');
  await expect(tempo).toHaveAttribute('aria-valuenow', '300');
  const angle = async () => Number(await cap.locator('.knob-grip').getAttribute('data-angle'));
  const initial = await angle();
  const box = await cap.boundingBox();
  if (!box) throw new Error('The tempo cap must be visible');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 180, { steps: 12 });
  const fullTurn = await angle();
  expect(fullTurn - initial).toBeGreaterThan(360);
  await page.mouse.move(x, y - 181);
  expect(await angle()).toBeGreaterThan(fullTurn);
  await page.mouse.up();
  await expect(tempo).toHaveAttribute('aria-valuenow', '300');
  await click(page, 'exit');
  await expectScreen(page, play[0]!, '1/7');
  expect(await angle()).toBeGreaterThan(fullTurn);
});
