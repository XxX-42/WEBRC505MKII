import { expect, test, type Locator, type Page } from '@playwright/test';

const wiringUrl='/?audio=browser&ui=classic&wiring=1';
const deck=(page:Page)=>page.getByTestId('wiring-scene');
const plug=(page:Page,type:string,end=0)=>deck(page).locator('[data-cable="'+type+'"][data-end="'+end+'"]').first();
const socket=(page:Page,id:string)=>page.locator('[data-rear-layer="'+id+'"]');

const targets=[
  ['xlr','mic-1'],['xlr','mic-2'],
  ['ts','inst-1-l'],['ts','inst-1-r'],['ts','inst-2-l'],['ts','inst-2-r'],
  ['trs','main-l'],['trs','main-r'],['trs','sub-1-l'],['trs','sub-1-r'],['trs','sub-2-l'],['trs','sub-2-r'],
  ['phones','phones'],['control','ctl-exp'],['midi','midi-in'],['midi','midi-out'],['usb','usb'],['dc','dc-in'],
] as const;

async function center(locator:Locator) {
  const bounds=await locator.boundingBox();
  if(!bounds) throw new Error('Control has no bounds');
  return {x:bounds.x+bounds.width/2,y:bounds.y+bounds.height/2};
}

// The DC pin is on row 25 of its 60px mounting plate in the reference artwork.
async function portCenter(target:Locator) {
  if(await target.getAttribute('data-rear-layer')!=='dc-in') return center(target);
  const rect=(await target.boundingBox())!;
  return {x:rect.x+rect.width/2,y:rect.y+rect.height*25/60};
}

async function aim(page:Page,tip:Locator,target:Locator) {
  const from=await center(tip);
  const to=await portCenter(target);
  await page.mouse.move(from.x,from.y);
  await page.mouse.down();
  await page.mouse.move(to.x,to.y,{steps:5});
}

async function ready(page:Page) {
  await page.setViewportSize({width:1920,height:1400});
  await page.goto(wiringUrl);
  await expect(deck(page)).toBeVisible();
  await expect(deck(page).locator('.plug-tip')).toHaveCount(16);
}

for (const view of ['wiring', 'classic']) test(`Browser audio restores an authorized ${view} session without a second Start click`, async ({page}) => {
  test.setTimeout(90000);
  await page.addInitScript((desk) => {
    const devices = navigator.mediaDevices;
    const capture = devices.getUserMedia.bind(devices);
    sessionStorage.setItem('captureCount', '0');
    devices.getUserMedia = constraints => {
      sessionStorage.setItem('captureCount', String(Number(sessionStorage.getItem('captureCount')) + 1));
      return capture(constraints);
    };
    if (desk) {
      localStorage.setItem('webrc505.desk.mode', 'select');
      localStorage.setItem('webrc505.desk.devices.v1.browser', JSON.stringify({
        'desk-mic-1': { deviceId: 'default', channel: 1, channelCount: 1 },
      }));
    }
  }, view === 'wiring');
  if (view === 'wiring') await ready(page);
  else await page.goto('/?audio=browser&ui=classic');
  const start = page.getByTestId('start-audio');
  await expect(start).toHaveText(/^(START AUDIO|启动音频)$/);
  expect(await page.evaluate(() => sessionStorage.getItem('captureCount'))).toBe('0');
  await start.click();
  await expect(start).toBeDisabled({timeout: 20000});
  await expect(page.getByTestId('input-status')).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('captureCount'))).toBe('1');
  await page.reload();
  await expect(start).toBeDisabled({timeout: 20000});
  await expect(page.getByTestId('input-status')).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('captureCount'))).toBe('1');
});

