import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execSync } from 'child_process';
import yaml from 'yaml';
import { generateAngles } from './stages/conspirator/index.js';
import { fetchWiki } from './stages/wiki_searcher/index.js';
import { filterWiki } from './stages/wiki_filterer/index.js';
import { extract } from './stages/ref_extractor/index.js';
import { generateArticle, fetchAndDownloadImages, buildArticleData } from './stages/tabloid_generator/index.js';
import { renderWithImages, regenerateFromRaw } from './stages/tabloid_generator/render-html.js';
import { generateCounterarguments } from './stages/counterarguer/index.js';
import { writeHeadline, withHeadline } from './stages/headline_writer/index.js';
import { buildHtml as buildDebugHtml } from './debug-view/index.js';
import { slugify } from './utils.js';
import {
  getTokenUsage,
  resetTokenUsage,
  computeCost,
  usageCost,
} from '../lib/grok.js';
import { backfillImageEmbeddings } from '../lib/image-cache.js';
import { pickHeroPhoto, stockPhotoCache } from '../lib/hero-photo/index.js';
import { log } from '../lib/observability.js';
import { addTokenUsage, addTraceEvent } from '../lib/interaction-context.js';
import { cleanTestimony } from '../lib/testimony.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

function writeYaml(relativePath, content) {
  const filePath = path.join(PROJECT_ROOT, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, yaml.stringify(content, { lineWidth: 0 }), 'utf8');
}

function writeJson(relativePath, content) {
  const filePath = path.join(PROJECT_ROOT, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(content, null, 2), 'utf8');
}

/** Puts the counterarguments into the static article HTML, for the CLI's file:// view. */
function injectCounterarguments(htmlPath, counterargsPayload) {
  if (!fs.existsSync(htmlPath)) return;
  const placeholder = '<!-- BUNKY_COUNTERARGS_PLACEHOLDER -->';
  const html = fs.readFileSync(htmlPath, 'utf8');
  if (!html.includes(placeholder)) return;
  const scriptContent =
    'window.__BUNKY_COUNTERARGS = ' + JSON.stringify(counterargsPayload).replace(/<\/script>/gi, '<\\/script>') + ';';
  fs.writeFileSync(htmlPath, html.replace(placeholder, '<script>' + scriptContent + '</script>\n  '), 'utf8');
}

/**
 * The files a CLI run leaves behind for `--regenerate` and `npm run debug`: each stage's output,
 * run stats, counterarguments and the debug page. (The stages write their own raw LLM inputs and
 * outputs when given a slug, and stage 6 writes the article HTML.)
 */
function writeRunFiles(debugData, counterarguments) {
  const { slug } = debugData;
  writeYaml(`pipeline/stages/conspirator/conspiracies/${slug}.yaml`, debugData.conspiracy);
  writeYaml(`pipeline/stages/wiki_searcher/wikis-fetched/${slug}.yaml`, debugData.wikisFetched);
  writeYaml(`pipeline/stages/wiki_filterer/wikis-filtered/${slug}.yaml`, debugData.wikisFiltered);
  writeYaml(`pipeline/stages/ref_extractor/extracted/${slug}.yaml`, debugData.extracted);
  writeJson(`run-stats/${slug}.json`, debugData.runStats);
  if (counterarguments) {
    const payload = { slug, counterarguments, generated_at: new Date().toISOString() };
    writeJson(`pipeline/stages/tabloid_generator/counterarguments/${slug}.json`, payload);
    injectCounterarguments(path.join(PROJECT_ROOT, 'pipeline', 'stages', 'tabloid_generator', 'output', `${slug}.html`), payload);
  }
  const debugPath = path.join(PROJECT_ROOT, 'pipeline', 'debug-view', 'output', `${slug}.html`);
  fs.mkdirSync(path.dirname(debugPath), { recursive: true });
  fs.writeFileSync(debugPath, buildDebugHtml(debugData), 'utf8');
}

