import { test, expect, type Page } from '@playwright/test';
import { startBrowserAudio } from './uiHelpers';

const url = '/?audio=browser&ui=classic&wiring=1';
const tip = (p: Page, type: string, end = 0) => p.locator(`[data-cable="${type}"][data-end="${end}"]`).first();
const face = (p: Page) => p.getByTestId('rc505-physical-face');
const key = (p: Page, control: string) => p.locator(`[data-panel-control="${control}"]`);
const lcd = (p: Page) => p.getByTestId('rc505-lcd-screen');
const connect = async (p: Page, type: string, port: string, end = 0) => {
  await tip(p, type, end).press('Space');
  await p.locator(`[data-wiring-port="${port}"]`).press('Enter');
  await expect(tip(p, type, end)).toHaveAttribute('data-connected-port', port);
};
test.use({ viewport: { width: 1920, height: 1700 } });

test('DC requires AC on the same cable, and power and zoom survive a new page',async ({page,context})=>{
  await page.goto(url);
  await page.locator('.zoom-compact').selectOption('120');
  await connect(page,'dc','dc-in');
  await expect(face(page)).toHaveAttribute('data-boot-frame','-1');
  const plug=tip(page,'dc',1);
  const pos=await plug.boundingBox();
  const ac=await page.locator('[data-ac-outlet="ac-2"]').boundingBox();
  await page.mouse.move(pos!.x+pos!.width/2,pos!.y+pos!.height/2);
  await page.mouse.down();
  await page.mouse.move(ac!.x+ac!.width/2,ac!.y+ac!.height/2,{steps:5});
  await page.mouse.up();
  await expect(plug).toHaveAttribute('data-connected-port','ac-2');
  await expect(face(page)).not.toHaveAttribute('data-boot-frame','-1');
  await page.locator('.mains-switch').click();
  await expect(face(page)).toHaveAttribute('data-boot-frame','-1');
  await connect(page,'xlr','mic-1');
  const next=await context.newPage();
  await page.close();
  await next.goto(url);
  await expect(next.locator('.zoom-slider-label output')).toHaveText('120%');
  await expect(tip(next,'dc')).toHaveAttribute('data-connected-port','dc-in');
  await expect(tip(next,'dc',1)).toHaveAttribute('data-connected-port','ac-2');
  await expect(tip(next,'xlr')).not.toHaveAttribute('data-connected-port',/.+/);
  await expect(next.locator('.mains-switch')).not.toBeChecked();
  await next.locator('.mains-switch').click();
  await expect(face(next)).not.toHaveAttribute('data-boot-frame','-1');
  await tip(next,'dc',1).press('Delete');
  await expect(face(next)).toHaveAttribute('data-boot-frame','-1');
  await next.locator('.fit-button').click();
  await next.reload();
  await expect(next.locator('.zoom-compact')).toHaveValue('100');
  await expect(tip(next,'dc',1)).not.toHaveAttribute('data-connected-port',/.+/);
  await expect(face(next)).toHaveAttribute('data-boot-frame','-1');
});

test('two different DC cables cannot complete a circuit', async ({ page }) => {
  await page.goto(url);
  await page.locator('.cable-stock select').selectOption('dc');
  await page.locator('.cable-stock button').click();
  await connect(page, 'dc', 'dc-in');
  const other = page.locator('[data-cable="dc"][data-end="1"]').nth(1);
  await other.press('Space');
  await page.locator('[data-wiring-port="ac-3"]').press('Enter');
  await expect(other).toHaveAttribute('data-connected-port', 'ac-3');
  await expect(face(page)).toHaveAttribute('data-boot-frame', '-1');
  await connect(page, 'dc', 'ac-1', 1);
  await expect(face(page)).not.toHaveAttribute('data-boot-frame', '-1');
});

async function write(p: Page) {
  for (const [control, id, event] of [['exit', 41, 'pointerdown'], ['enter', 42, 'pointerdown'],
    ['enter', 42, 'pointerup'], ['exit', 41, 'pointerup']] as const) {
    await key(p, control).dispatchEvent(event, { pointerId:id, pointerType:'touch', button:0, isPrimary:id === 41 });
  }
  await expect(lcd(p)).toHaveAttribute('data-classic-screen','memory-choose');
  await key(p,'screen-encoder-1').click();
  await key(p,'enter').click();
  await expect(lcd(p)).toHaveAttribute('data-classic-screen','memory-number');
}
test('Memory WRITE and recall switch the patch while DC stays connected', async ({page})=>{
  await page.goto(url);
  await connect(page,'dc','dc-in');
  await page.locator('[data-ac-outlet="ac-1"]').click();
  // Keep the test audio pair active across both Memory slots while changing
  // their visual patch. Physical mode intentionally starts with no live input.
  await page.getByTestId('desk-audio').click();
  await page.getByTestId('desk-mode').selectOption('select');
  for (const jack of ['desk-mic-1', 'desk-phones']) {
    await page.locator('[data-route-jack="' + jack + '"]').click();
    await page.getByTestId('desk-device').selectOption({index:1});
    await page.getByTestId('desk-apply').click();
  }
  await page.getByTestId('desk-close').click();
  await startBrowserAudio(page);
  await expect(face(page)).toHaveAttribute('data-boot-frame','255',{timeout:16000});
  await connect(page,'ts','inst-1-l');
  await connect(page,'ts','main-l',1);
  await write(page);
  await key(page,'screen-encoder-1').press('ArrowRight');
  await expect(tip(page,'ts')).not.toHaveAttribute('data-connected-port',/.+/);
  await connect(page,'xlr','mic-2');
  await write(page);
  await key(page,'screen-encoder-1').press('ArrowLeft');
  await expect(tip(page,'ts')).toHaveAttribute('data-connected-port','inst-1-l');
  await expect(tip(page,'ts',1)).toHaveAttribute('data-connected-port','main-l');
  await expect(tip(page,'xlr')).not.toHaveAttribute('data-connected-port',/.+/);
  await expect(face(page)).toHaveAttribute('data-boot-frame','255');
  await key(page,'screen-encoder-1').press('ArrowRight');
  await expect(tip(page,'xlr')).toHaveAttribute('data-connected-port','mic-2');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('webrc505.lastMemory.v1.browser') || '{}').slot)).toBe(2);
  await page.reload();
  await expect(tip(page,'xlr')).toHaveAttribute('data-connected-port','mic-2');
  await expect(tip(page,'dc')).toHaveAttribute('data-connected-port','dc-in');
  await expect(tip(page,'dc',1)).toHaveAttribute('data-connected-port','ac-1');
});
