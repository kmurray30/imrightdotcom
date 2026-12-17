import { test, expect } from '@playwright/test';

// The browser's own rule: no sound before a tap, as on an iPhone (the other
// tests let it play: playwright.config.js).
test.use({ launchOptions: { executablePath: '/opt/pw-browsers/chromium', args: [] } });

test.describe('"Tap to open" screen', () => {
  test('shows on the first open only: not again after a reload in the same tab', async ({ page }) => {
    await page.goto('/');
    const gate = page.locator('.crt-gate');
    await expect(gate).toBeVisible();
    await gate.click();
    await expect(gate).toHaveCount(0);

    // Back after the browser dropped the page (iPhone, after a while in the background).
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