/** A few strings from a finished stage, for the progress screen to show while the reader waits
 * (the queries it searched, the pages it read, how many citations it found). Small on purpose:
 * it goes out with each stage's progress event. */
const DETAIL_ITEMS = 12;

function safeDetail(detail, result) {
  try {
    const value = detail(result);
    if (!value) return null;
    const items = (value.items ?? [])
      .filter((item) => typeof item === 'string' && item.trim())
      .slice(0, DETAIL_ITEMS)
      .map((item) => item.trim().slice(0, 120));
    return { count: Number.isFinite(value.count) ? value.count : items.length, items };
  } catch {
    return null;
  }
}

export function pageDetail(result) {
  const pages = result?.pages ?? [];
  if (pages.length > 0) return { count: pages.length, items: pages.map((page) => page?.title) };
  // Span search (WIKI_SEARCH_PROVIDER=spans) has no pages: count the articles its matched spans come from.
  const titles = [...new Set(Object.values(result?.span_matches ?? {}).flatMap((spans) => (spans ?? []).map((span) => span?.title)))];
  return { count: titles.filter(Boolean).length, items: titles };
}

/**
 * Runs the full pipeline: claim -> conspirator -> wiki_searcher -> wiki_filterer -> ref_extractor ->
 * tabloid_generator -> images -> counterarguer. Data flows in memory, and the debug data (each
 * stage's output plus the raw LLM inputs and outputs) is collected in memory as it goes. Only
 * the article's images are written to disk, unless `saveFiles` is set (the CLI).
 *
 * @param {string} claim - The claim/topic to process
 * @param {object} [options] - Optional config
 * @param {function} [options.onProgress] - Callback (stepIndex, totalSteps, message) for progress updates
 * @param {function} [options.onStepComplete] - Callback (stepIndex, totalSteps, message, delta, detail) after each step; delta = { inputTokens, outputTokens, totalCost, timeMs } for that step; detail = { count, items } (a few strings to show the reader: queries searched, page titles, ...) or null
 * @param {function} [options.onPageReady] - Callback (slug, articleData) when the article is
 *   ready to view (after step 6, before step 7) — articleData is buildArticleData()'s shape
 *   (title/body/citations/images), for callers that persist it (e.g. into Postgres) right away
 *   rather than waiting for this whole function to resolve, which would delay "ready" by
 *   however long step 7 (counterarguments) takes.
 * @param {function} [options.onCounterarguments] - Callback (counterarguments) as soon as step 7 is
 *   done, before the run's last bits of cleanup (the image embedding backfill) finish.
 * @param {boolean} [options.saveFiles] - Also write the run's files to disk, as the CLI needs
 *   (stage outputs, raw LLM data, the static article HTML and the debug page).
 * @returns {Promise<{ conspiracy, wikiFetched, wikiFiltered, extracted, html, slug, stageRows, refStats, counterarguments, debugData, tokenUsage }>}
 *   `html` is the static article page, only built when saveFiles is set (null otherwise).
 */
