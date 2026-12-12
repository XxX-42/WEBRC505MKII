import { expect, test } from '@playwright/test';

test('Native always mounts one wiring desk without a reload, including old bookmarks', async ({ page }) => {
  let navigations = 0;
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++;
  });
  const desk = '/?audio=native&ui=classic&wiring=1';
  const entries = [
    ['/?audio=native&ui=classic', desk],
    [desk, desk],
    ['/?audio=native&ui=classic&wiring=0&zoom=90#panel', desk + '&zoom=90#panel'],
    ['/', desk],
  ] as const;
  for (const [index, [source, expected]] of entries.entries()) {
    await page.goto(source);
    await expect(page).toHaveURL(expected);
    await expect(page.getByTestId('wiring-scene')).toHaveCount(1);
    await expect(page.getByTestId('rc505-physical-face')).toHaveCount(1);
    expect(navigations).toBe(index + 1);
  }
});

test('Browser keeps its selected layout', async ({ page }) => {
  await page.goto('/?audio=browser&ui=classic');
  await expect(page.getByTestId('rc505-physical-face')).toHaveCount(1);
  await expect(page.getByTestId('wiring-scene')).toHaveCount(0);
  await page.goto('/?audio=browser&ui=classic&wiring=1');
  await expect(page.getByTestId('wiring-scene')).toHaveCount(1);
});
