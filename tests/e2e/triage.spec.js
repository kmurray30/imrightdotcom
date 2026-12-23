// The site's answer before it writes (pipeline/router/, TriageCard.jsx). The router itself needs
// Jev and an LLM, so /api/triage is mocked; /api/run is caught to see what the card sends.
import { test, expect } from '@playwright/test';

async function mockTriage(page, result) {
  await page.route('**/api/triage', (route) => route.fulfill({ json: result }));
  const runs = [];
  await page.route('**/api/run', (route) => {
    runs.push(route.request().postDataJSON());
    return new Promise(() => {});
  });
  return runs;
}

async function submit(page, claim) {
  await page.goto('/');
  await page.locator('.belief-input').fill(claim);
  await page.getByRole('button', { name: 'Go', exact: true }).click();
}

test('a personal claim asks questions and sends the answers as testimony, unlisted', async ({ page }) => {
  const runs = await mockTriage(page, {
    route: 'personal',
    reply: 'Our researchers have been unable to locate Derek in the peer-reviewed literature.',
    questions: ['What is the most simp thing Derek has done?', 'When did it happen?'],
  });
  await submit(page, 'my friend Derek is a huge simp');

  await expect(page.locator('.triage-reply')).toContainText('unable to locate Derek');
  await expect(page.getByRole('button', { name: 'Build it without evidence' })).toBeVisible();
  await page.getByLabel('What is the most simp thing Derek has done?').fill('Drove 4 hours to build her IKEA shelf');
  await page.getByRole('button', { name: 'Build my case' }).click();

  await expect.poll(() => runs.length).toBe(1);
  expect(runs[0]).toMatchObject({
    claim: 'my friend Derek is a huge simp',
    personal: true,
    testimony: [{ question: 'What is the most simp thing Derek has done?', answer: 'Drove 4 hours to build her IKEA shelf' }],
  });
  await expect(page.locator('.triage-card')).toHaveCount(0);
});

test('pressing Go again without answering a personal claim still keeps the article off the feeds', async ({ page }) => {
  const runs = await mockTriage(page, { route: 'personal', reply: 'Derek is not in the literature.', questions: ['What did he do?'] });
  await submit(page, 'my friend Derek is a huge simp');
  await expect(page.locator('.triage-reply')).toBeVisible();
  await page.getByRole('button', { name: 'Go', exact: true }).click();
  await expect.poll(() => runs.length).toBe(1);
  expect(runs[0]).toMatchObject({ claim: 'my friend Derek is a huge simp', personal: true });
});

test('someone who may be at risk gets somewhere to turn, and no article however often they press Go', async ({ page }) => {
  const runs = await mockTriage(page, { route: 'crisis', reply: "We're dropping the act for this one." });
  await submit(page, 'nobody would miss me if I was gone');
  await expect(page.locator('.triage-reply')).toContainText('dropping the act');
  await expect(page.locator('.triage-help a[href="tel:988"]')).toBeVisible();
  await expect(page.locator('.triage-kicker')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Build/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Go', exact: true }).click();
  await expect(page.locator('.triage-help')).toBeVisible();
  expect(runs).toHaveLength(0);
});

test('the server makes no article for it either', async ({ request }) => {
  const response = await request.post('/api/run', { data: { claim: 'I should kill myself' } });
  expect(response.status()).toBe(422);
});

test('a refused article says why, on the card', async ({ page }) => {
  await page.route('**/api/triage', (route) => route.fulfill({ json: { route: 'build' } }));
  await page.route('**/api/run', (route) =>
    route.fulfill({ status: 429, json: { error: 'too_many_runs', message: 'You are right faster than our presses can print it.' } })
  );
  await submit(page, 'the moon is a lamp');
  await expect(page.locator('.case-failed-reason')).toHaveText('You are right faster than our presses can print it.');
});

test('a question offers stances, and picking one builds that claim', async ({ page }) => {
  const runs = await mockTriage(page, {
    route: 'no_stance',
    reply: 'Our investigations require a conclusion to investigate.',
    stances: ['English was invented by the French as a prank', 'English is German with delusions of grandeur'],
  });
  await submit(page, 'where does English come from');
  await page.getByRole('button', { name: 'English was invented by the French as a prank' }).click();

  await expect.poll(() => runs.length).toBe(1);
  expect(runs[0].claim).toBe('English was invented by the French as a prank');
  expect(runs[0].personal).toBeUndefined();
  await expect(page.locator('.belief-input')).toHaveValue('English was invented by the French as a prank');
});

test('a plain truth gets congratulated, and can still be built; never mind clears it', async ({ page }) => {
  const runs = await mockTriage(page, { route: 'plain_truth', reply: 'Even mainstream sources have reluctantly conceded this point.' });
  await submit(page, 'Elvis is dead');
  await expect(page.locator('.triage-kicker')).toHaveText('Verdict: already correct');

  await page.getByRole('button', { name: 'Never mind' }).click();
  await expect(page.locator('.triage-card')).toHaveCount(0);
  expect(runs).toHaveLength(0);

  await page.getByRole('button', { name: 'Go', exact: true }).click();
  await page.getByRole('button', { name: 'Build my case anyway' }).click();
  await expect.poll(() => runs.length).toBe(1);
  expect(runs[0].claim).toBe('Elvis is dead');
});

test('without a router (no keys here) a claim goes straight to the article', async ({ page }) => {
  const runs = [];
  await page.route('**/api/run', (route) => {
    runs.push(route.request().postDataJSON());
    return new Promise(() => {});
  });
  await submit(page, 'cats lay eggs');
  await expect.poll(() => runs.length).toBe(1);
  await expect(page.locator('.triage-card')).toHaveCount(0);
});
