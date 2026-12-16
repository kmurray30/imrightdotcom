// Admin-only Workshop: a workbench where each pipeline stage runs on its own, beside the source
// article's original output. This sandboxed test environment can't reach the real xAI API or
// Wikipedia, so a stage's actual completion is never asserted on; only the admin gating, the
// DB-backed wiring and stage rules, and pre-seeded workbenches are.
import { test, expect } from '@playwright/test';
import {
  seedGuestUser,
  seedArticle,
  seedDebugData,
  seedWorkshopRun,
  makeAdmin,
  markWorkshopStageRunning,
} from './helpers/db.js';
import { signupViaApi } from './helpers/auth.js';
import { openMenu } from './helpers/nav.js';
import { currentSystemPrompts } from '../../pipeline/workshop/prompts.js';

const LLM_CONFIG = { provider: 'xai', model: 'grok-4-1-fast-non-reasoning', systemPrompt: 'fixture prompt' };

const stageSection = (page, key) => page.locator(`.bench-stage[data-stage="${key}"]`);

async function asAdmin(page) {
  const { user } = await signupViaApi(page);
  await makeAdmin(user.id);
  return user;
}

test.describe('Workshop (admin-only)', () => {
  test('typing a source article id looks it up once, when the id is complete', async ({ page }) => {
    const owner = await seedGuestUser();
    const article = await seedArticle({ ownerUserId: owner.id });
    await seedDebugData(article.id);
    await asAdmin(page);

    const lookups = [];
    page.on('request', (request) => {
      if (request.url().includes('/api/workshop/defaults')) lookups.push(new URL(request.url()).search);
    });
    await page.goto('/workshop');
    await expect.poll(() => lookups.length).toBe(1);

    await page.getByPlaceholder('Article id').pressSequentially(article.id);
    await expect(stageSection(page, 'tabloid').locator('.bench-col-title', { hasText: 'Original article' })).toBeVisible();
    expect(lookups).toEqual(['', `?sourceArticleId=${article.id}`]);
  });

  test('a guest gets the generic not-found treatment for the page and the API', async ({ page }) => {
    await page.goto('/workshop');
    await expect(page.locator('.empty-state')).toHaveText('Page not found.');

    const response = await page.request.get('/api/workshop/runs');
    expect(response.status()).toBe(404);
  });

  test('a logged-in non-admin gets the same not-found treatment, and sees no Workshop links', async ({ page }) => {
    const owner = await seedGuestUser();
    const article = await seedArticle({ ownerUserId: owner.id });
    await signupViaApi(page);

    await page.goto(article.url);
    await expect(page.locator('a.workshop-debug-link')).toHaveCount(0);
    await openMenu(page);
    await expect(page.getByRole('link', { name: 'Workshop' })).toHaveCount(0);

    await page.goto('/workshop');
    await expect(page.locator('.empty-state')).toHaveText('Page not found.');

    const response = await page.request.get('/api/workshop/runs');
    expect(response.status()).toBe(404);
  });

  test('an admin sees the Workshop nav link and the "Open in Workshop" article link', async ({ page }) => {
    const owner = await seedGuestUser();
    const article = await seedArticle({ ownerUserId: owner.id });
    await asAdmin(page);

    await page.goto(article.url);
    await page.getByRole('button', { name: 'More options' }).click();
    const experimentLink = page.locator('a.workshop-debug-link');
    await expect(experimentLink).toBeVisible();
    await expect(experimentLink).toHaveAttribute('href', `/workshop?sourceArticleId=${article.id}`);

    await openMenu(page);
    await expect(page.getByRole('link', { name: 'Workshop', exact: true })).toBeVisible();
  });

  test('a workbench from a new claim starts at the Conspirator: later stages need their input first', async ({ page }) => {
    await asAdmin(page);

    await page.goto('/workshop');
    await page.getByPlaceholder("e.g. birds aren't real").fill('workshop e2e fixture claim');
    await expect(stageSection(page, 'conspirator').getByRole('button', { name: 'Run Conspirator' })).toBeEnabled();
    await expect(stageSection(page, 'citations').getByRole('button', { name: 'Run Citations' })).toBeDisabled();
    await expect(stageSection(page, 'tabloid')).toContainText('Run Citations first.');
    await expect(page.locator('.bench-col-title', { hasText: 'Original article' })).toHaveCount(0);

    const created = await page.request.post('/api/workshop/runs', { data: { claimText: 'workshop e2e fixture claim' } });
    expect(created.status()).toBe(201);
    const { run } = await created.json();
    expect(run.status).toBe('idle');

    const tooEarly = await page.request.post(`/api/workshop/runs/${run.id}/stages/tabloid`, { data: LLM_CONFIG });
    expect(tooEarly.status()).toBe(400);
    expect((await tooEarly.json()).error).toBe('missing_input');

    const started = await page.request.post(`/api/workshop/runs/${run.id}/stages/conspirator`, { data: LLM_CONFIG });
    expect(started.status()).toBe(202);
    const { run: polled } = await (await page.request.get(`/api/workshop/runs/${run.id}`)).json();
    // The real xAI API is out of reach here, so the stage may already have failed; never stuck idle.
    expect(['running', 'error']).toContain(polled.status);
    expect(['running', 'error']).toContain(polled.stageState.stages.conspirator.status);
  });

  test('an article with no saved pipeline data has no original to run later stages on', async ({ page }) => {
    const owner = await seedGuestUser();
    const article = await seedArticle({ ownerUserId: owner.id }); // no debug data seeded
    await asAdmin(page);

    await page.goto(`/workshop?sourceArticleId=${article.id}`);
    await expect(page.locator('.form-error')).toContainText('no saved pipeline data');
    await expect(stageSection(page, 'tabloid').getByRole('button', { name: 'Run Tabloid Generator' })).toBeDisabled();

    const { run } = await (await page.request.post('/api/workshop/runs', { data: { sourceArticleId: article.id } })).json();
    expect(run.claimText).toBe(article.claimText);
    const response = await page.request.post(`/api/workshop/runs/${run.id}/stages/tabloid`, { data: LLM_CONFIG });
    expect(response.status()).toBe(400);
    expect((await response.json()).error).toBe('missing_input');
  });

  test("a stage can run on the original article's output from the stage before", async ({ page }) => {
    const owner = await seedGuestUser();
    const article = await seedArticle({ ownerUserId: owner.id, claim: 'the government controls the weather' });
    await seedDebugData(article.id, {
      slug: article.articleData.slug,
      extracted: { 'government weather': [{ link: 'https://example.com', title: 'Example', content: 'x', rank: 1 }] },
    });
    await asAdmin(page);

    await page.goto(`/workshop?sourceArticleId=${article.id}`);
    const tabloid = stageSection(page, 'tabloid');
    await expect(tabloid).toContainText("Runs on the original article's citations.");
    await expect(tabloid.getByRole('button', { name: 'Run Tabloid Generator' })).toBeEnabled();

    const { run } = await (await page.request.post('/api/workshop/runs', { data: { sourceArticleId: article.id } })).json();
    const response = await page.request.post(`/api/workshop/runs/${run.id}/stages/tabloid`, { data: LLM_CONFIG });
    expect(response.status()).toBe(202);
  });

  test('only one stage of a workbench runs at a time', async ({ page }) => {
    const admin = await asAdmin(page);
    const run = await seedWorkshopRun({ createdByUserId: admin.id, startStage: null, stageConfig: {}, resultData: null });
    await markWorkshopStageRunning(run.id, 'conspirator');

    const response = await page.request.post(`/api/workshop/runs/${run.id}/stages/conspirator`, { data: LLM_CONFIG });
    expect(response.status()).toBe(409);
    expect((await response.json()).error).toBe('stage_running');

    await page.goto(`/workshop/${run.id}`);
    await expect(stageSection(page, 'conspirator')).toContainText('Running.');
    await expect(stageSection(page, 'conspirator').getByRole('button', { name: 'Running…' })).toBeDisabled();
  });

  test('a running stage shows what it has written so far, in order, the rest still to come', async ({ page }) => {
    const owner = await seedGuestUser();
    const article = await seedArticle({ ownerUserId: owner.id });
    const sections = [1, 2, 3].map((n) => ({ heading: `Original section ${n}`, paragraphs: [{ text: 'p' }] }));
    await seedDebugData(article.id, {
      slug: article.articleData.slug,
      tabloidRawOutput: JSON.stringify({ article: { headline: 'Original headline', intro: 'i', sections, conclusion: 'c' } }),
    });
    const admin = await asAdmin(page);
    const run = await seedWorkshopRun({ createdByUserId: admin.id, sourceArticleId: article.id, claimText: article.claimText, startStage: null, stageConfig: {}, resultData: null });
    await markWorkshopStageRunning(run.id, 'tabloid');

    // No real LLM here: the server's live output (from the streaming response) is stood in for.
    const live = { problem: '', thesis: 'Birds are drones.', headline: 'Your Bird Feeder Is a Charging Dock', intro: ['First line.'], sections: [{ heading: 'Workbench section 1', paragraphs: ['Half a sen'] }], conclusion: [] };
    await page.route(`**/api/workshop/runs/${run.id}`, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({ response, json: { ...body, live: { stage: 'tabloid', output: live } } });
    });

    await page.goto(`/workshop/${run.id}`);
    const current = stageSection(page, 'tabloid').locator('.workshop-compare-cell.is-current');
    await expect(current.filter({ hasText: 'Your Bird Feeder Is a Charging Dock' })).toBeVisible();
    await expect(current.filter({ hasText: 'Birds are drones.' })).toBeVisible();
    await expect(current.filter({ hasText: 'Half a sen' })).toBeVisible();
    // Sections 2 and 3 and the conclusion haven't been written yet.
    await expect(current.locator('.is-writing')).toHaveCount(4);
  });

  test('rebuttals the model wrote as lists, not text, still show (they used to blank the page)', async ({ page }) => {
    const owner = await seedGuestUser();
    const article = await seedArticle({ ownerUserId: owner.id });
    await seedDebugData(article.id, {
      slug: article.articleData.slug,
      tabloidRawOutput: JSON.stringify({ article: { headline: 'H', sections: [{ heading: 'A section', paragraphs: ['p'] }] } }),
    });
    const admin = await asAdmin(page);
    const run = await seedWorkshopRun({
      createdByUserId: admin.id,
      sourceArticleId: article.id,
      claimText: article.claimText,
      startStage: null,
      stageConfig: {},
      resultData: {
        slug: 'workshop-fixture-run',
        counterarguerRawOutput: '--- Section 0: A section ---\n{"blurb":"Nope.","analysis":["First paragraph.","Second paragraph."]}',
      },
      stageState: { seq: 1, stages: { counterarguer: { status: 'done', output: { seq: 1, inputFrom: 'original', inputSeq: 0, model: 'grok-test', provider: 'xai', systemPrompt: 'edited' } } } },
    });

    await page.goto(`/workshop/${run.id}`);
    const current = stageSection(page, 'counterarguer').locator('.workshop-compare-cell.is-current');
    await expect(current.filter({ hasText: 'Second paragraph.' })).toBeVisible();
    await expect(page.locator('h1')).toHaveText('Workshop');
  });

  test('a stage whose output cannot be shown says so, and the rest of the page still works', async ({ page }) => {
    const admin = await asAdmin(page);
    const run = await seedWorkshopRun({ createdByUserId: admin.id, startStage: null, stageConfig: {}, resultData: null });
    await markWorkshopStageRunning(run.id, 'conspirator');
    // A live output of the wrong shape (no server sends this; it stands for any render failure).
    await page.route(`**/api/workshop/runs/${run.id}`, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({ response, json: { ...body, live: { stage: 'conspirator', output: { angles: 'not a list' } } } });
    });
    await page.goto(`/workshop/${run.id}`);
    await expect(stageSection(page, 'conspirator')).toContainText("This stage couldn't be shown");
    await expect(stageSection(page, 'tabloid').locator('h2')).toHaveText('Tabloid Generator');
  });

  test("a workbench shows each stage's output beside the original's, and flags output made from a replaced input", async ({ page }) => {
    const owner = await seedGuestUser();
    const article = await seedArticle({ ownerUserId: owner.id });
    const articleJson = (headline) => JSON.stringify({ article: { headline, intro: 'i', sections: [{ heading: 'h', paragraphs: [{ text: 'p' }] }], conclusion: 'c' } });
    await seedDebugData(article.id, {
      slug: article.articleData.slug,
      conspiracy: { angles: [{ argument: 'Original angle', search_queries: ['q'] }], search_queries: ['q'] },
      extracted: { q: [{ link: 'https://example.com/a', title: 'Original citation' }] },
      tabloidRawOutput: articleJson('Original headline'),
    });
    const admin = await asAdmin(page);
    const done = (seq, inputFrom, inputSeq = 0) => ({ status: 'done', output: { seq, inputFrom, inputSeq, model: 'grok-test', provider: 'xai', systemPrompt: 'edited' } });
    const run = await seedWorkshopRun({
      createdByUserId: admin.id,
      sourceArticleId: article.id,
      claimText: article.claimText,
      startStage: null,
      stageConfig: {},
      resultData: {
        slug: 'workshop-fixture-run',
        extracted: { q2: [{ link: 'https://example.com/b', title: 'Workbench citation' }] },
        tabloidRawOutput: articleJson('Workbench headline'),
      },
      // The tabloid was made from citations seq 1; the citations have since been run again (seq 3).
      stageState: { seq: 3, stages: { citations: done(3, 'original'), tabloid: done(2, 'run', 1) } },
    });

    await page.goto(`/workshop/${run.id}`);
    const tabloid = stageSection(page, 'tabloid');
    await expect(tabloid.locator('.workshop-compare-cell').filter({ hasText: 'Original headline' })).toBeVisible();
    await expect(tabloid.locator('.workshop-compare-cell.is-current').filter({ hasText: 'Workbench headline' })).toBeVisible();
    await expect(tabloid.locator('.bench-stale')).toContainText('Made from an earlier citations output');
    await expect(tabloid).toContainText("Runs on this workbench's citations.");
    await expect(tabloid.getByRole('button', { name: 'Run Tabloid Generator again' })).toBeEnabled();

    // The conspirator never ran here: its workbench column says so, beside the original's angles.
    const conspirator = stageSection(page, 'conspirator');
    await expect(conspirator).toContainText('Original angle');
    await expect(conspirator.locator('.workshop-compare-cell.is-current').first()).toHaveText('Not run yet');
    await expect(stageSection(page, 'citations').locator('.bench-stale')).toHaveCount(0);
  });

  test("replacing the live article puts the workbench's article on it, and makes it the new original", async ({ page }) => {
    const owner = await seedGuestUser();
    const article = await seedArticle({ ownerUserId: owner.id });
    const articleJson = (headline, heading) =>
      JSON.stringify({ article: { headline, intro: 'Intro.', sections: [{ heading, paragraphs: ['See [the source](1).'] }], conclusion: 'End.' } });
    await seedDebugData(article.id, {
      slug: article.articleData.slug,
      extracted: { q: [{ link: 'https://example.com/a', title: 'Original citation' }] },
      tabloidRawOutput: articleJson('Original headline', 'Original section'),
      counterarguerRawOutput: '--- Section 0: Original section ---\n{"blurb":"Old.","analysis":"Old rebuttal."}',
    });
    const admin = await asAdmin(page);
    const run = await seedWorkshopRun({
      createdByUserId: admin.id,
      sourceArticleId: article.id,
      claimText: article.claimText,
      startStage: null,
      stageConfig: {},
      resultData: {
        slug: 'workshop-fixture-run',
        tabloidRawOutput: articleJson('The Workbench Headline Goes Live', 'Workbench section'),
        tabloidCitations: [{ link: 'https://example.com/new', archiveLink: null, title: 'Workbench citation' }],
        counterarguerRawOutput: '--- Section 0: Workbench section ---\n{"threat":"Fake expert alert","type":"Fake Expert","severity":"critical","blurb":"New zinger.","analysis":"New rebuttal."}',
      },
      stageState: {
        seq: 2,
        stages: {
          tabloid: { status: 'done', output: { seq: 1, inputFrom: 'original', inputSeq: 0, model: 'grok-test', provider: 'xai', systemPrompt: 'edited' } },
          counterarguer: { status: 'done', output: { seq: 2, inputFrom: 'run', inputSeq: 1, model: 'grok-test', provider: 'xai', systemPrompt: 'edited' } },
        },
      },
    });

    await page.goto(`/workshop/${run.id}`);
    const publish = page.locator('.bench-publish');
    await expect(publish).toContainText('its article and rebuttals');
    await publish.getByRole('button', { name: 'Replace the live article' }).click();
    await publish.getByRole('button', { name: 'Yes, replace it' }).click();
    await expect(publish.locator('.bench-published')).toContainText('Done: this is what the live article shows', { timeout: 30_000 });
    // The left column is now the published version.
    await expect(stageSection(page, 'tabloid').locator('.workshop-compare-cell:not(.is-current)').filter({ hasText: 'The Workbench Headline Goes Live' })).toBeVisible();

    const live = await (await page.request.get(`/api/articles/${article.id}`)).json();
    const data = (live.article ?? live).articleData;
    expect(data.headline).toBe('The Workbench Headline Goes Live');
    expect(data.citations).toEqual([{ id: 1, link: 'https://example.com/new', archiveLink: null, title: 'Workbench citation' }]);
    expect(data.counterarguments).toEqual([
      { threat: 'Fake expert alert', type: 'Fake Expert', severity: 'critical', blurb: 'New zinger.', analysis: 'New rebuttal.' },
    ]);
    expect(data.slug).not.toBe(article.articleData.slug);
  });

  test("shows each prompt beside the article's, saying whether it changed", async ({ page }) => {
    const latest = currentSystemPrompts();
    const owner = await seedGuestUser();
    const article = await seedArticle({ ownerUserId: owner.id });
    await seedDebugData(article.id, {
      slug: article.articleData.slug,
      tabloidRawInput: { messages: [{ role: 'system', content: `An older article prompt.\n\n${latest[5]}` }] },
      counterarguerRawInput: { sections: [{ messages: [{ role: 'system', content: latest[7] }] }] },
    });
    await asAdmin(page);

    await page.goto(`/workshop?sourceArticleId=${article.id}`);
    const tabloid = stageSection(page, 'tabloid');
    await expect(tabloid.getByLabel('Tabloid Generator original prompt')).toHaveValue(/^An older article prompt\./);
    await expect(tabloid.getByLabel('Tabloid Generator prompt')).toHaveValue(latest[5]);
    await expect(tabloid.locator('.bench-badge')).toHaveText('Changed');

    const counterarguer = stageSection(page, 'counterarguer');
    await expect(counterarguer.locator('.bench-badge')).toHaveText('No change');
    const prompt = counterarguer.getByLabel('Counterarguer prompt');
    await prompt.fill(`${latest[7]}\nA new rule.`);
    await expect(counterarguer.locator('.bench-badge')).toHaveText('Changed');
    await counterarguer.getByRole('button', { name: 'Reset to the latest prompt' }).click();
    await expect(counterarguer.locator('.bench-badge')).toHaveText('No change');
    await expect(prompt).toHaveValue(latest[7]);
  });

  test('a run from before the workbench still opens, with its debug views', async ({ page }) => {
    const owner = await seedGuestUser();
    const article = await seedArticle({ ownerUserId: owner.id, claim: 'the government controls the weather' });
    await seedDebugData(article.id, { slug: article.articleData.slug });
    const admin = await asAdmin(page);

    const run = await seedWorkshopRun({
      createdByUserId: admin.id,
      sourceArticleId: article.id,
      claimText: 'a workshop fixture claim',
      startStage: 5,
      resultData: { slug: 'workshop-fixture-run' },
    });

    const debugResponse = await page.request.get(`/api/workshop/runs/${run.id}/debug`);
    expect(debugResponse.status()).toBe(200);
    expect(debugResponse.headers()['content-type']).toContain('text/html');
    expect(await debugResponse.text()).toContain('Pipeline debug: workshop-fixture-run');

    await page.goto(`/workshop/${run.id}`);
    await expect(page.locator('.workshop-source-claim')).toHaveText('“a workshop fixture claim”');
    await expect(page.getByLabel(/Source article/)).toHaveValue(article.id);
    await expect(page.getByLabel(/Source article/)).not.toBeEditable();
    await expect(page.locator('.workshop-run-compare iframe')).toHaveCount(2);
  });

  test('a run with no persisted result data 404s on its debug route', async ({ page }) => {
    const admin = await asAdmin(page);
    const run = await seedWorkshopRun({ createdByUserId: admin.id, resultData: null });
    const response = await page.request.get(`/api/workshop/runs/${run.id}/debug`);
    // resultData was explicitly null here, so this must 404, not 200 with "null".
    expect(response.status()).toBe(404);
  });
});
