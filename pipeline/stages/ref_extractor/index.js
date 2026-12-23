import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import yaml from 'yaml';
import { extractCitationsFromArticleForTerm } from './searchThenExtract.js';
import { citationsFromSpans } from './fromSpans.js';
import { checkUrl, LinkStatus } from '../../../lib/linkChecker.js';
import { getTrustedResults, recordResults, recordArchiveUrls } from '../../../server/data/link-cache.js';
import { recordExternalCallMetric } from '../../../lib/observability.js';
import { recordExternalCallAttempt, addTraceEvent } from '../../../lib/interaction-context.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const TOP_MATCHES_PER_TERM = 5;

/**
 * Find the angle (argument) that contains the given search query.
 */
function getArgumentForQuery(conspiracyData, searchQuery) {
  for (const angle of conspiracyData.angles ?? []) {
    if ((angle.search_queries ?? []).includes(searchQuery)) {
      return angle.argument ?? '';
    }
  }
  return '';
}

/**
 * Key for deduping citations.
 */
function uniqueCitationKey(citation) {
  if (citation.link && citation.title) {
    return citation.link + '|' + citation.title;
  }
  return citation.link || citation.title || 'no-link';
}

/**
 * Check multiple URLs concurrently (no delay). Whitelisted URLs skip HEAD (handled inside checkUrl).
 * URLs with a trusted result in the shared link cache (server/data/link-cache.js) aren't
 * checked again; fresh results are stored there for later articles, with each URL's archive copy.
 * Returns array of { url, linkStatus, issueType, detail, timeMs, cached }.
 *
 * Every run would wait for its slowest link. With `enough` good ones in after `enoughAfterMs`, the
 * rest count as timed out for this run; their checks still finish and are stored for the next.
 */
export async function checkUrlsConcurrent(urls, { enough = Infinity, enoughAfterMs = 0, check = checkUrl, trustedResults = getTrustedResults, store = recordResults, ...options }, archiveUrlFor) {
  const trusted = await trustedResults(urls);
  const settled = new Map();
  const started = performance.now();
  let stopWaiting;
  const enoughIn = new Promise((resolve) => (stopWaiting = resolve));
  let timer = null;
  const isGood = ({ linkStatus }) => linkStatus === LinkStatus.PROBABLY_VALID || linkStatus === LinkStatus.WHITELISTED;
  const maybeStop = () => {
    if ([...settled.values()].filter(isGood).length < enough) return;
    clearTimeout(timer);
    timer = setTimeout(stopWaiting, Math.max(0, enoughAfterMs - (performance.now() - started)));
  };
  const all = Promise.all(
    urls.map(async (url) => {
      const result = await checkOne(url);
      settled.set(url, result);
      maybeStop();
      return result;
    })
  ).then(async (results) => {
    clearTimeout(timer);
    await store(results.filter((result) => !result.cached).map((result) => ({ ...result, archiveUrl: archiveUrlFor(result.url) })));
  });
  all.catch((error) => console.error('[link check]', error?.message ?? error));

  async function checkOne(url) {
    const cachedResult = trusted.get(url);
    if (cachedResult) return { url, ...cachedResult, timeMs: 0 };

    const start = performance.now();
    const result = await check(url, options);
    const timeMs = performance.now() - start;

    // Aggregate-only telemetry: these hit arbitrary third-party hosts (not a single
    // rate-limited dependency we control), so unlike MediaWiki/Pixabay we don't retry
    // here — just record success/timeout/failure for reliability visibility.
    const isRateLimited = result.issueType === 'http_429';
    const isTimeout = result.linkStatus === LinkStatus.TIMEOUT;
    const isSuccess = isGood(result);
    const status = isTimeout ? 'timeout' : isRateLimited ? 'rate_limited' : isSuccess ? 'success' : 'client_error';
    recordExternalCallMetric({ service: 'link_checker', operation: 'head_check', pipelineStep: 'ref_extraction', status, latencyMs: timeMs });
    recordExternalCallAttempt('link_checker', { success: isSuccess, isRetry: false, rateLimited: isRateLimited, timedOut: isTimeout });
    addTraceEvent('external_call', { service: 'link_checker', operation: 'head_check', pipelineStep: 'ref_extraction', status, latencyMs: Math.round(timeMs) });

    return { url, ...result, timeMs, cached: false };
  }

  await Promise.race([all, enoughIn]);
  return urls.map(
    (url) =>
      settled.get(url) ?? {
        url,
        linkStatus: LinkStatus.TIMEOUT,
        issueType: 'not_waited_for',
        detail: 'slow; enough other links were in',
        timeMs: performance.now() - started,
        cached: false,
      }
  );
}

