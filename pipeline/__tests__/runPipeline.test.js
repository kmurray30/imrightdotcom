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
  'conspirator/angles': { angles: [{ argument: '5G radiation damages human cells', search_queries: ['5G health effects'] }] },
  'conspirator/consolidation': { queries: ['5G cancer', 'mobile phone radiation'] },
  tabloid_generator: {
    article: {
      headline: 'The 5G Files',
      photo_query: 'tower',
      photo_description: 'a cell tower at dusk',
      intro: 'You were not told [this](1).',
      sections: [
        { heading: 'Towers Everywhere', paragraphs: ['They went up [overnight](1).'], photo_query: 'antenna' },
        { heading: 'The Studies', paragraphs: ['Read [the report](2).'] },
      ],
      conclusion: 'Think about [it](1).',
    },
  },
};

const NEW_HEADLINE = 'The Tower Outside Your Window May Be Making You Sick';
// What the headline writer answers; a test can make it fail.
let headlineReply = () => ({ headline: `"${NEW_HEADLINE}"` });

function fakeLlmReply(callerName) {
  if (callerName.startsWith('counterarguer/')) return { blurb: 'Nope.', analysis: 'Correlation is not causation.' };
  if (callerName === 'headline_writer') return headlineReply();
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
      const parsed = fakeLlmReply(options.callerName ?? '');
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

  assert.deepEqual(steps.map((s) => s.step), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(steps[0].inputTokens, 2000, 'stage 1 makes two LLM calls');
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
  // The headline writer's headline (quotes trimmed), with the article's own kept.
  assert.equal(ready.articleData.headline, NEW_HEADLINE);
  assert.equal(ready.articleData.original_headline, 'The 5G Files');
  assert.equal(ready.articleData.headline_version, 1);
  assert.equal(steps[5].inputTokens, 1000, 'stage 6 writes the headline while the images load');
  assert.ok(ready.articleData.citations.length > 0);

  assert.equal(result.html, null);
  assert.equal(result.counterarguments.length, 2);
  assert.deepEqual(early, result.counterarguments, 'the counterarguments are handed over as soon as they exist');

  const debug = result.debugData;
  for (const [key, value] of Object.entries(debug)) assert.notEqual(value, null, `debugData.${key}`);
  assert.equal(debug.slug, result.slug);
  assert.deepEqual(debug.conspiracy.search_queries, ['5G cancer', 'mobile phone radiation']);
  assert.ok(debug.conspiratorRawOutput.startsWith('=== ANGLES ==='));
  assert.ok(Object.keys(debug.extracted).length > 0);
  assert.ok(debug.linkStats.results.length > 0);
  assert.deepEqual(debug.runStats.stages.map((s) => s.stage), [1, 2, 3, 4, 5, 6, 7]);
  assert.ok(debug.tabloidRawOutput.includes('The 5G Files'));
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
    assert.equal(steps[0].inputTokens, 2000, 'stage 1 is not billed for the photo');
    assert.equal(steps[5].inputTokens, 1300, 'stage 6 is');
    assert.equal(stocked.at(-1), picked);
    const debugHtml = buildDebugHtml(result.debugData);
    assert.ok(debugHtml.includes('id="hero-photo"') && debugHtml.includes('a &lt;tower&gt;'));
  } finally {
    heroReply = async () => null;
  }
});

test('when the headline writer fails, the article keeps its own headline', async () => {
  headlineReply = () => {
    throw new Error('timed out');
  };
  try {
    let ready = null;
    await runPipeline('5G towers cause cancer', { onPageReady: (slug, articleData) => (ready = articleData) });
    assert.equal(ready.headline, 'The 5G Files');
    assert.equal(ready.original_headline, undefined);
    assert.equal(ready.headline_version, undefined);
  } finally {
    headlineReply = () => ({ headline: NEW_HEADLINE });
  }
});

test('a refusal from the headline writer is not used as the headline', async () => {
  headlineReply = () => ({ headline: "I can't write a headline that sells a false claim as proven." });
  try {
    let ready = null;
    await runPipeline('5G towers cause cancer', { onPageReady: (slug, articleData) => (ready = articleData) });
    assert.equal(ready.headline, 'The 5G Files');
  } finally {
    headlineReply = () => ({ headline: NEW_HEADLINE });
  }
});
