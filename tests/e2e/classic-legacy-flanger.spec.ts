import { expect, test } from '@playwright/test';
import { openClassicFxEditor, startBrowserAudio } from './uiHelpers';

test('legacy FLANGER knob works without installing official defaults; Memory lock keeps material stable', async ({ page }) => {
  // Selecting a *new* FLANGER on Classic opts in to E.LEVEL. Load an
  // actual legacy slot instead, with only its original amount.
  await page.addInitScript(() => localStorage.setItem('webrc505_top_panel', JSON.stringify({
    inputSlots: ['A', 'B', 'C', 'D'].map(id => ({
      id, type: id === 'A' ? 'FLANGER' : 'LPF', active: false, value: 35,
    })),
  })));
  await page.goto('/?audio=browser&ui=classic');
  await startBrowserAudio(page);
  await openClassicFxEditor(page, 'input');
  await expect(page.getByTestId('lcd-field-type')).toHaveAttribute('aria-valuetext', /FLANGER/);
  const knob = page.getByRole('slider', { name: 'INPUT FX selected effect value', exact: true });
  await expect(knob).toHaveAttribute('aria-disabled', 'false');
  const before = Number(await knob.getAttribute('aria-valuenow'));
  expect(before).toBe(35);
  await knob.focus(); await page.keyboard.press('ArrowUp');
  await expect(knob).toHaveAttribute('aria-valuenow', String(before + 1));
  const named = await page.evaluate(async () => {
    const { useFxPanelState } = await import('/src/composables/useFxPanelState.ts');
    return useFxPanelState('input').slots.value[0]?.namedParametersByType?.FLANGER ?? {};
  });
  expect(Object.keys(named).filter(key => key.startsWith('official_'))).toEqual([]);
  // Observe a real Memory load in this isolated Browser context only.
  await page.locator('[data-panel-control="exit"]').click();
  const changes = await page.evaluate(async () => {
    const url = performance.getEntriesByType('resource').find(entry =>
      new URL(entry.name).pathname === '/src/composables/useRc505Memory.ts')?.name;
    if (!url) throw Error('Missing mounted Memory module');
    const { useRc505Memory } = await import(url);
    const face = document.querySelector('.rc505-face')!;
    const samples: string[] = [];
    const sample = () => {
      // The busy state locks interaction but intentionally omits is-disabled.
      const button = face.querySelector('[data-testid="input-fx-slot-a"]:disabled');
      if (button) samples.push(getComputedStyle(button).opacity + ':' + getComputedStyle(button).filter);
    };
    const observer = new MutationObserver(sample);
    observer.observe(face, { subtree: true, attributes: true, attributeFilter: ['class', 'disabled'] });
    sample();
    await useRc505Memory().load(2);
    await new Promise(resolve => setTimeout(resolve, 50)); observer.disconnect();
    return samples;
  });
  expect(changes.length).toBeGreaterThan(0);
  expect(changes.every(value => value === '1:none')).toBe(true);
});