/** Compute median of numeric array. */
function median(values) {
  if (!values?.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Read once: config changes ship with a deploy, which restarts the process.
const CONFIG_PATH = path.join(__dirname, 'config.yaml');
const config = fs.existsSync(CONFIG_PATH) ? yaml.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) : {};

/**
 * Extracts relevant citations from filtered wiki articles.
 * For each search term (query + argument), gets up to top_matches_per_term valid matches.
 * Link checks run concurrently; terms below min_refs_per_term get one retry round.
 *
 * @param {object} conspiracyData - Output from conspirator (topic, angles)
 * @param {object} wikiFilteredData - Output from wiki_filterer (pages, search_query_article_titles)
 * @param {object} [options] - Optional config overrides
 * @returns {Promise<{ extracted, stats: { extractedCount, linkStats } }>}
 */
export async function extract(conspiracyData, wikiFilteredData, options = {}) {

  const citationTypes = new Set(
    (options.citation_types ?? config.citation_types ?? []).map((type) => type.toLowerCase())
  );
  const excludeUrlPatterns = (options.exclude_url_patterns ?? config.exclude_url_patterns ?? []).map(
    (pattern) => pattern.toLowerCase()
  );
  const minTermLength = options.min_term_length ?? config.min_term_length ?? 5;
  const topMatchesPerTerm = options.top_matches_per_term ?? config.top_matches_per_term ?? TOP_MATCHES_PER_TERM;
  const checkLinks = options.check_links ?? config.check_links ?? true;
  const minRefsPerTerm = options.min_refs_per_term ?? config.min_refs_per_term ?? 2;
  const linkCheckRetries = options.link_check_retries ?? config.link_check_retries ?? 1;
  const linkCheckTimeoutMs = options.link_check_timeout_ms ?? config.link_check_timeout_ms ?? 5000;
  const slug = options.slug ?? null;

  const pages = wikiFilteredData?.pages ?? [];
  const searchQueryArticleTitles = wikiFilteredData?.search_query_article_titles ?? {};
  const searchQueries = wikiFilteredData?.search_queries ?? Object.keys(searchQueryArticleTitles);

  const pagesByTitle = new Map(pages.map((page) => [page.title, page]));
  const spanMatches = wikiFilteredData?.span_matches ?? null; // span search: candidates come from the matched spans, not from pages

  const extractOptions = { citationTypes, excludeUrlPatterns, minTermLength };
  const linkCheckOptions = { timeoutMs: linkCheckTimeoutMs, enough: config.enough_good_links, enoughAfterMs: config.enough_after_ms };

  const deadLinks = [];
  const archiveFallbacks = []; // live link failed but an archive_url was available, so we swapped to it
  let retriesUsed = 0;
  const linkAssessments = []; // { url, linkStatus, issueType, detail, timeMs, round }

  // Build term -> ranked citations
  const termToCitations = [];
  for (const searchQuery of searchQueries) {
    const articleTitles = searchQueryArticleTitles[searchQuery] ?? [];
    const argument = getArgumentForQuery(conspiracyData, searchQuery);
    const searchTerms = [searchQuery];
    if (argument) searchTerms.push(argument);

    for (const searchTerm of searchTerms) {
      if (!searchTerm || typeof searchTerm !== 'string') continue;

      if (spanMatches) {
        termToCitations.push({ searchTerm, citations: citationsFromSpans(spanMatches[searchTerm] ?? [], extractOptions) });
        continue;
      }

      const matchesForTerm = [];
      for (const articleTitle of articleTitles) {
        const page = pagesByTitle.get(articleTitle);
        if (!page?.source) continue;

        const citations = extractCitationsFromArticleForTerm(
          page.source,
          articleTitle,
          searchTerm,
          extractOptions
        );
        matchesForTerm.push(...citations);
      }

      termToCitations.push({ searchTerm, citations: matchesForTerm });
    }
  }

  const seenKeys = new Set();
  const byTerm = {};
  const validityCache = new Map(); // url -> true | false

  function addCitation(citation, searchTerm, rank) {
    const key = uniqueCitationKey(citation);
    if (seenKeys.has(key)) return false;
    seenKeys.add(key);

    if (!byTerm[searchTerm]) byTerm[searchTerm] = [];
    byTerm[searchTerm].push({
      link: citation.link,
      archiveLink: citation.archiveLink ?? null,
      title: citation.title,
      content: citation.content,
      article_title: citation.article_title,
      rank,
    });
    return true;
  }

  /**
   * Resolve a checked citation to what should actually be stored: if the live link passed,
   * keep it (with its archive_url as a backup, when Wikipedia provided one). If it failed but
   * an archive_url was available, fall back to that instead—there's no reason to keep the dead
   * live link around once we know it's gone.
   */
  function resolveCheckedCitation(citation) {
    const isLiveValid = validityCache.get(citation.link) === true;
    if (isLiveValid) return citation;
    if (citation.archiveLink) return { ...citation, link: citation.archiveLink, archiveLink: null };
    return null;
  }

  // Round 1: collect top k links per term, check all concurrently
  const round1Candidates = [];
  for (const { searchTerm, citations } of termToCitations) {
    const batch = [];
    let count = 0;
    for (const citation of citations) {
      if (count >= topMatchesPerTerm) break;
      const key = uniqueCitationKey(citation);
      if (seenKeys.has(key)) continue;
      if (citation.link) {
        batch.push(citation);
        count++;
      } else if (addCitation(citation, searchTerm, count + 1)) {
        count++;
      }
    }
    round1Candidates.push({ searchTerm, citations, batch });
  }

  const urlToTermRanks = new Map();
  const urlToCitation = new Map();
  for (const { searchTerm, batch } of round1Candidates) {
    batch.forEach((c, index) => {
      if (c.link) {
        const list = urlToTermRanks.get(c.link) ?? [];
        list.push({ searchTerm, rank: index + 1 });
        urlToTermRanks.set(c.link, list);
        if (!urlToCitation.has(c.link)) urlToCitation.set(c.link, c);
      }
    });
  }

  if (checkLinks) {
    const allUrlsRound1 = [...new Set(round1Candidates.flatMap(({ batch }) => batch.map((c) => c.link).filter(Boolean)))];
    if (allUrlsRound1.length > 0) {
      const results = await checkUrlsConcurrent(allUrlsRound1, linkCheckOptions, (url) => urlToCitation.get(url)?.archiveLink ?? null);
      for (const result of results) {
        linkAssessments.push({ url: result.url, linkStatus: result.linkStatus, issueType: result.issueType, detail: result.detail, timeMs: result.timeMs, cached: result.cached, round: 1 });
        const isIncluded = result.linkStatus === LinkStatus.PROBABLY_VALID || result.linkStatus === LinkStatus.WHITELISTED;
        validityCache.set(result.url, isIncluded);
        if (!isIncluded) {
          const citation = urlToCitation.get(result.url);
          const termRanks = urlToTermRanks.get(result.url) ?? [];
          for (const { searchTerm, rank } of termRanks) {
            if (citation?.archiveLink) {
              archiveFallbacks.push({ url: result.url, archiveUrl: citation.archiveLink, searchTerm, rank });
            } else {
              deadLinks.push({
                url: result.url,
                reason: result.detail || result.issueType,
                searchTerm,
                rank,
                title: citation?.title ?? result.url,
                content: citation?.content ?? '',
              });
            }
          }
        }
      }
    }
  }

  // Apply round 1 results: for each term, add first k valid in rank order (or all if !checkLinks)
  const failedTerms = [];
  for (const { searchTerm, citations, batch } of round1Candidates) {
    let validAddedForTerm = 0;
    for (let index = 0; index < batch.length; index++) {
      const citation = batch[index];
      if (!citation.link) continue;
      const rank = index + 1;
      const resolved = checkLinks ? resolveCheckedCitation(citation) : citation;
      if (resolved && addCitation(resolved, searchTerm, rank)) validAddedForTerm++;
    }
    if (checkLinks && validAddedForTerm < minRefsPerTerm && citations.length > topMatchesPerTerm) {
      failedTerms.push({ searchTerm, citations });
    }
  }

  // Round 2 (retry): for failed terms, get next k links (skip first batch), check concurrently
  if (checkLinks && linkCheckRetries > 0 && failedTerms.length > 0) {
    retriesUsed = 1;

    const round2Candidates = [];
    const round2UrlToTermRanks = new Map();
    for (const { searchTerm, citations } of failedTerms) {
      const round1Batch = round1Candidates.find((r) => r.searchTerm === searchTerm)?.batch ?? [];
      const round1Keys = new Set(round1Batch.map(uniqueCitationKey));

      const batch = [];
      let position = round1Batch.length;
      for (const citation of citations) {
        if (batch.length >= topMatchesPerTerm) break;
        const key = uniqueCitationKey(citation);
        if (round1Keys.has(key) || seenKeys.has(key)) continue;
        position++;
        if (citation.link) {
          batch.push(citation);
          const list = round2UrlToTermRanks.get(citation.link) ?? [];
          list.push({ searchTerm, rank: position });
          round2UrlToTermRanks.set(citation.link, list);
        } else if (addCitation(citation, searchTerm, position)) {
          // non-link citation added
        }
      }
      round2Candidates.push({ searchTerm, citations, batch });
    }

    const round2UrlToCitation = new Map();
    for (const { batch } of round2Candidates) {
      for (const c of batch) {
        if (c.link && !round2UrlToCitation.has(c.link)) round2UrlToCitation.set(c.link, c);
      }
    }
    const allUrlsRound2 = [...new Set(round2Candidates.flatMap(({ batch }) => batch.map((c) => c.link).filter(Boolean)))];
    if (allUrlsRound2.length > 0) {
      const results = await checkUrlsConcurrent(allUrlsRound2, linkCheckOptions, (url) => round2UrlToCitation.get(url)?.archiveLink ?? null);
      for (const result of results) {
        linkAssessments.push({ url: result.url, linkStatus: result.linkStatus, issueType: result.issueType, detail: result.detail, timeMs: result.timeMs, cached: result.cached, round: 2 });
        const isIncluded = result.linkStatus === LinkStatus.PROBABLY_VALID || result.linkStatus === LinkStatus.WHITELISTED;
        validityCache.set(result.url, isIncluded);
        if (!isIncluded) {
          const citation = round2UrlToCitation.get(result.url);
          const termRanks = round2UrlToTermRanks.get(result.url) ?? [];
          for (const { searchTerm, rank } of termRanks) {
            if (citation?.archiveLink) {
              archiveFallbacks.push({ url: result.url, archiveUrl: citation.archiveLink, searchTerm, rank });
            } else {
              deadLinks.push({
                url: result.url,
                reason: result.detail || result.issueType,
                searchTerm,
                rank,
                title: citation?.title ?? result.url,
                content: citation?.content ?? '',
              });
            }
          }
        }
      }
    }

    for (const { searchTerm, batch } of round2Candidates) {
      const round1Batch = round1Candidates.find((r) => r.searchTerm === searchTerm)?.batch ?? [];
      let rankOffset = round1Batch.length;
      for (const citation of batch) {
        if (!citation.link) continue;
        rankOffset++;
        const resolved = resolveCheckedCitation(citation);
        if (resolved) addCitation(resolved, searchTerm, rankOffset);
      }
    }
  }

  // Live links kept with an archive copy: remember the copy, so a reader's page can switch to it
  // if the link dies later (see link-cache.js). Not awaited: never slows the run.
  const archivePairs = Object.values(byTerm)
    .flat()
    .filter((citation) => citation.link && citation.archiveLink)
    .map((citation) => ({ url: citation.link, archiveUrl: citation.archiveLink }));
  recordArchiveUrls(archivePairs);

  const extractedCount = Object.values(byTerm).reduce((sum, items) => sum + items.length, 0);
  const rawExtractedCount = termToCitations.reduce((sum, { citations }) => sum + citations.length, 0);

  const linkStats = checkLinks
    ? { retries: retriesUsed, deadLinks, deadLinksCount: deadLinks.length, archiveFallbacks, archiveFallbacksCount: archiveFallbacks.length }
    : { retries: 0, deadLinks: [], deadLinksCount: 0, archiveFallbacks: [], archiveFallbacksCount: 0 };

  // Per-link timing report for the debug page: returned always, and written to disk too when a
  // slug is given (CLI runs).
  let linkReport = null;
  if (linkAssessments.length > 0) {
    const totalTimeMs = linkAssessments.reduce((sum, a) => sum + (a.timeMs ?? 0), 0);
    const times = linkAssessments.map((a) => a.timeMs ?? 0).filter((t) => t > 0);
    const validTimes = linkAssessments
      .filter((a) => a.linkStatus === 'probably_valid')
      .map((a) => a.timeMs ?? 0)
      .filter((t) => t > 0);
    const nonTimeoutTimes = linkAssessments
      .filter((a) => a.linkStatus !== 'timeout')
      .map((a) => a.timeMs ?? 0)
      .filter((t) => t > 0);
    const round1Times = linkAssessments.filter((a) => a.round === 1).map((a) => a.timeMs ?? 0).filter((t) => t > 0);
    const round2Times = linkAssessments.filter((a) => a.round === 2).map((a) => a.timeMs ?? 0).filter((t) => t > 0);
    const effectiveTimeMs = (round1Times.length ? Math.max(...round1Times) : 0) + (round2Times.length ? Math.max(...round2Times) : 0);
    const maxValidTimeMs = validTimes.length ? Math.max(...validTimes) : 0;
    linkReport = {
      slug,
      rawExtractedCount,
      totalTimeMs,
      effectiveTimeMs,
      averageTimeMs: times.length ? totalTimeMs / times.length : 0,
      medianTimeMs: median(times),
      maxTimeMs: nonTimeoutTimes.length ? Math.max(...nonTimeoutTimes) : 0,
      maxValidTimeMs,
      linkCount: linkAssessments.length,
      results: linkAssessments,
    };
    if (slug) {
      const linkStatsPath = path.join(__dirname, 'link_stats', `${slug}.json`);
      fs.mkdirSync(path.dirname(linkStatsPath), { recursive: true });
      fs.writeFileSync(linkStatsPath, JSON.stringify(linkReport, null, 2), 'utf8');
    }
  }

  return {
    extracted: byTerm,
    stats: { extractedCount, linkStats, linkReport },
  };
}