test('100% hides detailed zoom controls without breaking slider drags across 100%', async ({page}) => {
  await ready(page);
  const compact = page.locator('.zoom-compact');
  const slider = page.locator('.zoom-slider-label input');
  await expect(compact).toHaveValue('100');
  await expect(page.locator('.viewport-actions button')).toHaveCount(0);
  await compact.selectOption('90');
  await expect(slider).toHaveValue('0.9');
  await expect(page.locator('.fit-button')).toBeVisible();
  const box = (await slider.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.25, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, y);
  await expect(slider).toHaveValue('1');
  await page.mouse.move(box.x + box.width - 2, y);
  await page.mouse.up();
  await expect(slider).toHaveValue('1.2');
  await page.mouse.click(box.x + box.width / 2, y);
  await expect(compact).toHaveValue('100');
  await page.reload();
  await expect(compact).toHaveValue('100');
  await compact.selectOption('fit');
  await expect(compact).toHaveValue('100');
});

test('Zoom, audio and settings share one header without the wiring toggle', async ({ page }) => {
  await ready(page);
  await expect(page.locator('.lcd-scale-tools')).toHaveCount(0);
  const wordmark = page.locator('.boss-mark');
  await expect(wordmark).toHaveText('OnlineRC');
  await expect(wordmark).toHaveCSS('text-transform', 'none');
  const header = page.locator('.control-cluster');
  const toggle = deck(page).getByTestId('wiring-toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(header.getByTestId('wiring-toggle')).toHaveCount(0);
  for (const lang of ['zh-CN', 'en']) {
    const menu = header.locator('.app-menu summary');
    await menu.click();
    await header.locator('#web-ui-language').selectOption(lang);
    await menu.click();
    for (const width of [1366, 1240, 390]) {
      await page.setViewportSize({width, height: 800});
      const metrics = await header.evaluate(el => {
        const toolbar = el.querySelector('.viewport-toolbar')!;
        const bounds = ['.viewport-actions', '.start-action',
          '.status-action:not(.start-action)', '.app-menu summary'].map(s => el.querySelector(s)!.getBoundingClientRect());
        const centers = bounds.map(rect => rect.top + rect.height / 2);
        return { offset: Math.max(...centers) - Math.min(...centers), fits: toolbar.clientWidth === toolbar.scrollWidth,
          overflow: el.scrollWidth - el.clientWidth };
      });
      expect(metrics.offset).toBeLessThanOrEqual(1);
      expect(metrics.overflow).toBe(0);
      expect(metrics.fits).toBe(width >= 1240);
    }
  }
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.cable-stock')).toBeHidden();
  await toggle.click();
  await expect(page.locator('.cable-stock')).toBeVisible();
});

test('printed wiring labels align with sockets and stereo pairs, and headings center between line ends',async ({page})=>{
  await ready(page);
  await page.getByTestId('wiring-toggle').click();
  await page.locator('.zoom-compact').selectOption('90');
  const slider=page.locator('.zoom-slider-label input');
  for(const key of ['Home','End']){
    await slider.press(key);
    const errors=await deck(page).evaluate(scene=>{
      const mid=(node:Element)=>{
        const rect=node.getBoundingClientRect();
        return rect.left+rect.width/2;
      };
      const x=(id:string)=>mid(scene.querySelector('[data-rear-layer="'+id+'"]')!);
      const offsets:number[]=[];
      for(const node of scene.querySelectorAll('.port-legend')){
        if(node.children.length){
          const id=node.children[1]!.textContent!.toLowerCase().replace(' ','-');
          const l=x(id+'-l'),r=x(id+'-r');
          offsets.push(mid(node.children[0]!)-l,mid(node.children[1]!)-(l+r)/2,mid(node.children[2]!)-r);
        } else {
          const id=node.textContent!.trim().toLowerCase().replace(/[ /]/g,'-');
          const target=['main','sub-1','sub-2'].includes(id) ? (x(id+'-l')+x(id+'-r'))/2 :
            x(['in','out'].includes(id) ? 'midi-'+id : id);
          offsets.push(mid(node)-target);
        }
      }
      for(const group of scene.querySelectorAll('.port-group')){
        offsets.push(mid(group.querySelector('span')!)-mid(group));
      }
      const printBounds=(label:string)=>{
        const mark=Array.from(scene.querySelectorAll('.port-legend,.port-group')).find(el=>el.textContent===label);
        return mark!.getBoundingClientRect();
      };
      const rule=scene.querySelector('.model-rule')!.getBoundingClientRect();
      const output=printBounds('OUTPUT');
      offsets.push(rule.left-printBounds('INPUT').left,rule.right-printBounds('DC IN').right,
        output.left-printBounds('MAIN').left,output.right-printBounds('PHONES').right);
      return offsets.map(Math.abs);
    });
    expect(errors).toHaveLength(25);
    expect(Math.max(...errors)).toBeLessThan(0.1);
  }
});

test('rear artwork maps one backing pixel to one device pixel at both zoom limits',async ({page})=>{
  await ready(page);
  const art=deck(page).locator('.rear-artwork');
  await page.locator('.zoom-compact').selectOption('90');
  const slider=page.locator('.zoom-slider-label input');
  for(const key of ['End','Home']){
    await slider.press(key);
    await expect.poll(()=>art.evaluate((node:HTMLCanvasElement)=>{
      const box=node.getBoundingClientRect();
      const panel=node.parentElement!.getBoundingClientRect();
      const dpr=window.devicePixelRatio;
      return Math.max(Math.abs(box.width*dpr-node.width),Math.abs(box.height*dpr-node.height),
        Math.abs(Math.ceil(panel.width*dpr)-node.width),Math.abs(Math.ceil(panel.height*dpr)-node.height));
    })).toBeLessThan(0.01);
    await expect(deck(page).locator('.hd-part img')).toHaveCount(26);
    await expect(deck(page).locator('.hd-part img').first()).toBeHidden();
    await expect.poll(()=>art.evaluate((node:HTMLCanvasElement)=>{
      const ctx=node.getContext('2d')!;
      const {x,y}=node.getBoundingClientRect();
      return Array.from(node.parentElement!.querySelectorAll('.hd-part')).filter(el=>{
        const box=el.getBoundingClientRect();
        const cx=Math.round((box.left+box.width/2-x)*devicePixelRatio);
        const cy=Math.round((box.top+box.height/2-y)*devicePixelRatio);
        return ctx.getImageData(cx,cy,1,1).data[3]!>0;
      }).length;
    })).toBe(26);
  }
});

test('all 18 ports accept and release their matching plugs',async ({page},info)=>{
  await ready(page);
  await deck(page).locator('img').evaluateAll(images=>Promise.all(images.map(image=>(image as HTMLImageElement).decode())));
  await deck(page).screenshot({path:info.outputPath('desk.png')});
  for(const [type,port] of targets){
    const tip=plug(page,type);
    await aim(page,tip,socket(page,port));
    await expect(tip).toHaveAttribute('data-plug-pose','aligning');
    if(port==='dc-in') {
      const hint=await center(deck(page).locator('[data-wiring-port="dc-in"]'));
      const pin=await portCenter(socket(page,port));
      expect(Math.hypot(hint.x-pin.x,hint.y-pin.y)).toBeLessThan(1);
    }
    if(port==='mic-1')await deck(page).screenshot({path:info.outputPath('approach.png')});
    await page.mouse.up();
    await expect(tip).toHaveAttribute('data-connected-port',port);
    await expect(tip).toHaveAttribute('data-plug-pose','inserted');
    await expect(tip.locator('img')).toHaveAttribute('src',/\/seated\/overhead\/[^/]+\.png$/);
    await expect(socket(page,port)).toHaveCSS('opacity','1');
    await tip.locator('img').evaluate(image=>(image as HTMLImageElement).decode());
    const cap = (await tip.boundingBox())!;
    const ring = await portCenter(socket(page,port));
    expect(Math.abs(cap.width - cap.height)).toBeLessThan(0.1);
    expect(Math.abs(cap.x + cap.width/2 - ring.x)).toBeLessThan(1);
    expect(Math.abs(cap.y + cap.height/2 - ring.y)).toBeLessThan(1);
    if(port==='usb')await deck(page).screenshot({path:info.outputPath('inserted.png')});
    await tip.press('Delete');
    await expect(tip).toHaveAttribute('data-plug-pose','resting');
    await expect(tip.locator('img')).not.toHaveAttribute('src',/\/seated\//);
    await expect(socket(page,port)).toHaveCSS('opacity','1');
  }
});

test('wrong ports, occupied ports, Escape and two-ended connections preserve other wiring',async ({page},info)=>{
  await ready(page);
  const ts=plug(page,'ts');
  await aim(page,ts,socket(page,'usb'));
  await expect(deck(page).locator('[data-wiring-port="usb"]')).toHaveAttribute('data-port-issue','wrong');
  await page.mouse.up();
  await expect(ts).not.toHaveAttribute('data-connected-port',/.+/);

  await aim(page,ts,socket(page,'inst-1-l'));
  await page.mouse.up();
  await aim(page,plug(page,'ts',1),socket(page,'main-l'));
  await page.mouse.up();
  await expect(ts).toHaveAttribute('data-connected-port','inst-1-l');
  await expect(plug(page,'ts',1)).toHaveAttribute('data-connected-port','main-l');

  const trs=plug(page,'trs');
  await aim(page,trs,socket(page,'main-l'));
  await expect(deck(page).locator('[data-wiring-port="main-l"]')).toHaveAttribute('data-port-issue','occupied');
  await page.mouse.up();
  await expect(trs).not.toHaveAttribute('data-connected-port',/.+/);
  await aim(page,trs,socket(page,'sub-2-r'));
  await page.mouse.up();
  await expect(trs).toHaveAttribute('data-connected-port','sub-2-r');

  const desk=await center(deck(page).locator('.cable-table'));
  const from=await center(ts);
  await page.mouse.move(from.x,from.y);
  await page.mouse.down();
  await page.mouse.move(desk.x,desk.y,{steps:5});
  await expect(ts).toHaveAttribute('data-plug-pose','withdrawing');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(ts).toHaveAttribute('data-connected-port','inst-1-l');
  await deck(page).screenshot({path:info.outputPath('multiple.png')});

  // The screenshot can scroll the tall scene. Start the next drag at its current position.
  await aim(page,ts,deck(page).locator('.cable-table'));
  await page.mouse.up();
  await expect(ts).toHaveAttribute('data-plug-pose','resting');
  await expect(plug(page,'ts',1)).toHaveAttribute('data-connected-port','main-l');
});

test('keyboard and touch connect at the correct location after zoom',async ({page,browserName})=>{
  test.skip(browserName!=='chromium','Uses Chromium touch input');
  await ready(page);
  const xlr=plug(page,'xlr');
  await xlr.press('Space');
  const first=deck(page).locator('[data-wiring-port="mic-1"]');
  await expect(first).toBeFocused();
  await first.press('ArrowRight');
  const second=deck(page).locator('[data-wiring-port="mic-2"]');
  await expect(second).toBeFocused();
  await second.press('Enter');
  await expect(xlr).toHaveAttribute('data-connected-port','mic-2');

  await page.locator('.zoom-compact').selectOption('110');
  const dc=plug(page,'dc');
  const from=await center(dc);
  const to=await portCenter(socket(page,'dc-in'));
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[from]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[to]});
  await expect(dc).toHaveAttribute('data-plug-pose','aligning');
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await expect(dc).toHaveAttribute('data-connected-port','dc-in');
  const contact=await dc.locator('.plug-contact').boundingBox();
  expect(Math.abs(contact!.x-to.x)).toBeLessThan(1);
  expect(Math.abs(contact!.y-to.y)).toBeLessThan(1);

  const form=deck(page).locator('.cable-stock');
  await form.locator('button').click();
  await expect(deck(page).locator('.plug-tip')).toHaveCount(18);
  await expect(xlr).toHaveAttribute('data-connected-port','mic-2');
});

