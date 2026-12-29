import { expect, type Page } from '@playwright/test';

export async function compareModules(page: Page, version: string, device: string) {
  const shot = async (name: string) => {
    await page.screenshot({ path: 'test-results/parity/' + device + '-' + name + '-' + version + '.png',
      animations: 'disabled' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  };
  await expect(page.locator('.key').first()).toBeVisible();
  if (version.startsWith('web')) {
    const title = page.locator('.masthead h1');
    await page.evaluate(() => document.fonts.ready);
    expect(await title.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
  }
  await page.locator('.hold').click();
  await page.getByRole('group', { name: 'Кнопки аккордов' }).getByRole('button', { name: 'C', exact: true }).click();
  await shot('harp');
  await page.getByRole('button', { name: 'Арпеджиатор', exact: true }).click();
  await page.getByRole('button', { name: 'Удерживать ноты арпеджиатора' }).click();
  await page.locator('.string').first().click();
  await shot('arp');
  await page.locator('#lower-window .module-choice').click();
  await page.locator('#lower-module-options [data-kind="pulse"]').click();
  await shot('euclidean');
  await page.locator('#instrument-pads-view').click();
  await expect(page.locator('#lower-window')).toBeHidden();
  await expect(page.locator('.padboard-pad:visible')).toHaveCount(64);
  await page.locator('#padboard-retrigger-toggle').click();
  await shot('drum');
  await page.locator('[data-pad-layout="bank"]').click();
  await shot('bank');
  await page.locator('[data-pad-mode="chord"]').click();
  await shot('chord');
  for (const rect of await page.locator('.padboard-pad:visible').evaluateAll(nodes =>
    nodes.map(n => n.getBoundingClientRect().toJSON()))) {
    expect(rect.bottom).toBeLessThanOrEqual(page.viewportSize()!.height + 1);
    expect(rect.width).toBeGreaterThan(20);
  }
  await page.locator('#instrument-score-view').click();
  await expect(page.locator('#lower-window')).toBeVisible();
}
