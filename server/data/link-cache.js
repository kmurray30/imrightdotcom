/**
 * Shared cache of citation link checks (table `link_checks`, see db/schema.js), used two ways:
 *
 * 1. While an article is generated (ref_extractor): a link is HEAD-checked only if it isn't in
 *    the cache yet, or if it was last checked more than RECHECK_AFTER_MS ago. Results are shared
 *    by every later article that cites the same URL.
 * 2. While an article is read (POST /api/link-status): the page's links that were never checked,
 *    or were last checked more than RECHECK_AFTER_MS ago, are checked in the background, and the
 *    page learns which of its links are dead.
 *
 * A dead link (404, 410, a domain that no longer resolves: status `invalid`) is final and never
 * checked again: with an archive copy, the archive is used from then on; without one, the link is
 * unusable, so new articles skip it and published ones show its text unlinked. A 401/403 is not
 * final, because bot protection answers that way for pages that work for people: such a link is
 * not cited in new articles but stays linked in published ones, and is rechecked like a working
 * link. Timeouts, rate limits, server errors and generic connection failures are not verdicts, so
 * they are never cached.
 *
 * Everything here is best-effort: without DATABASE_URL, or on a database error, it behaves as if
 * the cache were empty, and article generation and pages work exactly as without it.
 */

import { getPool } from '../db/pool.js';
import { checkUrl, LinkStatus, IssueType } from '../../lib/linkChecker.js';

export const RECHECK_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
/** A link a page view checked without getting a verdict (a timeout, say) is tried again after this. */
const RETRY_UNKNOWN_AFTER_MS = 24 * 60 * 60 * 1000;
/** Page views check at most this many links at once, to stay gentle with the sites. */
const BACKGROUND_CONCURRENCY = 6;
const DEAD = LinkStatus.INVALID;

/** Whether a check result counts as a working link (the citation step's own rule). */
export function isWorkingLink(result) {
  return result.linkStatus === LinkStatus.PROBABLY_VALID || result.linkStatus === LinkStatus.WHITELISTED;
}

/** Whether a check result is a verdict worth remembering, rather than a passing problem. */
export function isCacheableResult(result) {
  if (result.linkStatus === LinkStatus.WHITELISTED) return false; // never HEAD-checked anyway
  if (result.linkStatus === LinkStatus.TIMEOUT) return false;
  return ![IssueType.HTTP_429, IssueType.HTTP_5XX, IssueType.CONNECTION_FAILED].includes(result.issueType);
}

function logFailure(what, error) {
  console.error(`[link-cache] ${what} failed, continuing without the cache:`, error?.message ?? error);
}

/**
 * Cached results that are still trusted: every dead link, and other links checked in the last
 * RECHECK_AFTER_MS. Returns a Map of url -> { linkStatus, issueType: null, detail, cached: true }.
 *
 * @param {string[]} urls
 */
export async function getTrustedResults(urls) {
  const results = new Map();
  const pool = getPool();
  if (!pool || urls.length === 0) return results;
  try {
    const { rows } = await pool.query(
      `SELECT url, link_status, detail FROM link_checks
       WHERE url = ANY($1::text[]) AND (link_status = $3 OR checked_at > $2)`,
      [urls, new Date(Date.now() - RECHECK_AFTER_MS), DEAD]
    );
    for (const row of rows) {
      results.set(row.url, { linkStatus: row.link_status, issueType: null, detail: row.detail ?? '', cached: true });
    }
  } catch (error) {
    logFailure('read', error);
  }
  return results;
}

/**
 * Stores fresh check results (skipping the ones that aren't verdicts), with each URL's archive
 * copy when known. An archive URL already stored is kept if none is given.
 *
 * @param {Array<{ url: string, linkStatus: string, issueType: string | null, detail: string, archiveUrl?: string | null }>} results
 */
export async function recordResults(results) {
  const rows = results.filter(isCacheableResult);
  const pool = getPool();
  if (!pool || rows.length === 0) return;
  try {
    await pool.query(
      `INSERT INTO link_checks (url, ok, link_status, detail, archive_url, checked_at)
       SELECT u, o, s, d, a, now() FROM UNNEST($1::text[], $2::boolean[], $3::text[], $4::text[], $5::text[]) AS t(u, o, s, d, a)
       ON CONFLICT (url) DO UPDATE SET
         ok = EXCLUDED.ok,
         link_status = EXCLUDED.link_status,
         detail = EXCLUDED.detail,
         archive_url = COALESCE(EXCLUDED.archive_url, link_checks.archive_url),
         checked_at = EXCLUDED.checked_at`,
      [
        rows.map((row) => row.url),
        rows.map((row) => isWorkingLink(row)),
        rows.map((row) => row.linkStatus),
        rows.map((row) => row.detail || null),
        rows.map((row) => row.archiveUrl ?? null),
      ]
    );
  } catch (error) {
    logFailure('write', error);
  }
}

