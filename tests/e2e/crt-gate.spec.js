import { test, expect } from '@playwright/test';

// The browser's own rule: no sound before a tap, as on an iPhone (the other
// tests let it play: playwright.config.js).
test.use({ launchOptions: { executablePath: '/opt/pw-browsers/chromium', args: [] } });

test.describe('"Tap to open" screen', () => {
  test('shows on the first open, and again after a refresh', async ({ page }) => {
    await page.goto('/');
    const gate = page.locator('.crt-gate');
    await gate.click();
    await expect(gate).toHaveCount(0);
    for (let i = 0; i < 2; i++) {
      await page.reload();
      await expect(gate).toBeVisible();
      await gate.click();
      await expect(gate).toHaveCount(0);
    }
  });

  test('a refresh with the sound off does not show it', async ({ page }) => {
    await page.goto('/');
    const gate = page.locator('.crt-gate');
    await gate.click();
    await page.evaluate(() => localStorage.setItem('imright-sound-v2', 'off'));
    await page.reload();
    await expect(page.locator('.belief-input')).toBeVisible();
    await page.waitForTimeout(600);
    await expect(gate).toHaveCount(0);
  });

  test('does not come back when the browser dropped the page in the background', async ({ page }) => {
    await page.goto('/');
    const gate = page.locator('.crt-gate');
    await gate.click();
    // iPhone, after a while in the background: the page is hidden when it goes.
    await page.evaluate(() => Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }));
    await page.reload();
    await expect(page.locator('.belief-input')).toBeVisible();
    await page.waitForTimeout(600);
    await expect(gate).toHaveCount(0);
  });

  test('coming back to the tab does not bring it back', async ({ page }) => {
    await page.goto('/');
    await page.locator('.crt-gate').click();
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(700);
    await expect(page.locator('.crt-gate')).toHaveCount(0);
  });
});