export async function runPipeline(claim, options = {}) {
  const onProgress = options.onProgress ?? (() => {});
  const onStepComplete = options.onStepComplete ?? (() => {});
  const onPageReady = options.onPageReady ?? (() => {});
  const onCounterarguments = options.onCounterarguments ?? (() => {});
  const saveFiles = options.saveFiles === true;
  // What the claimant told us when asked (personal claims; lib/testimony.js), or none.
  const testimony = cleanTestimony(options.testimony);
  const totalSteps = 7;
  // A short random suffix, not just slugify(claim): the article's images are stored under this
  // value, and two submissions of the same claim must never collide.
  const slug = `${slugify(claim)}-${crypto.randomBytes(4).toString('hex')}`;
  // Stages write their raw LLM inputs and outputs to disk only when given a slug.
  const fileSlug = saveFiles ? slug : null;

  resetTokenUsage();
  const stageRows = [];
  const raw = {};

  /**
   * Runs one stage, reporting progress, its own tokens, cost and time. With `recover`, a failure
   * is recorded and null returned instead of throwing.
   */
  async function runStage(stage, name, fn, { extra = () => ({}), detail = () => null, recover = false } = {}) {
    onProgress(stage, totalSteps, name);
    const usageBefore = getTokenUsage();
    const start = performance.now();
    let result = null;
    let error = null;
    try {
      result = await fn();
    } catch (stageError) {
      if (!recover) throw stageError;
      error = stageError;
    }
    const usageAfter = getTokenUsage();
    const delta = {
      inputTokens: usageAfter.inputTokens - usageBefore.inputTokens,
      outputTokens: usageAfter.outputTokens - usageBefore.outputTokens,
    };
    const cost = usageCost({ ...delta, costUsd: (usageAfter.costUsd ?? 0) - (usageBefore.costUsd ?? 0) });
    const timeMs = performance.now() - start;
    const errorFields = error ? { error: error.message } : {};
    stageRows.push({ stage, name, ...delta, cost, timeMs, ...errorFields });
    onStepComplete(
      stage,
      totalSteps,
      name,
      { ...delta, totalCost: cost, timeMs, ...(error ? {} : extra(result)), ...errorFields },
      error ? null : safeDetail(detail, result)
    );
    if (error) console.error(`${name} failed:`, error.message);
    return result;
  }

  // The lead photo is chosen from the claim alone, while stages 1 to 5 write the article: it's
  // ready long before they are, so stage 6 only has to collect it. Never rejects.
  const heroPromise = pickHeroPhoto(claim);

  const conspiracy = await runStage(
    1,
    'Generating bad-faith angles...',
    () =>
      generateAngles(claim, {
        slug: fileSlug,
        testimony,
        onRawCapture: ({ rawInput, rawOutput }) => {
          raw.conspiratorRawInput = rawInput;
          raw.conspiratorRawOutput = rawOutput;
        },
      }),
    {
      detail: (result) => {
        const angles = result?.angles ?? [];
        const queries = result?.search_queries ?? angles.flatMap((angle) => angle.search_queries ?? []);
        return { count: angles.length, items: queries };
      },
    }
  );
  // Snapshots for the debug data, taken as each stage finishes, in case a later stage changes them.
  const conspiracySnapshot = structuredClone(conspiracy);

  const wikiFetched = await runStage(2, 'Fetching Wikipedia articles...', () => fetchWiki(conspiracy), {
    detail: (result) => pageDetail(result),
  });
  const wikiFetchedSnapshot = structuredClone(wikiFetched);

  const wikiFiltered = await runStage(3, 'Filtering articles for relevance...', () => filterWiki(conspiracy, wikiFetched), {
    detail: (result) => pageDetail(result),
  });
  const wikiFilteredSnapshot = structuredClone(wikiFiltered);

  const { extracted, stats: refStats } = await runStage(
    4,
    'Extracting citations...',
    () => extract(conspiracy, wikiFiltered, { slug: fileSlug }),
    {
      extra: (result) => ({ retries: result?.stats?.linkStats?.retries ?? 0 }),
      detail: (result) => ({ count: result?.stats?.extractedCount ?? 0, items: [] }),
    }
  );
  const extractedSnapshot = structuredClone(extracted);

  const articleResult = await runStage(5, 'Generating tabloid article...', () =>
    generateArticle(claim, extracted, fileSlug, {
      testimony,
      onRawCapture: ({ rawInput, rawOutput }) => {
        raw.tabloidRawInput = rawInput;
        raw.tabloidRawOutput = rawOutput;
      },
    })
  );

  // Step 6: images, and meanwhile the clickbait headline (a stronger model; if it fails or runs
  // out of time the article keeps the headline it was written with). The static HTML page is only
  // for the CLI; the site renders article data.
  let html = null;
  let picked = null;
  const imagePaths = await runStage(6, 'Fetching images...', async () => {
    const headlinePromise = writeHeadline(articleResult.article, claim, {
      testimony,
      onRawCapture: ({ rawInput, rawOutput }) => {
        raw.headlineRawInput = rawInput;
        raw.headlineRawOutput = rawOutput;
      },
    }).catch((error) => {
      log('warn', 'headline writer failed; keeping the article headline', { error: error?.message ?? String(error) });
      return null;
    });
    const waitStart = performance.now();
    picked = await heroPromise;
    if (picked) {
      // It ran alongside the other stages; its cost is counted here.
      addTokenUsage(picked.usage.inputTokens, picked.usage.outputTokens, picked.usage.costUsd);
      raw.heroPhoto = picked.details;
      addTraceEvent('hero_photo', {
        found: Boolean(picked.photo),
        search: picked.details.search?.stretch,
        waitedMs: Math.round(performance.now() - waitStart),
        ...picked.details.ms,
        ...(picked.details.judgeFailed && { judgeFailed: picked.details.judgeFailed }),
        ...(picked.details.error && { error: picked.details.error }),
      });
    }
    const hero = picked?.photo ?? null;
    if (!saveFiles) {
      const [paths, headline] = await Promise.all([fetchAndDownloadImages(articleResult.article, slug, { hero }), headlinePromise]);
      articleResult.article = withHeadline(articleResult.article, headline);
      return paths;
    }
    articleResult.article = withHeadline(articleResult.article, await headlinePromise);
    const rendered = await renderWithImages(articleResult, slug, PROJECT_ROOT, { hero });
    html = rendered.html;
    const htmlPath = path.join(PROJECT_ROOT, 'pipeline', 'stages', 'tabloid_generator', 'output', `${slug}.html`);
    fs.mkdirSync(path.dirname(htmlPath), { recursive: true });
    fs.writeFileSync(htmlPath, html, 'utf8');
    return rendered.imagePaths;
  });

  // Page is ready: callers persist and show it now, while step 7 runs. Waiting for this whole
  // function to resolve would delay "ready" by however long counterarguments take.
  const articleDataForPersistence = buildArticleData({
    slug,
    topic: claim,
    article: articleResult.article,
    condensed: articleResult.condensed,
    images: Object.fromEntries(imagePaths),
  });
  if (testimony.length) articleDataForPersistence.testimony = testimony;
  onPageReady(slug, articleDataForPersistence);

  // Fire-and-forget, kicked off only now (never before the page is shown): compute CLIP
  // embeddings for any images this run downloaded but hasn't embedded yet. It runs alongside
  // step 7 and is awaited once at the very end, only so it can't outlive the process. Failures
  // are logged, never thrown: this only helps future image lookups.
  // First the photos the picker liked but didn't use are downloaded, and a few are captioned.
  const embeddingBackfillPromise = stockPhotoCache(picked)
    .then(() => backfillImageEmbeddings())
    .catch((err) => {
      log('warn', 'image embedding backfill failed', { error: err?.message ?? String(err) });
    });

  // Step 7: counterarguments. A failure here doesn't fail the run: the article is already out.
  let counterarguments = null;
  if ((articleResult?.article?.sections ?? []).length > 0) {
    const result = await runStage(
      7,
      'Generating counterarguments...',
      () =>
        generateCounterarguments(articleResult.article, articleResult.topic, fileSlug, {
          sources: articleResult.condensed,
          onRawCapture: ({ rawInput, rawOutput }) => {
            raw.counterarguerRawInput = rawInput;
            raw.counterarguerRawOutput = rawOutput;
          },
        }),
      { recover: true }
    );
    counterarguments = result?.counterarguments ?? null;
    // Out now, for callers that save them right away: the rest of the run (the
    // image embedding backfill below) can take a while, and has nothing to do with them.
    if (counterarguments) onCounterarguments(counterarguments);
  }

  await embeddingBackfillPromise;

  // Everything the admin debug page shows (debug-view's buildHtml), persisted by the
  // caller (see schema.js's pipelineDebug table).
  const debugData = {
    slug,
    conspiracy: conspiracySnapshot,
    wikisFetched: wikiFetchedSnapshot,
    wikisFiltered: wikiFilteredSnapshot,
    extracted: extractedSnapshot,
    runStats: {
      slug,
      stages: stageRows,
      refStats: {
        extracted: refStats.extractedCount ?? 0,
        retries: refStats.linkStats?.retries ?? 0,
        deadLinksCount: refStats.linkStats?.deadLinksCount ?? 0,
        deadLinks: refStats.linkStats?.deadLinks ?? [],
      },
    },
    linkStats: refStats.linkReport ?? null,
    conspiratorRawInput: raw.conspiratorRawInput ?? null,
    conspiratorRawOutput: raw.conspiratorRawOutput ?? null,
    tabloidRawInput: raw.tabloidRawInput ?? null,
    tabloidRawOutput: raw.tabloidRawOutput ?? null,
    counterarguerRawInput: raw.counterarguerRawInput ?? null,
    counterarguerRawOutput: raw.counterarguerRawOutput ?? null,
    headlineRawInput: raw.headlineRawInput ?? null,
    headlineRawOutput: raw.headlineRawOutput ?? null,
    // Everything the hero photo picker searched, found and scored (absent when it didn't run).
    ...(raw.heroPhoto && { heroPhoto: raw.heroPhoto }),
  };

  if (saveFiles) {
    try {
      writeRunFiles(debugData, counterarguments);
    } catch (writeError) {
      console.error(`Warning: could not write the run's files: ${writeError.message}`);
    }
  }

  const usage = getTokenUsage();
  const costs = computeCost(usage);

  return {
    conspiracy,
    wikiFetched,
    wikiFiltered,
    extracted,
    html,
    slug,
    stageRows,
    refStats,
    counterarguments,
    debugData,
    tokenUsage: {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      inputCost: costs.inputCost,
      outputCost: costs.outputCost,
      totalCost: usageCost(usage),
    },
  };
}

