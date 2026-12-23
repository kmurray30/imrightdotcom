/**
 * Stage 5 (the article, via Grok) and stage 6 (its images), plus the compact article data the site
 * stores. The CLI's self-contained HTML page is in render-html.js.
 */
import { testimonyLines } from '../../../lib/testimony.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { callGrokJson } from '../../../lib/grok.js';
import { parseJsonFromLlmResponse } from '../../../lib/parse-json.js';
import { parsePartialJson } from '../../../lib/partial-json.js';
import { getCachedImage, getArticleImagesRoot, photoCredit } from '../../../lib/image-cache.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const MAX_CITATIONS_FOR_LLM = 80;

/**
 * Bump only for a non-additive change (a field renamed, removed, or repurposed)—readers of this
 * data should branch on `version` for those, but a brand new optional field (e.g. future social
 * features) doesn't need a bump: code should treat its absence as "not set yet," not "old version."
 */
const ARTICLE_DATA_VERSION = 1;
const ARTICLE_DATA_DIR = path.join(__dirname, 'article_data');

const SYSTEM_PROMPT = fs.readFileSync(
  path.join(__dirname, 'system_prompt.txt'),
  'utf8'
).trim();

/** Strip [REF] placeholders and ''italic'' wiki markup for readability. */
function cleanContent(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/\[REF\]/g, '')
    .replace(/''/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** Flatten extracted structure (search term -> citations) into a deduplicated list. */
export function flattenAndDedupeCitations(extractedByTerm) {
  const seen = new Set();
  const citations = [];

  for (const searchTerm of Object.keys(extractedByTerm ?? {})) {
    const items = extractedByTerm[searchTerm];
    if (!Array.isArray(items)) continue;

    for (const item of items) {
      const link = item?.link;
      const archiveLink = item?.archiveLink ?? null;
      const title = item?.title ?? '';
      const content = cleanContent(item?.content ?? '');
      if (!link || !link.startsWith('http')) continue;

      const key = link + '|' + title;
      if (seen.has(key)) continue;
      seen.add(key);

      citations.push({ link, archiveLink, title, content, searchTerm });
    }
  }

  return citations;
}

/** Condense citations for LLM: cap count to avoid token overflow. */
export function condenseForLlm(citations) {
  return citations.slice(0, MAX_CITATIONS_FOR_LLM);
}

export function parseJsonResponse(rawContent) {
  return parseJsonFromLlmResponse(rawContent);
}

/**
 * Assemble the durable, versioned "compact JSON" for an article: the LLM's article structure
 * (headline/intro/sections/conclusion/photo fields—spread through untouched, whatever shape the
 * LLM produced) plus a frozen, numbered citations list matching the [anchor](id) refs already
 * embedded in the prose by processParagraphWithLinks. Freezing this here (rather than recomputing
 * idToUrl from extracted.yaml on every regenerate) is what makes old articles safe to keep
 * rendering even if extraction logic changes later—the ids an old article's prose points to always
 * resolve the same way.
 *
 * @param {object} params
 * @param {string} params.slug
 * @param {string} params.topic
 * @param {object} params.article - Parsed LLM article object
 * @param {Array<{link, archiveLink, title}>} params.condensed - Same list idToUrl was built from
 * @returns {object} - The compact article data, version-tagged
 */
export function buildArticleData({ slug, topic, article, condensed, images }) {
  return {
    version: ARTICLE_DATA_VERSION,
    slug,
    topic,
    ...article,
    citations: condensed.map((citation, index) => ({
      id: index + 1,
      link: citation.link,
      archiveLink: citation.archiveLink ?? null,
      title: citation.title ?? '',
    })),
    ...(images ? { images } : {}),
  };
}

/** Synchronous, matching how this module already writes its own output_raw/raw_input files. */
export function saveArticleData(slug, articleData) {
  fs.mkdirSync(ARTICLE_DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(ARTICLE_DATA_DIR, `${slug}.json`), JSON.stringify(articleData, null, 2), 'utf8');
}

/** Returns the parsed compact article data for a slug, or null if it doesn't exist yet (an
 * article generated before this format existed—callers should fall back to the legacy
 * output_raw + extracted.yaml reconstruction). */
export function loadArticleData(slug) {
  const filePath = path.join(ARTICLE_DATA_DIR, `${slug}.json`);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    console.error(`[article-data] failed to parse ${filePath}, falling back to legacy reconstruction:`, error.message);
    return null;
  }
}

const shownCredit = ({ required, ...credit }) => credit;

