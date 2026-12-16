// Loading: no blank screen and no bare "Loading…" while a page comes in. index.html paints the
// header and a skeleton of the page before the app's script has run, and the app shows skeletons
// while its data loads. Also: the site's files go out compressed, the API's responses don't.
import { test, expect } from '@playwright/test';
import { seedGuestUser, seedArticle, makeAdmin } from './helpers/db.js';
import { signupViaApi } from './helpers/auth.js';

// Holds a request open until the test ends: what the page shows while it waits.
const never = () => new Promise(() => {});

test.describe('Loading', () => {
  test('before the app script runs, the home page already shows the header, the hero and a skeleton feed', async ({
    page,
  }) => {
    await page.route('**/assets/index-*.js', never);
    await page.goto('/', { waitUntil: 'commit' });

    await expect(page.locator('.site-header .site-logo')).toHaveText('imright.com');
    await expect(page.locator('.hero .tagline')).toContainText('State any belief.');
    await expect(page.locator('.article-grid.is-skeleton .skeleton-card')).toHaveCount(6);
    await expect(page.locator('.skeleton-card').first()).toBeVisible();
    // Only the home page's shape shows.
    await expect(page.locator('.skeleton-article')).toBeHidden();
  });

  test('before the app script runs, an article link shows an article-shaped skeleton', async ({ page }) => {
    const owner = await seedGuestUser();
    const article = await seedArticle({ ownerUserId: owner.id, isPublic: true });
    await page.route('**/assets/index-*.js', never);
    await page.goto(article.url, { waitUntil: 'commit' });

    await expect(page.locator('.skeleton-article')).toBeVisible();
    await expect(page.locator('.skeleton-article .skeleton-hero')).toBeVisible();
    await expect(page.locator('.hero')).toBeHidden();
  });

  test('while the feed loads the app shows skeleton cards, then the real ones; never "Nothing here yet"', async ({
    page,
  }) => {
    const owner = await seedGuestUser();
    await seedArticle({ ownerUserId: owner.id, claim: 'skeletons give way to real cards', isPublic: true });
    let release;
    const held = new Promise((resolve) => (release = resolve));
    await page.route('**/api/discover?**', async (route) => {
      await held;
      await route.continue();
    });
    await page.goto('/');

    await expect(page.locator('.belief-input')).toBeVisible(); // the app has taken over
    await expect(page.locator('.skeleton-card').first()).toBeVisible();
    await expect(page.getByText('Nothing here yet.')).toHaveCount(0);

    release();
    await expect(page.locator('.article-card:not(.skeleton-card)').first()).toBeVisible();
    await expect(page.locator('.skeleton-card')).toHaveCount(0);
  });

  test('the home page uses the feed index.html already asked for, instead of asking twice', async ({ page }) => {
    const discoverRequests = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/discover') discoverRequests.push(request.url());
    });
    await page.goto('/');
    await expect(page.locator('.article-card:not(.skeleton-card), .empty-state').first()).toBeVisible();
    await page.waitForTimeout(300);
    expect(discoverRequests).toHaveLength(1);
  });

  test('while an article loads the app shows its skeleton, not "Loading…"', async ({ page }) => {
    const owner = await seedGuestUser();
    const article = await seedArticle({ ownerUserId: owner.id, isPublic: true });
    await page.goto('/');
    await expect(page.locator('.belief-input')).toBeVisible();
    await page.route(`**/api/articles/${article.id}`, never);
    await page.evaluate((url) => {
      window.history.pushState({}, '', url);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, article.url);

    await expect(page.locator('.skeleton-article')).toBeVisible();
    await expect(page.getByText('Loading…')).toHaveCount(0);
  });

  test("the site's files are sent compressed, and the API's responses are not", async ({ request }) => {
    const html = await request.get('/', { headers: { 'Accept-Encoding': 'gzip' } });
    expect(html.headers()['content-encoding']).toBe('gzip');
    const script = (await html.text()).match(/src="(\/assets\/index-[^"]+\.js)"/)[1];
    const js = await request.get(script, { headers: { 'Accept-Encoding': 'gzip' } });
    expect(js.headers()['content-encoding']).toBe('gzip');

    const api = await request.get('/api/discover?seed=x&sort=new&cursor=0', { headers: { 'Accept-Encoding': 'gzip' } });
    expect(api.headers()['content-encoding']).toBeUndefined();
  });
});

test.describe('Article page details', () => {
  test('shows when the article was first made, in the byline', async ({ page }) => {
    const owner = await seedGuestUser();
    const article = await seedArticle({ ownerUserId: owner.id, isPublic: true });
    await page.goto(article.url);

    const time = page.locator('.article-byline time.article-generated-at');
    await expect(time).toBeVisible();
    expect(new Date(await time.getAttribute('datetime')).getTime()).toBe(new Date(article.createdAt).getTime());
  });

  test("Red String's margin notes are only on the home page", async ({ page }) => {
    const owner = await seedGuestUser();
    const article = await seedArticle({ ownerUserId: owner.id, isPublic: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    // Only admins can pick a skin.
    const { user } = await signupViaApi(page);
    await makeAdmin(user.id);
    await page.goto('/');
    await expect.poll(() => page.evaluate(() => localStorage.getItem('imright-skin-admin'))).toBe('1');
    await page.goto(`${article.url}?skin=redstring`);
    await expect(page.locator('html')).toHaveAttribute('data-skin', 'redstring');
    await expect(page.locator('.article-headline')).toBeVisible();

    const notes = await page.evaluate(() =>
      ['.app-main', '.article-page'].flatMap((selector) =>
        ['::before', '::after'].map((pseudo) => getComputedStyle(document.querySelector(selector), pseudo).content)
      )
    );
    expect(notes.every((content) => content === 'none' || content === 'normal')).toBe(true);
  });
});

test.describe('Open tabs follow deploys', () => {
  async function openArticleThenGoHome(page, { liveVersion } = {}) {
    const owner = await seedGuestUser();
    const article = await seedArticle({ ownerUserId: owner.id, isPublic: true });
    if (liveVersion) {
      // As if a deploy landed while this tab was open: the server now says another build is live.
      await page.route('**/api/articles/*/comments**', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, headers: { ...response.headers(), 'x-app-version': liveVersion } });
      });
    }
    const comments = page.waitForResponse((response) => response.url().includes('/comments'));
    await page.goto(article.url);
    await comments;
    await page.evaluate(() => (window.__sameDocument = true));
    await page.locator('.site-logo').click();
    await expect(page).toHaveURL('/');
    await expect(page.locator('.article-grid:not(.is-skeleton)')).toBeVisible();
    return page.evaluate(() => window.__sameDocument === true);
  }

  test('a tab on the live build changes pages in place', async ({ page }) => {
    expect(await openArticleThenGoHome(page)).toBe(true);
  });

  test('a tab still running an older build loads the next page fresh, picking up the new build', async ({ page }) => {
    expect(await openArticleThenGoHome(page, { liveVersion: 'index-aNewerBuild.js' })).toBe(false);
  });

  test('the API says which build is live', async ({ page }) => {
    const response = await page.request.get('/api/version');
    const { version } = await response.json();
    expect(version).toMatch(/^index-[\w-]+\.js$/);
    expect(response.headers()['x-app-version']).toBe(version);
  });
});
