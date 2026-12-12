import { expect, test, type Locator, type Page } from '@playwright/test';

const url = '/?audio=browser&ui=classic&wiring=1';
const pairs = [
  ['mic-1','mic-1'], ['mic-2','mic-2'], ['guitar','inst-1-l'],
  ['keys-l','inst-2-l'], ['keys-r','inst-2-r'],
  ['main-l','main-l'], ['main-r','main-r'], ['sub-1-l','sub-1-l'], ['sub-1-r','sub-1-r'],
  ['sub-2-l','sub-2-l'], ['sub-2-r','sub-2-r'], ['phones','phones'],
  ['pedal','ctl-exp'], ['midi','midi-in'], ['pc','usb'],
] as const;

const socket = (page: Page, id: string) => page.locator('[data-desk-port="desk-'+id+'"]');
const rear = (page: Page, id: string) => page.locator('[data-rear-layer="'+id+'"]');
const connected = (page: Page, id: string) => page.locator('[data-connected-port="'+id+'"]');
const target = (page: Page, id: string) => page.locator('[data-wiring-port="'+id+'"]');
async function center(node: Locator) {
  const r = (await node.boundingBox())!;
  return { x: r.x+r.width/2, y: r.y+r.height/2 };
}
async function aim(page: Page, from: Locator, to: Locator) {
  const start = await center(from), end = await center(to);
  await page.mouse.move(start.x,start.y);
  await page.mouse.down();
  await page.mouse.move(end.x,end.y,{steps:3});
}
test.use({ viewport:{ width:1920, height:1500 } });

test('drag all external jacks directly to the back panel without moving the instrument',async({page})=>{
  test.setTimeout(75_000);
  await page.goto(url);
  await expect(page.locator('[data-desk-port]')).toHaveCount(pairs.length);
  await expect(page.locator('[data-desk-device]')).toHaveCount(11);
  await page.evaluate(()=>document.fonts.ready);
  const panel = await rear(page,'usb').boundingBox();
  for (const [id,rearId] of pairs) {
    await aim(page,socket(page,id),rear(page,rearId));
    await page.mouse.up();
    const head = connected(page,'desk-'+id);
    await expect(head).toBeVisible();
    const cable = await head.getAttribute('data-cable-id');
    await expect(connected(page,rearId)).toHaveAttribute('data-cable-id',cable!);
    for(const [cap,jack] of [[head,socket(page,id)],[connected(page,rearId),rear(page,rearId)]] as const) {
      const a = await center(cap), b = await center(jack);
      expect(Math.hypot(a.x-b.x,a.y-b.y)).toBeLessThan(1);
    }
  }
  expect(await rear(page,'usb').boundingBox()).toEqual(panel);
  await page.getByTestId('wiring-toggle').click();
  await expect(page.locator('[data-connected-port]:visible')).toHaveCount(pairs.length);
  await page.getByTestId('wiring-toggle').click();
  await expect(page.locator('[data-connected-port]:visible')).toHaveCount(2*pairs.length);
});

test('external patch preview is reversible and validates direction and occupancy',async({page})=>{
  await page.goto(url);
  const mic = socket(page,'mic-2');
  await mic.press('Space');
  await expect(target(page,'mic-1')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(mic).toBeFocused();
  await expect(page.locator('[data-connected-port]')).toHaveCount(0);
  await mic.press('Space');
  await page.keyboard.press('Enter');
  await expect(connected(page,'mic-1')).toBeVisible();
  await socket(page,'mic-1').press('Space');
  await expect(target(page,'mic-1')).toHaveAttribute('data-port-issue','occupied');
  await expect(target(page,'mic-2')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.plug-tip')).toHaveCount(16);
  await socket(page,'guitar').press('Space');
  await expect(target(page,'main-l')).toHaveAttribute('data-port-issue','direction');
  await expect(target(page,'desk-main-l')).toHaveAttribute('data-port-issue','direction');
  await target(page,'main-l').press('Enter');
  await expect(connected(page,'desk-guitar')).toHaveCount(0);
  await connected(page,'desk-mic-2').press('Delete');
  await expect(connected(page,'desk-mic-2')).toHaveCount(0);
  await expect(connected(page,'mic-1')).toBeVisible();
  await page.locator('[data-cable="xlr"][data-end="1"]').first().press('Space');
  await expect(target(page,'desk-mic-1')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(connected(page,'desk-mic-1')).toBeVisible();
});

test('the connected pedal follows both switches and the expression input',async({page})=>{
  await page.goto(url);
  const left = page.locator('[data-pedal="CTL1"]'), right = page.locator('[data-pedal="CTL2"]');
  const slider = page.locator('[data-pedal="EXP1"]');
  await expect(socket(page,'pedal')).toBeVisible();
  await expect(left).toHaveCount(0);
  await aim(page,socket(page,'pedal'),rear(page,'ctl-exp'));
  await page.mouse.up();
  await expect(left).toBeVisible();
  await left.hover();
  await page.mouse.down();
  await expect(left).toHaveAttribute('aria-pressed','true');
  await page.mouse.move(0,0);
  await page.mouse.up();
  await expect(left).toHaveAttribute('aria-pressed','false');
  await right.focus();
  await page.keyboard.down('Space');
  await expect(right).toHaveAttribute('aria-pressed','true');
  await page.keyboard.up('Space');
  await expect(right).toHaveAttribute('aria-pressed','false');
  await slider.press('End');
  await expect(slider).toHaveValue('127');
  const box = (await slider.boundingBox())!;
  const x = box.x+box.width/2;
  await page.mouse.move(x,box.y+4);
  await page.mouse.down();
  await page.mouse.move(x,box.y+box.height-1,{steps:5});
  await page.mouse.up();
  await expect(slider).toHaveValue('0');
  await connected(page,'ctl-exp').press('Delete');
  await expect(connected(page,'desk-pedal')).toBeVisible();
  await expect(left).toHaveCount(0);
});

test('dragging a device body creates a cable while clicking it opens setup', async ({page}) => {
  await page.goto(url);
  const mic = page.locator('[data-desk-device="desk-mic-1"]');
  await aim(page,mic,rear(page,'mic-2'));
  await page.mouse.up();
  await expect(connected(page,'mic-2')).toHaveCount(1);
  await expect(connected(page,'desk-mic-1')).toHaveCount(1);
  await expect(page.getByTestId('desk-routing')).not.toBeVisible();
  await mic.click();
  await expect(page.getByTestId('desk-routing')).toBeVisible();
});