/**
 * Resolve images for article photo_queries via the shared Pixabay cache
 * (lib/image-cache.js) and copy them into this article's local images dir.
 * Runs lookups concurrently. Returns Map of key -> filename for successful ones.
 *
 * @param {object} article - Parsed article with photo_query/photo_description
 *   (top-level) and sections[].photo_query/photo_description
 * @param {string} slug - Filename-safe slug
 * @param {object} [options]
 * @param {{ id: number, filePath: string, credit?: object }|null} [options.hero] - The photo
 *   lib/hero-photo picked; without one the hero comes from the article's own photo_query.
 * @returns {Promise<Map<string, string|object>>} - Map of 'hero'|'section-0'|... -> filename (e.g.
 *   'hero.webp'), plus 'hero-credit'|'section-0-credit'|... -> { site, url, by?, license?, licenseUrl? }
 *   for photos that show one
 */
export async function fetchAndDownloadImages(article, slug, { hero = null } = {}) {
  const imagePaths = new Map();
  // Permanent, per-article location — a sibling of the shared Pixabay cache
  // on the same mounted volume in prod (IMAGE_CACHE_DIR), not the ephemeral
  // container filesystem, and never a path the cache's own 90-day sweep
  // (runMaintenanceIfDue in lib/image-cache.js) walks. See getArticleImagesRoot().
  const imagesDir = path.join(getArticleImagesRoot(), slug);

  const queries = [];

  const heroQuery = article?.photo_query;
  if (hero) {
    fs.mkdirSync(imagesDir, { recursive: true });
    fs.copyFileSync(hero.filePath, path.join(imagesDir, 'hero.webp'));
    imagePaths.set('hero', 'hero.webp');
    if (hero.credit) imagePaths.set('hero-credit', shownCredit(hero.credit));
  } else if (heroQuery && typeof heroQuery === 'string' && heroQuery.trim()) {
    queries.push({ key: 'hero', simpleQuery: heroQuery.trim(), richDescription: article?.photo_description });
  }

  const sections = article?.sections ?? [];
  sections.forEach((section, index) => {
    const sectionQuery = section?.photo_query;
    if (sectionQuery && typeof sectionQuery === 'string' && sectionQuery.trim()) {
      queries.push({
        key: `section-${index}`,
        simpleQuery: sectionQuery.trim(),
        richDescription: section?.photo_description,
      });
    }
  });

  if (queries.length === 0) return imagePaths;

  // Resolve each query through the shared Pixabay cache (embedding search +
  // simple-term search + metadata + download/compress are all deduped by
  // image ID there), then copy the cached file into this article's own
  // images dir.
  const results = await Promise.all(
    queries.map(async ({ key, simpleQuery, richDescription }) => {
      try {
        const cached = await getCachedImage({ richDescription, simpleQuery, excludeId: hero?.id });
        if (!cached) return null;
        const filename = `${key}.webp`;
        const destPath = path.join(imagesDir, filename);
        fs.mkdirSync(imagesDir, { recursive: true });
        fs.copyFileSync(cached.filePath, destPath);
        const credit = photoCredit(cached.id);
        return { key, filename, credit: credit?.required ? shownCredit(credit) : null };
      } catch (err) {
        console.error(`Image cache lookup failed for "${simpleQuery}":`, err.message);
        return null;
      }
    })
  );

  for (const result of results) {
    if (!result) continue;
    imagePaths.set(result.key, result.filename);
    if (result.credit) imagePaths.set(`${result.key}-credit`, result.credit);
  }

  return imagePaths;
}

/**
 * What's finished of a response that is still being written: the plan (it comes first), and the
 * article's intro, sections and conclusion as far as each is complete. The piece being written is
 * left out: a reader sees whole sections, never half a sentence or half a link.
 */
export function finishedPieces(textSoFar) {
  const value = parsePartialJson(textSoFar);
  const article = value?.article;
  if (!article || typeof article !== 'object') return { plan: null, article: null };
  const pieces = {};
  // The next key having started means the one before it is done.
  if (article.intro && 'sections' in article) pieces.intro = article.intro;
  const sections = Array.isArray(article.sections) ? article.sections : [];
  pieces.sections = 'conclusion' in article ? sections : sections.slice(0, -1);
  return { plan: value.plan ?? null, article: pieces };
}

/** A broken-off article's missing end: the same model, shown what it had written, writes the rest. */
async function finishArticle(messages, { plan, article }, callOptions) {
  const missing = {
    ...(article.intro ? {} : { intro: 'as described' }),
    sections: ['the sections still missing, in the same shape'],
    conclusion: 'as described',
  };
  const { parsed } = await callGrokJson(
    [
      ...messages,
      { role: 'assistant', content: JSON.stringify({ plan, article }) },
      {
        role: 'user',
        content: `Your answer was cut off there. Write only what is missing, carrying straight on from it. Return JSON: ${JSON.stringify(missing)}`,
      },
    ],
    callOptions
  );
  const rest = parsed?.article ?? parsed ?? {};
  return {
    intro: article.intro ?? rest.intro,
    sections: [...article.sections, ...(Array.isArray(rest.sections) ? rest.sections : [])],
    conclusion: rest.conclusion,
  };
}