/**
 * Remembers archive copies for links that are already cached but had none stored (a link can be
 * cited with an archive copy by one article and without by another).
 *
 * @param {Array<{ url: string, archiveUrl: string }>} pairs
 */
export async function recordArchiveUrls(pairs) {
  const pool = getPool();
  if (!pool || pairs.length === 0) return;
  try {
    await pool.query(
      `UPDATE link_checks SET archive_url = t.a
       FROM UNNEST($1::text[], $2::text[]) AS t(u, a)
       WHERE link_checks.url = t.u AND link_checks.archive_url IS NULL`,
      [pairs.map((pair) => pair.url), pairs.map((pair) => pair.archiveUrl)]
    );
  } catch (error) {
    logFailure('archive write', error);
  }
}

/**
 * For a page being read: returns a Map of url -> archive URL for its links known to be dead, with
 * null for a dead link that has no archive copy. Also starts (never awaited) a check of the page's
 * links that have no verdict yet or are due a recheck, so the next reader gets the result.
 *
 * @param {string[]} urls
 * @returns {Promise<Map<string, string | null>>}
 */
export async function resolveLinks(urls) {
  const deadLinks = new Map();
  const uniqueUrls = [...new Set(urls)].filter(Boolean);
  const pool = getPool();
  if (!pool || uniqueUrls.length === 0) return deadLinks;

  try {
    const { rows } = await pool.query(
      `SELECT url, link_status, archive_url, checked_at FROM link_checks WHERE url = ANY($1::text[])`,
      [uniqueUrls]
    );
    const dueBefore = Date.now() - RECHECK_AFTER_MS;
    const dueUrls = [];
    const knownUrls = new Set();
    for (const row of rows) {
      knownUrls.add(row.url);
      if (row.link_status === DEAD) deadLinks.set(row.url, row.archive_url ?? null);
      else if (new Date(row.checked_at).getTime() < dueBefore) dueUrls.push(row.url);
    }
    const uncheckedUrls = uniqueUrls.filter((url) => !knownUrls.has(url) && claimUnchecked(url));
    if (dueUrls.length > 0 || uncheckedUrls.length > 0) {
      checkInBackground(pool, dueUrls, uncheckedUrls).catch((error) => logFailure('background check', error));
    }
  } catch (error) {
    logFailure('page lookup', error);
  }
  return deadLinks;
}

/** Links a page view started checking without a stored verdict, by when; so readers don't repeat it. */
const uncheckedAttempts = new Map();

function claimUnchecked(url) {
  const now = Date.now();
  if (now - (uncheckedAttempts.get(url) ?? 0) < RETRY_UNKNOWN_AFTER_MS) return false;
  if (uncheckedAttempts.size > 50_000) uncheckedAttempts.clear();
  uncheckedAttempts.set(url, now);
  return true;
}

async function checkInBackground(pool, dueUrls, uncheckedUrls) {
  const jobs = [
    ...dueUrls.map((url) => () => claimAndRecheck(pool, url)),
    ...uncheckedUrls.map((url) => () => checkAndRecord(url)),
  ];
  const runNext = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      await job().catch((error) => logFailure('link check', error));
    }
  };
  await Promise.all(Array.from({ length: BACKGROUND_CONCURRENCY }, runNext));
}

/**
 * Claims a due link before checking it (the UPDATE only matches while it is still due), so many
 * readers of the same page don't all send the same request to the same site.
 */
async function claimAndRecheck(pool, url) {
  const { rowCount } = await pool.query(
    `UPDATE link_checks SET checked_at = now() WHERE url = $1 AND link_status <> $3 AND checked_at < $2`,
    [url, new Date(Date.now() - RECHECK_AFTER_MS), DEAD]
  );
  if (rowCount === 0) return;
  await checkAndRecord(url);
}

async function checkAndRecord(url) {
  const result = await checkUrl(url);
  if (isCacheableResult(result)) await recordResults([{ url, ...result }]);
}