test('one thin strip toggles wiring under a stationary mouse without resizing the panel', async ({ page }) => {
  await ready(page);
  const strip = deck(page).getByTestId('wiring-toggle');
  const select = deck(page).locator('.cable-stock select');
  const face = deck(page).locator('.rc505-face');
  // Let ResizeObserver and the resulting Vue layout finish before measuring.
  const settle = () => page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
  for (const [width, height] of [[1397, 1000], [1920, 1500]] as const) {
    await page.setViewportSize({ width, height });
    await settle();
    const panel = (await face.boundingBox())!;
    const box = (await strip.boundingBox())!;
    expect(box.height * 1520 / panel.width).toBeCloseTo(52 / 3, 1);
    expect(box.y).toBeCloseTo((await deck(page).locator('.cable-table').boundingBox())!.y, 1);
    for (const offset of [28, box.width / 2, box.width - 28]) {
      await page.mouse.move(1, 1);
      await expect(strip).toHaveCSS('opacity', '0.5');
      const point = { x: box.x + offset, y: box.y + box.height / 2 };
      await page.mouse.move(point.x, point.y);
      await expect(strip).toHaveCSS('opacity', '1');
      // Never re-target the strip between clicks, even if the page scrolls.
      for (const expanded of [false, true, false, true]) {
        await page.mouse.down();
        await page.mouse.up();
        await expect(strip).toHaveAttribute('aria-expanded', String(expanded));
        await expect(strip).toHaveAccessibleName(expanded ? /Collapse|收起/ : /Expand|展开/);
        await expect(select).toBeVisible({ visible: expanded });
        await settle();
        const current = (await face.boundingBox())!;
        expect(current.width).toBeCloseTo(panel.width, 2);
        expect(current.height).toBeCloseTo(panel.height, 2);
        expect(current.x).toBeCloseTo(panel.x, 2);
        expect((await strip.boundingBox())!.y).toBeCloseTo(box.y, 2);
        if (!expanded) expect(box.y + box.height).toBeCloseTo(current.y, 1);
        expect(await strip.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), point)).toBe(true);
      }
    }
  }
  await page.locator('.classic-viewport').press('Tab');
  await expect(strip).toBeFocused();
  await strip.press('Space');
  await expect(strip).toHaveAttribute('aria-expanded', 'false');
  await strip.press('Enter');
  await expect(select).toBeFocused();
});

