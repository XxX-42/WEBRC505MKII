import assert from 'node:assert/strict';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const [operation, baselineDirectory, candidateDirectory] = process.argv.slice(2);
if (!['record', 'compare'].includes(operation) || !baselineDirectory || (operation === 'compare' && !candidateDirectory)) {
  throw new Error('Usage: check-frozen-panel.mjs record BASELINE_DIR or compare BASELINE_DIR CANDIDATE_DIR');
}

const output = resolve(operation === 'record' ? baselineDirectory : candidateDirectory);
await mkdir(output, { recursive: true });
if (operation === 'compare') {
  const [baseline, candidate] = await Promise.all([stat(baselineDirectory, { bigint: true }), stat(output, { bigint: true })]);
  assert(baseline.dev !== candidate.dev || baseline.ino !== candidate.ino, 'Choose a candidate directory distinct from the frozen baseline.');
}
const server = await createServer({
  cacheDir: resolve(output, '.vite'),
  server: { host: '127.0.0.1', port: 5210, strictPort: true },
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch();
  for (const variant of ['classic', 'tech']) {
    for (const [width, height] of [[1920, 1080], [1366, 768]]) {
      const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
      await page.goto('http://127.0.0.1:5210/?audio=browser&ui=' + variant);
      const shell = page.locator(variant === 'classic' ? '.classic-shell' : '.tech-shell');
      await shell.waitFor({ state: 'visible' });
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      const controls = await shell.evaluate(el => Array.from(el.querySelectorAll(
        'button, input, select, [role="slider"], [data-hardware-control]',
      )).filter(control => !control.closest('[data-testid="rc505-lcd-screen"]') && control.getClientRects().length > 0)
        .map(control => {
          const r = control.getBoundingClientRect();
          const css = getComputedStyle(control);
          return {
            tag: control.tagName,
            selector: control.getAttribute('data-panel-control') ?? control.getAttribute('data-testid') ?? '',
            hardware: control.getAttribute('data-hardware-control'),
            role: control.getAttribute('data-hardware-role') ?? control.getAttribute('role'),
            name: control.getAttribute('aria-label') ?? control.textContent.trim(),
            bounds: [r.x, r.y, r.width, r.height].map(n => Math.round(n * 100) / 100),
            design: [css.fontFamily, css.fontSize, css.color, css.backgroundColor, css.border, css.borderRadius],
          };
        }));
      const stem = variant + '-' + width + 'x' + height;
      assert(controls.length > 0, 'Missing panel controls: ' + stem);
      const data = JSON.stringify(controls, null, 2) + '\n';
      await writeFile(resolve(output, stem + '.json'), data);
      const screenshot = await shell.screenshot({
        animations: 'disabled',
        mask: [shell.getByTestId('rc505-lcd-screen')],
        maskColor: '#000000',
      });
      await writeFile(resolve(output, stem + '.png'), screenshot);
      if (operation === 'compare') {
        const original = JSON.parse(await readFile(resolve(baselineDirectory, stem + '.json'), 'utf8'));
        assert.deepEqual(controls, original, 'Control identity, semantics, styling or geometry changed: ' + stem);
        const pixels = await readFile(resolve(baselineDirectory, stem + '.png'));
        assert(screenshot.equals(pixels), 'Pixels outside the LCD changed: ' + stem);
      }
      console.log(stem + ' ' + controls.length + ' controls ' + (operation === 'record' ? 'captured' : 'matched'));
      await page.close();
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
