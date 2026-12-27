/**
 * Hybrid provider: WikiVectors (wikivectors.com, hosted search over current English Wikipedia) finds
 * the paragraphs, and the link store (linkStore.js) gives the footnotes in them. WikiVectors returns a
 * paragraph's text, page id and section but not its footnotes; a stored span belongs to the paragraph
 * its text is found in.
 *
 * A paragraph edited since the store was built matches nothing. So a term left with fewer than
 * ENOUGH_SPANS gets its best such pages from Wikipedia itself, at the revision WikiVectors searched, up
 * to MAX_LIVE_PAGES a run, and they are stored for next time.
 *
 * Returns the shape of providers/spans.js. Needs WIKIVECTORS_API_KEY and the link store's variables.
 */
import { callExternalApi, HttpStatusError, timeoutSignal } from '../../../../lib/external-api.js';
import { extractSpans } from '../../../../tools/wiki-index/spanExtractor.js';
import { createBucket, createLinkStore } from '../linkStore.js';
import { isAbbreviationSoup, spanMatchesResult, termsFor } from './spans.js';

const PARAGRAPHS_PER_TERM = 20; // WikiVectors' most; a search costs the same for any number
const SPANS_PER_TERM = 20;
const ENOUGH_SPANS = 3;
const MAX_LIVE_PAGES = 10;
const MIN_MATCH_CHARS = 16; // shorter text is found in paragraphs it isn't from
const SEARCH_CONCURRENCY = 8;
const WORDS_IGNORED = new Set('the a an of in on to and or is are was were be been by for with as at from that this it its can you your they their not than'.split(' '));

const normalize = (text) => String(text ?? '').toLowerCase().replace(/\[[^\]]*\]/g, '').replace(/[^\p{L}\p{N}]/gu, '');
const words = (text) => new Set((String(text).toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((w) => !WORDS_IGNORED.has(w)).map((w) => w.slice(0, 6)));

/** The page's spans that are part of `paragraph`, the ones sharing most words with `term` first. */
export function spansInParagraph(paragraph, page, term) {
  const text = normalize(paragraph.text);
  const wanted = words(term);
  return page.spans
    .filter((span) => {
      const own = normalize(span.text);
      return own.length >= MIN_MATCH_CHARS && text.includes(own) && !isAbbreviationSoup(span.text);
    })
    .map((span) => ({ span, shared: [...words(span.text)].filter((word) => wanted.has(word)).length }))
    .sort((a, b) => b.shared - a.shared)
    .map(({ span }) => ({ title: paragraph.title, section: span.section, text: span.text, citations: span.citations, score: paragraph.score }));
}

async function searchWikiVectors(query) {
  return callExternalApi({
    service: 'wikivectors',
    operation: 'search',
    pipelineStep: 'wiki_search',
    fn: async () => {
      const response = await fetch('https://wikivectors.com/v1/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.WIKIVECTORS_API_KEY}` },
        body: JSON.stringify({ query, limit: PARAGRAPHS_PER_TERM }),
        signal: timeoutSignal(10_000),
      });
      if (!response.ok) throw new HttpStatusError(response.status, `WikiVectors: HTTP ${response.status}`, { retryAfterSeconds: Number(response.headers.get('retry-after')) || undefined });
      return (await response.json()).results;
    },
  });
}

async function fetchFromWikipedia({ page_id: pageId, title, revision_id: revision }) {
  const html = await callExternalApi({
    service: 'mediawiki',
    operation: 'page_html',
    pipelineStep: 'wiki_search',
    maxRetries: 0, // one page of many: not worth waiting for
    fn: async () => {
      const response = await fetch(`https://en.wikipedia.org/w/rest.php/v1/revision/${Number(revision)}/html`, {
        headers: { 'User-Agent': process.env.WIKIMEDIA_USER_AGENT?.trim() || 'imright-wiki-fetcher/1.0 (educational use)' },
        signal: timeoutSignal(6000),
      });
      if (!response.ok) throw new HttpStatusError(response.status, `Wikipedia page: HTTP ${response.status}`);
      return response.text();
    },
  });
  return { pageId, title, revision, spans: extractSpans(html, { includeListItems: true, includeTableRows: true }).spans };
}

