// A new article opens while it's still being written (articleData.writing): its page fills in as the
// sections are finished, without starting afresh.
import { test, expect } from '@playwright/test';
import { buildFixtureArticleData, seedArticle, seedGuestUser, uniqueSlug } from './helpers/db.js';
import { signupViaApi } from './helpers/auth.js';
import { createArticle, markArticleUnfinished, mergeArticleData, replaceArticleData } from '../../server/data/articles.js';

const claim = 'geese are running a protection racket';

async function seedHalfWritten(ownerUserId) {
  const whole = buildFixtureArticleData({ slug: uniqueSlug('writing'), claim, withImages: false, withCounterarguments: false });
  const { sections, conclusion, ...top } = whole;
  const row = await createArticle({ ownerUserId, claimText: claim, articleData: { ...top, sections: [], writing: true }, isPublic: false });
  return { id: row.id, whole };
}

test('the rest of the article arrives while the page is open', async ({ page }) => {
  const { user } = await signupViaApi(page);
  const { id, whole } = await seedHalfWritten(user.id);
  await page.goto(`/a/${id}`);

  await expect(page.locator('h1.article-headline')).toHaveText(whole.headline);
  await expect(page.locator('.article-intro')).toBeVisible();
  await expect(page.locator('.article-section')).toHaveCount(0);
  await expect(page.locator('.article-writing')).toBeVisible();
  // Nothing to reroll or discuss yet.
  await expect(page.getByRole('button', { name: 'Regenerate article' })).toHaveCount(0);
  await expect(page.locator('.article-read-time')).toHaveCount(0);
  await expect(page.locator('#comments')).toHaveCount(0);
  await page.locator('article.article-body').evaluate((el) => (el.dataset.same = 'yes'));

  await mergeArticleData(id, { sections: whole.sections.slice(0, 1) });
  await expect(page.locator('.article-section')).toHaveCount(1);
  await expect(page.locator('.article-section h2').first()).toHaveText(whole.sections[0].heading);
  await expect(page.locator('.article-writing')).toBeVisible();

  await replaceArticleData(id, whole);
  await expect(page.locator('.article-section')).toHaveCount(2);
  await expect(page.locator('.article-conclusion')).toContainText('The only question left');
  await expect(page.locator('.article-section .article-paragraph').last()).toContainText('no going back');
  await expect(page.locator('.article-writing')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Regenerate article' })).toBeVisible();
  await expect(page.locator('#comments')).toBeVisible();
  // The same page all along: it didn't start again.
  await expect(page.locator('article.article-body')).toHaveAttribute('data-same', 'yes');
});

test('an article that broke down half-way says so, and its owner can reroll it', async ({ page }) => {
  const { user } = await signupViaApi(page);
  const { id } = await seedHalfWritten(user.id);
  await page.goto(`/a/${id}`);
  await expect(page.locator('.article-writing')).toBeVisible();
  await markArticleUnfinished(id);
  await expect(page.locator('.article-writing-failed')).toBeVisible();
  await expect(page.locator('.article-writing')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Regenerate article' })).toBeVisible();
});

test('a finished article is never marked unfinished', async ({ page }) => {
  const owner = await seedGuestUser();
  const article = await seedArticle({ ownerUserId: owner.id });
  await markArticleUnfinished(article.id);
  await page.goto(article.url);
  await expect(page.locator('.article-conclusion')).toBeVisible();
  await expect(page.locator('.article-writing-failed')).toHaveCount(0);
});