test('folding the desk preserves connected plugs, loose ends and POWER',async ({page},info)=>{
  await ready(page);
  const gap=await deck(page).evaluate(scene=>{
    const label=scene.querySelector('.stock-label:last-child')!.getBoundingClientRect();
    const face=scene.querySelector('.rc505-face')!.getBoundingClientRect();
    return (face.top-label.bottom)*1520/face.width;
  });
  expect(gap).toBeCloseTo(24.5,1);
  const toggle=page.getByTestId('wiring-toggle');
  const power=socket(page,'power');
  await power.click();
  for(const [type,id] of [['xlr','mic-1'],['dc','dc-in']]){
    await aim(page,plug(page,type),socket(page,id));
    await page.mouse.up();
    await expect(plug(page,type)).toHaveAttribute('data-connected-port',id);
  }
  const height=()=>deck(page).evaluate(el=>el.offsetHeight);
  const fullHeight=await height();
  const before=await center(plug(page,'xlr',1));
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded','false');
  await expect.poll(height).toBeLessThan(fullHeight-350);
  await expect(plug(page,'xlr',1)).toBeHidden();
  await expect(power).not.toBeChecked();
  for(const [type,id] of [['xlr','mic-1'],['dc','dc-in']]){
    const tip=plug(page,type);
    await expect(tip).toBeVisible();
    await expect(tip).toHaveAttribute('data-connected-port',id);
    const pin=await portCenter(socket(page,id));
    const cap=await center(tip);
    expect(Math.hypot(pin.x-cap.x,pin.y-cap.y)).toBeLessThan(1);
  }
  await deck(page).screenshot({path:info.outputPath('folded.png')});
  await toggle.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded','true');
  await expect.poll(height).toBe(fullHeight);
  await expect(plug(page,'xlr',1)).toBeVisible();
  await expect.poll(()=>center(plug(page,'xlr',1))).toEqual(before);
  await expect(plug(page,'dc')).toHaveAttribute('data-connected-port','dc-in');
  await expect(power).not.toBeChecked();
});