/**
 * Regenerate only the final HTML and debug HTML from existing pipeline data.
 * Skips conspirator, wiki, extraction, and tabloid LLM—no Grok calls.
 *
 * @param {string} slug - Filename-safe slug (e.g. vaccines-cause-autism)
 * @param {object} [options] - Optional config
 * @returns {Promise<{ slug, html }>}
 */
export async function regenerateHtmlOnly(slug, options = {}) {
  const html = await regenerateFromRaw(slug, PROJECT_ROOT);

  const outputPath = path.join(PROJECT_ROOT, 'pipeline', 'stages', 'tabloid_generator', 'output', `${slug}.html`);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, html, 'utf8');

  // Inject counterarguments if they exist (works with file://)
  const counterargsPath = path.join(PROJECT_ROOT, 'pipeline', 'stages', 'tabloid_generator', 'counterarguments', `${slug}.json`);
  if (fs.existsSync(counterargsPath)) {
    try {
      const counterargsPayload = JSON.parse(fs.readFileSync(counterargsPath, 'utf8'));
      const placeholder = '<!-- BUNKY_COUNTERARGS_PLACEHOLDER -->';
      const scriptContent = 'window.__BUNKY_COUNTERARGS = ' +
        JSON.stringify(counterargsPayload).replace(/<\/script>/gi, '<\\/script>') +
        ';';
      const injection = '<script>' + scriptContent + '</script>\n  ';
      let htmlWithArgs = fs.readFileSync(outputPath, 'utf8');
      if (htmlWithArgs.includes(placeholder)) {
        htmlWithArgs = htmlWithArgs.replace(placeholder, injection);
        fs.writeFileSync(outputPath, htmlWithArgs, 'utf8');
      }
    } catch (injectErr) {
      // Non-fatal
    }
  }

  try {
    execSync(`node cli/generate-debug.js ${slug}`, {
      cwd: PROJECT_ROOT,
      stdio: options.silent ? 'pipe' : 'inherit',
    });
  } catch (generateError) {
    if (!options.silent) {
      console.error(`Warning: could not generate debug page: ${generateError.message}`);
    }
    // Non-fatal: tabloid HTML was written successfully
  }

  return { slug, html };
}
