// Skins: everyone gets the default skin (hacker); only admins can pick another (the /skins
// gallery, ?skin=<id>), and their pick only sticks in a browser an admin is signed in on.
import { test, expect } from '@playwright/test';
import { makeAdmin } from './helpers/db.js';
import { signupViaApi } from './helpers/auth.js';
import { openMenu } from './helpers/nav.js';

const isAdminBrowser = (page) => page.evaluate(() => localStorage.getItem('imright-skin-admin'));

test.describe('Skins', () => {
  test('a visitor gets the hacker skin, even asking for another, and no way to switch', async ({ page }) => {
    await page.goto('/?skin=classic');
    await expect(page.locator('html')).toHaveAttribute('data-skin', 'hacker');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-skin', 'hacker');

    await openMenu(page);
    await expect(page.getByRole('link', { name: 'Skins' })).toHaveCount(0);
    await page.goto('/skins');
    await expect(page.locator('.empty-state')).toHaveText('Page not found.');
  });

  test('a logged-in non-admin gets the hacker skin too', async ({ page }) => {
    await signupViaApi(page);
    await page.goto('/?skin=redstring');
    await expect(page.locator('html')).toHaveAttribute('data-skin', 'hacker');
    await openMenu(page);
    await expect(page.getByRole('link', { name: 'Skins' })).toHaveCount(0);
  });

  test('an admin can pick a skin, and it sticks in their browser', async ({ page }) => {
    const { user } = await signupViaApi(page);
    await makeAdmin(user.id);
    await page.goto('/');
    await expect.poll(() => isAdminBrowser(page)).toBe('1');

    await page.goto('/?skin=classic');
    await expect(page.locator('html')).not.toHaveAttribute('data-skin', /.+/);
    await page.goto('/');
    await expect(page.locator('html')).not.toHaveAttribute('data-skin', /.+/);

    await openMenu(page);
    await page.getByRole('link', { name: 'Skins' }).click();
    await expect(page.locator('.skins-page h1')).toHaveText('Pick a skin');
  });

  test('an admin pick is dropped once the browser is a non-admin’s', async ({ page, context }) => {
    const { user } = await signupViaApi(page);
    await makeAdmin(user.id);
    await page.goto('/?skin=classic');
    await expect.poll(() => isAdminBrowser(page)).toBe('1');
    await page.goto('/?skin=classic');
    await expect(page.locator('html')).not.toHaveAttribute('data-skin', /.+/);

    // Someone else signs in on this browser.
    await context.clearCookies();
    await signupViaApi(page);
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-skin', 'hacker');
    await expect.poll(() => isAdminBrowser(page)).toBe(null);
  });
});
