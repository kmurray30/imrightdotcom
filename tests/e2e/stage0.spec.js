import { test, expect } from '@playwright/test';
import { signupViaApi } from './helpers/auth.js';
import { makeAdmin, seedGuestUser, seedArticle } from './helpers/db.js';
import { openMenu } from './helpers/nav.js';

test.describe('Example claims', () => {
  test('every example comes up once before any repeats, across visits', async ({ page }) => {
    await page.route('**/api/placeholder-suggestions', (route) =>
      route.fulfill({ json: { suggestions: ['Alpha claim', 'Beta claim', 'Gamma claim'] } })
    );
    // Two already seen on an earlier visit: the third is the only one left.
    await page.addInitScript(() => {
      if (!sessionStorage.getItem('seeded')) {
        sessionStorage.setItem('seeded', '1');
        localStorage.setItem('imright-examples-seen', JSON.stringify(['Alpha claim', 'Beta claim']));
      }
    });
    await page.goto('/');
    const overlay = page.locator('.belief-input-placeholder-overlay');
    await expect(overlay).toContainText('Gamma', { timeout: 15000 });
    // That round is done: the next starts again, and not with the one just shown.
    const seen = await page.evaluate(() => JSON.parse(localStorage.getItem('imright-examples-seen')));
    expect(seen).toEqual(['Alpha claim', 'Beta claim', 'Gamma claim']);
    await page.reload();
    await expect(overlay).toContainText(/Alpha|Beta/, { timeout: 15000 });
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('imright-examples-seen')).length)).toBe(1);
  });
});

test.describe('A/B tests', () => {
  test('admins see the A/B tests menu item; others do not', async ({ page }) => {
    await page.goto('/');
    await openMenu(page);
    await expect(page.getByRole('button', { name: 'A/B tests' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Writing comparison' })).toHaveCount(0);
  });

  test('an admin switches the article decode, and it sticks in this browser', async ({ page }) => {
    const { user } = await signupViaApi(page);
    await makeAdmin(user.id);
    await page.goto('/');
    await openMenu(page);
    await expect(page.getByRole('link', { name: 'Writing comparison' })).toHaveAttribute('href', /^https:\/\/claude\.ai\//);
    await page.getByRole('button', { name: 'A/B tests' }).click();
    const dialog = page.getByRole('dialog', { name: 'A/B tests' });
    await expect(dialog.getByLabel('All at once when the page opens')).toBeChecked();
    await dialog.getByLabel('Block by block as you scroll').check();
    await dialog.getByRole('button', { name: 'Done' }).click();
    await page.reload();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('imright-ab')))).toEqual({ articleDecode: 'scroll' });
  });

  // Counts the text changes on the conclusion (below the fold) for a few seconds, without scrolling.
  async function conclusionChanges(page) {
    await page.locator('.article-conclusion').waitFor();
    return page.evaluate(
      () =>
        new Promise((resolve) => {
          const el = document.querySelector('.article-conclusion');
          let count = 0;
          new MutationObserver(() => count++).observe(el, { childList: true, characterData: true, subtree: true });
          setTimeout(() => resolve(count), 4000);
        })
    );
  }

  test('by default the whole article decodes when the page opens; the scroll variant waits', async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 600 });
    const owner = await seedGuestUser();
    const article = await seedArticle({ ownerUserId: owner.id });
    await page.goto(article.url);
    expect(await conclusionChanges(page)).toBeGreaterThan(0);

    await page.evaluate(() => localStorage.setItem('imright-ab', JSON.stringify({ articleDecode: 'scroll' })));
    await page.reload();
    expect(await conclusionChanges(page)).toBe(0);
  });
});
