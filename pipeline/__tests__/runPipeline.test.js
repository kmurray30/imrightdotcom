/**
 * Runs the whole pipeline (pipeline/index.js) with its outside world faked: the LLM, the Wikipedia
 * search (a saved MediaWiki fixture instead), link checks and image lookups. Everything else is
 * the real code: angles parsing, filtering, citation extraction, article building, Bunky.
 *
 * Needs `--experimental-test-module-mocks` (see package.json's test:unit).
 */

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import yaml from 'yaml';
import { addTokenUsage } from '../../lib/interaction-context.js';
import { buildHtml as buildDebugHtml } from '../debug-view/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const fixture = yaml.parse(
  fs.readFileSync(path.join(PROJECT_ROOT, 'pipeline', 'stages', 'ref_extractor', '__tests__', 'fixtures', '5g-cancer-conspiracy.yaml'), 'utf8')
);
const imagesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'imright-test-images-'));

const LLM_REPLIES = {
  'conspirator/angles': { angles: [{ argument: '5G radiation damages human cells', search_queries: ['5G health effects'] }], queries: ['5G cancer', 'mobile phone radiation'] },
  tabloid_generator: {
    plan: { theory: 'The towers did it.', facts: ['They went up overnight.'], sections: ['towers', 'studies'], photo_query: 'tower' },
    article: {
      intro: 'You were not told [this](1).',
      sections: [
        { heading: 'Towers Everywhere', paragraphs: ['They went up [overnight](1).'] },
        { heading: 'The Studies', paragraphs: ['Read [the report](2).'] },
      ],
      conclusion: 'Think about [it](1).',
    },
  },
};

const NEW_HEADLINE = 'The Tower Outside Your Window May Be Making You Sick';
const LATE_HEADLINE = 'Your Phone Company Put a Tower Up Overnight, and Nobody Asked You';
// What the headline writer answers: five from the plan, which one runs, and one from the finished
// article. A test can make any of them fail.
const HEADLINE_REPLIES = {
  five: () => ({ headlines: ['Some Other Headline About Towers', `"${NEW_HEADLINE}"`] }),
  pick: () => ({ pick: 2 }),
  article: () => ({ headline: LATE_HEADLINE }),
};
let headlineReplies = HEADLINE_REPLIES;
const headlineCall = (messages) =>
  messages[0].content.startsWith('You write five') ? 'five' : messages[0].content.startsWith('You are the editor') ? 'pick' : 'article';

function fakeLlmReply(callerName, messages) {
  if (callerName.startsWith('counterarguer/')) return { blurb: 'Nope.', analysis: 'Correlation is not causation.' };
  if (callerName === 'headline_writer') return headlineReplies[headlineCall(messages)]();
  const reply = LLM_REPLIES[callerName];
  if (!reply) throw new Error(`no fake reply for ${callerName}`);
  return reply;
}

const realGrok = await import('../../lib/grok.js');
mock.module(import.meta.resolve('../../lib/grok.js'), {
  namedExports: {
    ...realGrok,
    callGrokJson: async (messages, options = {}) => {
      addTokenUsage(1000, 200);
      options.onUsage?.({ inputTokens: 1000, outputTokens: 200, costUsd: 0.001 });
      const parsed = fakeLlmReply(options.callerName ?? '', messages);
      if (options.onText) {
        // Written bit by bit, slowly enough for the headline to be done before it is.
        const text = JSON.stringify(parsed);
        for (let end = 20; end < text.length + 20; end += 20) {
          options.onText(text.slice(0, end));
          await new Promise((resolve) => setTimeout(resolve, 2));
        }
      }
      return { parsed, rawContent: JSON.stringify(parsed) };
    },
  },
});

mock.module(import.meta.resolve('../stages/wiki_searcher/index.js'), {
  namedExports: {
    fetchWiki: async (conspiracy) => ({
      ...fixture,
      search_queries: conspiracy.search_queries,
      search_query_article_titles: Object.fromEntries(
        conspiracy.search_queries.map((query) => [query, fixture.pages.map((page) => page.title)])
      ),
    }),
  },
});

const realLinkChecker = await import('../../lib/linkChecker.js');
mock.module(import.meta.resolve('../../lib/linkChecker.js'), {
  namedExports: {
    ...realLinkChecker,
    checkUrl: async () => ({ linkStatus: 'probably_valid', issueType: null, detail: '' }),
  },
});

const realImageCache = await import('../../lib/image-cache.js');
mock.module(import.meta.resolve('../../lib/image-cache.js'), {
  namedExports: {
    ...realImageCache,
    getCachedImage: async () => null,
    backfillImageEmbeddings: async () => {},
    getArticleImagesRoot: () => imagesRoot,
  },
});

// What the hero photo picker answers: null, as when it can't run, unless a test gives it a photo.
let heroReply = async () => null;
const stocked = [];
mock.module(import.meta.resolve('../../lib/hero-photo/index.js'), {
  namedExports: { pickHeroPhoto: (claim) => heroReply(claim), stockPhotoCache: async (picked) => stocked.push(picked) },
});

