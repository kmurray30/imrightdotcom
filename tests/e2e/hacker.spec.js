// The Hacker skin's CRT effects (client/src/skins/crt/).
import { test, expect } from '@playwright/test';
import { makeAdmin } from './helpers/db.js';
import { signupViaApi } from './helpers/auth.js';

test.describe('Hacker skin', () => {
  test('admins get a debug button that fires the colour pop at once; others do not', async ({ page }) => {
    await page.goto('/?skin=hacker');
    await expect(page.locator('.site-header')).toBeVisible();
    await expect(page.locator('.crt-debug-pop')).toHaveCount(0);

    const { user } = await signupViaApi(page);
    await makeAdmin(user.id);
    await page.goto('/?skin=hacker');
    const button = page.locator('.crt-debug-pop');
    await expect(button).toBeVisible();

    await button.click();
    await expect(page.locator('.crt-fx.is-smack')).toHaveCount(1);
    await expect(page.locator('.crt-fx .crt-static')).toHaveCount(1);
    // ...and it cleans up after itself.
    await expect(page.locator('.crt-fx')).toHaveCount(0, { timeout: 3000 });
  });
});
