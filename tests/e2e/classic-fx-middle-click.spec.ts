import { expect, test } from '@playwright/test';
import { lcdScreen, startBrowserAudio } from './uiHelpers';

for (const location of ['input', 'track'] as const) {
  for (const live of [false, true]) {
    test('middle click opens the ' + location + ' FX slot without toggling in ' + (live ? 'live audio' : 'preview'), async ({ page }) => {
      await page.setViewportSize({ width: 1920, height: 1080 });
      await page.goto('/?audio=browser&ui=classic');
      if (live) await startBrowserAudio(page);
      const screen = lcdScreen(page);
      const slot = page.getByTestId(location + '-fx-slot-b');
      const edit = page.getByTestId(location + '-fx-edit-button');
      await expect(screen).toHaveAttribute('data-classic-screen', 'memory-number');
      await expect(slot).toHaveAttribute('data-fx-selected', 'false');
      await expect(slot).toHaveAttribute('data-fx-enabled', 'false');

      await slot.evaluate(element => {
        const recordDefault = (event: MouseEvent) => {
          if (event.button === 1) element.setAttribute('data-middle-' + event.type, String(event.defaultPrevented));
        };
        element.parentElement!.addEventListener('pointerdown', recordDefault);
        element.parentElement!.addEventListener('auxclick', recordDefault);
      });
      await slot.click({ button: 'middle' });
      await expect(screen).toHaveAttribute('data-classic-screen', 'editor-' + location + '-fx');
      await expect(slot).toHaveAttribute('data-fx-selected', 'true');
      await expect(slot).toHaveAttribute('data-fx-enabled', 'false');
      await expect(edit).toHaveAttribute('data-fx-layer', 'EDIT');
      await expect(slot).toHaveAttribute('data-middle-pointerdown', 'true');
      await expect(slot).toHaveAttribute('data-middle-auxclick', 'true');
      await expect(screen.getByTestId('lcd-field-type')).toHaveAttribute('aria-valuetext', 'DELAY');

      await page.getByRole('button', { name: 'Exit current page', exact: true }).click();
      await expect(screen).toHaveAttribute('data-classic-screen', 'memory-number');
      await slot.click();
      await expect(slot).toHaveAttribute('data-fx-enabled', 'true');
      await expect(slot).toHaveAttribute('data-led-on', 'true');
      await expect(screen).toHaveAttribute('data-classic-screen', 'memory-number');
      await slot.click({ button: 'middle' });
      await expect(screen).toHaveAttribute('data-classic-screen', 'editor-' + location + '-fx');
      await expect(slot).toHaveAttribute('data-fx-enabled', 'true');
      await expect(slot).toHaveAttribute('data-led-on', 'true');

      await slot.click();
      await expect(slot).toHaveAttribute('data-fx-enabled', 'false');
      await expect(slot).toHaveAttribute('data-led-on', 'false');
      await expect(screen).toHaveAttribute('data-classic-screen', 'editor-' + location + '-fx');
    });
  }
}