const { runPipeline } = await import('../index.js');

const savedFilesFor = (slug) => [
  `pipeline/stages/conspirator/conspiracies/${slug}.yaml`,
  `pipeline/stages/conspirator/raw_output/${slug}.txt`,
  `pipeline/stages/conspirator/raw_input/${slug}.json`,
  `pipeline/stages/wiki_searcher/wikis-fetched/${slug}.yaml`,
  `pipeline/stages/wiki_filterer/wikis-filtered/${slug}.yaml`,
  `pipeline/stages/ref_extractor/extracted/${slug}.yaml`,
  `pipeline/stages/ref_extractor/link_stats/${slug}.json`,
  `pipeline/stages/tabloid_generator/raw_input/${slug}.json`,
  `pipeline/stages/tabloid_generator/output_raw/${slug}.txt`,
  `pipeline/stages/tabloid_generator/article_data/${slug}.json`,
  `pipeline/stages/tabloid_generator/output/${slug}.html`,
  `pipeline/stages/tabloid_generator/counterarguments/${slug}.json`,
  `pipeline/stages/counterarguer/input/${slug}.json`,
  `pipeline/stages/counterarguer/output/${slug}.txt`,
  `run-stats/${slug}.json`,
  `pipeline/debug-view/output/${slug}.html`,
].map((relativePath) => path.join(PROJECT_ROOT, relativePath));