test('POWER depresses inside a fixed bezel and leaves the wiring intact',async ({page})=>{
  await ready(page);
  const switchButton=page.getByRole('switch',{name:'POWER',exact:true});
  const frame=switchButton.locator('.power-bezel');
  const key=switchButton.locator('.power-cap');
  await expect(switchButton).toBeChecked();
  const bezel=await frame.boundingBox();
  const tilt=()=>key.evaluate(el=>new DOMMatrix(getComputedStyle(el).transform).m23);
  const on=await center(key);
  const cap=(await key.boundingBox())!;
  const onWidth=cap.width;
  expect(bezel!.height).toBeGreaterThan(bezel!.width);
  expect(cap.height / cap.width).toBeCloseTo(1.6,1);
  expect(await tilt()).toBeCloseTo(0);
  expect(Math.abs((await center(socket(page,'legend-power'))).x-on.x)).toBeLessThan(1);
  await switchButton.click();
  await expect(switchButton).not.toBeChecked();
  await expect.poll(async ()=>(await center(key)).y).toBeLessThan(on.y);
  await expect.poll(async ()=>(await key.boundingBox())!.width).toBeGreaterThan(onWidth);
  expect(await tilt()).toBeCloseTo(0);
  expect(await frame.boundingBox()).toEqual(bezel);
  await switchButton.press('Space');
  await expect(switchButton).toBeChecked();
  await expect.poll(async ()=>(await center(key)).y).toBeCloseTo(on.y,1);
  await expect(deck(page).locator('.plug-tip')).toHaveCount(16);
});