async function inParallel(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i]).catch((error) => {
          console.warn('[hybrid search]', error?.message ?? error);
          return error;
        });
      }
    })
  );
  return results;
}

let store = null;

/**
 * @param {object} conspiracyData - Output from conspirator (topic, angles with search_queries)
 * @param {object} [options]
 * @param {(query: string) => Promise<object[]>} [options.search] - Instead of WikiVectors (tests)
 * @param {{ getPage, savePage }} [options.links] - Instead of the bucket (tests)
 * @param {(result: object) => Promise<object>} [options.fetchPage] - Instead of Wikipedia (tests)
 * @param {object} [options.stats] - Filled with times and counts
 */
export async function fetchWiki(conspiracyData, { search = searchWikiVectors, links, fetchPage = fetchFromWikipedia, stats = {} } = {}) {
  links ??= store ??= createLinkStore(createBucket());
  const { searchQueries, terms } = termsFor(conspiracyData);

  let start = performance.now();
  const lap = () => -(start - (start = performance.now()));
  // Each search's pages are looked up as soon as it answers, while the other searches run.
  const lookups = new Map(); // page id → its stored spans, null, or the error
  const lookUp = (p) => {
    if (!lookups.has(p.page_id)) {
      lookups.set(p.page_id, links.getPage(p.page_id, p.title).catch((error) => {
        console.warn('[hybrid search]', error?.message ?? error);
        return error;
      }));
    }
  };
  const found = await inParallel(terms, SEARCH_CONCURRENCY, async (term) => {
    const results = await search(term);
    results.forEach(lookUp);
    return results;
  });
  const failed = found.filter((result) => !Array.isArray(result));
  if (failed.length === terms.length) throw failed[0];
  const paragraphs = found.map((result) => (Array.isArray(result) ? result : []));
  stats.searchMs = lap();

  const pages = new Map(); // page id → its stored spans, or null
  const stored = await Promise.all([...lookups].map(async ([pageId, lookup]) => [pageId, await lookup]));
  if (stored.length && stored.every(([, page]) => page instanceof Error)) throw stored[0][1];
  for (const [pageId, page] of stored) pages.set(pageId, page instanceof Error ? null : page);
  stats.linksMs = lap();
  stats.pages = stored.length;
  stats.pagesNotStored = [...pages.values()].filter((page) => !page).length;

  const spansOf = (term, i) => paragraphs[i].map((p) => (pages.get(p.page_id) ? spansInParagraph(p, pages.get(p.page_id), term) : []));
  const missing = new Map();
  terms.forEach((term, i) => {
    const spans = spansOf(term, i);
    if (spans.flat().length >= ENOUGH_SPANS) return;
    // At the searched revision (or newer) the stored page is the answer: that paragraph has no linked footnote.
    paragraphs[i].forEach((p, rank) => {
      const page = pages.get(p.page_id);
      if (spans[rank].length || (page && page.revision >= p.revision_id)) return;
      const known = missing.get(p.page_id);
      if (!known || rank < known.rank) missing.set(p.page_id, { rank, paragraph: p });
    });
  });
  const toFetch = [...missing.values()].sort((a, b) => a.rank - b.rank).slice(0, MAX_LIVE_PAGES).map(({ paragraph }) => paragraph);
  const fetched = await inParallel(toFetch, 4, fetchPage);
  for (const page of fetched) {
    if (page instanceof Error) continue;
    pages.set(page.pageId, page);
    links.savePage(page).catch((error) => console.warn('[hybrid search] could not store a page:', error?.message ?? error));
  }
  stats.liveMs = lap();
  stats.livePages = toFetch.length;
  stats.liveFailed = fetched.filter((page) => page instanceof Error).length;

  // The best span of each paragraph first, then the paragraphs' other spans.
  const spanMatches = Object.fromEntries(
    terms.map((term, i) => {
      const lists = spansOf(term, i).filter((list) => list.length);
      const seen = new Set();
      const spans = [...lists.map((list) => list[0]), ...lists.flatMap((list) => list.slice(1))].filter((span) => !seen.has(span.text) && seen.add(span.text));
      return [term, spans.slice(0, SPANS_PER_TERM)];
    })
  );
  return spanMatchesResult(conspiracyData, searchQueries, spanMatches);
}