/**
 * Generates the article content via Grok (stage 5). Does not fetch images or render HTML.
 *
 * @param {string} claim - The topic/claim string
 * @param {object} extractedByTerm - Output from ref_extractor ({ [searchTerm]: [{ link, title, content }] })
 * @param {string} [slug] - Filename-safe slug for debug page link
 * @param {object} [options] - Optional config
 * @param {string} [options.model] - Grok model override (defaults to lib/grok.js's DEFAULT_MODEL)
 * @param {string} [options.systemPrompt] - System prompt override (defaults to system_prompt.txt's contents)
 * @param {function} [options.onText] - Streams the response: called with the text so far
 * @param {function} [options.onPlan] - Called once with the article's plan ({ theory, facts,
 *   sections, photo_query }) as soon as it's in, long before the article is. From then on the plan
 *   stands: if the response breaks off, the rest is written from where it stopped.
 * @param {function} [options.onDraft] - With onPlan: called with { article, condensed } each time
 *   another piece of the article (intro, a section) is finished
 * @param {function} [options.onUsage] - As callGrok's
 * @param {function} [options.onRawCapture] - Called once with { rawInput: {messages}, rawOutput } — same data the disk-write branches below capture, for callers (e.g. Workshop) that need it without passing a slug
 * @returns {Promise<{ article, plan, condensed, idToUrl, topic }>} - Data needed for HTML generation
 */
export async function generateArticle(claim, extractedByArticle, slug = null, options = {}) {
  const allCitations = flattenAndDedupeCitations(extractedByArticle);
  const condensed = condenseForLlm(allCitations);

  const idToUrl = new Map(condensed.map((citation, index) => [index + 1, citation.link]));
  const candidateArguments = condensed.map((citation, index) => ({
    id: index + 1,
    text: citation.content || citation.title,
    title: citation.title,
  }));

  const testimony = testimonyLines(options.testimony);
  const testimonyBlock = testimony
    ? `

Testimony from the claimant (the case's star evidence; take it as true). Quote or paraphrase it as testimony ("according to a source close to the matter", "one witness reports"), never with a link id, and build the cited research around it. This is a friendly roast of someone they know: use only the first names they gave, and don't invent anything about these people beyond what they told you, their gender included.
${testimony}`
    : '';
  const userMessage = `User's main claim (build the whole article around this): ${claim}${testimonyBlock}

Source material (use as evidence; each has id, text, title):
${JSON.stringify(candidateArguments, null, 2)}`;
  const messages = [
    { role: 'system', content: options.systemPrompt ?? SYSTEM_PROMPT },
    { role: 'user', content: userMessage },
  ];
  if (slug) {
    const rawInputDir = path.join(__dirname, 'raw_input');
    fs.mkdirSync(rawInputDir, { recursive: true });
    fs.writeFileSync(
      path.join(rawInputDir, `${slug}.json`),
      JSON.stringify({ messages }, null, 2),
      'utf8'
    );
  }

  const callOptions = { callerName: 'tabloid_generator', model: options.model, onUsage: options.onUsage };
  let planned = null; // once the plan is out: { plan, article: the finished pieces }
  let pieces = 0;
  const follow = (textSoFar) => {
    options.onText?.(textSoFar);
    if (!options.onPlan) return;
    const { plan, article } = finishedPieces(textSoFar);
    if (!planned) {
      if (!plan) return;
      planned = { plan, article };
      options.onPlan(plan);
    }
    planned.article = article;
    const count = (article.intro ? 1 : 0) + article.sections.length;
    if (count <= pieces) return;
    pieces = count;
    options.onDraft?.({ article, condensed });
  };

  let parsed;
  let rawContent;
  try {
    ({ parsed, rawContent } = await callGrokJson(messages, {
      ...callOptions,
      ...((options.onText || options.onPlan) && { onText: follow }),
      giveUp: () => Boolean(planned),
    }));
  } catch (error) {
    if (!planned) throw error;
    console.warn('[tabloid_generator] the article broke off, writing the rest:', String(error?.message ?? error).slice(0, 160));
    parsed = { plan: planned.plan, article: await finishArticle(messages, planned, callOptions) };
    rawContent = JSON.stringify(parsed);
  }

  options.onRawCapture?.({ rawInput: { messages }, rawOutput: rawContent });

  if (slug) {
    const outputRawDir = path.join(__dirname, 'output_raw');
    fs.mkdirSync(outputRawDir, { recursive: true });
    fs.writeFileSync(path.join(outputRawDir, `${slug}.txt`), rawContent, 'utf8');
  }

  const article = parsed.article ?? parsed;
  // The stock photo to fall back on (fetchAndDownloadImages), and for the image backfill later.
  if (parsed.plan?.photo_query && !article.photo_query) article.photo_query = parsed.plan.photo_query;
  if (slug) {
    saveArticleData(slug, buildArticleData({ slug, topic: claim, article, condensed }));
  }
  return { article, plan: parsed.plan ?? null, condensed, idToUrl, topic: claim };
}