test('POWER press does not resample the connector strip at fractional zoom',async ({page})=>{
  await page.setViewportSize({width:1397,height:1000});
  await page.goto(wiringUrl);
  const button=page.locator('.rear-power');
  await button.hover();
  const panel=page.locator('.rear-panel');
  await expect(panel.locator('.hd-part img').first()).toHaveCSS('visibility','hidden');
  const box=(await panel.boundingBox())!;
  // Exclude POWER and its local shadow. Compare MIC 1 through USB unchanged.
  const clip={...box,width:Math.floor(box.width*.835)};
  const before=await page.screenshot({clip});
  await page.mouse.down();
  const held=await page.screenshot({clip});
  await page.mouse.up();
  const released=await page.screenshot({clip});
  expect(held.equals(before)).toBe(true);
  expect(released.equals(before)).toBe(true);
});

test('POWER green light modes switch live and survive reload without bypassing supply',async ({page})=>{
  await ready(page);
  const frame=page.locator('.power-bezel');
  const button=page.locator('.rear-power');
  const menu=page.locator('.app-menu summary');
  await expect(frame).toHaveAttribute('data-light','off');
  await plug(page,'dc').press('Space');
  await page.keyboard.press('Enter');
  await page.locator('[data-ac-outlet="ac-2"]').click();
  await expect(frame).toHaveAttribute('data-light','symbol');
  await menu.click();
  await page.locator('#power-light').selectOption('ring');
  await expect(frame).toHaveAttribute('data-light','ring');
  await expect(page.locator('#power-shape')).toHaveCount(0);
  const cap=(await frame.locator('.power-cap').boundingBox())!;
  expect(cap.height/cap.width).toBeCloseTo(1.6,1);
  await menu.click();
  await page.reload();
  await expect(frame).toHaveAttribute('data-light','ring');
  await button.click();
  await expect(frame).toHaveAttribute('data-light','off');
  await button.press('Space');
  await expect(frame).toHaveAttribute('data-light','ring');
  await page.locator('.mains-switch').click();
  await expect(frame).toHaveAttribute('data-light','off');
});

test('default Classic entry displays its existing panel without the wiring scene',async ({page})=>{
  await page.goto('/?audio=browser&ui=classic');
  await expect(page.getByTestId('rc505-physical-face')).toBeVisible();
  await expect(deck(page)).toHaveCount(0);
  await expect(page.getByTestId('wiring-toggle')).toHaveCount(0);
  await expect(page.getByRole('switch',{name:'POWER',exact:true})).toBeVisible();
  await expect(page.locator('.power-bezel')).toHaveCount(0);
});
