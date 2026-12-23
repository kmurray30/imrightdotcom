// Making an article, and rerolling one, are background tasks (client/src/tasks/): leaving the page
// doesn't stop them; the corner shows them, and the page that started one shows its card again.
import { test, expect } from '@playwright/test';
import { seedGuestUser, seedArticle } from './helpers/db.js';
import { signupViaApi } from './helpers/auth.js';

/** Swaps out EventSource: each run's stream plays its script (ms after it opens -> event). */
async function scriptStreams(page, scripts) {
  await page.addInitScript((runs) => {
    window.__imrightCaseTotalMs = 2400; // a couple of seconds, not a real run's half a minute
    window.EventSource = class {
      constructor(url) {
        const script = runs[url.split('/').pop()] ?? [];
        this.timers = script.map(([at, event]) => setTimeout(() => this.onmessage?.({ data: JSON.stringify(event) }), at));
      }
      close() {
        this.timers.forEach(clearTimeout);
      }
    };
  }, scripts);
}

const stages = (upTo) =>
  Array.from({ length: upTo }, (_, i) => [
    [200 + i * 250, { type: 'progress', step: i + 1 }],
    [300 + i * 250, { type: 'stepComplete', step: i + 1, detail: { count: 3 } }],
  ]).flat();

async function goToHistory(page) {
  await page.locator('.site-nav-toggle').click();
  await page.locator('.site-nav-dropdown').getByRole('link', { name: 'History' }).click();
  await expect(page).toHaveURL(/\/history$/);
}

test('a new article keeps going when the reader leaves: the corner shows it, then opens it', async ({ page }) => {
  const owner = await seedGuestUser();
  const article = await seedArticle({ ownerUserId: owner.id, claim: 'background task fixture claim' });
  await scriptStreams(page, {
    'bg-run': [...stages(6), [4500, { type: 'ready', articleId: article.id, url: article.url }]],
  });
  await page.route('**/api/run', (route) => route.fulfill({ json: { runId: 'bg-run' } }));

  await page.goto('/');
  await page.locator('.belief-input').fill('pigeons are government surveillance drones');
  await page.getByRole('button', { name: 'Go', exact: true }).click();
  await expect(page.locator('.case-builder')).toBeVisible();
  // While the card shows it, it's not in the corner too.
  await expect(page.locator('.bg-task')).toHaveCount(0);

  await goToHistory(page);
  const task = page.locator('.bg-task');
  await expect(task).toContainText('Building your case');
  await expect(task).toContainText('pigeons are government surveillance drones');

  await expect(page.locator('.bg-task.is-ready')).toContainText('You were right', { timeout: 10000 });
  await page.locator('.bg-task').getByRole('button', { name: 'Open' }).click();
  await expect(page).toHaveURL(new RegExp(`${article.url}$`));
  await expect(page.locator('.bg-task')).toHaveCount(0);
});

test('going back to the home page shows the run’s card again, where it is', async ({ page }) => {
  // Two stages' results: the third step waits for its own, so the card holds at two.
  await scriptStreams(page, { 'back-run': stages(2) });
  await page.route('**/api/run', (route) => route.fulfill({ json: { runId: 'back-run' } }));

  await page.goto('/');
  await page.locator('.belief-input').fill('pigeons are government surveillance drones');
  await page.getByRole('button', { name: 'Go', exact: true }).click();
  await expect(page.locator('.case-step.is-done')).toHaveCount(2, { timeout: 5000 });

  await goToHistory(page);
  await expect(page.locator('.bg-task')).toContainText('Building your case');
  // A run this young (under 1.5 s) shows its card from the start, not where it is.
  await page.waitForTimeout(1500);
  await page.locator('.bg-task-main').click();
  await expect(page).toHaveURL(/\/$/);
  // The card again, with the steps it had already stamped, and the claim in the box.
  await expect(page.locator('.case-builder')).toBeVisible();
  await expect(page.locator('.case-step.is-restored').first()).toBeVisible();
  await expect(page.locator('.belief-input')).toHaveValue('pigeons are government surveillance drones');
  await expect(page.locator('.bg-task')).toHaveCount(0);
});

test('an article’s owner can reroll it: the card shows the run, it carries on away from the page, and the new version shows', async ({
  page,
}) => {
  const { user } = await signupViaApi(page);
  const article = await seedArticle({ ownerUserId: user.id, claim: 'reroll fixture claim' });
  await page.goto(article.url);
  const original = await (await page.request.get(`/api/articles/${article.id}`)).json();

  await scriptStreams(page, {
    'reroll-run': [...stages(6), [6000, { type: 'ready', articleId: article.id, url: article.url }]],
  });
  let started = 0;
  let startedAt = Infinity;
  await page.route(`**/api/articles/${article.id}/regenerate`, (route) => {
    started += 1;
    startedAt = Date.now();
    route.fulfill({ status: 202, json: { runId: 'reroll-run', regeneration: { status: 'running', runId: 'reroll-run' } } });
  });
  // The new version, once the run's done (its stream says ready at 6 s).
  await page.route(`**/api/articles/${article.id}`, (route) =>
    route.fulfill({
      json:
        Date.now() - startedAt > 5500
          ? { article: { ...original.article, updatedAt: new Date().toISOString(), articleData: { ...original.article.articleData, headline: 'A Rerolled Headline' } } }
          : original,
    })
  );
  await page.reload();

  await page.getByRole('button', { name: 'Regenerate article' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Whole article' }).click();
  expect(started).toBe(1);
  await expect(page.locator('.reroll-card .case-builder')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Regenerating…' })).toBeDisabled();

  // Away from the page, it's in the corner.
  await goToHistory(page);
  await expect(page.locator('.bg-task')).toContainText('Rerolling');
  await page.goBack();
  await expect(page.locator('.reroll-card .case-builder')).toBeVisible();
  await expect(page.locator('.bg-task')).toHaveCount(0);

  await expect(page.locator('.toast')).toHaveText('Article regenerated', { timeout: 15000 });
  await expect(page.locator('.article-headline')).toHaveText('A Rerolled Headline');
  await expect(page.locator('.reroll-card')).toHaveCount(0);
});