test('a run builds the article and its debug data in memory, writing no files', async () => {
  const steps = [];
  let ready = null;
  let early = null;
  const result = await runPipeline('5G towers cause cancer', {
    onCounterarguments: (counterarguments) => {
      early = counterarguments;
    },
    onStepComplete: (step, total, name, delta, detail) => steps.push({ step, ...delta, detail }),
    onPageReady: (slug, articleData) => {
      ready = { slug, articleData, stepsSoFar: steps.length };
    },
  });

  steps.sort((a, b) => a.step - b.step); // the headline and photo (6) are done before the article (5)
  assert.deepEqual(steps.map((s) => s.step), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(steps[0].inputTokens, 1000, 'stage 1 makes one LLM call');
  assert.equal(steps[1].inputTokens, 0);
  assert.equal(steps[6].inputTokens, 2000, 'stage 7 makes one call per section');
  assert.ok(steps[0].totalCost > 0);
  // What the progress screen shows: the queries searched, the pages read, the citations found.
  assert.deepEqual(steps[0].detail.items, ['5G cancer', 'mobile phone radiation']);
  assert.ok(steps[1].detail.count > 0 && steps[1].detail.items.every((title) => typeof title === 'string'));
  assert.ok(steps[3].detail.count > 0);
  assert.equal(steps[4].detail, null);

  assert.equal(ready.slug, result.slug);
  assert.equal(ready.stepsSoFar, 6, 'the page is ready before Bunky runs');
  // The picked headline (quotes trimmed).
  assert.equal(ready.articleData.headline, NEW_HEADLINE);
  assert.equal(ready.articleData.headline_version, 1);
  assert.equal('writing' in ready.articleData, false);
  assert.equal(steps[4].inputTokens, 1000, 'stage 5 counts its own call');
  assert.equal(steps[5].inputTokens, 2000, 'stage 6 writes the headlines and picks one');
  assert.ok(ready.articleData.citations.length > 0);

  assert.equal(result.html, null);
  assert.equal(result.counterarguments.length, 2);
  assert.deepEqual(early, result.counterarguments, 'the counterarguments are handed over as soon as they exist');

  const debug = result.debugData;
  for (const [key, value] of Object.entries(debug)) assert.notEqual(value, null, `debugData.${key}`);
  assert.equal(debug.slug, result.slug);
  assert.deepEqual(debug.conspiracy.search_queries, ['5G cancer', 'mobile phone radiation']);
  assert.ok(debug.conspiratorRawOutput.includes('5G radiation damages human cells'));
  assert.ok(Object.keys(debug.extracted).length > 0);
  assert.ok(debug.linkStats.results.length > 0);
  assert.deepEqual(debug.runStats.stages.map((s) => s.stage), [1, 2, 3, 4, 5, 6, 7]);
  assert.ok(debug.tabloidRawOutput.includes('The towers did it.'));
  assert.match(debug.counterarguerRawOutput, /^--- Section 0: Towers Everywhere ---/m);
  assert.ok(debug.headlineRawOutput.includes(NEW_HEADLINE));

  for (const filePath of savedFilesFor(result.slug)) assert.equal(fs.existsSync(filePath), false, filePath);
});

test('a CLI run (saveFiles) also writes the files --regenerate and the debug page use', async () => {
  const result = await runPipeline('5G towers cause cancer', { saveFiles: true });
  const files = savedFilesFor(result.slug);
  try {
    assert.ok(result.html.includes(NEW_HEADLINE));
    for (const filePath of files) assert.equal(fs.existsSync(filePath), true, filePath);
    const debugHtml = fs.readFileSync(files.at(-1), 'utf8');
    assert.ok(debugHtml.includes('5G cancer'));
  } finally {
    for (const filePath of files) fs.rmSync(filePath, { force: true });
  }
});

test('the photo picked from the claim leads the article, with its credit and its cost', async () => {
  const filePath = path.join(imagesRoot, 'picked.webp');
  fs.writeFileSync(filePath, 'photo');
  const credit = { site: 'Wikimedia Commons', url: 'https://commons.wikimedia.org/wiki/File:T.jpg', by: 'Jane', required: true };
  const picked = {
    photo: { id: -5, filePath, credit },
    details: { search: { stretch: '5G tower' }, photos: [{ id: -5, thumb: 'https://t.example/1', page: 'https://p.example', from: 'Google', sees: 'a <tower>', fit: 8, hero: 7, type: 'photo' }], picked: -5, ms: {} },
    usage: { inputTokens: 300, outputTokens: 40, costUsd: 0.0005 },
  };
  let asked = null;
  heroReply = async (claim) => ((asked = claim), picked);
  try {
    let ready = null;
    const steps = [];
    const result = await runPipeline('5G towers cause cancer', {
      onPageReady: (slug, articleData) => (ready = articleData),
      onStepComplete: (step, total, name, delta) => steps.push(delta),
    });
    assert.equal(asked, '5G towers cause cancer');
    assert.equal(ready.images.hero, 'hero.webp');
    assert.deepEqual(ready.images['hero-credit'], { site: credit.site, url: credit.url, by: 'Jane' });
    assert.equal(fs.readFileSync(path.join(imagesRoot, ready.slug, 'hero.webp'), 'utf8'), 'photo');
    assert.equal(steps[0].inputTokens, 1000, 'stage 1 is not billed for the photo');
    assert.equal(steps.find((s) => s.inputTokens === 2300) !== undefined, true, 'stage 6 is');
    assert.equal(stocked.at(-1), picked);
    const debugHtml = buildDebugHtml(result.debugData);
    assert.ok(debugHtml.includes('id="hero-photo"') && debugHtml.includes('a &lt;tower&gt;'));
  } finally {
    heroReply = async () => null;
  }
});

/** Runs the pipeline, noting what the page got and when. */
async function runNoting(options = {}) {
  const events = [];
  const result = await runPipeline('5G towers cause cancer', {
    onPageOpen: (slug, data) => events.push({ type: 'open', data: structuredClone(data) }),
    onDraft: (pieces) => events.push({ type: 'draft', pieces: structuredClone(pieces) }),
    onPageReady: (slug, data) => events.push({ type: 'ready', data: structuredClone(data) }),
    ...options,
  });
  return { result, events, ready: events.at(-1).data };
}

test('the page opens with the headline and intro while the article is still being written', async () => {
  const { events } = await runNoting();
  const [open, ...rest] = events;
  assert.equal(open.type, 'open');
  assert.equal(open.data.writing, true);
  assert.equal(open.data.headline, NEW_HEADLINE);
  assert.equal(open.data.intro, 'You were not told [this](1).');
  assert.ok(open.data.sections.length < 2 && open.data.citations.length > 0);
  assert.equal(rest.at(-1).type, 'ready');
  assert.deepEqual(rest.map((e) => e.type), [...rest.slice(0, -1).map(() => 'draft'), 'ready']);
  assert.equal(rest.at(-1).data.sections.length, 2);
  assert.equal(rest.at(-1).data.conclusion, 'Think about [it](1).');
});

test('when no headline can be written from the plan, it is written from the finished article', async () => {
  headlineReplies = { ...HEADLINE_REPLIES, five: () => { throw new Error('timed out'); } };
  try {
    const { events, ready } = await runNoting();
    assert.deepEqual(events.map((e) => e.type), ['ready'], 'the page waits for its headline');
    assert.equal(ready.headline, LATE_HEADLINE);
  } finally {
    headlineReplies = HEADLINE_REPLIES;
  }
});

test('when picking a headline fails, the first of them runs', async () => {
  headlineReplies = { ...HEADLINE_REPLIES, pick: () => { throw new Error('timed out'); } };
  try {
    assert.equal((await runNoting()).ready.headline, 'Some Other Headline About Towers');
  } finally {
    headlineReplies = HEADLINE_REPLIES;
  }
});

test('refusals are not used as the headline: the claim is, when there is nothing else', async () => {
  const refusal = "I can't write a headline that sells a false claim as proven.";
  headlineReplies = { ...HEADLINE_REPLIES, five: () => ({ headlines: [refusal] }), article: () => ({ headline: refusal }) };
  try {
    const { ready } = await runNoting();
    assert.equal(ready.headline, '5G towers cause cancer');
    assert.equal(ready.headline_version, undefined, 'the headline backfill gives it a better one later');
  } finally {
    headlineReplies = HEADLINE_REPLIES;
  }
});
