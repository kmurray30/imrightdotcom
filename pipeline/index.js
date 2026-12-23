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
import { generateArticle, fetchAndDownloadImages, buildArticleData, saveArticleData } from './stages/tabloid_generator/index.js';
import { renderWithImages, regenerateFromRaw } from './stages/tabloid_generator/render-html.js';
import { generateCounterarguments } from './stages/counterarguer/index.js';
import { writeHeadline, writeHeadlineFromPlan, withHeadline } from './stages/headline_writer/index.js';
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
 * tabloid_generator + (headline, images) -> counterarguer. The headline and photo are ready while the
 * article is still being written, so a page can open on them (onPageOpen) and fill in. Data flows in memory, and the debug data (each
 * stage's output plus the raw LLM inputs and outputs) is collected in memory as it goes. Only
 * the article's images are written to disk, unless `saveFiles` is set (the CLI).
 *
 * @param {string} claim - The claim/topic to process
 * @param {object} [options] - Optional config
 * @param {function} [options.onProgress] - Callback (stepIndex, totalSteps, message) for progress updates
 * @param {function} [options.onStepComplete] - Callback (stepIndex, totalSteps, message, delta, detail) after each step; delta = { inputTokens, outputTokens, totalCost, timeMs } for that step; detail = { count, items } (a few strings to show the reader: queries searched, page titles, ...) or null
 * @param {function} [options.onPageOpen] - Callback (slug, articleData) once the headline, photo
 *   and intro are in, while the article is still being written: articleData has the sections
 *   finished so far, and `writing: true`. Not called if the whole article is done by then.
 * @param {function} [options.onDraft] - Callback ({ intro, sections }) after onPageOpen, each time
 *   another section is finished.
 * @param {function} [options.onPageReady] - Callback (slug, articleData) when the whole article is
 *   done (after steps 5 and 6, before step 7) — articleData is buildArticleData()'s shape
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
  const onPageOpen = options.onPageOpen ?? (() => {});
  const onDraft = options.onDraft ?? (() => {});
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
   * is recorded and null returned instead of throwing. A stage that runs beside another one
   * (`beside`) counts its own usage, by calling the `count` its function is given with each call's.
   */
  async function runStage(stage, name, fn, { extra = () => ({}), detail = () => null, recover = false, beside = false } = {}) {
    onProgress(stage, totalSteps, name);
    const usageBefore = getTokenUsage();
    const own = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
    const count = (usage) => {
      for (const key of Object.keys(own)) own[key] += usage?.[key] ?? 0;
    };
    const start = performance.now();
    let result = null;
    let error = null;
    try {
      result = await fn(count);
    } catch (stageError) {
      if (!recover) throw stageError;
      error = stageError;
    }
    const usageAfter = getTokenUsage();
    const used = beside
      ? own
      : {
          inputTokens: usageAfter.inputTokens - usageBefore.inputTokens,
          outputTokens: usageAfter.outputTokens - usageBefore.outputTokens,
          costUsd: (usageAfter.costUsd ?? 0) - (usageBefore.costUsd ?? 0),
        };
    const delta = { inputTokens: used.inputTokens, outputTokens: used.outputTokens };
    const cost = usageCost(used);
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

  // Stages 5 and 6 run together. The article's writer starts with a short plan; as soon as that's in,
  // stage 6 writes the headline from it and collects the photo, while the article is still being
  // written. Once the headline, photo and intro are in, the page can open.
  let gotPlan;
  const planPromise = new Promise((resolve) => (gotPlan = resolve));
  let top = null; // { article, images }: the headline and photo, once both are in
  let draft = null; // { article, condensed }: the finished pieces so far
  let written = false;
  let opened = false;
  const articleDataFrom = ({ article, condensed, images }) => ({
    ...buildArticleData({ slug, topic: claim, article, condensed, images }),
    ...(testimony.length && { testimony }),
  });
  const openPage = () => {
    if (opened || written || !top || !draft?.article.intro) return;
    opened = true;
    onPageOpen(slug, { ...articleDataFrom({ article: { ...top.article, ...draft.article }, condensed: draft.condensed, images: top.images }), writing: true });
  };

  const articlePromise = runStage(
    5,
    'Generating tabloid article...',
    async (count) => {
      const result = await generateArticle(claim, extracted, fileSlug, {
        testimony,
        onUsage: count,
        onPlan: gotPlan,
        onDraft: (latest) => {
          draft = latest;
          if (opened) onDraft(latest.article);
          else openPage();
        },
        onRawCapture: ({ rawInput, rawOutput }) => {
          raw.tabloidRawInput = rawInput;
          raw.tabloidRawOutput = rawOutput;
        },
      });
      written = true;
      return result;
    },
    { beside: true }
  ).finally(() => gotPlan(null)); // if there was no plan to go by, stage 6 waits for the article

  /** The headline from the plan; failing that, from the finished article; failing that, null. */
  async function headlineFor(plan, count) {
    const capture = {
      testimony,
      onUsage: count,
      onRawCapture: ({ rawInput, rawOutput }) => {
        raw.headlineRawInput = rawInput;
        raw.headlineRawOutput = rawOutput;
      },
    };
    const failed = (error) => {
      log('warn', 'headline writer failed', { error: error?.message ?? String(error), fromPlan: Boolean(plan) });
      return null;
    };
    const fromPlan = plan ? await writeHeadlineFromPlan(plan, claim, capture).catch(failed) : null;
    if (fromPlan) return fromPlan;
    const { article } = await articlePromise;
    return writeHeadline(article, claim, capture).catch(failed);
  }

  let picked = null;
  const topPromise = planPromise.then((plan) =>
    runStage(
      6,
      'Fetching images...',
      async (count) => {
        const fetchImages = async () => {
          const waitStart = performance.now();
          picked = await heroPromise;
          if (picked) {
            // It ran alongside the other stages; its cost is counted here.
            addTokenUsage(picked.usage.inputTokens, picked.usage.outputTokens, picked.usage.costUsd);
            count(picked.usage);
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
          if (saveFiles) return null; // the static page, below, places the photos itself
          const queries = plan ?? (await articlePromise).article;
          const paths = await fetchAndDownloadImages({ photo_query: queries.photo_query, photo_description: claim }, slug, { hero: picked?.photo ?? null });
          return Object.fromEntries(paths);
        };
        const [headline, images] = await Promise.all([headlineFor(plan, count), fetchImages()]);
        top = { article: withHeadline({}, headline), images };
        openPage();
      },
      { beside: true }
    )
  );
  // Together, so a failure of either ends the run (and neither goes unhandled).
  const [articleResult] = await Promise.all([articlePromise, topPromise]);
  // With no headline from anywhere, the claim itself is one.
  articleResult.article = { headline: claim.charAt(0).toUpperCase() + claim.slice(1), ...articleResult.article, ...top.article };

  // The static HTML page is only for the CLI; the site renders article data.
  let html = null;
  let images = top.images;
  if (saveFiles) {
    saveArticleData(slug, buildArticleData({ slug, topic: claim, article: articleResult.article, condensed: articleResult.condensed }));
    const rendered = await renderWithImages(articleResult, slug, PROJECT_ROOT, { hero: picked?.photo ?? null });
    html = rendered.html;
    images = Object.fromEntries(rendered.imagePaths);
    const htmlPath = path.join(PROJECT_ROOT, 'pipeline', 'stages', 'tabloid_generator', 'output', `${slug}.html`);
    fs.mkdirSync(path.dirname(htmlPath), { recursive: true });
    fs.writeFileSync(htmlPath, html, 'utf8');
  }

  // The article is done: callers persist it now, while step 7 runs. Waiting for this whole
  // function to resolve would delay that by however long counterarguments take.
  onPageReady(slug, articleDataFrom({ article: articleResult.article, condensed: articleResult.condensed, images }));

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
      stages: [...stageRows].sort((a, b) => a.stage - b.stage),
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
