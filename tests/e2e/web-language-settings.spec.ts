import { expect, test } from '@playwright/test';

for (const mode of ['browser', 'native'] as const) {
  test(`web settings switch languages in ${mode} while the Classic LCD keeps its labels and state`, async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(`/?audio=${mode}&ui=classic`);
    const status = page.locator('.top-status-strip');
    const menu = status.locator('.app-menu summary');
    const lcd = page.getByTestId('rc505-lcd-screen');
    await page.locator('[data-panel-control="menu"]').click();
    await expect(lcd).toHaveAttribute('data-classic-screen', 'menu-root');
    const screenText = await lcd.innerText();
    await menu.click();
    await status.getByLabel('Language', { exact: true }).selectOption('zh-CN');
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
    await expect(menu).toHaveText('设置');
    await expect(status.getByTestId('start-audio')).toHaveText(mode === 'browser' ? '启动音频' : /^(启动|重试|正在连接).*音频$/);
    await expect(status.getByRole('button', { name: mode === 'browser' ? '音频 · 浏览器' : '音频 · 本机' })).toBeVisible();
    await expect(status.getByRole('checkbox', { name: '快速清轨' })).toBeChecked();
    await expect(page.getByRole('group', { name: 'LCD 分辨率' })).toHaveCount(0);
    await expect(lcd).toHaveAttribute('data-classic-screen', 'menu-root');
    await expect(lcd).toHaveText(screenText, { useInnerText: true });

    await status.getByRole('button', { name: '音频设置', exact: true }).click();
    await expect(page.getByRole('heading', { name: mode === 'browser' ? '浏览器音频设置' : '本机音频设置' })).toBeVisible();
    await expect(page.getByLabel('输出设备', { exact: true })).toBeVisible();
    if (mode === 'browser') await expect(page.getByRole('heading', { name: '录音偏移' })).toBeVisible();
    await page.reload();
    await expect(menu).toHaveText('设置');

    await menu.click();
    await status.getByLabel('界面语言', { exact: true }).selectOption('en');
    await expect(page.getByRole('group', { name: 'LCD resolution' })).toHaveCount(0);
    await expect(menu).toHaveText('SETTINGS');
  });
}
